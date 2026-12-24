import { getPrimaryPool } from "@/lib/db/primary-db";
import { SYNCED_STOCK_WAREHOUSES, syncedStockByWarehouseSql } from "@/lib/planning/synced-stock";

export type InventoryGroupBy = "warehouse" | "product";

// Single source of truth for valid sort keys — Service validates incoming
// sortBy against this array; Repository's SORT_BY_MAP below maps each key to
// its actual SQL column (the `Record<InventorySortBy, string>` annotation
// there forces it to stay in sync with this list at compile time).
export const INVENTORY_SORT_KEYS = [
  "masterSku",
  "warehouse",
  "warehouseCount",
  "onHand",
  "allocated",
  "available",
  "backorder",
  "createdAt",
] as const;

export type InventorySortBy = (typeof INVENTORY_SORT_KEYS)[number];

export interface InventoryQueryOptions {
  page?: number;
  limit?: number;
  exportAll?: boolean;
  groupBy?: InventoryGroupBy;
  search?: string;
  warehouse?: string;
  sortBy?: InventorySortBy;
  sortOrder?: "asc" | "desc";
}

/**
 * Fully-normalized query params, as resolved by InventoryService before
 * calling the repository. Repository trusts these values as-is — no
 * re-clamping or re-defaulting.
 */
export interface ResolvedInventoryQuery {
  page: number;
  limit: number;
  offset: number;
  exportAll: boolean;
  search: string;
  warehouse: string;
  groupBy: InventoryGroupBy;
  sortBy: InventorySortBy;
  sortOrder: "asc" | "desc";
}

export interface InventoryRow {
  masterSku: string;
  onHand: number;
  allocated: number;
  available: number;
  /** The SKU's back order. Null on a warehouse row: it is kept per SKU. */
  backorder: number | null;
  warehouse: string | null;
  warehouseCount?: number;
  /** When the Demand Planning Sync last wrote this SKU's stock. */
  createdAt: string | null;
}

export interface InventoryQueryResult {
  rows: InventoryRow[];
  totalRows: number;
  totalProducts: number;
  totalWarehouses: number;
  totals: {
    onHand: number;
    allocated: number;
    available: number;
    backorder: number;
  };
  warehouses: string[];
}

const SORT_BY_MAP: Record<InventorySortBy, string> = {
  masterSku: "master_sku",
  warehouse: "warehouse",
  warehouseCount: "warehouse_count",
  onHand: "on_hand",
  allocated: "allocated",
  available: "available",
  backorder: "backorder",
  createdAt: "created_at",
};

/**
 * Pure data access for the Inventory page: stock by SKU and warehouse as the
 * last Demand Planning Sync wrote it (`planning/synced-stock.ts`), which is
 * Workbench's stock (Taeho, 2026-12-23). It used to read the ShipHero feed in
 * the lookup DB (`ecommerce_data.coverland_inventory_by_warehouse`).
 *
 * - A warehouse row is listed when it holds anything; a product when it holds
 *   anything or has a back order.
 * - Allocated is on hand less available.
 * - Back order is the SKU's, so warehouse rows carry none.
 *
 * Caching is a Service-layer concern (see inventory/service.ts).
 */
