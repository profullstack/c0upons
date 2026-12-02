/**
 * Sign in with CoinPay (OAuth 2.1 + OIDC), through
 * @profullstack/coinpay-onboard/oauth: PKCE S256, a `state` checked in constant
 * time before anything is sent to CoinPay, and a `nonce` the id_token must carry
 * (finishSignIn also checks its issuer, audience and expiry, and that userinfo
 * names the same `sub`).
 *
 * No `server-only` and no Next imports, so the tests drive it with a fake fetch.
 */
import { authorizeUrl, finishSignIn, pkce, randomToken, sameState } from '@profullstack/coinpay-onboard/oauth';
import { asDid } from './coinpay-identity';

export const COINPAY_BASE = 'https://coinpayportal.com';
/** What c0upons asks for: who you are, plus the DID bounty payouts are sent to. */
export const SIGN_IN_SCOPES = ['openid', 'did', 'profile'];
export const OAUTH_COOKIES = {
  verifier: 'cp_pkce',
  state: 'cp_state',
  nonce: 'cp_nonce',
  returnTo: 'cp_return',
} as const;

export class CoinpayOAuthConfigError extends Error {}

// Indexed with a variable so Next cannot inline the value at build time.
function env(name: string): string | null {
  const value = process.env[name];
  return value && value.trim() ? value.trim() : null;
}

/**
 * The registered OAuth client id. Never the merchant API key: that rotates, and
 * the client registered under an old key stopped matching (2026-11-30 outage).
 */
export function coinpayClientId(): string {
  const id = env('COINPAY_CLIENT_ID');
  if (!id) {
    throw new CoinpayOAuthConfigError(
      'COINPAY_CLIENT_ID is not set: Sign in with CoinPay needs the registered OAuth client id (the merchant API key is not one)',
    );
  }
  return id;
}

export function coinpayClientSecret(): string {
  const secret = env('COINPAY_CLIENT_SECRET');
  if (!secret) throw new CoinpayOAuthConfigError('COINPAY_CLIENT_SECRET is not set: Sign in with CoinPay cannot finish');
  return secret;
}

export function redirectUri(appUrl: string): string {
  return `${appUrl.replace(/\/+$/, '')}/api/auth/callback`;
}

/** Only relative paths, so the sign-in cannot be used as an open redirect. */
export function safeReturnTo(value: string | null | undefined): string {
  return value && value.startsWith('/') && !value.startsWith('//') && !value.startsWith('/\\') ? value : '/';
}

/** The first half: where to send the browser, and the values to keep in cookies until it returns. */
export function startSignIn(input: { appUrl: string; returnTo?: string | null }) {
  const clientId = coinpayClientId();
  const { verifier, challenge } = pkce();
  const state = randomToken();
  const nonce = randomToken();
  const url = authorizeUrl({
    clientId,
    redirectUri: redirectUri(input.appUrl),
    state,
    nonce,
    challenge,
    scopes: SIGN_IN_SCOPES,
    base: COINPAY_BASE,
  });
  return {
    url,
    cookies: {
      [OAUTH_COOKIES.verifier]: verifier,
      [OAUTH_COOKIES.state]: state,
      [OAUTH_COOKIES.nonce]: nonce,
      [OAUTH_COOKIES.returnTo]: safeReturnTo(input.returnTo),
    } as Record<string, string>,
  };
}

export type SignInResult =
  | { ok: false; error: string }
  | { ok: true; sub: string; did: string | null; name: string | null; email: string | null; returnTo: string };

/**
 * The second half, on the callback. Nothing reaches CoinPay unless the state
 * matches; no sub comes back unless the id_token checks out.
 */
export async function completeSignIn(input: {
  appUrl: string;
  query: { code?: string | null; state?: string | null; error?: string | null };
  cookies: { [name: string]: string | null | undefined };
  fetch?: typeof fetch;
  now?: number;
  userAgent?: string;
}): Promise<SignInResult> {
  const { query, cookies } = input;
  if (query.error) return { ok: false, error: query.error };
  if (!sameState(cookies[OAUTH_COOKIES.state], query.state)) return { ok: false, error: 'State mismatch' };
  if (!query.code) return { ok: false, error: 'No code returned' };
  const verifier = cookies[OAUTH_COOKIES.verifier];
  const nonce = cookies[OAUTH_COOKIES.nonce];
  if (!verifier) return { ok: false, error: 'Missing PKCE verifier' };
  if (!nonce) return { ok: false, error: 'Missing nonce' };

  let clientId: string;
  let clientSecret: string;
  try {
    clientId = coinpayClientId();
    clientSecret = coinpayClientSecret();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    return { ok: false, error: 'Sign in with CoinPay is not configured' };
  }

  const doFetch = input.fetch ?? fetch;
  let signedIn: Awaited<ReturnType<typeof finishSignIn>>;
  try {
    signedIn = await finishSignIn({
      code: query.code,
      verifier,
      nonce,
      clientId,
      clientSecret,
      redirectUri: redirectUri(input.appUrl),
      base: COINPAY_BASE,
      fetch: doFetch,
      now: input.now,
    });
  } catch (error) {
    console.error('CoinPay sign-in failed:', error instanceof Error ? error.message : error);
    return { ok: false, error: 'Sign-in failed' };
  }

  // The DID is not the identity (the sub is); it is kept for bounty payouts and
  // to find the data of a member from before the switch. Claim one when the
  // account has none yet, as before, without letting that block sign-in.
  let did = asDid(signedIn.userinfo.did);
  if (!did) {
    try {
      const res = await doFetch(`${COINPAY_BASE}/api/reputation/did/claim`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${signedIn.tokens.accessToken}`,
          'Content-Type': 'application/json',
          ...(input.userAgent ? { 'user-agent': input.userAgent } : {}),
        },
        body: JSON.stringify({ client_id: clientId }),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) did = asDid(((await res.json()) as { did?: unknown }).did);
    } catch (error) {
      console.error('CoinPay DID claim failed:', error instanceof Error ? error.message : error);
    }
  }

  return {
    ok: true,
    sub: signedIn.sub,
    did,
    name: signedIn.name,
    email: signedIn.email,
    returnTo: safeReturnTo(cookies[OAUTH_COOKIES.returnTo]),
  };
}
