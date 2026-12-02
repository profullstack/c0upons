/**
 * Database migration — creates tables and optionally seeds sample data.
 * Run with: pnpm db:migrate  (from apps/web)
 *
 * Requires DATABASE_URL (postgres://... for the production database; a `file:`
 * URL runs it against a local SQLite file, which is how the schema is exercised
 * in tests; TURSO_DATABASE_URL is still accepted as the name). On Postgres the
 * statements go through @profullstack/libsql-pg, whose schema converter turns
 * the SQLite DDL below into Postgres DDL (identity keys, timestamptz, bigint).
 */
import { createRequire } from 'node:module';
import { createClient as createPostgresClient } from '@profullstack/libsql-pg';
import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { randomBytes } from 'node:crypto';

// Mirror of apps/web/lib/id.ts — short, URL-safe, non-sequential public ids.
const ID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
function generatePublicId(length = 12) {
  const bytes = randomBytes(length);
  let id = '';
  for (let i = 0; i < length; i++) id += ID_ALPHABET[bytes[i] % ID_ALPHABET.length];
  return id;
}

const __dirname = dirname(fileURLToPath(import.meta.url));

// Load the repo root .env manually (no dotenv dep in web).
try {
  const envPath = resolve(__dirname, '../../..', '.env');
  const lines = readFileSync(envPath, 'utf-8').split('\n');
  for (const line of lines) {
    const [k, ...rest] = line.split('=');
    if (k && rest.length) process.env[k.trim()] ??= rest.join('=').trim();
  }
} catch { /* no root .env — fall through to existing env */ }

const url = process.env.DATABASE_URL || process.env.TURSO_DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL not set');
  process.exit(1);
}

// Mirrors lib/db.ts: Postgres through @profullstack/libsql-pg, a file: URL
// through @libsql/client (a devDependency); expose `db.sql` as a tagged
// template so the migration statements below read the same as the app's queries.
const client = /^postgres(ql)?:\/\//i.test(url)
  ? createPostgresClient({ url })
  : createRequire(import.meta.url)('@libsql/client').createClient({ url });
const db = {
  sql: async (strings, ...values) => {
    const rs = await client.execute({
      sql: strings.join('?'),
      args: values.map((v) => (v === undefined ? null : v)),
    });
    return rs.rows;
  },
};

console.log('Running migrations...');

await db.sql`
  CREATE TABLE IF NOT EXISTS categories (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL,
    slug       TEXT NOT NULL UNIQUE,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`;
console.log('  categories');

await db.sql`
  CREATE TABLE IF NOT EXISTS stores (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    slug        TEXT NOT NULL UNIQUE,
    logo_url    TEXT,
    website     TEXT,
    category_id INTEGER REFERENCES categories(id),
    created_at  DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`;
console.log('  stores');

await db.sql`
  CREATE TABLE IF NOT EXISTS coupons (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id    INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    code        TEXT,
    title       TEXT NOT NULL,
    description TEXT,
    discount    TEXT,
    discount_type  TEXT,
    discount_value REAL,
    expiry_date TEXT,
    url         TEXT,
    image_url   TEXT,
    votes       INTEGER NOT NULL DEFAULT 0,
    verified    INTEGER NOT NULL DEFAULT 0,
    created_at  DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`;
await addColumn(() => db.sql`ALTER TABLE coupons ADD COLUMN discount_type TEXT`);
await addColumn(() => db.sql`ALTER TABLE coupons ADD COLUMN discount_value REAL`);
await addColumn(() => db.sql`ALTER TABLE coupons ADD COLUMN image_url TEXT`);
await addColumn(() => db.sql`ALTER TABLE coupons ADD COLUMN url TEXT`);
// Where a row came from when it was not submitted here. The nichedb sync
// (lib/nichedb-sync.ts) writes source = 'nichedb' and source_id = the upstream
// source slug plus its external id, and upserts on the pair; a submitted coupon
// leaves both NULL, and NULLs never collide in a unique index.
await addColumn(() => db.sql`ALTER TABLE coupons ADD COLUMN source TEXT`);
await addColumn(() => db.sql`ALTER TABLE coupons ADD COLUMN source_id TEXT`);
await db.sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_coupons_source_id ON coupons(source, source_id)`;
// When a browser last read the deal page looking for a hidden code, and where
// the code came from when one was found that way ('obscura'). See
// app/api/coupons/[id]/reveal/route.ts.
await addColumn(() => db.sql`ALTER TABLE coupons ADD COLUMN code_checked_at DATETIME`);
await addColumn(() => db.sql`ALTER TABLE coupons ADD COLUMN code_source TEXT`);
// These three indexes were declared in lib/schema.sql but never created here,
// so every database built by this script — production included — has been
// running without them. Every listing page joins coupons to stores and looks
// stores up by slug, so they are worth having.
await db.sql`CREATE INDEX IF NOT EXISTS idx_coupons_store ON coupons(store_id)`;
await db.sql`CREATE INDEX IF NOT EXISTS idx_stores_slug ON stores(slug)`;
await db.sql`CREATE INDEX IF NOT EXISTS idx_categories_slug ON categories(slug)`;
console.log('  coupons');

await db.sql`
  CREATE TABLE IF NOT EXISTS coupon_votes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    coupon_id  INTEGER NOT NULL REFERENCES coupons(id) ON DELETE CASCADE,
    voter_did  TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(coupon_id, voter_did)
  )
