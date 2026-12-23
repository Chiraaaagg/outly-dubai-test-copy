import type { ActionResult } from "@/app/admin/_actions/result";

/**
 * Opens a ticket in a new tab for the browser's own print window. The document route always answers as a download,
 * so the file is fetched and shown from memory. The tab opens within the press, or the browser would block it.
 */
export async function openForPrint(href: string): Promise<ActionResult<void>> {
  const tab = window.open("", "_blank");
  try {
    const res = await fetch(href, { credentials: "same-origin", cache: "no-store" });
    if (!res.ok) throw new Error(String(res.status));
    const address = URL.createObjectURL(await res.blob());
    if (tab) tab.location.href = address;
    else {
      const a = document.createElement("a");
      a.href = address;
      a.download = "ticket.pdf";
      a.click();
    }
    // Long enough for the new tab to read it.
    window.setTimeout(() => URL.revokeObjectURL(address), 60_000);
    return { ok: true, data: undefined };
  } catch {
    tab?.close();
    return { ok: false, code: "ticket_not_opened", message: "The ticket did not open.", recovery: "Try again, or use Download PDF." };
  }
}
