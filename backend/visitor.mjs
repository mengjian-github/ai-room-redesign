import { base64url, createRemoteJWKSet, customFetch, jwtVerify, SignJWT } from 'jose';

// Workers supports manual redirects. Never forward OAuth credentials or
// consume a redirected response, including during JOSE key refreshes.
async function googleFetch(url, init) {
  const response = await fetch(url, {...init, redirect:'manual'});
  if (response.status >= 300 && response.status < 400) throw Error('Unexpected Google redirect');
  return response;
}

// Resolve Google's published signing keys through its OIDC metadata.
let keySet;
async function googleKey(header, token) {
  if (!keySet) {
    const issuer = 'https://accounts.google.com';
    const metadata = await googleFetch(issuer + '/.well-known/openid-configuration', { signal:AbortSignal.timeout(5000)});
    if (!metadata.ok) throw Error('Discovery unavailable');
    const doc = await metadata.json();
    const uri = new URL(doc.jwks_uri);
    if (doc.issuer !== issuer || uri.protocol !== 'https:' || uri.host !== 'www.googleapis.com' || uri.pathname !== '/oauth2/v3/certs' || uri.search || uri.hash || uri.username || uri.password) throw Error('Unexpected signing key location');
    keySet = createRemoteJWKSet(uri, {[customFetch]:googleFetch});
  }
  return keySet(header, token);
}
const flow = '__Host-room_flow';
const session = 'shipsite_session';
const hint = 'shipsite_session_hint';
const lifetime = 30 * 86400;
const random = () => base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
const bytes = value => new TextEncoder().encode(value);
const digest = async value => base64url.encode(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes(value))));
const now = () => Math.floor(Date.now()/1000);
function local(value, site) {
  if (!value || value.length > 1024 || !/^\/(?!\/)/.test(value) || /[\\\x00-\x20]|%(?:2f|5c|25|0a|0d)/i.test(value)) return '/';
  const url = new URL(value, site);
  if (url.origin !== site || /^\/(?:\/|api(?:\/|$))/i.test(url.pathname)) return '/';
  return url.pathname + url.search + url.hash;
}
function cookie(name, value, age) {
  return `${name}=${value}; Path=/; Secure; SameSite=Lax; Max-Age=${age}${name === hint ? '' : '; HttpOnly'}`;
}

export async function visitor(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.slice('/api/auth/'.length);
  const site = url.origin;
  const redirect_uri = site + '/api/auth/google/callback';
  const production = url.protocol === 'https:' && url.host === 'ai-room-redesign.com'  && env.SHIPSITE_ENVIRONMENT === 'production';
  const client_id = env.GOOGLE_CLIENT_ID;
  const client_secret = env.GOOGLE_CLIENT_SECRET;
  const ready = Boolean(production && env.DB && client_id?.trim() && client_secret?.trim());
  const headers = new Headers({'Cache-Control':'no-store', 'Referrer-Policy':'no-referrer'});
  const json = (body,status=200) => Response.json(body,{status,headers});
  const go = (location, status = 303) => { headers.set('Location',location); return new Response(null,{status,headers}); };
  const set = (...args) => headers.append('Set-Cookie',cookie(...args));
  const get = name => (request.headers.get('cookie') || '').split(';').map(s=>s.trim()).find(s=>s.startsWith(name+'='))?.slice(name.length+1);
  if (request.method !== (path === 'logout' ? 'POST' : 'GET')) return json({error:'method'},405);
  if (path === 'config') return json({sign_in_ready:ready});
  if (!production || !env.DB) return json({error:'unavailable'},503);
  try {
    const token = get(session);
    if (path === 'logout') {
      if (request.headers.get('Origin') !== site) return json({error:'origin'},403);
      if (token) await env.DB.prepare('DELETE FROM sessions WHERE token=?').bind(token).run();
      for (const name of [session,hint,flow]) set(name,'',0);
      return request.headers.get('Accept')?.includes('text/html') && !request.headers.has('X-Requested-With') ? go('/') : json({ok:true});
    }
    if (path === 'me') {
      const user = token && await env.DB.prepare('SELECT email FROM users JOIN sessions ON users.id=sessions.user_id WHERE token=? AND expires_at > CASE WHEN expires_at>100000000000 THEN ? ELSE ? END').bind(token,Date.now(),now()).first();
      return user ? json({signedIn:true,user,plan:'free',subscription:false}) : json({signedIn:false},401);
    }
    if (!ready) {
      // Not configured yet: scripts get 409, a browser navigation gets sent to
      // a plain site page explaining sign-in is not set up yet.
      const wantsHtml = (request.headers.get('accept') || '').includes('text/html') && !request.headers.has('X-Requested-With');
      if (wantsHtml) return go('/sign-in-not-set-up/', 302);
      return json({error:'google_auth_not_configured'},409);
    }
    const params = url.searchParams;
    if (path === 'google/start') {
      const state=random(), nonce=random(), verifier=random();
      const target = local(params.get('returnTo') || params.get('from'), site);
      const ticket = await new SignJWT({state,nonce,verifier,target}).setProtectedHeader({alg:'HS256'}).setExpirationTime('10m').sign(bytes(client_secret));
      set(flow,ticket,600);
      const query = new URLSearchParams({client_id,redirect_uri,response_type:'code',scope:'openid email profile',state,nonce,code_challenge_method:'S256',code_challenge:await digest(verifier)});
      return go('https://accounts.google.com/o/oauth2/v2/auth?'+query);
    }
    if (path !== 'google/callback') return json({error:'not_found'},404);
    const ticket = get(flow);
    set(flow,'',0);
    const {payload:t} = await jwtVerify(ticket,bytes(client_secret),{algorithms:['HS256'],requiredClaims:['exp','nonce','state','verifier']});
    if (!params.get('code') || params.has('error') || params.getAll('code').length!==1 || params.getAll('state').length!==1 || params.get('state')!==t.state) return go('/?login=failed');
    const response = await googleFetch('https://oauth2.googleapis.com/token',{
      method:'POST',signal:AbortSignal.timeout(10000),
      body:new URLSearchParams({client_id,client_secret,redirect_uri,grant_type:'authorization_code',code:params.get('code'),code_verifier:t.verifier})
    });
    if (!response.ok) return go('/?login=failed');
    const {id_token} = await response.json();
    const {payload:p} = await jwtVerify(id_token,googleKey,{algorithms:['RS256'],issuer:['https://accounts.google.com','accounts.google.com'],audience:client_id,requiredClaims:['sub','exp','iat','nonce'],maxTokenAge:'10m',clockTolerance:0});
    if (p.nonce!==t.nonce || p.aud!==client_id || (p.azp!==undefined && p.azp!==client_id) || typeof p.sub!=='string' || !p.sub || typeof p.email!=='string' || !p.email || p.email_verified!==true) return go('/?login=failed');
    const fresh=random();
    await env.DB.batch([
      env.DB.prepare('INSERT INTO users(id,google_sub,email,created_at) VALUES(?,?,?,?) ON CONFLICT(google_sub) DO UPDATE SET email=excluded.email').bind(crypto.randomUUID(),p.sub,p.email,now()),
      env.DB.prepare('INSERT INTO sessions(token,user_id,expires_at) SELECT ?,id,? FROM users WHERE google_sub=?').bind(fresh,now()+lifetime,p.sub)
    ]);
    set(session,fresh,lifetime);
    set(hint,'1',lifetime);
    return go(local(t.target, site));
  } catch {
    return path==='google/callback' ? go('/?login=failed') : json({error:'unavailable'},503);
  }
}
