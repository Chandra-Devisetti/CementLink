import { Ban, CheckCircle2, Clock, XCircle } from "lucide-react";
import type { TransportStatus } from "@/server/db/schema";
import { cn } from "./ui";

const BADGE: Record<TransportStatus, { label: string; cls: string; Icon: typeof Clock }> = {
  REQUESTED: { label: "Requested", cls: "border-info text-info", Icon: Clock },
  ACCEPTED: { label: "Accepted", cls: "border-primary text-primary", Icon: CheckCircle2 },
  REJECTED: { label: "Rejected", cls: "border-danger text-danger", Icon: XCircle },
  CANCELLED: { label: "Cancelled", cls: "border-border text-muted line-through", Icon: Ban },
};

/** Icon + text + colour, never colour alone. */
export function TransportStatusBadge({ status }: { status: TransportStatus }) {
  const { label, cls, Icon } = BADGE[status];
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-input border px-2 py-0.5 text-xs font-semibold", cls)}>
      <Icon aria-hidden className="h-3.5 w-3.5" />
      {label}
    </span>
  );
}
