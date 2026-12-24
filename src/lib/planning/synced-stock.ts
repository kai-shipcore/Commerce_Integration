/**
 * The stock the last Demand Planning Sync wrote, one row per SKU and warehouse.
 *
 * `fc_stats` holds Workbench's stock as the Sync read it (see "Stock is
 * Workbench's" in CLAUDE.md), in one pair of columns per warehouse. The pages
 * that list stock by warehouse read it here, so they show what Demand Planning
 * shows and open at once: reading Workbench itself takes about ten seconds
 * (Taeho, 2026-12-23).
 *
 * - `fc_stats` and `fc_stats_custom` hold the same stock; this reads `fc_stats`.
 * - Stock is on hand less unsellable. Allocated is not stored: it is on hand
 *   less available, which held on every one of Workbench's 61,122 inventory
 *   rows on 2026-12-23.
 * - Back order is kept per SKU, not per warehouse, as a negative number.
 * - Fixed merges (`MASTER_SKU_REMAP`) are already in the numbers: the Sync
 *   writes a source SKU's stock under its target.
 */

/** The warehouses the Sync keeps a column for, under Demand Pilot's names. */
export const SYNCED_STOCK_WAREHOUSES = [
  { name: "Fullerton", onHand: "fullerton_stock", available: "fullerton_available_stock" },
  { name: "Canary", onHand: "canary_stock", available: "canary_available_stock" },
  { name: "Dream Trans", onHand: "dream_trans_stock", available: "dream_trans_available_stock" },
  { name: "Linkone", onHand: "linkone_stock", available: "linkone_available_stock" },
  { name: "TTM Group", onHand: "ttm_stock", available: "ttm_available_stock" },
  { name: "TTM Group Jefferson", onHand: "ttm_jeff_stock", available: "ttm_jeff_available_stock" },
] as const;

/**
 * A SELECT giving `master_sku, warehouse, on_hand, available, backorder,
 * synced_at` for every SKU and each of the six warehouses, zeros included.
 * `backorder` is the SKU's, as a positive number, repeated on each of its rows.
 */
export function syncedStockByWarehouseSql(): string {
  const values = SYNCED_STOCK_WAREHOUSES
    .map((warehouse) => `('${warehouse.name}', COALESCE(s.${warehouse.onHand}, 0), COALESCE(s.${warehouse.available}, 0))`)
    .join(",\n        ");
  return `
    SELECT s.master_sku,
           w.warehouse,
           w.on_hand::int    AS on_hand,
           w.available::int  AS available,
           ABS(COALESCE(s.back, 0))::int AS backorder,
           s.calculated_at   AS synced_at
      FROM shipcore.fc_stats s
     CROSS JOIN LATERAL (VALUES
        ${values}
     ) AS w(warehouse, on_hand, available)`;
}
