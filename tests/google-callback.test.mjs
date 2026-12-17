// node --test tests/google-callback.test.mjs (Node 22, no network or real accounts)
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import worker from '../worker.mjs';

const site = 'https://ai-room-redesign.com';
const issuer = 'https://accounts.google.com';
const endpoints = ['https://oauth2.googleapis.com/token', issuer + '/.well-known/openid-configuration', 'https://www.googleapis.com/oauth2/v3/certs'];
const {privateKey, publicKey} = await generateKeyPair('RS256');
const jwk = {...await exportJWK(publicKey), kid:'fixture'};
const email = 'visitor@example.invalid';
const cookies = res => res.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');

// Run redirects before success so discovery and JWKS aren't already cached.
for (const fault of ['state', 0, 1, 2, 'success']) {
  test(typeof fault === 'number' ? `reject 307 at ${endpoints[fault]}` : fault, async t => {
    const db = new DatabaseSync(':memory:');
    t.after(() => db.close());
    db.exec(readFileSync(new URL('../migrations/0001_init.sql', import.meta.url),'utf8'));
    const env = {
      SHIPSITE_ENVIRONMENT:'production', GOOGLE_CLIENT_ID:'fixture', GOOGLE_CLIENT_SECRET:crypto.randomUUID(),
      DB:{
        batch: statements => statements.map(stmt => stmt.run()),
        prepare(sql) {
          const stmt = db.prepare(sql);
          return {bind:(...args) => ({first:()=>stmt.get(...args), run:()=>stmt.run(...args)})};
        }
      }
    };
    const call = (path, cookie='', origin, environment=env) => worker.fetch(new Request(site+'/api/auth/'+path, {
      method:origin?'POST':'GET', headers:origin?{cookie,origin}:{cookie}
    }), environment, {});
    const calls = [], modes = [];
    let bodyRead = false, exchange;
    t.mock.method(globalThis,'fetch',async (url,init) => {
      calls.push(String(url));
      modes.push(init.redirect);
      if (init.redirect !== 'manual') throw TypeError('Unsupported or unsafe redirect mode');
      const i = endpoints.indexOf(String(url));
      if (i === fault) {
        const res = new Response('redirect',{status:307,headers:{location:'https://other.invalid/'}});
        return new Proxy(res,{get(target,key) {
          if (['json','text','body','arrayBuffer','clone'].includes(key)) bodyRead=true;
          return Reflect.get(target,key,target);
        }});
      }
      if (i === 0) {
        exchange = new URLSearchParams(init.body);
        const id_token = await new SignJWT({nonce:q.get('nonce'),email,email_verified:true})
          .setProtectedHeader({alg:'RS256',kid:jwk.kid}).setIssuer(issuer).setSubject('fixture-user')
          .setAudience(env.GOOGLE_CLIENT_ID).setIssuedAt().setExpirationTime('5m').sign(privateKey);
        return Response.json({id_token});
      }
      if (i === 1) return Response.json({issuer,jwks_uri:endpoints[2]});
      if (i === 2) return Response.json({keys:[jwk]});
      throw Error('Unexpected outbound URL');
    });
    assert.equal((await call('google/start','',null,{...env,SHIPSITE_ENVIRONMENT:'preview'})).status,503);
    const start = await call('google/start?returnTo=%2Fpricing%2F');
    assert.equal(start.status,303);
    const q = new URL(start.headers.get('location')).searchParams;
    const state = fault==='state'?'invalid':q.get('state');
    const result = await call('google/callback?code=fixture&state='+state,cookies(start));
    // Discovery is cached after the JWKS redirect case.
    const warm = fault==='success' && calls.length===2;
    const expected = fault==='state'?[]:warm?[endpoints[0],endpoints[2]]:fault==='success'?endpoints:endpoints.slice(0,fault+1);
    assert.deepEqual(calls,expected);
    assert.deepEqual(modes,Array(expected.length).fill('manual'));
    assert.equal(bodyRead,false);
    assert.equal(result.status,303);
    if (fault!=='success') {
      assert.match(result.headers.get('location'),/login=failed/);
      assert.equal(db.prepare('SELECT * FROM sessions').get(),undefined);
      return;
    }
    assert.equal(createHash('sha256').update(exchange.get('code_verifier')).digest('base64url'),q.get('code_challenge'));
    assert.equal(result.headers.get('location'),'/pricing/');
    const jar = cookies(result);
    const me = async () => (await call('me',jar)).json();
    assert.equal((await me()).user.email,email);
    assert.equal((await call('logout',jar,'https://other.invalid')).status,403);
    assert.equal((await me()).user.email,email);
    assert.equal((await call('logout',jar,site)).status,200);
    assert.equal((await me()).signedIn,false);
  });
}
