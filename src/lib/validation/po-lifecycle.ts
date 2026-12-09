import { z } from "zod";
import { rejectOrderSchema } from "./drafts";
import { isRealDate } from "./fields";

/** Provider reject: the same bounded, control-character-free reason as an order reject. */
export const rejectPoSchema = rejectOrderSchema;
export type RejectPoInput = z.infer<typeof rejectPoSchema>;

/** POST /pos/:id/dispatch. Vehicle and driver phone are NOT accepted: they are copied from the ACCEPTED transport request. The date window (placed date <= date <= today) is checked by the service. */
export const dispatchSchema = z
  .object({
    dispatchDate: z.string().refine(isRealDate, "Enter a valid date"),
    transportRequestId: z.string().uuid("Choose the accepted transport request"),
  })
  .strict();
export type DispatchInput = z.infer<typeof dispatchSchema>;
