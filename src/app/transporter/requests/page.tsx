import { RoleShell } from "@/components/role-shell";
import { TransporterRequestsView } from "@/components/transporter-requests-view";
import { requireRolePage } from "@/server/auth/guards";
import { getDb } from "@/server/db/client";
import { listForTransporter } from "@/server/services/transport-views";

export const dynamic = "force-dynamic";

export default async function TransporterRequests() {
  const user = await requireRolePage("TRANSPORTER");
  const db = getDb();
  let res = await listForTransporter(db, user, { page: 1, limit: 50 });
  // Open requests sort first and are never hidden by the cap.
  if (res.requested > 50) res = await listForTransporter(db, user, { page: 1, limit: Math.min(res.requested, 500) });
  const { rows, total, requested } = res;
  return (
    <RoleShell role="TRANSPORTER" title="Transport requests" userName={user.name}>
      <TransporterRequestsView rows={rows} total={total} requested={requested} />
    </RoleShell>
  );
}
