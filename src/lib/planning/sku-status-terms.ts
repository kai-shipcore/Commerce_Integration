/**
 * A SKU's status in Workbench's words, which are the words every Demand Pilot
 * screen shows (Taeho, 2026-12-24).
 *
 * Workbench keeps two statuses on a master product:
 *
 * - **Production Status**: In Production / On Hold / Discontinued.
 * - **Sales Status**: Sellable / Blocked.
 *
 * Demand Pilot still stores them the way it always has, in
 * `fc_products.status` (active / inactive) and a lifecycle mark in
 * `fc_products.sales_status` (Hold / Discontinued). This file is where the two
 * meet, so no screen spells a status on its own:
 *
 * | Stored                      | Production Status | Sales Status |
 * |-----------------------------|-------------------|--------------|
 * | active, no mark             | In Production     | Sellable     |
 * | active, Hold                | On Hold           | Sellable     |
 * | active, Discontinued        | Discontinued      | Sellable     |
 * | inactive (any mark)         | Discontinued      | Blocked      |
 *
 * - **"Sales Status" used to name the lifecycle mark** (Hold / Discontinued /
 *   TBD) here. It is Workbench's Sellable / Blocked now, and the mark is the
 *   Production Status.
 * - **TBD is gone.** Workbench has no such status: a SKU marked TBD was
 *   Discontinued there all along. A stored TBD reads Discontinued, and the
 *   Sync writes it as Discontinued.
 * - **Blocked is always Discontinued here.** Workbench can also hold a
 *   product that is Blocked and still In Production or On Hold; Demand Pilot
 *   keeps that one Sellable with its production status (none on 2026-12-24).
 *
 * No DB or React imports, so the server and the browser both use it.
 */

export const PRODUCTION_STATUS_LABELS = ["In Production", "On Hold", "Discontinued"] as const;
export type ProductionStatusLabel = (typeof PRODUCTION_STATUS_LABELS)[number];

export const SALES_STATUS_LABELS = ["Sellable", "Blocked"] as const;
export type SalesStatusLabel = (typeof SALES_STATUS_LABELS)[number];

/** Workbench's word for a stored lifecycle mark. Anything else is no mark. */
export function lifecycleMarkLabel(mark: string | null | undefined): ProductionStatusLabel {
  if (mark === "Hold") return "On Hold";
  if (mark === "Discontinued" || mark === "TBD") return "Discontinued";
  return "In Production";
}

/** Production Status of a SKU, from what Demand Pilot stores. */
export function productionStatusLabel(
  status: string | null | undefined,
  mark: string | null | undefined,
): ProductionStatusLabel {
  return status === "inactive" ? "Discontinued" : lifecycleMarkLabel(mark);
}

/** Sales Status of a SKU, from what Demand Pilot stores. */
export function salesStatusLabel(status: string | null | undefined): SalesStatusLabel {
  return status === "inactive" ? "Blocked" : "Sellable";
}

const key = (value: unknown) => String(value ?? "").toLowerCase().replace(/[^a-z]/g, "");

/**
 * A typed Sales Status as the stored `status`: Sellable / Blocked, or the old
 * active / inactive of files made before 2026-12-24. Undefined for anything else.
 */
export function parseSalesStatusLabel(value: unknown): "active" | "inactive" | undefined {
  const text = key(value);
  if (text === "sellable" || text === "active") return "active";
  if (text === "blocked" || text === "inactive") return "inactive";
  return undefined;
}

/** True for a cell that says In Production: the lifecycle mark is to be cleared. */
export function isInProductionLabel(value: unknown): boolean {
  return key(value) === "inproduction";
}
