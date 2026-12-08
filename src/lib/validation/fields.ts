import { z } from "zod";

/** True for a real calendar date written YYYY-MM-DD (rejects 2026-99-99 and 2026-02-30). */
export const isRealDate = (s: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = new Date(`${s}T00:00:00Z`).getTime();
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s;
};

/** Blank means absent. */
export const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);

const normVehicle = (v: unknown) => (typeof v === "string" ? v.toUpperCase().replace(/[\s-]/g, "") : v);
const VEHICLE_RE = /^[A-Z0-9]{4,12}$/;
const PHONE_RE = /^[6-9]\d{9}$/;

/** Optional vehicle number: upper-cased, spaces and dashes stripped; blank -> null. */
export const vehicleNo = z.preprocess(
  (v) => blankToNull(normVehicle(v)),
  z.string().regex(VEHICLE_RE, "Vehicle number must be 4 to 12 letters or digits").nullable().default(null),
);
/** Optional 10-digit Indian mobile; blank -> null. */
export const driverPhone = z.preprocess(
  (v) => (typeof v === "string" ? blankToNull(v.trim()) : v),
  z.string().regex(PHONE_RE, "Enter a 10-digit mobile number").nullable().default(null),
);

/** Required variants (transport requests). */
export const vehicleNoRequired = z.preprocess(normVehicle, z.string().regex(VEHICLE_RE, "Enter a valid vehicle no"));
export const driverPhoneRequired = z.preprocess(
  (v) => (typeof v === "string" ? v.trim() : v),
  z.string().regex(PHONE_RE, "Phone must be 10 digits"),
);
