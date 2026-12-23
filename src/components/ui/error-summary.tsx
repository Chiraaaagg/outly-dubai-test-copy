"use client";

export type ErrorSummaryItem = { id: string; label: string; message: string };

/**
 * Error summary above a form: every field that stopped the send, each a link
 * to its control. Not a live region: each field's own error line is announced
 * (`role="alert"` in the shared Field), and focus moves to the first of them.
 *
 * Shared by the inquiry form, the contact page and the inquiry tracker
 * (plan 10 wave 2B, B2-4); renders nothing when there are no errors.
 */
export function ErrorSummary({ items }: { items: ErrorSummaryItem[] }) {
  if (!items.length) return null;
  return (
    <div className="rounded-[var(--radius-control)] border border-[color-mix(in_oklab,var(--color-danger)_30%,white)] bg-[var(--color-danger-bg)] p-4 text-sm text-[color-mix(in_oklab,var(--color-danger)_82%,black)]">
      <p className="text-base font-bold">
        Check {items.length === 1 ? "this detail" : "these details"} before you continue
      </p>
      <ul className="mt-1 list-disc pl-5">
        {items.map((item) => (
          <li key={item.id}>
            <a
              href={`#${item.id}`}
              className="inline-flex min-h-11 items-center font-semibold underline underline-offset-2"
              onClick={(e) => {
                e.preventDefault();
                document.getElementById(item.id)?.focus();
              }}
            >
              {item.label}: {item.message}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
