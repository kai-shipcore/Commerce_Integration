/**
 * Stock as Workbench holds it, read through the Supabase lookup DB.
 *
 * Workbench publishes its tables there as foreign views
 * (`workbench_public.*_view`, `workbench_platform_mirror.*_view`), so the
 * whole stock is one query. Its API lists the same rows 100 at a time.
 *
 * - **Stock is on hand less unsellable** (Taeho, 2026-12-23). Workbench's on
 *   hand is every unit at the warehouse: ShipHero's own on-hand figure plus
 *   the units in non-sellable bins and the ones picked into a tote. Demand
 *   Pilot plans on what can be sold, which is what the ShipHero feed gave it.
 *   Units in a tote stay in: Workbench does not state them apart.
 * - **Available** is Workbench's, as it is.
 * - **Backorder** is not in Workbench's inventory. It comes from its mirror
 *   of ShipHero, through a MAPPED item at a MAPPED warehouse.
 * - **A warehouse whose counts people enter by hand is left out**
 *   (`is_manually_managed`; today Tianhong, the remaining stock in China).
 * - **A SKU with no Workbench master product has no row.**
 * - **A past day is read from Workbench's daily snapshot**
 *   (`inventory_daily_snapshot_view`, `getStockByWarehouseAsOf`): every
 *   inventory row as it stood at the end of that day in Los Angeles (taken at
 *   07:00 UTC the next day), from 2026-12-02. Same figures, same warehouses.
 *   It has no back order: the mirror of ShipHero keeps today's only.
 */

import { getLookupPool } from "@/lib/db/supabase-lookup";
import { inventoryMasterSkuSql } from "@/lib/planning/master-sku";
import {
  ALL_STOCK_WAREHOUSE_KEYS,
  EAST_STOCK_WAREHOUSE_KEYS,
  WEST_STOCK_WAREHOUSE_KEYS,
  WORKBENCH_STOCK_WAREHOUSES,
  sqlTextList,
  workbenchWarehouseKeySql,
} from "./warehouses";

/** One query may wait this long: the views are foreign, and a slow one must not hold the Sync. */
const STATEMENT_TIMEOUT_MS = 60_000;

