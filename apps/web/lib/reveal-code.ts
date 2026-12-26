// What counts as a code, and the lock on the one browser page. The reading
// itself is the scripted walk in reveal-heuristic.ts.

/**
 * What a code looks like once it is typed at a checkout: letters, digits and
 * the odd hyphen, three to twenty-five long, not a bare number, which is a
 * price or a year that got picked up. Case is normalised because sites shout.
 */
export function isPlausibleCode(s: unknown): s is string {
  if (typeof s !== 'string') return false;
  const code = s.trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9-]{2,24}$/.test(code)) return false;
  if (/^\d+$/.test(code)) return false;
  if (code.length < 4 && !/\d/.test(code)) return false;
  return true;
}

/*
 * The browser is one page. Two reveals at once would click on each other's
 * tabs, so they queue here. A Railway service is one process, which is what
 * makes a module-level chain enough.
 */
let chain: Promise<unknown> = Promise.resolve();

export function withBrowserLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}
