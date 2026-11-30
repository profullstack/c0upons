import { NextRequest, NextResponse } from 'next/server';
import { scrapeListing } from '@/lib/scrape';

// Scraping fetches an external page and asks a model (c0mpute first, which
// can take minutes) for the listing. dev2 runs a long-lived server behind
// Caddy, which sets no response timeout.
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  let url: string;
  try {
    ({ url } = await req.json());
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  }

  if (!url || typeof url !== 'string') {
    return NextResponse.json({ error: 'url is required' }, { status: 400 });
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return NextResponse.json({ error: 'url is not a valid URL' }, { status: 400 });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return NextResponse.json({ error: 'url must be http or https' }, { status: 400 });
  }

  try {
    const listing = await scrapeListing(parsed.toString());
    return NextResponse.json(listing);
  } catch (err) {
    console.error('scrape failed:', err);
    // Provider errors are for the log, not the page: they name vendors and keys.
    const message =
      err instanceof Error && /^Failed to fetch URL/.test(err.message)
        ? err.message
        : 'Could not read that page right now. You can fill the details in manually.';
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
