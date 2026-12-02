import { NextRequest, NextResponse } from 'next/server';
import { createSession, COOKIE } from '@/lib/auth';
import { rememberMember } from '@/lib/members';
import { COINPAY_UA } from '@/lib/coinpay-ua';
import { getDb } from '@/lib/db';
import { bindCoinpayIdentity } from '@/lib/coinpay-identity';
import { completeSignIn, OAUTH_COOKIES } from '@/lib/coinpay-oauth';

const APP_URL = process.env.NEXT_PUBLIC_BASE_URL!;

function clearOAuthCookies(res: NextResponse): NextResponse {
  for (const name of Object.values(OAUTH_COOKIES)) res.cookies.delete(name);
  return res;
}

export async function GET(req: NextRequest) {
  const fail = (msg: string) =>
    clearOAuthCookies(NextResponse.redirect(new URL(`/?auth_error=${encodeURIComponent(msg)}`, APP_URL)));

  const cookies: Record<string, string | undefined> = {};
  for (const name of Object.values(OAUTH_COOKIES)) cookies[name] = req.cookies.get(name)?.value;

  const result = await completeSignIn({
    appUrl: APP_URL,
    query: {
      code: req.nextUrl.searchParams.get('code'),
      state: req.nextUrl.searchParams.get('state'),
      error: req.nextUrl.searchParams.get('error'),
    },
    cookies,
    userAgent: COINPAY_UA,
  });
  if (!result.ok) return fail(result.error);

  // Bind by the CoinPay sub only. The account key is the member's old DID when
  // their data predates the switch (lib/coinpay-identity.ts), else the sub.
  let accountKey: string;
  try {
    accountKey = (await bindCoinpayIdentity(getDb(), { sub: result.sub, did: result.did })).accountKey;
  } catch (error) {
    console.error('CoinPay identity bind failed:', error);
    return fail('Sign-in failed');
  }

  // Remember the CoinPay name for the forum bridge. Never let it block sign-in.
  await rememberMember(accountKey, { name: result.name, email: result.email }).catch((error) =>
    console.error('rememberMember failed:', error),
  );

  const session = await createSession(result.sub);
  const res = clearOAuthCookies(NextResponse.redirect(new URL(result.returnTo, APP_URL)));
  res.cookies.set(COOKIE, session, {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    maxAge: 30 * 24 * 60 * 60,
    path: '/',
  });
  return res;
}
