/**
 * Who a c0upons member is: their CoinPay `sub`, and the key their data is
 * stored under.
 *
 * Sign in with CoinPay binds by `sub` only (STANDING rule: never by email, and
 * never by a claimed DID standing in for the account). Before this, the session
 * carried `userinfo.did ?? sub`, so a member's rows (members.did,
 * coupon_votes.voter_did, bounties.creator_did / claimer_did, and the `sub` the
 * /bbs forum bridge was handed) are keyed by a DID for members CoinPay gave one
 * and by the sub for everyone else.
 *
 * Nothing is rewritten in place. Each sub gets one row here, written on sign-in:
 * its `account_key` is the member's old DID when that DID already has c0upons
 * data (a member from before the switch, matched through the DID in the same
 * verified userinfo), and the sub itself otherwise. Every data lookup goes
 * through the account key, so an existing member keeps their votes, bounties and
 * forum account, and a new member is keyed by their sub from the start.
 *
 * This module takes the database as an argument (no `server-only`), so the tests
 * run it against a real SQLite file.
 */

export interface Db {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sql: (strings: TemplateStringsArray, ...values: unknown[]) => Promise<any[]>;
}

export interface Account {
  /** The session subject: a CoinPay sub, or a DID in a session minted before the switch. */
  subject: string;
  /** The key this member's rows are stored under (the *_did columns). */
  accountKey: string;
  /** The member's CoinPay DID when known (bounty payouts look the wallet up by it). */
  did: string | null;
}

const ready = new WeakMap<Db, Promise<void>>();

export function ensureIdentityTable(db: Db): Promise<void> {
  let p = ready.get(db);
  if (!p) {
    p = (async () => {
      await db.sql`
        CREATE TABLE IF NOT EXISTS coinpay_identities (
          sub         TEXT PRIMARY KEY,
          did         TEXT,
          account_key TEXT NOT NULL UNIQUE,
          created_at  TEXT NOT NULL,
          updated_at  TEXT NOT NULL
        )
      `;
    })().catch((error) => {
      ready.delete(db);
      throw error;
    });
    ready.set(db, p);
  }
  return p;
}

/** A DID as CoinPay reports it, or null for anything else. */
export function asDid(value: unknown): string | null {
  return typeof value === 'string' && /^did:[a-z0-9]+:\S+$/i.test(value.trim()) ? value.trim() : null;
}

async function tableHas(db: Db, run: () => Promise<unknown[]>): Promise<boolean> {
  try {
    return (await run()).length > 0;
  } catch {
    // A table that does not exist yet holds nothing for this member.
    return false;
  }
}

/** Whether c0upons already stores anything under this key (a member from before the switch). */
export async function hasLegacyData(db: Db, key: string): Promise<boolean> {
  return (
    (await tableHas(db, () => db.sql`SELECT 1 FROM members WHERE did = ${key} LIMIT 1`)) ||
    (await tableHas(db, () => db.sql`SELECT 1 FROM coupon_votes WHERE voter_did = ${key} LIMIT 1`)) ||
    (await tableHas(db, () => db.sql`SELECT 1 FROM bounties WHERE creator_did = ${key} OR claimer_did = ${key} LIMIT 1`))
  );
}

/**
 * Binds a verified CoinPay sign-in to a c0upons account and returns its key.
 * `sub` comes from finishSignIn (id_token and userinfo agree on it); `did` from
 * the same userinfo. The first binding of a sub decides its account key, and an
 * account key belongs to one sub only.
 */
export async function bindCoinpayIdentity(db: Db, input: { sub: string; did?: string | null }): Promise<Account> {
  const sub = input.sub;
  if (!sub) throw new Error('CoinPay sign-in returned no sub');
  const did = asDid(input.did);
  await ensureIdentityTable(db);
  const now = new Date().toISOString();

  const existing = await db.sql`SELECT account_key, did FROM coinpay_identities WHERE sub = ${sub}`;
  if (existing[0]) {
    if (did && did !== existing[0].did) {
      await db.sql`UPDATE coinpay_identities SET did = ${did}, updated_at = ${now} WHERE sub = ${sub}`;
    }
    return { subject: sub, accountKey: String(existing[0].account_key), did: did ?? (existing[0].did ?? null) };
  }

  let accountKey = sub;
  if (did && did !== sub && (await hasLegacyData(db, did))) {
    const taken = await db.sql`SELECT sub FROM coinpay_identities WHERE account_key = ${did}`;
    if (!taken[0]) accountKey = did;
  }

  try {
    await db.sql`
      INSERT INTO coinpay_identities (sub, did, account_key, created_at, updated_at)
      VALUES (${sub}, ${did}, ${accountKey}, ${now}, ${now})
    `;
  } catch (error) {
    // Two sign-ins of the same sub raced, or (never expected) another sub took
    // this DID's data first: whichever row is there now decides.
    const row = (await db.sql`SELECT account_key, did FROM coinpay_identities WHERE sub = ${sub}`)[0];
    if (row) return { subject: sub, accountKey: String(row.account_key), did: row.did ?? did };
    if (accountKey === sub) throw error;
    await db.sql`
      INSERT INTO coinpay_identities (sub, did, account_key, created_at, updated_at)
      VALUES (${sub}, ${did}, ${sub}, ${now}, ${now})
    `;
    accountKey = sub;
  }
  return { subject: sub, accountKey, did };
}

/**
 * The account behind a session subject. A sub resolves through its identity
 * row; a session minted before the switch carries its data key itself (a DID,
 * or a sub with no row yet), which stays valid until it expires.
 */
export async function accountForSubject(db: Db, subject: string): Promise<Account> {
  await ensureIdentityTable(db);
  const row = (await db.sql`SELECT account_key, did FROM coinpay_identities WHERE sub = ${subject}`)[0];
  if (row) return { subject, accountKey: String(row.account_key), did: row.did ?? null };
  return { subject, accountKey: subject, did: asDid(subject) };
}
