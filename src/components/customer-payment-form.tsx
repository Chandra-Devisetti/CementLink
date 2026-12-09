import { ProviderPaymentForm } from "./provider-payment-form";

/** The customer's "Record payment" form: same fields and checks as the distributor's provider payment form, posting to the customer route. */
export function CustomerPaymentForm(props: { invoiceId: string; invoiceNo: string; invoiceDate: string; outstandingPaise: number; today: string }) {
  return <ProviderPaymentForm {...props} endpoint={`/api/customer-invoices/${encodeURIComponent(props.invoiceId)}/payments`} />;
}
