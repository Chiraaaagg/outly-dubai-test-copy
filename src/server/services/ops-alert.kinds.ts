/**
 * Every `ops_alerts.entity_kind` the code writes, at run time, so a test can
 * check it against the database constraint `ops_alerts_entity_kind_check`
 * (review 102 finding 1). `digest` is the digest row's own kind and is not an
 * incident entity. No imports: unit tests read this without a database.
 *
 * Keep in step with the latest migration that re-creates the constraint; the
 * test `src/server/__tests__/group-c/ops-alert-entity-kinds.test.ts` fails
 * when a kind is missing there or when a migration narrows the list.
 */
export const OPS_ENTITY_KINDS = [
  "supplier_account",
  "payment_saga",
  "order_item",
  "supplier_booking",
  "supplier_document",
  "crm_subject",
  "privileged_approval",
  "bulk_operation_item",
  /** Group B (impl/postpay-b migration 20261130120000; re-review N12): listed here now so the merge cannot drop them. */
  "order_account_link",
  "customer",
  "email_volume",
  /** Group C: needs migration 20261130160000 (ops_alerts_entity_kind_check). */
  "payment",
  "ledger_entry",
  /** Group C pre-launch round 2 (owner decision C-P4): needs migration 20261202120000. */
  "fiscal_export",
] as const;

export type OpsEntityKind = (typeof OPS_ENTITY_KINDS)[number];

/**
 * Incidents of the staff Desk (doc 31 §2.20, §2.26). Titles are email
 * subjects: no client, price or cost in them. None needs a new entity kind.
 * A booking whose outcome is unknown, and a confirmed one without its ticket,
 * raise `booking_attention` and `document_attention` as for the website.
 *
 * All but the last are raised by the Desk's own sweep
 * (`deskStatusService.sweepAlerts`), which works out the first two itself and
 * reads the rest through `deskEventIncidents`
 * (src/server/staffdesk/desk-alerts.ts).
 */
export const DESK_INCIDENT_TITLES = {
  /** The file can take no other payment meanwhile. */
  desk_payment_unsettled: "Desk booking blocked: a payment is unsettled for over an hour",
  /** Neither the file nor the chat was opened and no email went out: the client may still be waiting. */
  desk_ticket_unopened: "Desk ticket ready, not opened for 15 minutes",
  /** The card was approved, and our own last checks then stopped the booking. */
  desk_commit_refused: "Desk payment approved, but the booking was refused",
  desk_delivery_failed: "Desk ticket email not delivered: give the ticket another way",
  /** Still queued. One that gave up is `crm_sync_dead`. */
  desk_crm_pending: "Desk lead is still not in Bitrix24",
  /** The client pressed pay, and the check found another price or no seats. */
  desk_link_changed: "Desk link closed, price or seats changed: send a new link",
  /** The client pressed pay and our own state stopped it. The reason code says what to fix; the link is still open. */
  desk_link_blocked: "Desk client cannot pay by link: fix the reason, tell the client",
  /** The client pressed pay, but the person who sent or approved the link may no longer do so. That link is closed. */
  desk_link_stopped: "Desk link closed, seller or approver lost access: send a new one",
  /** Raised with the other owner alerts (`ownerAlertIncidents`). */
  desk_owner_alert_failed: "Desk sale: the owner alert was not delivered",
} as const;
export type DeskIncidentKind = keyof typeof DESK_INCIDENT_TITLES;

/** How long each state may last before staff hear of it. */
export const DESK_ALERT_AFTER_MS = Object.freeze({
  desk_payment_unsettled: 60 * 60_000,
  desk_ticket_unopened: 15 * 60_000,
  desk_commit_refused: 5 * 60_000,
  desk_crm_pending: 30 * 60_000,
});
