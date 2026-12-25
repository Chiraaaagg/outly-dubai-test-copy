import { SALES_MAX_DAYS } from "@/server/staffdesk/after-sale-contracts";
import { addDays } from "../format";

/** The address of "Sales to review": what it asks for, and the links that change it. Pure: the page and the screen share it. */

export type SalesTab = "open" | "reviewed" | "agents";
export interface SalesQuery {
  tab: SalesTab;
  /** Dubai days, both set or both empty. */
  from: string;
  to: string;
  /** admin_users.id of the seller, or "all". */
  by: string;
  page: number;
}

const DAY_MS = 86_400_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const dayOf = (v: string | undefined): string => {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(v ?? "") ? new Date(`${v}T00:00:00Z`) : null;
  return at && !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === v ? v : "";
};

export interface SalesPreset {
  label: string;
  from: string;
  to: string;
}
/** All end today. The week starts on Monday. */
export function salesPresets(today: string): SalesPreset[] {
  const monday = addDays(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7));
  return [
    { label: "Today", from: today, to: today },
    { label: "This week", from: monday, to: today },
    { label: "This month", from: `${today.slice(0, 8)}01`, to: today },
  ];
}

export function salesHref(q: Partial<SalesQuery>): string {
  const s = new URLSearchParams();
  if (q.tab && q.tab !== "open") s.set("show", q.tab);
  if (q.from) s.set("from", q.from);
  if (q.to) s.set("to", q.to);
  if (q.by && q.by !== "all") s.set("by", q.by);
  if (q.page && q.page > 1) s.set("page", String(q.page));
  const text = s.toString();
  return `/admin/desk/sales${text ? `?${text}` : ""}`;
}

/**
 * `problem` is what is wrong with the dates; then nothing is read. By agent opens on this month, the review tabs
 * without dates. One date alone is completed: until today, or the longest range that ends on the To date.
 */
export function readSalesQuery(params: Record<string, string | string[] | undefined>, today: string): { q: SalesQuery; problem: string | null } {
  const one = (name: string) => [params[name]].flat()[0];
  const show = one("show");
  const tab = show === "reviewed" || show === "agents" ? show : "open";
  let from = dayOf(one("from"));
  let to = dayOf(one("to"));
  if (tab === "agents" && !from && !to) [from, to] = [`${today.slice(0, 8)}01`, today];
  else if (from && !to) to = from > today ? from : today;
  else if (to && !from) from = addDays(to, 1 - SALES_MAX_DAYS);
  const days = from ? Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS) + 1 : 1;
  const by = one("by");
  return {
    q: { tab, from, to, by: tab !== "agents" && by && UUID.test(by) ? by : "all", page: Math.min(100_000, Math.max(1, Number.parseInt(one("page") ?? "1", 10) || 1)) },
    problem: days < 1 ? "The To date is before the From date." : days > SALES_MAX_DAYS ? `Pick ${SALES_MAX_DAYS} days or fewer.` : null,
  };
}
