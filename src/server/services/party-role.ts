import { AppError } from "../errors";
import type { Role } from "../db/schema";

export type PartyRole = "PROVIDER" | "DISTRIBUTOR";

/** Fail closed: only a provider or distributor has a provider<->distributor money view. Every other role (incl. TRANSPORTER) is 403. */
export function partyRole(role: Role): PartyRole {
  switch (role) {
    case "PROVIDER":
    case "DISTRIBUTOR":
      return role;
    case "CUSTOMER":
    case "ADMIN":
    case "TRANSPORTER":
      throw new AppError("FORBIDDEN", "Not allowed", 403);
    default: {
      const _never: never = role;
      throw new AppError("FORBIDDEN", `Unhandled role ${String(_never)}`, 403);
    }
  }
}

/** Column names on a provider_invoices / provider_payments / purchase_orders row for the actor's own side and the counterparty's side. */
export function sideCols(role: PartyRole): { own: "provider_id" | "distributor_id"; other: "provider_id" | "distributor_id"; otherRole: PartyRole } {
  switch (role) {
    case "PROVIDER":
      return { own: "provider_id", other: "distributor_id", otherRole: "DISTRIBUTOR" };
    case "DISTRIBUTOR":
      return { own: "distributor_id", other: "provider_id", otherRole: "PROVIDER" };
    default: {
      const _never: never = role;
      throw new AppError("FORBIDDEN", `Unhandled role ${String(_never)}`, 403);
    }
  }
}
