import type { Status } from "./types";

export function titleCase(s: string): string {
  return s.replace(/(^|[_\s])(\w)/g, (_, sep, c) => (sep ? " " : "") + c.toUpperCase()).trim();
}

export function humanGoal(slug: string): string {
  return titleCase(slug.replace(/_/g, " "));
}

export const COLORS = {
  ink: "#0b0b0d",
  ink2: "#101013",
  surface: "#151519",
  surface2: "#1c1c22",
  line: "#2a2a31",
  lineBright: "#3a3a44",
  text: "#f3f1ec",
  muted: "#9b9aa3",
  faint: "#6a6a73",
  ember: "#ff5c38",
  go: "#36d399",
  amber: "#fbbf24",
  rose: "#fb5c74",
  sky: "#5cc7ff",
} as const;

export const STATUS_COLOR: Record<Status, string> = {
  completed: COLORS.go,
  partial: COLORS.amber,
  missed: COLORS.rose,
  swapped: COLORS.sky,
};

/** Hex color at `alpha` (0..1) — RN has no color-mix(). */
export function alpha(hex: string, a: number): string {
  const n = Math.round(Math.max(0, Math.min(1, a)) * 255);
  return `${hex}${n.toString(16).padStart(2, "0")}`;
}

export function isoOf(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Local midnight for a YYYY-MM-DD string. */
export function localDate(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function todayISO(): string {
  return isoOf(new Date());
}

export function shortDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function weekdayLong(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: "long" });
}

export function isoAddDays(iso: string, n: number): string {
  const d = localDate(iso);
  d.setDate(d.getDate() + n);
  return isoOf(d);
}

export function dayDiffFromToday(iso: string): number {
  const a = localDate(iso).getTime();
  const b = localDate(todayISO()).getTime();
  return Math.round((a - b) / (24 * 60 * 60 * 1000));
}

/** "Today" / "Tomorrow" / "Yesterday", else the weekday name. */
export function relativeDayWord(iso: string): string {
  const diff = dayDiffFromToday(iso);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  if (diff === -1) return "Yesterday";
  return weekdayLong(iso);
}
