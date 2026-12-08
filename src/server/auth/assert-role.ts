import { AppError } from "../errors";
import type { Role, User } from "../db/schema";

/** Fail closed: a service entry point serves only the roles it names. Anything else (unknown, ADMIN, TRANSPORTER) is 403. */
export function assertRole(actor: Pick<User, "role">, ...allowed: readonly Role[]): void {
  if (!allowed.includes(actor.role)) throw new AppError("FORBIDDEN", "Not allowed", 403);
}
