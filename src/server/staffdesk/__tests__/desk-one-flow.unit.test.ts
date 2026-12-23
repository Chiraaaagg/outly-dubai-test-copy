import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * One flow (doc 31 §2.18): a client standing at the desk and a client in a chat are the same
 * booking, so no type of client is stored, asked for or shown. This reads the source of the
 * Desk's screens, its actions, the payment page, and what it stores. The Desk's services are
 * read by desk-commit.unit.test.ts too, with fewer words.
 *
 * "WhatsApp chat" is a place to hand a ticket over, not a type of client, so it is allowed.
 */

const root = process.cwd();
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

/** Every .ts and .tsx file below a folder, tests aside. */
function sourcesIn(dir: string): string[] {
  return readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const file = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sourcesIn(file);
    return /\.tsx?$/.test(entry.name) ? [file] : [];
  });
}

const FOLDERS = [
  "src/server/staffdesk",
  "src/app/admin/(console)/desk",
  "src/app/admin/_components/desk/home",
  "src/app/admin/_components/desk/booking",
  "src/components/desk-imports",
  "src/app/pay",
  "src/app/api/pay",
  "src/components/pay",
];
const FILES = ["src/app/admin/_components/desk/format.ts", "src/app/admin/_components/desk/sell-stop.tsx", "src/app/admin/_actions/desk.ts", "src/app/admin/_actions/desk-limits.ts", "src/app/admin/(console)/settings/desk-limits-form.tsx", "src/lib/pay-link.ts"];

/** Words that sort clients, or sales, by where the client is. */
const CLIENT_TYPE = [
  /walk[-_\s]?in(?!g|to\b)/i,
  /(?:remote|whats\s?app|in[-_\s]?person|counter|chat|online|offline|on[-_\s]?site|off[-_\s]?site)[-_\s]?(?:client|customer|guest|buyer|visitor|lead|sale|booking|order|flow)/i,
  /(?:client|customer|buyer|visitor|lead|sale)[-_\s]?(?:type(?!d)|kind|mode(?!l)|channel|origin)/i,
];
/** Each place such a word stands, as "file:line text". */
function found(name: string, text: string): string[] {
  return text.split("\n").flatMap((line, i) => (CLIENT_TYPE.some((p) => p.test(line)) ? [`${name}:${i + 1} ${line.trim()}`] : []));
}

/** The Desk's own models in the schema, by name. */
function deskModels(): Map<string, string> {
  const models = [...read("prisma/schema.prisma").matchAll(/^model (\w+) \{\n([\s\S]*?)^\}/gm)].filter(([, name]) => /^Desk|^StaffBooking/.test(name));
  return new Map(models.map(([, name, body]) => [name, body]));
}

describe("one flow: no type of client anywhere on the Desk", () => {
  it("the search finds the words it is for, and leaves the chat alone", () => {
    const flagged = ["Walk-in", "walkin", "isWalkIn", "walk_in_sale", "WALK IN", "Remote client", "remoteCustomer", "WhatsApp client", "whatsapp_booking", "in-person sale", "clientType", "client_kind", "customer type", "saleMode"];
    for (const word of flagged) expect(found("x", word), word).toHaveLength(1);
    const allowed = ["Your ticket is ready. We'll send it in our WhatsApp chat.", "// give the ticket in the chat", "desk.whatsapp_opened", "The hotel the client typed on the website", "The guest types do not match", "Walking tour", "whatsappDisplayName"];
    for (const text of allowed) expect(found("x", text), text).toEqual([]);
  });

  it.each(FOLDERS)("%s", (folder) => {
    const files = sourcesIn(folder);
    expect(files).not.toEqual([]);
    expect(files.flatMap((f) => found(f, read(f)))).toEqual([]);
  });

  it.each(FILES)("%s", (file) => {
    expect(found(file, read(file))).toEqual([]);
  });

  it("the migration", () => {
    const dir = readdirSync(path.join(root, "prisma/migrations")).filter((d) => d.endsWith("_staff_desk"));
    expect(dir).toHaveLength(1);
    const file = `prisma/migrations/${dir[0]}/migration.sql`;
    expect(read(file)).toContain('CREATE TABLE "desk_files"');
    expect(found(file, read(file))).toEqual([]);
  });

  it("the schema: no such word, and no column that could sort clients under another name", () => {
    const models = deskModels();
    expect([...models.keys()].sort()).toEqual(["DeskFile", "DeskFileHandler", "DeskPayLink", "DeskSaleApproval", "DeskSaleReview", "StaffBookingAuthorisation"]);
    expect([...models].flatMap(([name, body]) => found(name, body))).toEqual([]);

    const sorting = [...models].flatMap(([name, body]) => [...body.matchAll(/^\s+(\w+)\s+\w/gm)].map((m) => `${name}.${m[1]}`)).filter((column) => /\.\w*(?:type|kind|mode|channel|source|origin|category)$/i.test(column));
    // Which contact was checked by a code; and whether a manager approved the sale. Neither says where the client is.
    expect(sorting.sort()).toEqual(["DeskFile.contactChannel", "DeskSaleReview.kind"]);
  });
});
