"use client";

import { Printer } from "lucide-react";
import { Button } from "@/components/ui/button";

/** On paper only the list is left: the console's menu and bar go, and the table gets the width of the sheet. */
const PRINT_CSS =
  "@media print{[data-density] aside,[data-density] header{display:none!important}[data-density]{display:block!important;background:#fff!important}[data-density] table{min-width:0}[data-density] tr{break-inside:avoid}@page{size:A4 landscape;margin:10mm}}";

export function PrintList() {
  return (
    <span className="print:hidden">
      <style>{PRINT_CSS}</style>
      <Button type="button" variant="outline" onClick={() => window.print()}>
        <Printer aria-hidden="true" className="h-4 w-4" /> Print this list
      </Button>
    </span>
  );
}
