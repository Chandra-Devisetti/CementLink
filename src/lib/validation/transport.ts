import { z } from "zod";
import { rejectOrderSchema } from "./drafts";
import { driverPhoneRequired, isRealDate, vehicleNoRequired } from "./fields";

const driverName = z.string().trim().min(2, "Enter the driver name").max(80);
const pickupDate = z.string().refine(isRealDate, "Enter a valid date");
const note = z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(300).nullable());
const version = z.number().int().min(0);

/** POST /pos/:id/transport-requests. "Pickup is today or later" is a service rule (IST clock). */
export const createTransportSchema = z
  .object({
    transporterId: z.string().uuid("Pick a transporter"),
    vehicleNo: vehicleNoRequired,
    driverName,
    driverPhone: driverPhoneRequired,
    pickupDate,
    note: note.optional().default(null),
  })
  .strict();
export type CreateTransportInput = z.infer<typeof createTransportSchema>;

const EDITABLE = ["vehicleNo", "driverName", "driverPhone", "pickupDate", "note"] as const;

/** PATCH: only the keys sent change (the transporter cannot be changed: cancel and request again). An empty edit is rejected. */
export const editTransportSchema = z
  .object({
    version,
    vehicleNo: vehicleNoRequired.optional(),
    driverName: driverName.optional(),
    driverPhone: driverPhoneRequired.optional(),
    pickupDate: pickupDate.optional(),
    note: note.optional(),
  })
  .strict()
  .refine((v) => EDITABLE.some((k) => v[k] !== undefined), { message: "Nothing to change", path: ["_"] });
export type EditTransportInput = z.infer<typeof editTransportSchema>;

export const cancelTransportSchema = z.object({ version }).strict();
export type CancelTransportInput = z.infer<typeof cancelTransportSchema>;

export const transportIdSchema = z.string().uuid("Invalid id");

/** Transporter decisions: accept exactly the version they saw; reject needs the same bounded reason as an order reject. */
export const acceptTransportSchema = z.object({ version }).strict();
export type AcceptTransportInput = z.infer<typeof acceptTransportSchema>;
export const rejectTransportSchema = z.object({ version, reason: rejectOrderSchema.shape.reason }).strict();
export type RejectTransportInput = z.infer<typeof rejectTransportSchema>;
