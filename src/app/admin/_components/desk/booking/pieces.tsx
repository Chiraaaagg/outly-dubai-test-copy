import { Check } from "lucide-react";
import { PriceText } from "@/components/commerce/dirham-sign";
import { ExpiringBadge } from "@/components/desk-imports/expiring-badge";
import { Alert } from "@/components/ui/primitives";
import { KeyValueList } from "@/app/admin/_components/ui";
import { DESK_REFUSALS, type DeskApprovalView, type DeskChangedField, type DeskCheck, type DeskCost } from "@/server/staffdesk/contracts";
import { fmtAed, fmtBps, fmtLeft, fmtMinor, fmtTime } from "../format";
import { CHANGED_FIELD, termsOf } from "./text";

/** Small read-only parts of the right side. */

export function PriceChanged({ from, to, title }: { from: string; to: string; title: string }) {
  return (
    <Alert tone="warning" role="alert" title={title}>
      <KeyValueList
        className="mt-1"
        items={[
          { label: "Old total", value: <PriceText text={from} /> },
          { label: "New total", value: <PriceText text={to} /> },
        ]}
      />
    </Alert>
  );
}

/** Everything that differs from what the agent sent, old and new side by side. */
export function ApprovalChanges({ changes }: { changes: DeskChangedField[] }) {
  return (
    <Alert tone="warning" role="alert" title={changes.some((c) => c.field === "total") ? "The price changed after it was sent" : "The booking changed after it was sent"}>
      <dl className="mt-1 divide-y divide-ink-200">
        {changes.map((c) => (
          <div key={c.field} className="py-2">
            <dt className="text-ink-600">{CHANGED_FIELD[c.field]}</dt>
            <dd className="font-semibold text-ink-900 tnum">
              <s className="font-medium text-ink-600">
                <span className="sr-only">Before: </span>
                <PriceText text={c.from} />
              </s>{" "}
              <span className="sr-only">Now: </span>
              <PriceText text={c.to} />
            </dd>
          </div>
        ))}
      </dl>
    </Alert>
  );
}

export function Total({ check, now, live }: { check: DeskCheck; now: number; live: boolean }) {
  const seats = check.seatsLeft === null ? "" : ` ${check.seatsLeft} ${check.seatsLeft === 1 ? "seat" : "seats"} left.`;
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg">Total</h2>
        <ExpiringBadge startedAt={Date.parse(check.checkedAt)} expiresAt={Date.parse(check.expiresAt)} now={now} label={(ms) => `Price held ${fmtLeft(ms)}`} expiredLabel="Check ended" />
      </div>
      <p className="mt-1.5 font-display text-3xl leading-none font-bold tnum">
        <PriceText text={fmtMinor(check.totalMinor, check.currency)} />
      </p>
      <p className="mt-2 text-sm text-ink-600 tnum">{live ? `Checked ${fmtTime(check.checkedAt)}.${seats} VAT included.` : "The price check has ended. Check it again before payment."}</p>
    </div>
  );
}

export function Terms({ check }: { check: DeskCheck }) {
  const t = termsOf(check);
  return <p className={t.strict ? "font-semibold text-[var(--color-warning)]" : "font-semibold"}>{t.text}</p>;
}

/** Costs only for people who may see them (`cost` is null for everyone else); the others read one word. */
export function Policy({ check, cost }: { check: DeskCheck; cost: DeskCost | null }) {
  const policy = check.withinPolicy ? "Within policy" : "Not within policy";
  if (!cost) return <p className="text-sm text-ink-600">{policy}</p>;
  return (
    <KeyValueList
      className="border-y border-ink-200"
      items={[
        { label: "Supplier cost", value: <PriceText text={fmtAed(cost.netAedMinor)} /> },
        { label: "Margin after card fees", value: fmtBps(cost.marginBps) },
        { label: "Policy", value: `${policy} (floor ${fmtBps(cost.floorBps)})` },
      ]}
    />
  );
}

/** What the approval asks of the person who looks at it. */
export function ApprovalNote({ approval, manager, rechecking, ready }: { approval: DeskApprovalView; manager: boolean; rechecking: boolean; ready: boolean }) {
  if (manager) {
    const text = rechecking
      ? "Checking price and seats again."
      : !ready
        ? "Check the price again before you approve."
        : approval.changes.length
          ? "Read the change, then approve."
          : `Checked now. Nothing changed since ${approval.requestedBy} sent it at ${fmtTime(approval.requestedAt)}.`;
    return <p className="text-sm text-ink-700">{text}</p>;
  }
  return (
    <div>
      <p className="font-semibold">Waiting for approval</p>
      <p className="mt-0.5 text-sm text-ink-700">
        Sent at {fmtTime(approval.requestedAt)}.{approval.openedBy ? ` Opened by ${approval.openedBy}.` : ""} You can start the next client.
      </p>
    </div>
  );
}

/** What the approval is good for. `pay` and `link` are what the server lets this person do. */
function approvedFor(pay: boolean, link: boolean, until: string): string {
  if (!pay && !link) return `The approval ends at ${until}.`;
  return `${pay && link ? "Take payment or send the link" : pay ? "Take payment" : "Send the link"} before ${until}.`;
}

export function Approved({ approval, pay, link }: { approval: DeskApprovalView; pay: boolean; link: boolean }) {
  if (!approval.approvedAt) return null;
  return (
    <div className="space-y-2">
      <p className="flex items-start gap-2 text-sm font-semibold text-[var(--color-success)]">
        <Check aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
        <span>
          Approved{approval.approvedBy ? ` by ${approval.approvedBy}` : ""}, {fmtTime(approval.approvedAt)}.{approval.expiresAt ? ` ${approvedFor(pay, link, fmtTime(approval.expiresAt))}` : ""}
        </span>
      </p>
      {approval.changes.length ? <p className="text-sm text-ink-700">Tell the client what changed before they pay.</p> : null}
    </div>
  );
}

/** A manager approves in the same press as either way to pay. `link`: links can be sent. */
export function NeedsApproval({ manager, link }: { manager: boolean; link: boolean }) {
  const how = `This total needs an approval. You approve it by taking the payment${link ? " or sending the link" : ""}.`;
  return <p className="text-sm font-semibold">{manager ? how : DESK_REFUSALS.needs_approval}</p>;
}
