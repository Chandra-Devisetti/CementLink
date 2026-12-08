import type { ROLE_VALUES } from "./constants";

export type RoleName = (typeof ROLE_VALUES)[number];

export const DASHBOARD_PATH: Record<RoleName, string> = {
  CUSTOMER: "/customer",
  DISTRIBUTOR: "/distributor",
  PROVIDER: "/provider",
  ADMIN: "/admin",
  TRANSPORTER: "/transporter", // page lands in V22b; no TRANSPORTER user can exist before registration opens
};

