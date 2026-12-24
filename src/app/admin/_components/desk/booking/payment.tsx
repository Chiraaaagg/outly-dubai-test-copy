"use client";

import { useState, type ReactNode } from "react";
import { linkCopied } from "@/app/admin/_actions/desk";
import { KeyValueList } from "@/app/admin/_components/ui";
import { PriceText } from "@/components/commerce/dirham-sign";
import { ExpiringBadge } from "@/components/desk-imports/expiring-badge";
import { Button, PrivateButtonLink } from "@/components/ui/button";
import { CopyLinkButton } from "@/components/ui/copy-link-button";
import { Alert } from "@/components/ui/primitives";
import type { DeskFileView, DeskPayment } from "@/server/staffdesk/contracts";
import { fmtDayTime, fmtLeft, fmtMinor, fmtTime } from "../format";
import { reach } from "../home/reach";
import { canRetryPage, type NextStep } from "./next-step";
import { messageWithLink, messageWithoutLink, termsOf, waChat } from "./text";

type Qr = Extract<DeskPayment, { kind: "qr" }>;
type Link = Extract<DeskPayment, { kind: "link" }>;

/** The client scans the QR with their own phone. The address is the provider's page; it is shown as a QR only. */
export function QrPayment({ view, payment, now, qr, busy, mainButton, onCancel, onManual }: { view: DeskFileView; payment: Qr; now: number; qr: ReactNode; busy: string | null; mainButton: ReactNode; onCancel: () => void; onManual: (() => void) | null }) {
  const sold = view.lines[0];
  const total = fmtMinor(payment.totalMinor, payment.currency);
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg">Awaiting payment</h2>
        {payment.url ? <ExpiringBadge startedAt={Date.parse(payment.openedAt)} expiresAt={Date.parse(payment.expiresAt)} now={now} label={(ms) => `${fmtLeft(ms)} left`} expiredLabel="Time ended" /> : null}
      </div>
      {payment.url ? (
        <>
          <div>
            <h3 className="font-sans text-sm font-semibold text-ink-600">Read this to the client</h3>
            <p className="mt-1 leading-relaxed">
              {sold ? (
                <>
                  <b>{sold.title}</b>, {[sold.option, sold.when, sold.guests].filter(Boolean).join(", ")}.{" "}
                </>
              ) : null}
              Total{" "}
              <b className="tnum">
                <PriceText text={total} />
              </b>
              .{view.check ? ` ${termsOf(view.check).text.replace(/\.$/, "")}.` : ""}
            </p>
          </div>
          <div className="flex justify-center rounded-[var(--radius-control)] border border-ink-200 p-2">{qr ?? <p className="p-4 text-sm">The QR code could not be drawn. Cancel this payment and take it again.</p>}</div>
          <p className="text-center text-sm text-ink-700">The client scans this with their phone camera and pays by card.</p>
        </>
      ) : canRetryPage(view) ? (
        <>
          <Alert tone="warning" title="The payment page did not open.">
            Nothing was paid. Try again.
          </Alert>
          {mainButton}
        </>
      ) : (
        <Alert tone="info" title={view.status.label.text}>
          {view.status.label.next}
        </Alert>
      )}
      <div className="flex flex-wrap gap-2">
        {view.can.cancelPayment ? (
          <Button variant="outline" size="sm" className="min-h-11 flex-1" disabled={busy !== null} loading={busy === "cancel"} loadingLabel="Cancelling" onClick={onCancel}>
            Cancel this payment
          </Button>
        ) : null}
        {onManual ? (
          <Button variant="outline" size="sm" className="min-h-11 flex-1" disabled={busy !== null} onClick={onManual}>
            Client cannot pay by card
          </Button>
        ) : null}
      </div>
    </>
  );
}

/** An open payment link: copy the message, paste it in the client's chat. Render it with the link's id as `key`. */
export function LinkPayment({
  view,
  payment,
  now,
  busy,
  onCancel,
  replace,
  onReplace,
}: {
  view: DeskFileView;
  payment: Link;
  now: number;
  busy: string | null;
  onCancel: () => void;
  /** Null when this person can send no link. */
  replace: NextStep | null;
  onReplace: (step: NextStep) => void;
}) {
  // Only this screen knows these two; nobody can see whether the message was sent or read.
  const [copied, setCopied] = useState(false);
  const [chatAt, setChatAt] = useState<number | null>(null);
  const { client, delivery } = view;
  const { url } = payment;
  return (
    <>
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg">Awaiting payment</h2>
          <ExpiringBadge startedAt={Date.parse(payment.openedAt)} expiresAt={Date.parse(payment.expiresAt)} now={now} label={(ms) => `${fmtLeft(ms)} left`} expiredLabel="Link ended" />
        </div>
        <p className="mt-1 text-sm text-ink-700">{payment.firstPressedAt ? `Payment page opened ${fmtTime(payment.firstPressedAt)}.` : `Link open until ${fmtDayTime(payment.expiresAt)}, Dubai time.`}</p>
      </div>
      <KeyValueList className="border-y border-ink-200" items={[{ label: `Total, paid in ${payment.currency}`, value: <b className="text-lg"><PriceText text={fmtMinor(payment.totalMinor, payment.currency)} /></b> }]} />
      {url && view.linkMessage ? (
        <>
          <div>
            <h3 className="font-sans text-sm font-semibold text-ink-600">Message for the client</h3>
            <p className="mt-1 text-[0.95rem] leading-relaxed whitespace-pre-line">{messageWithoutLink(view.linkMessage, url)}</p>
          </div>
          <CopyLinkButton
            block
            preferShare={false}
            announce={false}
            label={copied ? "Copy message again" : "Copy message"}
            content={messageWithLink(view.linkMessage, url)}
            onCopied={() => {
              setCopied(true);
              void reach(() => linkCopied(view.id));
            }}
          />
        </>
      ) : null}
      {client.phoneFull ? (
        <PrivateButtonLink block variant={copied ? "primary" : "outline"} href={waChat(client.phoneFull)} target="_blank" rel="noopener noreferrer" onClick={() => setChatAt(now)}>
          WhatsApp chat<span className="sr-only"> (opens in a new tab)</span>
        </PrivateButtonLink>
      ) : null}
      {client.email ? (
        <p className="text-sm text-ink-700">{delivery.emailChecked ? "The client checked their email address. The ticket also goes there automatically." : "The client can check their email address on the payment page."}</p>
      ) : null}
      <p className="text-sm text-ink-600">
        {chatAt !== null
          ? `Chat opened ${fmtTime(chatAt)}. We can't see whether the message was read.`
          : copied
            ? "Message copied. Open the chat, paste it and press send."
            : "Copy the message, then paste it in the company chat."}
      </p>
      {view.can.cancelPayment || replace ? (
        <div>
          <div className="flex flex-wrap gap-x-3">
            {view.can.cancelPayment ? (
              <Button variant="ghost" size="sm" className="-ml-3 min-h-11" disabled={busy !== null} loading={busy === "cancel-link"} loadingLabel="Cancelling" onClick={onCancel}>
                Cancel link
              </Button>
            ) : null}
            {replace ? (
              <Button variant="ghost" size="sm" className="-ml-3 min-h-11" disabled={busy !== null} loading={busy === "replace"} loadingLabel={replace.busy} onClick={() => onReplace(replace)}>
                {replace.label}
              </Button>
            ) : null}
          </div>
          {replace && view.needsApproval && !replace.approveOwn ? <p className="text-sm text-ink-600">Replacing closes this link. The new one needs an approval first.</p> : null}
        </div>
      ) : null}
    </>
  );
}
