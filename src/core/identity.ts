/** Lowercase text without diacritics, for name matching and search. */
export const fold = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
/** Folded text reduced to its letters and digits, for names that differ in spacing or punctuation. */
export const normalized = (text: string) => fold(text).replace(/[^a-z0-9]/g, "");
/** Trimmed text with single spaces between words. */
export const tidy = (text: string) => text.trim().replace(/\s+/g, " ");
export function hash(text: string): string {
  // Deterministic FNV-1a fingerprint for IDs; documents are identified by their SHA-256.
  let h = 0xcbf29ce484222325n;
  for (const ch of text) h = BigInt.asUintN(64, (h ^ BigInt(ch.codePointAt(0)!)) * 0x100000001b3n);
  return h.toString(16);
}

/** A new ID from the name, or a random one when a renamed entry already holds that name's ID. */
export const newId = (prefix: string, key: string, taken: Record<string, unknown>) =>
  `${prefix}:${hash(Object.hasOwn(taken, `${prefix}:${hash(key)}`) ? crypto.randomUUID() : key)}`;
