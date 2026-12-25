/** What the message with the ticket says at its end (doc 34 sections 3.6 and 9). Pure text. */

/** Fixed, in the WhatsApp message staff send with the ticket. */
export const CHANGE_LINE_CHAT = "Need to change anything? Message us here.";
/** The same in the ticket email, which links the last words to our WhatsApp chat. */
export const CHANGE_LINE_EMAIL = "Need to change anything? Reply to this email or message us on WhatsApp.";
/** Used while no company WhatsApp number is set. */
export const CHANGE_LINE_EMAIL_ONLY = "Need to change anything? Reply to this email.";

/** Settings row with the selling line. WhatsApp only: the ticket email promises no marketing. */
export const AFTER_TICKET_LINE_KEY = "messages.after_ticket_line";
export const AFTER_TICKET_LINE_MAX = 160;
/** Used while no row is stored. A stored empty text means no line. */
export const AFTER_TICKET_LINE_DEFAULT = "Planning more in Dubai? Tell us and we'll sort it.";

const BREAK_OR_MARKUP = /[\n\r\v\f\u0085\u2028\u2029<>*_~`[\]]/;
/** An address, `www.`, or anything a phone may turn into a link: a dot between two words without a space. */
const LINK = /:\/\/|\bwww\.|[\p{L}\p{N}]\.\p{L}{2}/iu;

/** True for a line that may stand in a client's message: no line break, link or markup. */
export const isPlainLine = (line: string): boolean => !BREAK_OR_MARKUP.test(line) && !LINK.test(line);
