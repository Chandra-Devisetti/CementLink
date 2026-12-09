import { CustomerPaymentForm } from "@/components/customer-payment-form";
import { PaymentHistoryList } from "@/components/payment-history-list";
import { InvoiceBalanceList, ReceiptList } from "@/components/payment-lists";
import { RoleShell } from "@/components/role-shell";
import { todayIst } from "@/lib/dates";
import { requireRolePage } from "@/server/auth/guards";
import { getDb } from "@/server/db/client";
import { listCustomerPayments, listInvoicesToPay } from "@/server/services/customer-payments";
import { listPayments } from "@/server/services/payments";

export const dynamic = "force-dynamic";

export default async function Page() {
  const user = await requireRolePage("CUSTOMER");
  const db = getDb();
  const [toPay, made, online] = await Promise.all([listInvoicesToPay(db, user), listCustomerPayments(db, user, { page: 1, limit: 20 }), listPayments(db, user, { page: 1, limit: 50 })]);
  const today = todayIst();
  return (
    <RoleShell role="CUSTOMER" title="Payments" userName={user.name}>
      <h2 className="text-xl font-semibold">Invoices to pay</h2>
      <InvoiceBalanceList rows={toPay} empty="No unpaid invoices.">
        {(r) => <CustomerPaymentForm invoiceId={r.id} invoiceNo={r.invoiceNo} invoiceDate={r.invoiceDate} outstandingPaise={r.outstandingPaise} today={today} />}
      </InvoiceBalanceList>
      <h2 className="text-xl font-semibold">Payments made</h2>
      <ReceiptList rows={made.rows} total={made.total} empty="No payments recorded yet." label="Payments made" />
      {online.rows.length > 0 && (
        <>
          <h2 className="text-xl font-semibold">Online payments</h2>
          <PaymentHistoryList rows={online.rows} total={online.total} />
        </>
      )}
    </RoleShell>
  );
}
