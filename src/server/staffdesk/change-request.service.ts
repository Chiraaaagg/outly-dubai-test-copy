import "server-only";
import type { ChangeRequestService } from "./after-sale-contracts";

/** Placeholder of the lead: package C writes this file. */
const notBuilt = async (): Promise<never> => {
  throw new Error("not built yet");
};
export const changeRequestService: ChangeRequestService = {
  open: notBuilt,
  close: notBuilt,
  listOpen: notBuilt,
  countOpen: async () => 0,
  forOrder: async () => [],
  openOrders: async () => new Map(),
};
