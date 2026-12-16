import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import worker from '../worker.mjs';

test('production-only visitor flow', async t => {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync('migrations/0001_init.sql','utf8'));
  db.exec("INSERT INTO users VALUES ('existing','123','old@example.org',1)");
  const DB = {
    prepare(sql) {
      const stmt = db.prepare(sql);
      return {bind:(...args)=>({run:()=>stmt.run(...args),first:()=>stmt.get(...args)})};
    },
    batch: statements=>statements.map(s=>s.run())
  };
  const site = 'https://ai-room-redesign.com';
  const env = {DB, NEXT_PUBLIC_SITE_URL:site, SHIPSITE_ENVIRONMENT:'production', GOOGLE_CLIENT_ID:'test-client', GOOGLE_CLIENT_SECRET:crypto.randomUUID()};
  const call = (path,cookie='',extra={},origin=site,host=site) => worker.fetch(new Request(host+'/api/auth/'+path,{method:path==='logout'?'POST':'GET',headers:{cookie,origin}}),{...env,...extra},{});
  for (const extra of [{SHIPSITE_ENVIRONMENT:'preview'},{GOOGLE_CLIENT_SECRET:''},{GOOGLE_CLIENT_ID:''}]) {
    assert.equal((await (await call('config','',extra)).json()).sign_in_ready,false);
    for (const endpoint of ['google/start','google/callback']) assert.equal((await call(endpoint,'',extra)).status,503);
  }
  assert.equal((await call('google/start','',{},site,'https://preview.example.org')).status,503);
  const {privateKey,publicKey} = await generateKeyPair('RS256');
  const wrong = await generateKeyPair('RS256');
  const issuer = 'https://accounts.google.com';
  const jwks_uri = 'https://www.googleapis.com/oauth2/v3/certs';
  let params, claims, badSignature, exchanges=0;
  t.mock.method(globalThis,'fetch',async (input,init)=>{
    const url = String(input);
    if (url === issuer+'/.well-known/openid-configuration') return Response.json({issuer,jwks_uri});
    if (url === jwks_uri) return Response.json({keys:[{...await exportJWK(publicKey),kid:'test'}]});
    assert.equal(url,'https://oauth2.googleapis.com/token');
    exchanges++;
    const form = init.body;
    assert.equal(form.get('redirect_uri'),site+'/api/auth/google/callback');
    assert.equal(form.get('client_secret'),env.GOOGLE_CLIENT_SECRET);
    const hash = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(form.get('code_verifier')));
    assert.equal(Buffer.from(hash).toString('base64url'),params.get('code_challenge'));
    const id_token = await new SignJWT({iss:issuer,aud:env.GOOGLE_CLIENT_ID,sub:'123',email:'new@example.org',email_verified:true,nonce:params.get('nonce'),exp:Math.floor(Date.now()/1000)+600,...claims}).setIssuedAt().setProtectedHeader({alg:'RS256',kid:'test'}).sign(badSignature?wrong.privateKey:privateKey);
    return Response.json({id_token});
  });
  const cookies = r=>r.headers.getSetCookie();
  const location = r=>r.headers.get('location');
  async function login(target,override={},badState=false) {
    claims=override;
    const start = await call('google/start?returnTo='+encodeURIComponent(target));
    params = new URL(location(start)).searchParams;
    assert.equal(params.get('scope'),'openid email profile');
    assert.equal(params.has('include_granted_scopes'),false);
    assert.equal(params.get('redirect_uri'),site+'/api/auth/google/callback');
    assert.equal(params.get('code_challenge_method'),'S256');
    assert.match(cookies(start)[0],/Secure; SameSite=Lax; Max-Age=600; HttpOnly/);
    return call('google/callback?code=example&state='+(badState?'wrong':params.get('state')),cookies(start)[0].split(';')[0]);
  }
  assert.equal(location(await login('/',{},true)),'/?login=failed');
  assert.equal(exchanges,0);
  for (const claims of [{nonce:'wrong'},{iss:'wrong'},{aud:'wrong'},{azp:'wrong'},{exp:1},{email_verified:false}]) assert.equal(location(await login('/',claims)),'/?login=failed');
  badSignature=true;
  assert.equal(location(await login('/')),'/?login=failed');
  assert.equal(db.prepare('SELECT count(*) n FROM sessions').get().n,0);
  badSignature=false;
  for (const target of ['//example.org','/\\example.org','https://example.org','/x/..//example.org','/api/auth/logout','/privacy/']) {
    const result=await login(target);
    assert.equal(location(result),target==='/privacy/'?target:'/');
    const session=cookies(result).find(v=>v.startsWith('shipsite_session='));
    assert.match(session,/Secure; SameSite=Lax; Max-Age=\d+; HttpOnly/);
    const cookie=session.split(';')[0];
    assert.equal(db.prepare('SELECT user_id FROM sessions').get().user_id,'existing');
    assert.equal((await (await call('me',cookie)).json()).user.email,'new@example.org');
    assert.equal((await call('logout',cookie,{},'https://example.org')).status,403);
    assert.equal((await call('logout',cookie)).status,200);
    assert.equal((await call('me',cookie)).status,401);
  }
  db.close();
});
