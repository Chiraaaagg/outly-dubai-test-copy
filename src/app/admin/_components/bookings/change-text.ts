import type { ActionResult } from "@/app/admin/_actions/result";
import { CHANGE_KINDS, type ChangeRequestView } from "@/server/staffdesk/after-sale-contracts";
import { dateKey, fmtDayTime, fmtKey, fmtTime } from "../desk/format";
import { refusalText } from "../desk/home/reach";

/** Words the change request screens share. Pure. */

/** The time alone for today, else with the day in front. */
export const whenAt = (at: string): string => (dateKey(at) === dateKey() ? fmtTime(at) : fmtDayTime(at));

/** "New date or time: Sat 26 Dec" */
export const wantedText = (r: Pick<ChangeRequestView, "kind" | "wantedDate">): string => `${CHANGE_KINDS[r.kind]}${r.wantedDate ? `: ${fmtKey(r.wantedDate)}` : ""}`;

/** Why a save failed. Without an answer, or with an unknown error, trying again is the only advice. */
export function failText(r: Extract<ActionResult<unknown>, { ok: false }>, what: string): string {
  if (r.code === "unreachable" || r.code === "error") return `${what} Try again.`;
  const fields = Object.values(r.fields ?? {});
  return `${what} ${fields.length ? fields.join(" ") : refusalText(r)}`;
}
