// Sign in with CoinPay: what has to hold is that a forged or replayed callback
// never gets a session (state is checked before CoinPay is called; the id_token's
// nonce, issuer, audience, expiry and sub must all check out), that a missing
// OAuth client id fails closed instead of falling back to the merchant API key,
// and that binding by the CoinPay sub keeps the data of members whose rows were
// keyed by their DID before the switch.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../apps/web/package.json', import.meta.url));
const { createClient } = await import(require.resolve('@libsql/client'));
const { startSignIn, completeSignIn, OAUTH_COOKIES } = await import('../apps/web/lib/coinpay-oauth.ts');
const { bindCoinpayIdentity, accountForSubject } = await import('../apps/web/lib/coinpay-identity.ts');

const APP = 'https://c0upons.pwa.pit.world';
const CLIENT_ID = 'cp_test_client';
const ISS = 'https://coinpayportal.com';
const SUB = '5d79f032-0000-4000-8000-000000000001';
const DID = 'did:key:z6MkTestLegacyMember000000000000000000000000';

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const idToken = (claims) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(claims)}.sig`;

function fakeCoinpay({ claims = {}, userinfo = {}, claimDid = null } = {}) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith('/api/oauth/token')) {
      const body = new URLSearchParams(String(init.body));
      return Response.json({
        access_token: 'at',
        token_type: 'Bearer',
        expires_in: 3600,
        id_token: idToken({
          iss: ISS,
          aud: body.get('client_id'),
          sub: SUB,
          exp: Math.floor(Date.now() / 1000) + 600,
          nonce: 'the-nonce',
          ...claims,
        }),
      });
    }
    if (url.endsWith('/api/oauth/userinfo')) return Response.json({ sub: SUB, name: 'Anthony', ...userinfo });
    if (url.endsWith('/api/reputation/did/claim')) {
      return claimDid ? Response.json({ did: claimDid }) : new Response('no', { status: 400 });
    }
    return new Response('unexpected', { status: 500 });
  };
  return { fetchImpl, calls };
}

const goodCookies = {
  [OAUTH_COOKIES.state]: 'the-state',
  [OAUTH_COOKIES.verifier]: 'the-verifier',
  [OAUTH_COOKIES.nonce]: 'the-nonce',
  [OAUTH_COOKIES.returnTo]: '/bounties',
};

function callback(fake, { query = {}, cookies = {} } = {}) {
  return completeSignIn({
    appUrl: APP,
    query: { code: 'the-code', state: 'the-state', ...query },
    cookies: { ...goodCookies, ...cookies },
    fetch: fake.fetchImpl,
  });
}

const dir = mkdtempSync(join(tmpdir(), 'c0upons-identity-'));
const url = `file:${join(dir, 'local.db')}`;
let client;
const db = {
  sql: async (strings, ...values) => {
    const rs = await client.execute({ sql: strings.join('?'), args: values.map((v) => (v === undefined ? null : v)) });
    return rs.rows;
  },
};

// Set up before any test is registered (bun runs node:test hooks in order).
{
  execFileSync('node', ['apps/web/scripts/migrate.mjs'], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, TURSO_DATABASE_URL: url, TURSO_AUTH_TOKEN: '' },
    stdio: 'pipe',
  });
  client = createClient({ url });
  await db.sql`CREATE TABLE IF NOT EXISTS members (did TEXT PRIMARY KEY, name TEXT, email TEXT, updated_at TEXT NOT NULL)`;
}
after(() => rmSync(dir, { recursive: true, force: true }));

const savedEnv = { ...process.env };
beforeEach(() => {
  process.env.COINPAY_CLIENT_ID = CLIENT_ID;
  process.env.COINPAY_CLIENT_SECRET = 'secret';
  process.env.COINPAY_API_KEY = 'cp_live_merchant_key';
});
after(() => {
  process.env = savedEnv;
});

test('start sends PKCE S256, state and nonce, with the registered client id and redirect', () => {
  const { url, cookies } = startSignIn({ appUrl: APP, returnTo: '//evil.example' });
  const u = new URL(url);
  assert.equal(u.origin + u.pathname, 'https://coinpayportal.com/api/oauth/authorize');
  assert.equal(u.searchParams.get('client_id'), CLIENT_ID);
  assert.equal(u.searchParams.get('redirect_uri'), `${APP}/api/auth/callback`);
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(u.searchParams.get('scope'), 'openid did profile');
  assert.equal(u.searchParams.get('nonce'), cookies[OAUTH_COOKIES.nonce]);
  assert.equal(u.searchParams.get('state'), cookies[OAUTH_COOKIES.state]);
  assert.ok(cookies[OAUTH_COOKIES.verifier]);
  assert.equal(cookies[OAUTH_COOKIES.returnTo], '/', 'open redirect is refused');
});

test('a missing OAuth client id fails closed, never falling back to the API key', async () => {
  delete process.env.COINPAY_CLIENT_ID;
  assert.throws(() => startSignIn({ appUrl: APP }), /COINPAY_CLIENT_ID is not set/);
  const fake = fakeCoinpay();
  const r = await callback(fake);
  assert.equal(r.ok, false);
  assert.equal(fake.calls.length, 0, 'nothing is sent to CoinPay');
  for (const route of ['coinpay', 'callback']) {
    const src = readFileSync(new URL(`../apps/web/app/api/auth/${route}/route.ts`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /COINPAY_API_KEY/);
  }
  assert.doesNotMatch(
    readFileSync(new URL('../apps/web/lib/coinpay-oauth.ts', import.meta.url), 'utf8'),
    /env\('COINPAY_API_KEY'\)|process\.env\.COINPAY_API_KEY/,
  );
});

test('a state mismatch never reaches the token endpoint', async () => {
  for (const cookies of [{ [OAUTH_COOKIES.state]: 'other' }, { [OAUTH_COOKIES.state]: undefined }]) {
    const fake = fakeCoinpay();
    const r = await callback(fake, { cookies });
    assert.deepEqual(r, { ok: false, error: 'State mismatch' });
    assert.equal(fake.calls.length, 0);
  }
  const fake = fakeCoinpay();
  assert.equal((await callback(fake, { query: { state: null } })).ok, false);
  assert.equal(fake.calls.length, 0);
});

test('a good callback signs in by the CoinPay sub', async () => {
  const fake = fakeCoinpay({ userinfo: { did: DID } });
  const r = await callback(fake);
  assert.equal(r.ok, true);
  assert.equal(r.sub, SUB);
  assert.equal(r.did, DID);
  assert.equal(r.returnTo, '/bounties');
});

test('no DID is invented from the sub', async () => {
  const r = await callback(fakeCoinpay());
  assert.equal(r.ok, true);
  assert.equal(r.did, null);
});

for (const [name, opts] of [
  ['wrong nonce', { claims: { nonce: 'replayed' } }],
  ['no nonce', { claims: { nonce: undefined } }],
  ['wrong issuer', { claims: { iss: 'https://evil.example' } }],
  ['wrong audience', { claims: { aud: 'someone-else' } }],
  ['expired', { claims: { exp: Math.floor(Date.now() / 1000) - 3600 } }],
  ['userinfo sub differs from the id_token', { userinfo: { sub: 'another-account' } }],
  ['no id_token sub', { claims: { sub: '' } }],
]) {
  test(`${name}: no session`, async () => {
    const r = await callback(fakeCoinpay(opts));
    assert.equal(r.ok, false);
    assert.equal(r.sub, undefined);
  });
}

test('a missing nonce cookie is refused before CoinPay is called', async () => {
  const fake = fakeCoinpay();
  const r = await callback(fake, { cookies: { [OAUTH_COOKIES.nonce]: undefined } });
  assert.equal(r.ok, false);
  assert.equal(fake.calls.length, 0);
});

// --- identity: bind by sub, keep pre-switch data -------------------------------



test('an existing DID-keyed member maps to their sub and keeps their data', async () => {
  await db.sql`INSERT INTO members (did, name, updated_at) VALUES (${DID}, 'Anthony', '2026-11-30')`;
  const store = await db.sql`INSERT INTO stores (name, slug) VALUES ('Shop', 'shop') RETURNING id`;
  const coupon = await db.sql`INSERT INTO coupons (store_id, title) VALUES (${store[0].id}, 'Deal') RETURNING id`;
  await db.sql`INSERT INTO coupon_votes (coupon_id, voter_did) VALUES (${coupon[0].id}, ${DID})`;

  const bound = await bindCoinpayIdentity(db, { sub: SUB, did: DID });
  assert.deepEqual(bound, { subject: SUB, accountKey: DID, did: DID });

  // A new session carries the sub and resolves to the old key, so the vote is theirs.
  const viaSub = await accountForSubject(db, SUB);
  assert.equal(viaSub.accountKey, DID);
  const votes = await db.sql`SELECT 1 FROM coupon_votes WHERE voter_did = ${viaSub.accountKey}`;
  assert.equal(votes.length, 1);

  // A session minted before the switch (subject = DID) still reaches the same data.
  assert.equal((await accountForSubject(db, DID)).accountKey, DID);

  // Signing in again keeps the mapping, even if CoinPay stops reporting the DID.
  assert.equal((await bindCoinpayIdentity(db, { sub: SUB, did: null })).accountKey, DID);
});

test('another sub reporting the same DID cannot take that member\'s data', async () => {
  const bound = await bindCoinpayIdentity(db, { sub: 'intruder-sub', did: DID });
  assert.equal(bound.accountKey, 'intruder-sub');
});

test('a member keyed by their sub before the switch stays on it', async () => {
  const legacySub = '7ae23667-0000-4000-8000-000000000002';
  await db.sql`INSERT INTO members (did, updated_at) VALUES (${legacySub}, '2026-10-21')`;
  const bound = await bindCoinpayIdentity(db, { sub: legacySub, did: null });
  assert.equal(bound.accountKey, legacySub);
  assert.equal((await accountForSubject(db, legacySub)).accountKey, legacySub);
});

test('a new member with a DID but no prior data is keyed by their sub', async () => {
  const bound = await bindCoinpayIdentity(db, { sub: 'new-sub', did: 'did:key:z6MkBrandNew' });
  assert.equal(bound.accountKey, 'new-sub');
  assert.equal(bound.did, 'did:key:z6MkBrandNew');
});

test('no route keys data on the CoinPay email', () => {
  const src = readFileSync(new URL('../apps/web/app/api/auth/callback/route.ts', import.meta.url), 'utf8');
  assert.match(src, /bindCoinpayIdentity\(getDb\(\), \{ sub: result\.sub, did: result\.did \}\)/);
  assert.match(src, /createSession\(result\.sub\)/);
  assert.doesNotMatch(src, /WHERE[^`]*email/i);
});
