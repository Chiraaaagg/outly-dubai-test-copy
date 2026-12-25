import "server-only";
import type { BookingListService } from "./after-sale-contracts";

/** Placeholder of the lead: package A writes this file. */
const notBuilt = async (): Promise<never> => {
  throw new Error("not built yet");
};
export const bookingListService: BookingListService = {
  scope: () => "own",
  list: notBuilt,
  counts: notBuilt,
  sellers: notBuilt,
  exportRows: notBuilt,
};
