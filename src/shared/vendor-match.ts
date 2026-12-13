/**
 * Vendor names get typed many ways: "Microsoft", "Microsoft Corporation",
 * "microsoft, inc." and the occasional "Microsft". These helpers treat the
 * first three as the same vendor and flag the last as a likely typo.
 */

const LEGAL_SUFFIXES = new Set(["inc", "incorporated", "llc", "ltd", "limited", "corp", "corporation", "co", "company", "plc", "gmbh", "ag", "sa", "bv", "pty", "lp", "llp"]);

/** A key that's equal for names that mean the same vendor. */
export function vendorKey(name: string) {
  const words = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  while (words.length > 1 && LEGAL_SUFFIXES.has(words[words.length - 1]!)) words.pop();
  return words.join(" ");
}

function distance(a: string, b: string) {
  if (a === b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length]!;
}

/**
 * The known vendor a name is the same as (`exact`), or the ones it's close
 * enough to be a typo of (`similar`, closest first, at most 3).
 */
export function matchVendor<T extends { name: string }>(input: string, known: T[]): { exact?: T; similar: T[] } {
  const key = vendorKey(input);
  if (!key) return { similar: [] };
  const exact = known.find((k) => vendorKey(k.name) === key);
  if (exact) return { exact, similar: [] };
  // One slip per five letters, at least one: "Microsft", "Salesfroce", "Atlasian".
  const allowed = Math.max(1, Math.floor(key.length / 5));
  const similar = known
    .map((k) => ({ k, d: distance(key, vendorKey(k.name)) }))
    .filter(({ d }) => d <= allowed)
    .sort((a, b) => a.d - b.d)
    .slice(0, 3)
    .map(({ k }) => k);
  return { similar };
}
