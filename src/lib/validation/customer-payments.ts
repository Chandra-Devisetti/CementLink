import { z } from "zod";
import { createProviderPaymentSchema } from "./provider-payments";
import { limitSchema, pageSchema } from "./pagination";

/** Same fields and rules as a provider payment (rupee text, real past/today date, mode, optional reference); the invoice date window is checked by the service. */
export const createCustomerPaymentSchema = createProviderPaymentSchema;
export type CreateCustomerPaymentInput = z.output<ReturnType<typeof createCustomerPaymentSchema>>;
export const customerPaymentQuerySchema = z.object({ page: pageSchema, limit: limitSchema }).strict();
