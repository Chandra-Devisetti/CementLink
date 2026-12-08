import { RoleShell } from "@/components/role-shell";
import { requireRolePage } from "@/server/auth/guards";

export const dynamic = "force-dynamic";

export default async function TransporterRequests() {
  const user = await requireRolePage("TRANSPORTER");
  return (
    <RoleShell role="TRANSPORTER" title="Transport requests" userName={user.name}>
      <p className="rounded-card border border-border bg-surface p-4">
        No transport requests yet. When a distributor sends you one, it will show up here for you to accept or reject.
      </p>
    </RoleShell>
  );
}
