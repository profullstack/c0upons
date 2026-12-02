import { NextResponse } from 'next/server';
import { getSessionAccount } from '@/lib/auth';
import { memberByDid } from '@/lib/members';

/**
 * Who is signed in. `account` is set whenever someone is (use it to tell signed
 * in from signed out); `did` is their CoinPay DID, or null when they have none,
 * never a sub standing in for one.
 */
export async function GET() {
  const account = await getSessionAccount();
  let email: string | null = null;
  if (account) {
    try {
      email = (await memberByDid(account.accountKey))?.email ?? null;
    } catch {
      email = null;
    }
  }
  return NextResponse.json({
    account: account?.accountKey ?? null,
    sub: account && !account.subject.startsWith('did:') ? account.subject : null,
    did: account?.did ?? null,
    email,
  });
}
