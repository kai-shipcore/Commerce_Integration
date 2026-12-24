/**
 * Data access for the Inventory Management page: warehouse stock per master
 * SKU, as the last Demand Planning Sync wrote it.
 *
 * Read from `fc_stats` (`planning/synced-stock.ts`), so the page shows the
 * same stock as Demand Planning: Workbench's (Taeho, 2026-12-23). It used to
 * read the ShipHero feed live, and could show stock Demand Planning read as 0.
 */

import { getPrimaryPool } from "@/lib/db/primary-db";
import { syncedStockByWarehouseSql } from "@/lib/planning/synced-stock";

export interface WarehouseStockRow {
  master_sku: string;
  warehouse: string;
  on_hand: number;
  available: number;
}

export interface SyncedWarehouseStock {
  rows: WarehouseStockRow[];
  /** When the Sync last wrote stock, ISO. Null when it has written none. */
  syncedAt: string | null;
}

export const InventoryManagementRepository = {
  /** One row per (SKU, warehouse) that holds anything. */
  async getStockBySkuAndWarehouse(): Promise<SyncedWarehouseStock> {
    const pool = getPrimaryPool();
    const [stock, synced] = await Promise.all([
      pool.query<WarehouseStockRow>(`
        SELECT master_sku, warehouse, on_hand, available
          FROM (${syncedStockByWarehouseSql()}) stock
         WHERE on_hand <> 0 OR available <> 0
      `),
      pool.query<{ synced_at: Date | string | null }>(
        `SELECT MAX(calculated_at) AS synced_at FROM shipcore.fc_stats`,
      ),
    ]);
    const syncedAt = synced.rows[0]?.synced_at ?? null;
    return {
      rows: stock.rows,
      syncedAt: syncedAt instanceof Date ? syncedAt.toISOString() : syncedAt,
    };
  },
};
