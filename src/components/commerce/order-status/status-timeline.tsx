import { formatDubaiAndUtc, isoForTimeElement } from "@/lib/customer-status";

/** An instant as `<time>`: Asia/Dubai plus UTC in the text, ISO in `dateTime` (criterion 4). */
export function DubaiTime({ iso, className }: { iso: string; className?: string }) {
  const text = formatDubaiAndUtc(iso);
  if (!text) return null;
  return (
    <time dateTime={isoForTimeElement(iso)} className={className}>
      {text}
    </time>
  );
}
