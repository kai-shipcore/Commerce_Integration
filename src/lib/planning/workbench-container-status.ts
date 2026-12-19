// A container's status as Workbench shows it (planning team, 2026-12-18: the
// screens show Workbench's status as it is). `fc_containers.workbench_status`
// holds it once the container has been saved or read through Workbench; the
// four DP steps in `status` are what the calculations count.

/** The words Workbench's own screens use. */
export const WORKBENCH_STATUS_WORD: Record<string, string> = {
  DRAFT: "Draft",
  PURCHASE_ORDER_SENT: "Purchase Order Sent",
  CONTAINER_LIST_SENT: "Container List Sent",
  PACKING_LIST_CONFIRMED: "Packing List Confirmed",
  CARGO_LOADED: "Loaded",
  IN_TRANSIT: "Shipped",
  ARRIVED: "Arrived",
  RECEIVING: "Receiving",
  RECEIVED: "Received",
  CANCELLED: "Cancelled",
};

/**
 * Why Workbench will not take the container one DP step back, or null when it
 * will. A container never returns to Draft there, and one being received or
 * received is past the point of going back to Shipped.
 */
export function workbenchRevertBlock(
  workbenchStatus: string | null | undefined,
  revertTo: string | undefined,
): "draft" | "receiving" | "cancelled" | null {
  if (!workbenchStatus || !revertTo) return null;
  if (workbenchStatus === "CANCELLED") return "cancelled";
  if (workbenchStatus === "RECEIVING" || workbenchStatus === "RECEIVED") return "receiving";
  if (revertTo === "draft") return "draft";
  return null;
}

const STEP_ORDER = ["draft", "final-list-sent", "packing-list-received", "complete"];

/**
 * Why Workbench will not take the container from one DP step to another, or
 * null when it will. Unlike `workbenchRevertBlock` the move can be any number
 * of steps, in either direction, as the bulk status change makes them.
 */
export function workbenchStepBlock(
  workbenchStatus: string | null | undefined,
  from: string,
  to: string,
): "draft" | "receiving" | "cancelled" | null {
  if (!workbenchStatus) return null;
  if (workbenchStatus === "CANCELLED") return "cancelled";
  if (STEP_ORDER.indexOf(to) >= STEP_ORDER.indexOf(from)) return null;
  return workbenchRevertBlock(workbenchStatus, to);
}

/** Where Workbench puts a container when DP moves it to one of its steps. */
const WORKBENCH_STATUS_FOR_STEP: Record<string, string> = {
  "final-list-sent": "CARGO_LOADED",
  "packing-list-received": "IN_TRANSIT",
  complete: "ARRIVED",
};

/**
 * Workbench's word for the step a status change moves a container to, or null
 * when the change stays in DP: a container Workbench never had, other than a
 * draft, whose first step past Draft makes it there.
 */
export function workbenchStepWord(
  workbenchStatus: string | null | undefined,
  from: string,
  to: string,
): string | null {
  if (!workbenchStatus && from !== "draft") return null;
  // Workbench keeps a container it is receiving as it is when DP sets it complete.
  if (to === "complete" && (workbenchStatus === "RECEIVING" || workbenchStatus === "RECEIVED")) {
    return workbenchStatusWord(workbenchStatus);
  }
  const target = WORKBENCH_STATUS_FOR_STEP[to];
  return target ? workbenchStatusWord(target) : null;
}

/** Workbench's word for the status; null when DP has none from Workbench. */
export function workbenchStatusWord(status: string | null | undefined): string | null {
  if (!status) return null;
  return WORKBENCH_STATUS_WORD[status] ?? status;
}
