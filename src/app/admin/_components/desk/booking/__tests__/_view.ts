import type { DeskApprovalView, DeskCheck, DeskFileView, DeskLabel, DeskPayment, DeskPhase } from "@/server/staffdesk/contracts";

/** Synthetic booking views for the render tests. No real client, price or cost. */

export const NOW = Date.parse("2026-12-23T10:00:00.000Z"); // 14:00 in Dubai
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();

export const FILE_ID = "11111111-1111-4111-8111-111111111111";

export const check = (over: Partial<DeskCheck> = {}): DeskCheck => ({
  quoteId: "22222222-2222-4222-8222-222222222222",
  draftHash: "hash",
  currency: "AED",
  totalMinor: 62_500,
  totalAedMinor: 62_500,
  seatsLeft: 14,
  slotLabel: "15:00",
  termsHash: "terms",
  freeCancellationUntil: at(24 * 60),
  nonRefundableAfterConfirm: false,
  withinPolicy: true,
  checkedAt: at(-2),
  expiresAt: at(8),
  ...over,
});

export const qrPayment = (over: Partial<Extract<DeskPayment, { kind: "qr" }>> = {}): DeskPayment => ({
  kind: "qr",
  orderId: "33333333-3333-4333-8333-333333333333",
  reference: "OUT-TEST-1",
  totalMinor: 62_500,
  currency: "AED",
  refundMinor: null,
  url: "https://pay.example.test/session",
  openedAt: at(-1),
  expiresAt: at(29),
  ...over,
});

export const linkPayment = (over: Partial<Extract<DeskPayment, { kind: "link" }>> = {}): DeskPayment => ({
  kind: "link",
  linkId: "44444444-4444-4444-8444-444444444444",
  reference: null,
  totalMinor: 62_500,
  currency: "AED",
  refundMinor: null,
  url: "https://outlyy.example.test/pay#token",
  openedAt: at(-1),
  expiresAt: at(24 * 60),
  firstPressedAt: null,
  closeReason: null,
  ...over,
});

export const approval = (over: Partial<DeskApprovalView> = {}): DeskApprovalView => ({
  state: "requested",
  requestedBy: "Test Agent",
  requestedAt: at(-10),
  openedBy: null,
  changes: [],
  changeReviewed: false,
  approvedBy: null,
  approvedAt: null,
  expiresAt: null,
  self: false,
  ...over,
});

const LABELS: Record<DeskPhase, Omit<DeskLabel, "rank">> = {
  draft: { text: "Not checked", tone: "neutral", next: "Finish the booking" },
  refused: { text: "Cannot be booked here", tone: "warning", next: "Use the manual form" },
  priced: { text: "Price checked", tone: "neutral", next: "Take payment or send a link" },
  approval_requested: { text: "Waiting for approval", tone: "info", next: "Wait for the manager" },
  approved: { text: "Approved", tone: "success", next: "Take payment or send the link" },
  awaiting: { text: "Awaiting payment", tone: "info", next: "Client pays by QR" },
  link_ended: { text: "Link ended", tone: "warning", next: "Replace the link, or check the price again" },
  link_changed: { text: "Price changed", tone: "warning", next: "Tell the client, send a new link" },
  payment_ended: { text: "Payment time ended", tone: "warning", next: "Open a new payment page" },
  authorized: { text: "Card approved, not charged yet", tone: "info", next: "Wait. Do not book again" },
  captured: { text: "Payment received", tone: "info", next: "Wait. TravelDesk is confirming" },
  external_wait: { text: "Waiting for the operator", tone: "info", next: "Wait up to 30 minutes. Do not book again" },
  confirmed: { text: "Booked, ticket pending", tone: "info", next: "Wait for the ticket" },
  ticket_ready: { text: "Ticket ready", tone: "success", next: "Give the ticket: print it or send it in the chat" },
  cancel_waiting: { text: "Cancellation waiting", tone: "info", next: "Operations asks TravelDesk to cancel it. Wait for the answer" },
  not_booked_released: { text: "Not booked, card not charged", tone: "warning", next: "Offer another time or activity" },
  not_booked_refunding: { text: "Not booked, refund started", tone: "warning", next: "Give the client the amount, offer another time" },
  not_booked_refunded: { text: "Not booked, refunded", tone: "neutral", next: "Offer another time or activity" },
  attention: { text: "Outcome unknown", tone: "danger", next: "Call a manager. Do not book again" },
  manual: { text: "Moved to manual form", tone: "neutral", next: "A team lead, operations or an admin finishes it" },
};

export const ALL_PHASES = Object.keys(LABELS) as DeskPhase[];

