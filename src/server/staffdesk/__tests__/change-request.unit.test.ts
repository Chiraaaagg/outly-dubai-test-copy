import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A change request is a record only (doc 34 section 3.3). Whatever moves money, calls the operator or writes to a client
 * must not know that the table exists. This reads the source of the whole server.
 */

const root = process.cwd();
const TABLE = /bookingChangeRequest|booking_change_requests|changeRequests\b|BookingChangeRequest/;
const SERVICE = /change-request\.service|changeRequestService/;

function sourcesIn(dir: string): string[] {
  return readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const file = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sourcesIn(file);
    return /\.tsx?$/.test(entry.name) ? [file] : [];
  });
}
const files = sourcesIn("src");
const naming = (what: RegExp) => files.filter((f) => what.test(readFileSync(path.join(root, f), "utf8"))).sort();

describe("no money or operator path reads a change request", () => {
  it("outside the Desk only the data deletion flow touches the table, and the mark that tells an open booking page to read again", () => {
    // A screen cannot read it: it may show the count that the booking list hands it.
    expect(naming(TABLE).filter((f) => !f.startsWith("src/server/staffdesk/") && !f.startsWith("src/app/admin/_components/"))).toEqual([
      "src/server/repositories/privacy.repo.ts",
      "src/server/services/ops-queue.service.ts",
    ]);
    const ops = readFileSync(path.join(root, "src/server/services/ops-queue.service.ts"), "utf8");
    expect(ops.split("\n").filter((line) => TABLE.test(line))).toEqual([expect.stringMatching(/UNION ALL SELECT concat_ws\(' ', id, status\) FROM booking_change_requests/)]);
  });

  it("on the Desk only its own service and the reading lists of bookings do", () => {
    const desk = naming(TABLE).filter((f) => f.startsWith("src/server/staffdesk/"));
    expect(desk).toContain("src/server/staffdesk/change-request.service.ts");
    expect(desk.filter((f) => !/\/(?:after-sale-contracts|change-request\.service|booking-[\w-]+(?:\.service)?)\.ts$/.test(f))).toEqual([]);
    const writes = files.filter((f) => /bookingChangeRequest\.(?:create|update|delete|upsert)/.test(readFileSync(path.join(root, f), "utf8"))).sort();
    expect(writes).toEqual(["src/server/repositories/privacy.repo.ts", "src/server/staffdesk/change-request.service.ts"]);
  });

  it("only the Desk's reading of a file and the console use the service", () => {
    expect(naming(SERVICE)).toEqual([
      "src/app/admin/(console)/bookings/[reference]/page.tsx",
      "src/app/admin/(console)/bookings/page.tsx",
      "src/app/admin/_actions/change-requests.ts",
      "src/server/staffdesk/change-request.service.ts",
      "src/server/staffdesk/desk-status.service.ts",
    ]);
  });

  it("the service itself imports nothing that cancels, books, pays or sends", () => {
    const source = readFileSync(path.join(root, "src/server/staffdesk/change-request.service.ts"), "utf8");
    const imports = [...source.matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
    expect(imports.filter((i) => /cancellation|supplier|payment|refund|notification|saga|jobs|desk-status/.test(i))).toEqual([]);
    // Its one write is its own table.
    expect([...source.matchAll(/\.(\w+)\.(?:create|update|delete|upsert)\w*\(/g)].map((m) => m[1]).sort()).toEqual(["bookingChangeRequest", "bookingChangeRequest"]);
  });
});
