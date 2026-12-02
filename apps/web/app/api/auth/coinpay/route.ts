import { NextRequest, NextResponse } from 'next/server';
import { CoinpayOAuthConfigError, startSignIn } from '@/lib/coinpay-oauth';

export async function GET(req: NextRequest) {
  let started: ReturnType<typeof startSignIn>;
  try {
    started = startSignIn({
      appUrl: process.env.NEXT_PUBLIC_BASE_URL!,
      returnTo: req.nextUrl.searchParams.get('returnTo'),
    });
  } catch (error) {
    // Fail closed: no client id means no sign-in, never a fallback credential.
    if (error instanceof CoinpayOAuthConfigError) {
      console.error(error.message);
      return NextResponse.json({ error: 'Sign in with CoinPay is not configured on this server' }, { status: 503 });
    }
    throw error;
  }

  const res = NextResponse.redirect(started.url);
  const cookieOpts = { httpOnly: true, secure: true, sameSite: 'lax' as const, maxAge: 600, path: '/' };
  for (const [name, value] of Object.entries(started.cookies)) res.cookies.set(name, value, cookieOpts);
  return res;
}
