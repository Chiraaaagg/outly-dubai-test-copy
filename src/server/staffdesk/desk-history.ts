import "server-only";
import type { ClientHistoryView, SameActivityView } from "./after-sale-contracts";
import type { DeskActor, DeskLineDraft } from "./contracts";

/** Placeholder of the lead: package B writes this file. Never throws: the file must open without it. */
export async function historyFor(_actor: DeskActor, _input: { fileId: string; phone: string; lines: readonly DeskLineDraft[] }): Promise<{ history: ClientHistoryView | null; same: SameActivityView | null }> {
  return { history: null, same: null };
}
