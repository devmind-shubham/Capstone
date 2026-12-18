import type { DeploymentStatus } from "../api/client";

const LABEL: Record<DeploymentStatus, string> = {
  in_progress: "in progress",
  succeeded: "succeeded",
  failed: "failed",
  reverted: "reverted automatically",
  rolled_back: "rolled back",
};

export default function StatusBadge({ status }: { status: DeploymentStatus }) {
  return <span className={`badge badge-${status}`}>{LABEL[status]}</span>;
}
