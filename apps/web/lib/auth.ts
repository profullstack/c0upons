import 'server-only';
import { cookies, headers } from 'next/headers';
import { getDb } from './db';
import { accountForSubject, type Account } from './coinpay-identity';

const COOKIE = 'cp_session';
const enc = new TextEncoder();

// Resolve the secret lazily (at request time) rather than at module import.
// Throwing at import breaks `next build` page-data collection, which imports
// route modules in an environment without runtime secrets. This still enforces
// #20's intent: no insecure fallback, and requests fail if the secret is unset.
function getSessionSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret) {
    throw new Error('SESSION_SECRET environment variable is required');
  }
  return secret;
}

async function hmac(data: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(getSessionSecret()),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(data));
  return Buffer.from(sig).toString('base64url');
}

// A session is `subject|issued-at|hmac`. The subject is the CoinPay sub;
// sessions minted before the switch carry the old account key (a DID or a sub)
// and stay valid until they expire.
export async function createSession(subject: string): Promise<string> {
  const payload = `${subject}|${Date.now()}`;
  const sig = await hmac(payload);
  return `${payload}|${sig}`;
}

export async function parseSession(value: string): Promise<string | null> {
  const parts = value.split('|');
  if (parts.length !== 3) return null;
  const [did, ts, sig] = parts;
  const payload = `${did}|${ts}`;
  const expected = await hmac(payload);
  if (expected !== sig) return null;
  // Expire after 30 days
  if (Date.now() - parseInt(ts) > 30 * 24 * 60 * 60 * 1000) return null;
  return did;
}

async function getSessionSubject(): Promise<string | null> {
  // CLI / API clients authenticate with the same signed session token sent as
  // `Authorization: Bearer <token>`. Browser requests use the httpOnly cookie.
  const hdrs = await headers();
  const auth = hdrs.get('authorization');
  if (auth?.startsWith('Bearer ')) {
    const subject = await parseSession(auth.slice(7).trim());
    if (subject) return subject;
  }
  const jar = await cookies();
  const val = jar.get(COOKIE)?.value;
  if (!val) return null;
  return parseSession(val);
}

/** The signed-in member, or null. Fails closed: any error reads as signed out. */
export async function getSessionAccount(): Promise<Account | null> {
  try {
    const subject = await getSessionSubject();
    return subject ? await accountForSubject(getDb(), subject) : null;
  } catch {
    return null;
  }
}

/** The account behind a raw session token (the forum bridge and /cli-auth read the cookie themselves). */
export async function accountForSession(token: string | null | undefined): Promise<Account | null> {
  try {
    const subject = token ? await parseSession(token) : null;
    return subject ? await accountForSubject(getDb(), subject) : null;
  } catch {
    return null;
  }
}

/**
 * The key the signed-in member's rows are stored under (the *_did columns,
 * members.did): their old DID for members from before the switch to the
 * CoinPay sub, the sub for everyone else.
 */
export async function getSessionAccountKey(): Promise<string | null> {
  return (await getSessionAccount())?.accountKey ?? null;
}

export { COOKIE };
