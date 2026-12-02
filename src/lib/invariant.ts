/**
 * Small runtime guards for values the type system cannot prove present
 * (noUncheckedIndexedAccess). Safe to import from server and client code.
 */

/**
 * Returns `value` when it is neither null nor undefined; otherwise throws an
 * Error with `message`. Use it where a missing value is a programming error,
 * not a user or supplier input problem.
 */
export function must<T>(value: T | null | undefined, message: string): T {
  if (value === null || value === undefined) {
    throw new Error(message);
  }
  return value;
}