`;
console.log('  coupon_votes');

await db.sql`
  CREATE TABLE IF NOT EXISTS blog_posts (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    slug         TEXT NOT NULL UNIQUE,
    title        TEXT NOT NULL,
    excerpt      TEXT,
    content      TEXT NOT NULL DEFAULT '',
    cover_image  TEXT,
    thumbnail_image TEXT,
    banner_image TEXT,
    author       TEXT,
    status       TEXT NOT NULL DEFAULT 'published',
    source       TEXT,
    source_id    TEXT,
    published_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at   DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`;
await addColumn(() => db.sql`ALTER TABLE blog_posts ADD COLUMN thumbnail_image TEXT`);
await addColumn(() => db.sql`ALTER TABLE blog_posts ADD COLUMN banner_image TEXT`);
await addColumn(() => db.sql`ALTER TABLE blog_posts ADD COLUMN source TEXT`);
await addColumn(() => db.sql`ALTER TABLE blog_posts ADD COLUMN source_id TEXT`);
await db.sql`CREATE INDEX IF NOT EXISTS idx_blog_posts_status_published ON blog_posts(status, published_at)`;
await db.sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_blog_posts_source_id ON blog_posts(source, source_id)`;
console.log('  blog_posts');

await db.sql`
  CREATE TABLE IF NOT EXISTS bounties (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    public_id     TEXT,
    creator_did   TEXT NOT NULL,
    store_id      INTEGER REFERENCES stores(id),
    store_name    TEXT,
    title         TEXT NOT NULL,
    description   TEXT,
    url           TEXT,
    reward_usd    REAL NOT NULL,
    status        TEXT NOT NULL DEFAULT 'open',
    payment_id    TEXT,
    coupon_id     INTEGER REFERENCES coupons(id),
    claimer_did   TEXT,
    created_at    DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at    DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`;
// public_id: non-sequential URL identifier (added after initial release).
await addColumn(() => db.sql`ALTER TABLE bounties ADD COLUMN public_id TEXT`);
// url: optional reference link for the bounty (added after initial release).
await addColumn(() => db.sql`ALTER TABLE bounties ADD COLUMN url TEXT`);
// Backfill any rows missing a public_id (existing bounties created pre-migration).
const needIds = await db.sql`SELECT id FROM bounties WHERE public_id IS NULL OR public_id = ''`;
for (const row of needIds) {
  await db.sql`UPDATE bounties SET public_id = ${generatePublicId()} WHERE id = ${row.id}`;
}
if (needIds.length) console.log(`  bounties: backfilled ${needIds.length} public_id(s)`);
await db.sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_bounties_public_id ON bounties(public_id)`;
console.log('  bounties');

// Sign in with CoinPay binds by sub: one row per sub, with the key its data is
// stored under (lib/coinpay-identity.ts creates it too, since deploys do not
// run this script).
await db.sql`
  CREATE TABLE IF NOT EXISTS coinpay_identities (
    sub         TEXT PRIMARY KEY,
    did         TEXT,
    account_key TEXT NOT NULL UNIQUE,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
  )
`;
console.log('  coinpay_identities');

// Where runs remember where they got to: the nichedb sync keeps its cursor and
// its last run time here, keyed 'nichedb:deals:*'.
await db.sql`
  CREATE TABLE IF NOT EXISTS sync_state (
    key        TEXT PRIMARY KEY,
    value      TEXT,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`;
console.log('  sync_state');

// Every message delivered to coupons@profullstack.com and what became of it
// (lib/inbound-email.ts creates it too, for a database this has not run on).
await db.sql`
  CREATE TABLE IF NOT EXISTS inbound_emails (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    message_key TEXT NOT NULL UNIQUE,
    message_id  TEXT,
    from_addr   TEXT,
    subject     TEXT,
    received_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    outcome     TEXT NOT NULL,
    engine      TEXT,
    detail      TEXT
  )
`;
console.log('  inbound_emails');

// An empty database used to be seeded with four made-up codes here. Real rows
// now arrive from nichedb.dev's deals collection through /api/sync/nichedb,
// which the keep-alive schedule calls, so a fresh database fills itself.
const [{ n }] = await db.sql`SELECT COUNT(*) AS n FROM stores`;
if (n === 0) console.log('  No stores yet; POST /api/sync/nichedb fills them from nichedb.dev');

console.log('\nDone.');
process.exit(0);

async function addColumn(run) {
  try {
    await run();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/duplicate column|already exists/i.test(message)) throw error;
  }
}
