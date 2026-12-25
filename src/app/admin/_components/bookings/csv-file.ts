import { BOOKINGS_EXPORT_MAX } from "@/server/staffdesk/after-sale-contracts";

/** Why there is no file to make, or null. */
export function csvBlocked(total: number, dated: boolean): string | null {
  if (total === 0) return "Nothing to download for these filters.";
  return !dated || total > BOOKINGS_EXPORT_MAX ? "Narrow the dates to download." : null;
}

export const CSV_FAILED = "The file was not made. Try again.";

/** The answer of the export route: the file, or what to tell the person. A signed-out browser is sent to the login page, which is no file. */
export async function readCsvAnswer(res: Response): Promise<{ file: Blob; name: string } | { problem: string }> {
  if (res.redirected || res.status === 401) return { problem: "Sign in again to download the file." };
  if (res.status === 429) return { problem: "Too many downloads. Try again later." };
  if (res.status === 422) {
    const body = (await res.json().catch(() => null)) as { error?: { message?: unknown } } | null;
    return { problem: typeof body?.error?.message === "string" ? body.error.message : CSV_FAILED };
  }
  if (!res.ok || !res.headers.get("content-type")?.startsWith("text/csv")) return { problem: CSV_FAILED };
  const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "OUTLYY-bookings.csv";
  return { file: await res.blob(), name };
}
