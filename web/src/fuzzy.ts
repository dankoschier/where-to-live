/**
 * Small fuzzy matcher for place, station, school and postcode names.
 * Ranks exact > prefix > word prefixes > substring > words with typos > letters in order.
 */

const SYNONYMS: Record<string, string> = { saint: "st", and: "&" };

/** Lowercase, strip accents and punctuation, unify "St"/"Saint" and "&"/"and". */
export function normalize(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/['’.]/g, "")
    .replace(/&/g, " & ")
    .replace(/[^a-z0-9&]+/g, " ")
    .trim()
    .split(/\s+/)
    .map((t) => SYNONYMS[t] ?? t)
    .join(" ");
}

export interface Prepared {
  norm: string;
  compact: string;
  tokens: string[];
}

export function prepare(s: string): Prepared {
  const norm = normalize(s);
  return { norm, compact: norm.replace(/ /g, ""), tokens: norm.split(" ").filter(Boolean) };
}

/** Optimal string alignment distance (Levenshtein plus adjacent swaps), giving up above `max`. */
function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let d = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, prev2[j - 2] + 1);
      cur.push(d);
      rowMin = Math.min(rowMin, d);
    }
    if (rowMin > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[b.length];
}

/** Typos allowed in a query word of this length. */
const allowed = (n: number) => (n <= 3 ? 0 : n <= 6 ? 1 : 2);

/** Edits needed for a query word to match the start of a target word (so half-typed words count). */
function wordEdits(q: string, t: string): number {
  const max = allowed(q.length);
  if (t.startsWith(q)) return 0;
  let best = max + 1;
  for (const len of [q.length - 1, q.length, q.length + 1]) {
    if (len < 1 || len > t.length) continue;
    best = Math.min(best, distance(q, t.slice(0, len), max));
  }
  return best;
}

/** 0 when there's no match; higher is better (up to 100). */
export function score(q: Prepared, t: Prepared): number {
  if (!q.compact) return 0;
  if (t.norm === q.norm || t.compact === q.compact) return 100;
  if (t.norm.startsWith(q.norm) || t.compact.startsWith(q.compact)) return 90 - Math.min(10, (t.compact.length - q.compact.length) / 3);
  if (q.tokens.every((qt) => t.tokens.some((tt) => tt.startsWith(qt)))) return 80 - Math.min(10, t.tokens.length - q.tokens.length);
  if (t.norm.includes(q.norm)) return 70;

  let edits = 0;
  for (const qt of q.tokens) {
    let best = Infinity;
    for (const tt of t.tokens) best = Math.min(best, wordEdits(qt, tt));
    if (best > allowed(qt.length)) {
      edits = -1;
      break;
    }
    edits += best;
  }
  if (edits >= 0) return 60 - 6 * edits;

  // letters in order, e.g. "hghms prk": reward tight matches, reject scattered ones
  if (q.compact.length >= 3) {
    let i = 0;
    let start = -1;
    for (let j = 0; j < t.compact.length && i < q.compact.length; j++) {
      if (t.compact[j] === q.compact[i]) {
        if (start < 0) start = j;
        i++;
        if (i === q.compact.length) {
          const tightness = q.compact.length / (j - start + 1);
          return tightness >= 0.6 ? 25 + 20 * tightness : 0;
        }
      }
    }
  }
  return 0;
}
