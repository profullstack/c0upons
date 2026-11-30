import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { loadRootEnv } from '@/lib/root-env';
import { postCouponsToBbs } from '@/lib/bbs-post';
import { aiJson } from '@/lib/ai';
import {
  handleInboundEmail,
  recentInbound,
  safeEqual,
  verifySignature,
  type InboundMail,
  type JsonModel,
} from '@/lib/inbound-email';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * coupons@profullstack.com, delivered by Forward Email.
 *
 * The alias's recipient is this URL with `?key=<INBOUND_EMAIL_SECRET>`.
 * When FORWARDEMAIL_WEBHOOK_KEY (the account's "Webhook Signature Payload
 * Verification Key") is set, a valid `X-Webhook-Signature` is accepted too.
 * Anything else is a 401: the body decides what gets posted to the site.
 *
 * A handled message, posted or skipped, answers 200 so Forward Email stops
 * retrying; only a failure answers 500, and the retry is safe because a
 * message is processed once by its Message-ID.
 *
 * GET with `Authorization: Bearer <INBOUND_EMAIL_SECRET>` lists the log
 * (`?limit=`, newest first); `c0upons inbox` reads it.
 */

loadRootEnv();

function keyOk(req: NextRequest): boolean {
  const secret = process.env.INBOUND_EMAIL_SECRET;
  if (!secret) return false;
  const auth = req.headers.get('authorization') ?? '';
  const candidates = [
    new URL(req.url).searchParams.get('key') ?? '',
    auth.startsWith('Bearer ') ? auth.slice(7).trim() : '',
  ];
  return candidates.some((c) => c && safeEqual(c, secret));
}

/**
 * The offer extractor's model: c0mpute first, the vendors as fallback
 * (lib/ai.ts). A failure throws, and extractOffers falls back to the rules.
 * The router parks a provider that is out of credit or busy, so a dead vendor
 * key is not retried on every message.
 */
function jsonModel(): JsonModel {
  return async (prompt, schema) => {
    const { object, provider, model } = await aiJson({
      feature: 'c0upons.inbound-email',
      name: 'Offers',
      user: prompt,
      jsonSchema: schema as Record<string, unknown>,
      maxTokens: 2048,
    });
    console.log(`inbound email: model answered provider=${provider} model=${model}`);
    return object;
  };
}

/**
 * How long Forward Email is kept waiting. A peer node can take minutes; past
 * this the message is acknowledged and finishes in the background (this is a
 * long-lived server on dev2), and its outcome lands in the inbound log.
 */
const ANSWER_WITHIN_MS = 20_000;

export async function POST(req: NextRequest) {
  const raw = await req.text();
  const signed = verifySignature(raw, req.headers.get('x-webhook-signature'), process.env.FORWARDEMAIL_WEBHOOK_KEY);
  if (!signed && !keyOk(req)) {
    console.error('inbound email: unauthorized');
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  let mail: InboundMail;
  try {
    mail = JSON.parse(raw) as InboundMail;
  } catch {
    return NextResponse.json({ error: 'body is not JSON' }, { status: 400 });
  }

  const work = (async () => {
    const result = await handleInboundEmail(getDb(), mail, { model: jsonModel() });
    console.log(
      `inbound email: ${result.outcome} from=${mail.from?.value?.[0]?.address ?? '?'} posted=${result.posted.length}`,
    );
    // Each new coupon also gets a thread on c0upons.com/bbs. Not awaited: the
    // board's flood guard spaces posts 16 s apart, and Forward Email should not
    // wait on that. This server is long-lived (dev2), so the promise finishes.
    if (result.created.length) {
      void postCouponsToBbs(getDb(), result.created)
        .then((posts) => {
          for (const p of posts) console.log(`bbs post: coupon ${p.coupon_id} -> ${p.forum} ${p.status} ${p.url ?? p.error ?? ''}`);
        })
        .catch((err) => console.error('bbs post failed:', err));
    }
    return result;
  })();

  let timer: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<'slow'>((resolve) => {
    timer = setTimeout(() => resolve('slow'), ANSWER_WITHIN_MS);
  });
  try {
    const first = await Promise.race([work, slow]);
    if (first === 'slow') {
      // Still with the model: acknowledge now, finish in the background.
      work.catch((err) => console.error('inbound email failed (background):', err));
      return NextResponse.json({ accepted: true, processing: true }, { status: 202 });
    }
    return NextResponse.json(first);
  } catch (err) {
    console.error('inbound email failed:', err);
    return NextResponse.json({ error: 'failed to process message' }, { status: 500 });
  } finally {
    clearTimeout(timer);
  }
}

export async function GET(req: NextRequest) {
  if (!keyOk(req)) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const limit = Number(new URL(req.url).searchParams.get('limit') ?? 50);
  const rows = await recentInbound(getDb(), limit);
  return NextResponse.json(rows, { headers: { 'Cache-Control': 'no-store' } });
}
