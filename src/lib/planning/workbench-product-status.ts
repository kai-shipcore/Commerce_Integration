/**
 * A SKU's status, in Demand Pilot's words and in Workbench's.
 *
 * Workbench's master product is where a SKU and its status are kept (Taeho,
 * 2026-12-21). It holds two statuses: whether more is made (production:
 * In Production / On Hold / Discontinued) and whether stock may be sold
 * (sales: Sellable / Blocked). Demand Pilot holds Active / Inactive and a
 * lifecycle mark (Hold / Discontinued / TBD). The two map as Taeho set them:
 *
 * | Demand Pilot              | Workbench                 |
 * |---------------------------|---------------------------|
 * | Active, no mark           | In Production + Sellable  |
 * | Active, Hold              | On Hold + Sellable        |
 * | Active, Discontinued, TBD | Discontinued + Sellable   |
 * | Inactive                  | Discontinued + Blocked    |
 *
 * - **TBD and Discontinued are one status in Workbench.** Read back, a SKU
 *   marked TBD here keeps TBD; any other reads Discontinued.
 * - **Only Discontinued + Blocked is Inactive.** A Blocked product that is
 *   still made or on hold stays Active here, with its production mark.
 * - Part / SWC / Original in `fc_products.sales_status` are classes, not
 *   statuses: nothing here writes or clears them, except that a lifecycle
 *   mark set over one replaces it, as it always did.
 */

export type WorkbenchProductionStatus = "IN_PRODUCTION" | "ON_HOLD" | "DISCONTINUED";
export type WorkbenchSalesStatus = "SELLABLE" | "BLOCKED";

export type WorkbenchProductStatus = {
  productionStatus: WorkbenchProductionStatus;
  salesStatus: WorkbenchSalesStatus;
};

export const LIFECYCLE_MARKS = ["Hold", "Discontinued", "TBD"] as const;

/** The Workbench statuses a Demand Pilot status and lifecycle mark stand for. */
export function workbenchStatusFor(
  status: "active" | "inactive",
  salesStatus: string | null | undefined,
): WorkbenchProductStatus {
  if (status === "inactive") return { productionStatus: "DISCONTINUED", salesStatus: "BLOCKED" };
  if (salesStatus === "Hold") return { productionStatus: "ON_HOLD", salesStatus: "SELLABLE" };
  if (salesStatus === "Discontinued" || salesStatus === "TBD") {
    return { productionStatus: "DISCONTINUED", salesStatus: "SELLABLE" };
  }
  return { productionStatus: "IN_PRODUCTION", salesStatus: "SELLABLE" };
}

/** `status` for a Workbench product, as SQL over its two status columns. */
export function dpStatusSql(production: string, sales: string): string {
  return `(CASE WHEN ${production} = 'DISCONTINUED' AND ${sales} = 'BLOCKED' THEN 'inactive' ELSE 'active' END)`;
}

/**
 * `sales_status` for a Workbench product, as SQL: its lifecycle mark set or
 * cleared, anything else in the column left as it is. An Inactive SKU keeps
 * whatever mark it had, so setting it Active again brings the mark back.
 */
export function dpSalesStatusSql(production: string, sales: string, current: string): string {
  const marks = LIFECYCLE_MARKS.map((mark) => `'${mark}'`).join(", ");
  return `(CASE
    WHEN ${production} = 'DISCONTINUED' AND ${sales} = 'BLOCKED' THEN ${current}
    WHEN ${production} = 'ON_HOLD' THEN 'Hold'
    WHEN ${production} = 'DISCONTINUED' THEN CASE WHEN ${current} = 'TBD' THEN 'TBD' ELSE 'Discontinued' END
    WHEN ${current} IN (${marks}) THEN NULL
    ELSE ${current}
  END)`;
}