/** What the server allows an agent in each phase, as `desk-status.service.ts` answers it. */
const EDITABLE = new Set<DeskPhase>(["draft", "refused", "priced", "approval_requested", "approved", "link_ended", "link_changed", "payment_ended", "not_booked_released", "not_booked_refunded"]);
const PAID = new Set<DeskPhase>(["authorized", "captured", "external_wait", "confirmed", "ticket_ready"]);
const WAITING = new Set<DeskPhase>(["approval_requested", "awaiting", "authorized", "captured", "external_wait", "confirmed", "cancel_waiting", "not_booked_refunding", "attention"]);

export function viewOf(phase: DeskPhase, over: Partial<Omit<DeskFileView, "can" | "status">> & { can?: Partial<DeskFileView["can"]>; label?: Partial<DeskLabel> } = {}): DeskFileView {
  const { can, label, ...rest } = over;
  const edit = EDITABLE.has(phase);
  const sells = phase === "priced" || phase === "approved";
  const base: DeskFileView = {
    id: FILE_ID,
    client: { name: "Test Client", phoneMasked: "+971 ••• ••77", phoneFull: "+971500000177", email: "client@example.test" },
    owner: { id: "a", name: "Test Agent" },
    preparedBy: { id: "a", name: "Test Agent" },
    handover: null,
    createdAt: at(-30),
    draft: {
      lines: [{ productId: "55555555-5555-4555-8555-555555555555", variantId: "std", mappingId: "66666666-6666-4666-8666-666666666666", serviceDate: "2026-12-26", slotRef: "15:00", units: { adult: 2, child: 1 }, pickup: null }],
    },
    lines: [{ title: "Example Desert Drive", option: "Standard", when: "Sat 26 Dec, 15:00", guests: "2 adults, 1 child", pickupRequired: false }],
    missing: [],
    check: phase === "draft" || phase === "refused" ? null : check(),
    previousTotalMinor: null,
    refusal: phase === "refused" ? { code: "over_desk_limit", text: "Over the Desk limit. Use the manual form." } : null,
    cost: null,
    needsApproval: false,
    approval: phase === "approval_requested" ? approval() : phase === "approved" ? approval({ state: "approved", approvedBy: "Test Manager", approvedAt: at(-1), expiresAt: at(59) }) : null,
    delivery: { choice: null, emailChecked: false, codeSentAt: null },
    payment: null,
    promisedRefund: null,
    cancelByHand: false,
    linkFirst: false,
    linkChange: null,
    linkMessage: null,
    ticket: null,
    crm: "waiting",
    status: { fileId: FILE_ID, phase, label: { ...LABELS[phase], rank: 1, ...label }, token: `${phase}-1`, waiting: WAITING.has(phase) },
    steps: {
      paidAt: PAID.has(phase) && phase !== "authorized" ? at(-3) : null,
      confirmedAt: phase === "confirmed" || phase === "ticket_ready" ? at(-2) : null,
      ticketReadyAt: phase === "ticket_ready" ? at(-1) : null,
    },
    notes: [],
    history: null,
    sameActivity: null,
    change: null,
    log: [{ at: at(-30), who: "Test Agent", text: "Started the booking" }],
    websiteHotel: null,
    sellStop: null,
    bookingHref: null,
    can: { edit, takePayment: sells, sendLink: sells || phase === "link_ended" || phase === "link_changed", approve: false, cancelPayment: phase === "awaiting", handOver: phase !== "manual", moveToManual: edit, changeEmail: PAID.has(phase) && phase !== "authorized", seeCosts: false, ...can },
    pollAfterMs: 5000,
  };
  if (phase === "awaiting" || PAID.has(phase) || phase === "payment_ended" || phase.startsWith("not_booked") || phase === "cancel_waiting" || phase === "attention") base.payment = qrPayment(phase === "awaiting" ? {} : { url: null });
  if (phase === "link_ended" || phase === "link_changed") {
    base.payment = linkPayment({ url: null, expiresAt: at(-5), closeReason: phase === "link_ended" ? "expired" : "changed" });
    base.linkFirst = true;
  }
  if (phase === "link_changed") base.linkChange = { fromMinor: 62_500, toMinor: 65_000 };
  if (phase === "ticket_ready")
    base.ticket = {
      documents: [
        { id: "inv", kind: "invoice", label: "Invoice", href: "/api/tickets/generated/inv" },
        { id: "tic", kind: "ticket", label: "Ticket", href: "/api/tickets/documents/tic" },
      ],
      chatHref: "https://wa.me/971500000177?text=Hi",
      openedAt: null,
      chatOpenedAt: null,
      emailedAt: null,
    };
  return { ...base, ...rest };
}