export const InventoryRepository = {
  async queryStock(resolved: ResolvedInventoryQuery): Promise<InventoryQueryResult> {
    const pool = getPrimaryPool();

    const { limit, offset, search, warehouse, groupBy, exportAll } = resolved;
    const sortColumn = SORT_BY_MAP[resolved.sortBy];
    const sortOrderSql = resolved.sortOrder === "desc" ? "DESC" : "ASC";

    const filters: string[] = [];
    const params: Array<string | number> = [];

    if (search) {
      params.push(`%${search}%`);
      filters.push(`master_sku ILIKE $${params.length}`);
    }

    if (warehouse && warehouse !== "all") {
      params.push(warehouse);
      filters.push(`warehouse = $${params.length}`);
    }

    const whereClause = filters.length > 0 ? `WHERE ${filters.join(" AND ")}` : "";

    // A SKU with a back order and no stock is a product only with no warehouse
    // chosen: under one warehouse it holds nothing there.
    const warehouseChosen = Boolean(warehouse && warehouse !== "all");
    const backorderOnlySql = warehouseChosen ? "" : " OR MAX(backorder) <> 0";

    // `stock`: every SKU and warehouse that passes the filters, zeros included.
    // `held`: the warehouse rows that hold anything. `products`: one row per
    // SKU that holds anything or has a back order.
    const withSql = `
      WITH stock AS (
        SELECT * FROM (${syncedStockByWarehouseSql()}) every_row
        ${whereClause}
      ),
      held AS (
        SELECT * FROM stock WHERE on_hand <> 0 OR available <> 0
      ),
      products AS (
        SELECT
          master_sku,
          SUM(on_hand)::int AS on_hand,
          SUM(on_hand - available)::int AS allocated,
          SUM(available)::int AS available,
          MAX(backorder)::int AS backorder,
          (COUNT(*) FILTER (WHERE on_hand <> 0 OR available <> 0))::int AS warehouse_count,
          MAX(synced_at) AS created_at
        FROM stock
        GROUP BY master_sku
        HAVING SUM(ABS(on_hand)) <> 0 OR SUM(ABS(available)) <> 0${backorderOnlySql}
      )`;

    const paginationParams = [...params];
    if (!exportAll) {
      paginationParams.push(limit);
      paginationParams.push(offset);
    }
    const pageSql = exportAll ? "" : `LIMIT $${paginationParams.length - 1} OFFSET $${paginationParams.length}`;

    const [summaryResult, result] = await Promise.all([
      pool.query<{
        total_rows: string;
        total_products: string;
        total_warehouses: string;
        total_on_hand: string | null;
        total_allocated: string | null;
        total_available: string | null;
        total_backorder: string | null;
      }>(
        `${withSql}
        SELECT
          (SELECT COUNT(*) FROM held)::text AS total_rows,
          (SELECT COUNT(*) FROM products)::text AS total_products,
          (SELECT COUNT(DISTINCT warehouse) FROM held)::text AS total_warehouses,
          (SELECT COALESCE(SUM(on_hand), 0) FROM held)::text AS total_on_hand,
          (SELECT COALESCE(SUM(on_hand - available), 0) FROM held)::text AS total_allocated,
          (SELECT COALESCE(SUM(available), 0) FROM held)::text AS total_available,
          (SELECT COALESCE(SUM(backorder), 0) FROM products)::text AS total_backorder`,
        params,
      ),
      groupBy === "product"
        ? pool.query<{
            master_sku: string;
            on_hand: number | null;
            allocated: number | null;
            available: number | null;
            backorder: number | null;
            warehouse_count: number | string;
            created_at: Date | string | null;
          }>(
            `${withSql}
            SELECT master_sku, on_hand, allocated, available, backorder, warehouse_count, created_at
            FROM products
            ORDER BY ${sortColumn} ${sortOrderSql}, master_sku ASC
            ${pageSql}`,
            paginationParams,
          )
        : pool.query<{
            master_sku: string;
            on_hand: number | null;
            allocated: number | null;
            available: number | null;
            backorder: number | null;
            warehouse: string | null;
            created_at: Date | string | null;
          }>(
            `${withSql}
            SELECT
              master_sku,
              on_hand,
              (on_hand - available) AS allocated,
              available,
              NULL::int AS backorder,
              warehouse,
              synced_at AS created_at
            FROM held
            ORDER BY ${sortColumn} ${sortOrderSql}, master_sku ASC, warehouse ASC
            ${pageSql}`,
            paginationParams,
          ),
    ]);

    const summary = summaryResult.rows[0];

    return {
      rows: result.rows.map((row) => ({
        masterSku: row.master_sku,
        onHand: row.on_hand ?? 0,
        allocated: row.allocated ?? 0,
        available: row.available ?? 0,
        backorder: "warehouse" in row ? null : row.backorder ?? 0,
        warehouse: "warehouse" in row ? row.warehouse : null,
        warehouseCount: "warehouse_count" in row ? Number(row.warehouse_count ?? 0) : undefined,
        createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
      })),
      totalRows: Number(summary?.total_rows ?? 0),
      totalProducts: Number(summary?.total_products ?? 0),
      totalWarehouses: Number(summary?.total_warehouses ?? 0),
      totals: {
        onHand: Number(summary?.total_on_hand ?? 0),
        allocated: Number(summary?.total_allocated ?? 0),
        available: Number(summary?.total_available ?? 0),
        backorder: Number(summary?.total_backorder ?? 0),
      },
      // The warehouses the Sync keeps stock for, whether or not one holds any.
      warehouses: SYNCED_STOCK_WAREHOUSES.map((entry) => entry.name),
    };
  },
};
