import 'server-only';
import { loadRootEnv } from './root-env';
import { aiJson } from './ai';

export interface ScrapedListing {
  title: string | null;
  description: string | null;
  store_name: string | null;
  store_website: string | null;
  image_url: string | null;
  category: string | null;
}

// JSON Schema shown to the model. Every field is nullable so the model
// can leave anything it can't determine as null instead of hallucinating.
const SCHEMA = {
  type: 'object',
  properties: {
    title: {
      type: ['string', 'null'],
      description: 'Short product/deal title, e.g. "Sony WH-1000XM5 Headphones".',
    },
    description: {
      type: ['string', 'null'],
      description: 'One or two sentence description of the product or deal.',
    },
    store_name: {
      type: ['string', 'null'],
      description: 'The retailer/brand name, e.g. "Amazon" or "Nike".',
    },
    store_website: {
      type: ['string', 'null'],
      description: 'The store homepage URL (scheme + host only), e.g. "https://www.nike.com".',
    },
    image_url: {
      type: ['string', 'null'],
      description: 'Absolute URL of the primary product image.',
    },
    category: {
      type: ['string', 'null'],
      description: 'A single broad category, e.g. "Electronics", "Apparel", "Home".',
    },
  },
  required: ['title', 'description', 'store_name', 'store_website', 'image_url', 'category'],
  additionalProperties: false,
} as const;

/** Characters of page text the model sees. */
const PAGE_CHARS = 6000;

/** Fetch a page and reduce it to a compact, model-friendly text blob. */
async function fetchPageText(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: {
      // A real UA — many sites block the default fetch agent.
      'user-agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
      accept: 'text/html,application/xhtml+xml',
    },
    redirect: 'follow',
  });
  if (!res.ok) throw new Error(`Failed to fetch URL (HTTP ${res.status})`);

  const html = await res.text();
  // Only the <title> and <meta> tags from <head> (og:*, description): the
  // stylesheet and script links there are noise. Then a stripped body.
  const head = html.match(/<head[\s\S]*?<\/head>/i)?.[0] ?? '';
  const metas = (head.match(/<title[^>]*>[^<]*<\/title>|<meta[^>]*>/gi) ?? []).join('\n');
  const cleaned = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Kept short: the peer network's small models have a small context, and a
  // long page truncates their answer mid-JSON. Meta tags carry the signal.
  return `${metas}\n\n${cleaned}`.slice(0, PAGE_CHARS);
}

/**
 * Scrape product/deal metadata from a listing URL: c0mpute first, the
 * vendors as fallback (lib/ai.ts). Throws on fetch or model failure so
 * callers can surface a useful error.
 */
export async function scrapeListing(url: string): Promise<ScrapedListing> {
  loadRootEnv();
  const pageText = await fetchPageText(url);

  const { object } = await aiJson<Partial<ScrapedListing>>({
    feature: 'c0upons.scrape',
    name: 'ScrapedListing',
    jsonSchema: SCHEMA as unknown as Record<string, unknown>,
    maxTokens: 1500,
    user:
      `Extract structured coupon-listing metadata from this web page. ` +
      `The page is at the URL: ${url}\n\n` +
      `Use Open Graph / meta tags and the page title when available. ` +
      `For store_website, return only the scheme and host of the page URL. ` +
      `Make image_url an absolute URL. Leave any field null if you cannot determine it.\n\n` +
      `PAGE CONTENT:\n${pageText}`,
  });

  const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
  return {
    title: str(object?.title),
    description: str(object?.description),
    store_name: str(object?.store_name),
    store_website: str(object?.store_website),
    image_url: str(object?.image_url),
    category: str(object?.category),
  };
}
