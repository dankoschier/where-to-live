/** Small formatting helpers shared by the core and the city configs. */

export const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export const fmtInt = (v: number) => Math.round(v).toLocaleString("en-GB");

/** "3 cafés", "1 café" */
export const count = (v: unknown, one: string, many = `${one}s`) => {
  const n = num(v) ?? 0;
  return `${fmtInt(n)} ${n === 1 ? one : many}`;
};

/** "a, b and c" */
export function listJoin(items: string[]): string {
  return items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

export function ordinal(n: number): string {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th";
  return `${n}${suffix}`;
}

export const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
