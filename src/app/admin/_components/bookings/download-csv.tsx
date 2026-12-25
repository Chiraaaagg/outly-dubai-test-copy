"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { holdFocus } from "../desk/home/reach";
import { CSV_FAILED, readCsvAnswer } from "./csv-file";

/** Asks the export route for the file and hands it to the browser. `blocked` is why it cannot be made. */
export function DownloadCsv({ href, blocked }: { href: string; blocked: string | null }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [spoken, setSpoken] = useState("");
  const make = async () => {
    const giveBackFocus = holdFocus();
    setSpoken("");
    setBusy(true);
    setProblem(null);
    try {
      const answer = await readCsvAnswer(await fetch(href, { cache: "no-store" }));
      if ("problem" in answer) return setProblem(answer.problem);
      const url = URL.createObjectURL(answer.file);
      const a = document.createElement("a");
      a.href = url;
      a.download = answer.name;
      a.click();
      setSpoken("File downloaded.");
      window.setTimeout(() => URL.revokeObjectURL(url), 5_000);
    } catch {
      setProblem(CSV_FAILED);
    } finally {
      setBusy(false);
      giveBackFocus();
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 sm:justify-end">
      {blocked ? (
        <p id="csv-why" className="text-sm text-ink-600 max-sm:order-2">
          {blocked}
        </p>
      ) : null}
      <p role="alert" className="text-sm font-semibold text-[var(--color-danger)] empty:hidden max-sm:order-2">
        {problem}
      </p>
      <p role="status" className="sr-only">
        {spoken}
      </p>
      <Button type="button" variant="outline" className="max-sm:w-full" disabled={blocked !== null} aria-describedby={blocked ? "csv-why" : undefined} loading={busy} loadingLabel="Preparing" onClick={make}>
        Download CSV
      </Button>
    </div>
  );
}
