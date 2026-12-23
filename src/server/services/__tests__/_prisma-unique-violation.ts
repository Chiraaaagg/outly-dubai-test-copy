import { Prisma } from "@prisma/client";

/**
 * A Prisma unique-constraint error (P2002), the way a duplicate insert into
 * `idempotency_keys` raises it, for unit tests that replace the database with
 * an in-memory stand-in. Only the error class comes from the Prisma client;
 * nothing here opens a connection. Kept out of the test file so the unit
 * suite is not mistaken for a database suite (test-projects.test.ts).
 */
export function uniqueViolation(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError("Unique constraint failed on the fields: (`key`)", { code: "P2002", clientVersion: "test" });
}
