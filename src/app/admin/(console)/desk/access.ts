import { hasPermission, type Actor } from "@/server/lib/actor";

/** Who has a use for /admin/inquiries: the rule of `inquiryService.list`. A Desk role alone does not. */
export const mayOpenInquiries = (actor: Actor): boolean => hasPermission(actor, "inquiries.view_all") || hasPermission(actor, "inquiries.view_own");