async function readWithTimeout<T extends Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[] | null> {
  const lookup = getLookupPool();
  if (!lookup) return null;
  const client = await lookup.connect();
  try {
    // A transaction only so the timeout below is this read's alone (SET LOCAL).
    await client.query("BEGIN");
    await client.query(`SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
    const result = await client.query<T>(sql, params);
    return result.rows;
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    client.release();
  }
}

/**
 * Inventory rows as stock lines. `inventory` is the live table or the daily
 * snapshot; the SKU is the product's current one either way, so a day from
 * before a rename is read under the code Demand Pilot has now.
 */
function stockLinesSql(inventory: string, condition = ""): string {
  return `
        SELECT
          mp.sku AS master_sku,
          ${workbenchWarehouseKeySql("w.name")} AS wh,
          GREATEST(COALESCE(i.on_hand, 0) - COALESCE(i.unsellable, 0), 0) AS stock,
          COALESCE(i.available, 0) AS available,
          0 AS backorder
        FROM ${inventory} i
        JOIN workbench_public.master_product_view mp ON mp.id = i.master_product_id
        JOIN workbench_public.warehouse_view w ON w.id = i.warehouse_id
        WHERE NOT w.is_manually_managed${condition}`;
}

/** One row per master SKU from stock lines, in the feed's columns. */
function stockByWarehouseSql(lines: string): string {
  const wh = WORKBENCH_STOCK_WAREHOUSES;
  const west = sqlTextList(WEST_STOCK_WAREHOUSE_KEYS);
  const east = sqlTextList(EAST_STOCK_WAREHOUSE_KEYS);
  const all = sqlTextList(ALL_STOCK_WAREHOUSE_KEYS);
  const stock = (keys: string) => `SUM(CASE WHEN wh IN (${keys}) THEN stock ELSE 0 END)::int`;
  const available = (keys: string) => `SUM(CASE WHEN wh IN (${keys}) THEN available ELSE 0 END)::int`;
  return `
      WITH lines AS (${lines}
      ),
      normalized AS (
        SELECT ${inventoryMasterSkuSql("master_sku")} AS master_sku, wh, stock, available, backorder
        FROM lines
        WHERE master_sku IS NOT NULL AND BTRIM(master_sku) <> ''
      )
      SELECT
        master_sku,
        ${stock(west)} AS west_stock,
        ${stock(east)} AS east_stock,
        ${stock(all)} AS total_stock,
        -SUM(COALESCE(backorder, 0))::int AS back,
        ${available(west)} AS west_available_stock,
        ${available(east)} AS east_available_stock,
        ${stock(`'${wh.fullerton}'`)} AS fullerton_stock,
        ${stock(`'${wh.canary}'`)} AS canary_stock,
        ${stock(`'${wh.ttm}'`)} AS ttm_stock,
        ${stock(`'${wh.ttm_jeff}'`)} AS ttm_jeff_stock,
        ${stock(`'${wh.dream_trans}'`)} AS dream_trans_stock,
        ${stock(`'${wh.linkone}'`)} AS linkone_stock,
        ${available(`'${wh.fullerton}'`)} AS fullerton_available_stock,
        ${available(`'${wh.canary}'`)} AS canary_available_stock,
        ${available(`'${wh.ttm}'`)} AS ttm_available_stock,
        ${available(`'${wh.ttm_jeff}'`)} AS ttm_jeff_available_stock,
        ${available(`'${wh.dream_trans}'`)} AS dream_trans_available_stock,
        ${available(`'${wh.linkone}'`)} AS linkone_available_stock
      FROM normalized
      GROUP BY master_sku
    `;
}

export const WorkbenchStockRepository = {
  /**
   * The stock at the end of one past day, from Workbench's daily snapshot, in
   * the columns of `getStockByWarehouse`. `back` is 0 on every row: the
   * snapshot keeps no back order. No rows for a day Workbench has no snapshot
   * of; null without a lookup connection.
   */
  async getStockByWarehouseAsOf(date: string): Promise<Record<string, unknown>[] | null> {
    return readWithTimeout(
      stockByWarehouseSql(stockLinesSql(
        "workbench_public.inventory_daily_snapshot_view",
        "\n          AND i.snapshot_date = $1::date",
      )),
      [date],
    );
  },

  /**
   * One row per master SKU, in the columns of
   * `DemandPlanningRepository.getInventoryByWarehouse` (the ShipHero feed), so
   * the two can be compared column by column. Null without a lookup connection.
   */
  async getStockByWarehouse(): Promise<Record<string, unknown>[] | null> {
    return readWithTimeout(stockByWarehouseSql(`${stockLinesSql("workbench_public.inventory_view")}
        UNION ALL
        SELECT mp.sku, NULL, 0, 0, wp.backorder
        FROM workbench_platform_mirror.shiphero_warehouse_product_view wp
        JOIN workbench_platform_mirror.shiphero_product_view p ON p.id = wp.product_id
        JOIN workbench_public.external_inventory_item_view e
          ON e.external_product_id = p.shiphero_product_id
         AND e.integration_account_id = wp.integration_account_id
         AND e.mapping_status = 'MAPPED'
        JOIN workbench_public.external_warehouse_view ew
          ON ew.external_warehouse_id = wp.shiphero_warehouse_id
         AND ew.integration_account_id = wp.integration_account_id
         AND ew.mapping_status = 'MAPPED'
        JOIN workbench_public.master_product_view mp ON mp.id = e.master_product_id
        WHERE COALESCE(wp.backorder, 0) <> 0`));
  },

  /**
   * Workbench warehouses that hold stock and are none of the stock columns.
   * The columns are matched by warehouse name, so one renamed or added in
   * Workbench would otherwise drop out of every figure in silence.
   */
  async getWarehousesNotCounted(): Promise<{ warehouse: string; on_hand: number }[]> {
    const rows = await readWithTimeout<{ warehouse: string; on_hand: number }>(`
      SELECT w.name AS warehouse, SUM(COALESCE(i.on_hand, 0))::int AS on_hand
      FROM workbench_public.inventory_view i
      JOIN workbench_public.warehouse_view w ON w.id = i.warehouse_id
      WHERE NOT w.is_manually_managed
        AND i.master_product_id IS NOT NULL
        AND ${workbenchWarehouseKeySql("w.name")} NOT IN (${sqlTextList(ALL_STOCK_WAREHOUSE_KEYS)})
      GROUP BY w.name
      HAVING SUM(COALESCE(i.on_hand, 0)) <> 0
      ORDER BY w.name
    `);
    return rows ?? [];
  },
};
