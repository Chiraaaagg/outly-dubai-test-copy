import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Plain semantic data table (frontend review 140, P27; owner pick 33: "keep as
 * in plan", so OUTLYY's own markup, no 21st.dev retrieval).
 *
 * From `sm` it is an ordinary table: a caption, `th scope="col"` headers and
 * one row per record. Below `sm` each row stacks into label and value pairs,
 * the label printed above each value. Because `display: block` makes some
 * browsers (Safari) drop the table from the accessibility tree, every element
 * also carries its table role, so the column headers still name each cell for
 * a screen reader; the printed labels are hidden from it to avoid reading the
 * header twice. An empty cell is left out of the stacked view.
 */

export interface TableColumn {
  key: string;
  label: string;
}

export type TableRow = Record<string, ReactNode>;

function isEmpty(value: ReactNode): boolean {
  return value === undefined || value === null || value === false || value === "";
}

export function Table({
  caption,
  captionHidden = true,
  columns,
  rows,
  rowKey,
  className,
}: {
  /** Names the table. Visually hidden by default (the section heading above usually says the same). */
  caption: string;
  captionHidden?: boolean;
  columns: readonly TableColumn[];
  rows: readonly TableRow[];
  rowKey?: (row: TableRow, index: number) => string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "sm:overflow-x-auto sm:rounded-[var(--radius-card)] sm:border sm:border-ink-200 sm:bg-paper",
        className,
      )}
    >
      <table role="table" className="block w-full border-collapse text-left text-[0.9rem] leading-relaxed text-ink-700 sm:table">
        <caption className={captionHidden ? "sr-only" : "mb-2 text-left font-semibold text-ink-900"}>{caption}</caption>
        <thead role="rowgroup" className="sr-only sm:not-sr-only sm:table-header-group">
          <tr role="row">
            {columns.map((c) => (
              <th
                key={c.key}
                role="columnheader"
                scope="col"
                className="border-b border-ink-200 bg-shell px-4 py-3 align-top font-semibold text-ink-900"
              >
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup" className="block sm:table-row-group">
          {rows.map((row, i) => (
            <tr
              key={rowKey ? rowKey(row, i) : i}
              role="row"
              className="block border-b border-ink-200 py-3 first:pt-0 last:border-b-0 sm:table-row sm:py-0 sm:[&:last-child>td]:border-b-0"
            >
              {columns.map((c) => {
                const value = row[c.key];
                const empty = isEmpty(value);
                return (
                  <td
                    key={c.key}
                    role="cell"
                    className={cn(
                      "block py-1 sm:table-cell sm:border-b sm:border-ink-200 sm:px-4 sm:py-3 sm:align-top",
                      empty && "hidden sm:table-cell",
                    )}
                  >
                    {!empty && (
                      <span aria-hidden="true" className="block text-xs font-semibold text-ink-900 sm:hidden">
                        {c.label}
                      </span>
                    )}
                    {value}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
