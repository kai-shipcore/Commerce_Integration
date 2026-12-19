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

/** Workbench's word for the status; null when DP has none from Workbench. */
export function workbenchStatusWord(status: string | null | undefined): string | null {
  if (!status) return null;
  return WORKBENCH_STATUS_WORD[status] ?? status;
}
