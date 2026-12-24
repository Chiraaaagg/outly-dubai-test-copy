/**
 * Permission matrix — docs/backend/09-agent-console.md §4, extended with the
 * inquiry pipeline permissions Inquiry Mode adds. Roles are bundles; services
 * check permissions, never roles (§13.3).
 */

export const PERMISSIONS = [
  // Inquiry pipeline (§17)
  "inquiries.view_own",
  "inquiries.view_all",
  "inquiries.claim",
  "inquiries.assign",
  "inquiries.update",
  "inquiries.mark_spam",
  "inquiries.convert",
  "inquiries.export",
  // Conversations / quotes (§09) — retained names, mostly future
  "conversations.view_own",
  "conversations.view_all",
  "conversations.assign",
  "quotes.create",
  "quotes.view_margin",
  "pricing.override",
  "pricing.override_floor",
  // Orders
  "orders.create",
  "orders.view_all",
  "orders.amend",
  "orders.cancel",
  "payments.record",
  // Segregation of duties (audit L3): marking an order paid from a staff-typed
  // amount at inquiry conversion needs this, on top of inquiries.convert +
  // payments.record. Deliberately NOT in the plain `agent` bundle, so a single
  // agent cannot both convert and assert the payment unaided.
  "payments.mark_paid",
  "refunds.initiate",
  "refunds.goodwill",
  "vouchers.resend",
  // Customers
  "customers.view_pii",
  "customers.export",
  // Catalogue
  "products.edit",
  "products.publish",
  "products.delete",
  "categories.edit",
  "imports.run",
  "pricing.edit",
  "suppliers.manage",
  // Ops
  "notifications.resend",
  "reports.view",
  "reports.financial",
  "analytics.view",
  "settings.edit",
  "users.manage",
  "audit.view",
  "privacy.anonymise",
  // Supplier money and activation controls (doc 22 §24.3; B1_PERMISSIONS in
  // src/server/suppliers/booking-port.ts). Granted additively by migration
  // 20261101110000; step-up and dual approval live in approval.service.ts.
  "products.activate_instant",
  "suppliers.pause",
  "suppliers.resume",
  "suppliers.limits.raise",
  "suppliers.costs.view",
  "bookings.privileged_resolution",
  "payments.reconcile",
  // Tickets (doc 22 §24.3, F55). Every use is a PII access and is audited by
  // field name, never by value. Granted additively by migration 20261102110000.
  "tickets.view",
  "tickets.resend",
  // Staff Desk (doc 31 §2.11). Only the two Desk roles and `admin` hold these:
  // the Desk opens for nobody else. Granted by migration 20261223100000.
  "desk.use",
  "desk.commit",
  "desk.approve",
  "desk.costs.view",
  "desk.tickets.own",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export const ROLE_CODES = ["admin", "ops", "agent_lead", "agent", "finance", "content", "readonly", "desk_agent", "desk_approver"] as const;
export type RoleCode = (typeof ROLE_CODES)[number];

const ALL = [...PERMISSIONS] as Permission[];

export const ROLE_PERMISSIONS: Record<RoleCode, Permission[]> = {
  admin: ALL,
  ops: [
    "inquiries.view_own", "inquiries.view_all", "inquiries.claim", "inquiries.assign", "inquiries.update",
    "inquiries.mark_spam", "inquiries.convert",
    "conversations.view_own", "conversations.view_all", "conversations.assign",
    "quotes.create", "quotes.view_margin", "pricing.override",
    "orders.create", "orders.view_all", "orders.amend", "orders.cancel", "payments.record", "payments.mark_paid",
    "refunds.initiate", "refunds.goodwill", "vouchers.resend",
    "customers.view_pii", "products.edit", "products.publish", "products.delete", "categories.edit", "imports.run",
    "pricing.edit", "suppliers.manage", "suppliers.pause",
    "notifications.resend", "reports.view", "analytics.view", "audit.view",
    "tickets.view", "tickets.resend",
  ],
  agent_lead: [
    "inquiries.view_own", "inquiries.view_all", "inquiries.claim", "inquiries.assign", "inquiries.update",
    "inquiries.mark_spam", "inquiries.convert",
    "conversations.view_own", "conversations.view_all", "conversations.assign",
    "quotes.create", "quotes.view_margin", "pricing.override", "pricing.override_floor",
    "orders.create", "orders.view_all", "orders.amend", "orders.cancel", "payments.record", "payments.mark_paid",
    "refunds.initiate", "vouchers.resend", "customers.view_pii", "notifications.resend", "reports.view", "analytics.view",
    "suppliers.pause",
  ],
  agent: [
    "inquiries.view_own", "inquiries.view_all", "inquiries.claim", "inquiries.update",
    "inquiries.mark_spam", "inquiries.convert",
    "conversations.view_own", "quotes.create", "quotes.view_margin",
    "orders.create", "orders.view_all", "orders.amend", "payments.record", "vouchers.resend",
    "customers.view_pii", "notifications.resend",
  ],
  finance: [
    "inquiries.view_all", "quotes.view_margin", "orders.view_all", "payments.record",
    "refunds.initiate", "refunds.goodwill", "customers.view_pii", "customers.export",
    "pricing.edit", "reports.view", "reports.financial", "analytics.view", "audit.view",
    "suppliers.costs.view", "payments.reconcile",
  ],
  content: ["products.edit", "categories.edit", "imports.run"],
  readonly: ["inquiries.view_all", "conversations.view_all", "orders.view_all", "reports.view", "reports.financial", "analytics.view"],
  // Given on top of someone's existing role. `desk_agent` sells; `desk_approver` also approves and sees cost.
  desk_agent: ["desk.use", "desk.commit", "desk.tickets.own"],
  desk_approver: ["desk.use", "desk.commit", "desk.approve", "desk.costs.view", "desk.tickets.own"],
};

export const ROLE_NAMES: Record<RoleCode, string> = {
  admin: "Administrator",
  ops: "Operations",
  agent_lead: "Agent lead",
  agent: "Agent",
  finance: "Finance",
  content: "Content",
  readonly: "Read-only",
  desk_agent: "Desk agent",
  desk_approver: "Desk manager",
};

/** Roles that leave a person an agent. `desk_agent` is one: selling on the Desk does not make anyone an admin. */
const AGENT_ROLES: ReadonlySet<string> = new Set<RoleCode>(["agent", "agent_lead", "desk_agent"]);

/** The actor type of a staff member: `agent` while every role is an agent role, else `admin`. The one place this is decided. */
export function staffActorType(roles: readonly string[]): "agent" | "admin" {
  return roles.every((r) => AGENT_ROLES.has(r)) ? "agent" : "admin";
}
