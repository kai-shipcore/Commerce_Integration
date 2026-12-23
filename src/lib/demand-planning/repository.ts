/**
 * Pure data access for the Demand Planning domain: the dashboard read
 * pipeline (shipcore.fc_stats/fc_stats_custom joined with containers,
 * available stock, and velocity snapshots) and the stats-refresh write
 * pipeline (inventory sync, OOS episode tracking, sales velocity
 * recompute). Raw SQL only — no Prisma models for these tables.
 *
 * The dashboard route has no request-scoped mutations (read + Redis cache
 * only) and stats/refresh never wrapped its steps in a DB transaction
 * (each step is independently idempotent/re-runnable) — neither is changed
 * here, so no withTransaction helper exists in this domain.
 */

import { FBA_CHANNELS_SQL } from "@/lib/velocity/channels";
import type { Pool } from "pg";
import { getPrimaryPool } from "@/lib/db/primary-db";
import { getLookupPool } from "@/lib/db/supabase-lookup";
import { inventoryMasterSkuSql, partMasterSkuSql } from "@/lib/planning/master-sku";
import { carCoverSkuSql, steeringWheelSkuSql } from "@/lib/planning/sku-format";
import type { ColorReferenceRule, ColorRuleCategory } from "@/lib/planning/reference-sales";

function primary(): Pool {
  return getPrimaryPool();
}

// ─── Dashboard read types ───────────────────────────────────────────────

export interface ContainerHeaderRow {
  id: number;
  name: string;
  eta: string;
  cbm_cap: number;
  status: string;
  /** Workbench's own status; null until the container is saved or read through Workbench. */
  workbench_status: string | null;
}

export interface ContainerOtherCbmRow {
  container_id: number;
  other_cbm: number;
}

export interface ContainerCategoryRow {
  container_id: number;
  category_code: string;
}

export interface AvailStockRow {
  master_sku: string;
  source_type: string;
  total_qty: string;
}

export interface CrossRow {
  item_id: number;
  sku: string;
  container_name: string;
  inbound_qty: number;
  allocated_remaining_qty: number;
  avail_qty: number;
  cbm_unit: number;
  cbm: number;
  eta: string | null;
  open_orders: null;
  est_sales: null;
  backorder: null;
  inv_life: null;
  est_sod: null;
  plan_sod: null;
}

/** A Con. Qty cell showing a typed 0. See fc_container_zero_marks. */
export interface ZeroMarkRow {
  sku: string;
  container_name: string;
  eta: string | null;
}

export type VelRow = {
  master_sku: string;
  west_90d: number; west_60d: number; west_30d: number;
  west_15d: number; west_7d: number; west_30d_pre: number;
  east_90d: number; east_60d: number; east_30d: number;
  east_15d: number; east_7d: number; east_30d_pre: number;
  avg_daily_real: number; avg_daily_prev: number;
  east_avg_real: number; east_avg_prev: number;
  fba_avg_real: number; fba_avg_prev: number;
  fba_90d: number; fba_60d: number; fba_30d: number; fba_15d: number; fba_7d: number; fba_30d_pre: number;
};

export type InventorySnapshotRow = {
  master_sku: string;
  /** The day the returned quantities were last observed — at or before the
   *  requested as-of date, and often well before it (see the change-log note
   *  on getInventorySnapshotAsOf). */
  snapshot_date: string;
  available_stock: number;
  /** Positive count of units on back order. fc_stats stores this negated, as
   *  `back`, so the service flips the sign when it overrides. */
  backorder: number;
};

export type InventoryHistoryCoverage = { min_date: string | null; max_date: string | null };

const INVENTORY_COVERAGE_TTL_MS = 6 * 60 * 60 * 1000;
let inventoryCoverageCache: { value: InventoryHistoryCoverage | null; expiresAt: number } | null = null;

export type DashboardCategoryCode = "SC" | "CC" | "FM" | "AC" | "SWC";

export interface DashboardFilters {
  mode: "link" | "custom";
  /** The categories the dashboard is scoped to, or null for every category.
   *  A list rather than one code because the picker groups categories that
   *  are always wanted together (Car Cover with SWC and Accessories). */
  categoryCodes: DashboardCategoryCode[] | null;
  inboundStatuses: string;
}

// Mirrors the home-stats pattern: rows count if fc_products matches OR
// (no fc_products row AND SKU pattern matches) — keeps the planning grid's
// per-category counts aligned with the home dashboard's.
function categoryParamsFor(categoryCodes: DashboardFilters["categoryCodes"]): string[][] {
  return categoryCodes?.length ? [categoryCodes] : [];
}

// Rows count if fc_products matches OR (no fc_products row AND the SKU pattern
// matches), which keeps the planning grid's per-category counts aligned with
// the home dashboard's. Only SC/CC/FM have a pattern to fall back on; the rest
// are matched by their stored code alone.
const CATEGORY_PATTERN_FALLBACK: Partial<Record<DashboardCategoryCode, string>> = {
  SC: `(UPPER(s.master_sku) LIKE 'CA-SC-%' OR UPPER(s.master_sku) LIKE 'CL-SC-%')`,
  CC: carCoverSkuSql("s.master_sku"),
  FM: `(UPPER(s.master_sku) LIKE 'CA-FM-%' OR 'FM' = ANY(string_to_array(UPPER(s.master_sku), '-')))`,
};

function productCategoryWhere(categoryCodes: DashboardFilters["categoryCodes"]): string {
  if (!categoryCodes?.length) return "";
  const patterns = categoryCodes
    .map((code) => CATEGORY_PATTERN_FALLBACK[code])
    .filter((pattern): pattern is string => Boolean(pattern));
  const fallback = patterns.length
    ? ` OR (p.category_code IS NULL AND (${patterns.join(" OR ")}))`
    : "";
  return `(UPPER(p.category_code) = ANY($1::text[])${fallback})`;
}

// Only SKUs that are Active in SKU Master reach the planning grid, and so every
// automatic order calculation, which only sees the grid's rows. A stats row with
// no fc_products row is left out as well: fc_stats rows are never deleted, so a
// SKU that has since left the source data stays there with zero sales and stock,
// and nobody can deactivate what SKU Master does not list (planning team,
// 2026-11-18: CA-FM-80-FM14483-NEW and two more, stats rows from June / July).
// A SKU new to the data is not lost by this: the Sync's backfill gives it an
// active fc_products row in the same run.
const ACTIVE_PRODUCT_ONLY = `p.status = 'active'::shipcore.fc_product_status`;

function statsRowsWhere(categoryCodes: DashboardFilters["categoryCodes"]): string {
  const conditions = [ACTIVE_PRODUCT_ONLY, productCategoryWhere(categoryCodes)].filter(Boolean);
  return `WHERE ${conditions.join(" AND ")}`;
}

// Which velocity lane a category reads from in link mode: Car Cover, Floor Mat
// and SWC are planned off custom-order velocity, everything else off link.
const CUSTOM_VELOCITY_CATEGORIES = new Set<DashboardCategoryCode>(["CC", "FM", "SWC"]);

function statsSourceSql(mode: "link" | "custom", categoryCodes: DashboardFilters["categoryCodes"]): string {
  if (mode === "custom") return "shipcore.fc_stats_custom";
  if (categoryCodes?.length) {
    if (categoryCodes.every((code) => CUSTOM_VELOCITY_CATEGORIES.has(code))) return "shipcore.fc_stats_custom";
    if (categoryCodes.every((code) => !CUSTOM_VELOCITY_CATEGORIES.has(code))) return "shipcore.fc_stats";
  }
  // A mix (the picker's Car Cover group pairs CC and SWC with Accessories) or
  // no filter at all: each row still comes from its own category's lane.
  return `(
      SELECT s.* FROM shipcore.fc_stats_custom s
      WHERE EXISTS (
        SELECT 1 FROM shipcore.fc_products p
        WHERE p.master_sku = s.master_sku AND p.category_code IN ('CC', 'FM', 'SWC')
      )
      UNION ALL
      SELECT s.* FROM shipcore.fc_stats s
      WHERE NOT EXISTS (
        SELECT 1 FROM shipcore.fc_products p
        WHERE p.master_sku = s.master_sku AND p.category_code IN ('CC', 'FM', 'SWC')
      )
    )`;
}

export const DemandPlanningRepository = {
  // ─── Dashboard reads ──────────────────────────────────────────────

  // Which containers are columns is the container's own product type setting
  // (fc_containers.product_types), not what it holds. It used to be "holds a
  // SKU of this category, or holds nothing", which put every empty container
  // on every category (planning team, 2026-12-01). A container with no
  // setting yet still shows everywhere, so nothing disappears before it is
  // set. The setting always includes the type of every SKU the container
  // holds (ContainerPlanningRepository.saveProductTypes), so a quantity is
  // never left without its column: the chain is computed over the columns.
  async getContainerHeaders(categoryCodes: DashboardFilters["categoryCodes"]): Promise<ContainerHeaderRow[]> {
    const categoryParams = categoryParamsFor(categoryCodes);
    const result = await primary().query<ContainerHeaderRow>(`
      SELECT
        id::int                   AS id,
        container_number          AS name,
        eta_date::text            AS eta,
        cbm_capacity::float8      AS cbm_cap,
        status,
        workbench_status
      FROM shipcore.fc_containers
      WHERE status NOT IN ('complete', 'cancelled')
        ${categoryCodes?.length ? `AND (
          product_types = '{}'
          OR product_types && $1::text[]
        )` : ""}
      ORDER BY
        eta_date NULLS LAST,
        id
    `, categoryParams);
    return result.rows;
  },

  async getStatsRows(filters: DashboardFilters): Promise<Record<string, unknown>[]> {
    const categoryCodes = filters.categoryCodes;
    const categoryParams = categoryParamsFor(categoryCodes);
    const categoryWhere = categoryCodes?.length ? "AND p.category_code = ANY($1::text[])" : "";
    const statsSource = statsSourceSql(filters.mode, categoryCodes);

    const result = await primary().query(`
      SELECT
        s.master_sku                                          AS sku,
      COALESCE(agg.total_inbound_qty, 0)::int              AS total_inbound_qty,
      agg.containers_list,
      agg.next_eta,
      agg.cbm_unit,
      completed.latest_container,
      completed.latest_eta,
      completed.latest_qty,
      -- SKU Master's Original/Custom (sales_type_override) ranks above the
      -- value the Sync derives from orders (s.sales_status), as it does on
      -- the SKU Master page. It was not read here at all, so a SKU set to
      -- Original there stayed Custom on this grid whatever was synced
      -- (planning team, 2026-12-16: 889 floor mats). A lifecycle status
      -- (Hold, Discontinued, TBD, SWC) still wins; a legacy 'Original' /
      -- 'Custom' left in p.sales_status does not.
      COALESCE(
        CASE WHEN p.sales_status NOT IN ('Original', 'Custom') THEN p.sales_status END,
        CASE WHEN ${partMasterSkuSql("s.master_sku")} THEN 'Part' END,
        p.sales_type_override,
        p.sales_status,
        s.sales_status,
        'Original'
      )                                                     AS sales_status,
      p.floor_mat_type                                     AS floor_mat_type,
      p.category_code                                      AS category_code,
      COALESCE(p.cbm_per_unit, 0)::float8                  AS cbm_per_unit,
      p.memo                                               AS memo,
      COALESCE(p.case_qty, 1)::int                          AS case_qty,
      COALESCE(p.moq, 1)::int                              AS moq,
      COALESCE(p.order_multiple, p.moq, 1)::int            AS order_multiple,
      COALESCE(s.back,                   0)::int            AS back,
      COALESCE(s.west_stock,             0)::int            AS west_stock,
      COALESCE(s.east_stock,             0)::int            AS east_stock,
      COALESCE(s.west_available_stock,   0)::int            AS west_available_stock,
      COALESCE(s.east_available_stock,   0)::int            AS east_available_stock,
      COALESCE(s.transit_stock,          0)::int            AS transit_stock,
      COALESCE(s.fullerton_stock,           0)::int            AS fullerton_stock,
      COALESCE(s.canary_stock,             0)::int            AS canary_stock,
      COALESCE(s.ttm_stock,                0)::int            AS ttm_stock,
      COALESCE(s.ttm_jeff_stock,           0)::int            AS ttm_jeff_stock,
      COALESCE(s.dream_trans_stock,        0)::int            AS dream_trans_stock,
      COALESCE(s.linkone_stock,            0)::int            AS linkone_stock,
      COALESCE(s.fullerton_available_stock, 0)::int           AS fullerton_available_stock,
      COALESCE(s.canary_available_stock,    0)::int           AS canary_available_stock,
      COALESCE(s.ttm_available_stock,       0)::int           AS ttm_available_stock,
      COALESCE(s.ttm_jeff_available_stock,  0)::int           AS ttm_jeff_available_stock,
      COALESCE(s.dream_trans_available_stock, 0)::int         AS dream_trans_available_stock,
      COALESCE(s.linkone_available_stock,   0)::int           AS linkone_available_stock,
      (COALESCE(s.west_available_stock, 0) + COALESCE(s.east_available_stock, 0) + COALESCE(s.transit_stock, 0))::int AS total_stock,
      'available'                                           AS stock_mode,
      COALESCE(s.west_90d,       0)::float8                AS west_90d,
      COALESCE(s.west_60d,       0)::float8                AS west_60d,
      COALESCE(s.west_30d,       0)::float8                AS west_30d,
      COALESCE(s.west_15d,       0)::float8                AS west_15d,
      COALESCE(s.west_7d,        0)::float8                AS west_7d,
      COALESCE(s.west_30d_pre,   0)::float8                AS west_30d_pre,
      COALESCE(s.east_90d,       0)::float8                AS east_90d,
      COALESCE(s.east_60d,       0)::float8                AS east_60d,
      COALESCE(s.east_30d,       0)::float8                AS east_30d,
      COALESCE(s.east_15d,       0)::float8                AS east_15d,
      COALESCE(s.east_7d,        0)::float8                AS east_7d,
      COALESCE(s.east_30d_pre,   0)::float8                AS east_30d_pre,
      COALESCE(s.avg_daily_prev, 0)::float8                AS avg_daily_prev,
      COALESCE(s.avg_daily_real, 0)::float8                AS avg_daily_real,
      COALESCE(s.avg_daily_curr, 0)::float8                AS avg_daily_curr,
      COALESCE(s.east_avg_prev,  0)::float8                AS east_avg_prev,
      COALESCE(s.east_avg_real,  0)::float8                AS east_avg_real,
      COALESCE(s.east_avg_curr,  0)::float8                AS east_avg_curr,
      COALESCE(s.fba_avg_prev,   0)::float8                AS fba_avg_prev,
      COALESCE(s.fba_avg_real,   0)::float8                AS fba_avg_real,
      COALESCE(s.fba_avg_curr,   0)::float8                AS fba_avg_curr,
      COALESCE(s.fba_90d_sales,  0)::float8                AS fba_90d_sales,
      COALESCE(s.fba_60d_sales,  0)::float8                AS fba_60d_sales,
      COALESCE(s.fba_30d_sales,  0)::float8                AS fba_30d_sales,
      COALESCE(s.fba_15d_sales,  0)::float8                AS fba_15d_sales,
      COALESCE(s.fba_7d_sales,   0)::float8                AS fba_7d_sales,
      COALESCE(s.fba_30d_pre,    0)::float8                AS fba_30d_pre,
      COALESCE(s.west_fbm_30d,   0)::int                   AS west_fbm_30d,
      COALESCE(s.east_fbm_30d,   0)::int                   AS east_fbm_30d,
      COALESCE(s.fba_30d,        0)::int                   AS fba_30d,
      COALESCE(s.total_30d,      0)::int                   AS total_30d,
      COALESCE(s.total_avg_prev, 0)::float8                AS total_avg_prev,
      COALESCE(s.total_avg_real, 0)::float8                AS total_avg_real,
      COALESCE(s.total_avg_curr, 0)::float8                AS total_avg_curr,
      p.total_avg_prev_override::float8 AS total_avg_prev_override,
      p.total_avg_real_override::float8 AS total_avg_real_override,
      p.total_avg_curr_override::float8                    AS total_avg_curr_override,
      ms.min_total_avg_curr::float8                        AS total_avg_curr_min,
      COALESCE(p.fixed_size, FALSE)                        AS fixed_size,
      sh.reference_value::float8                           AS sales_hold_value,
      sh.stage                                             AS sales_hold_stage,
      to_char(sh.held_since, 'YYYY-MM-DD')                 AS sales_hold_since,
      ms.reference_sku                                     AS sales_reference_sku,
      ms.reference_pct::float8                             AS sales_reference_pct,
      rs.target_inv_life_days                              AS replacing_soon_days,
      rs.replacement_sku                                   AS replacing_soon_replacement_sku,
      rs.note                                              AS replacing_soon_note,
      COALESCE(s.oos_days_90d,   0)::int                   AS oos_days_90d,
      s.oos_lost_demand_90d::float8                        AS oos_lost_demand_90d
    FROM ${statsSource} s
    LEFT JOIN shipcore.fc_products p ON p.master_sku = s.master_sku
    LEFT JOIN shipcore.fc_sku_min_sales ms ON ms.master_sku = s.master_sku
    -- Held Fixed Size SKUs only: a row with no stage is yesterday's value kept
    -- for the next daily judgement, not a hold.
    LEFT JOIN shipcore.fc_sales_hold sh
      ON sh.master_sku = s.master_sku AND sh.stage IS NOT NULL AND p.fixed_size
    LEFT JOIN shipcore.fc_sku_replacing_soon rs ON rs.master_sku = s.master_sku
    LEFT JOIN (
      SELECT
        ci.master_sku,
        SUM(ci.qty)::int                                                             AS total_inbound_qty,
        STRING_AGG(
          c.container_number || ' (' || ci.qty || ')', ', '
          ORDER BY c.eta_date NULLS LAST
        )                                                                             AS containers_list,
        MIN(c.eta_date)::text                                                         AS next_eta,
        AVG(ci.cbm_unit)::float8                                                      AS cbm_unit
      FROM shipcore.fc_container_items ci
      JOIN shipcore.fc_containers c ON c.id = ci.container_id
      JOIN shipcore.fc_products p ON p.master_sku = ci.master_sku
      WHERE c.status IN ${filters.inboundStatuses}
        ${categoryWhere}
      GROUP BY ci.master_sku
    ) agg ON agg.master_sku = s.master_sku
    LEFT JOIN (
      SELECT DISTINCT ON (ci.master_sku)
        ci.master_sku,
        c.container_number                                             AS latest_container,
        COALESCE(c.actual_arrival_date, c.eta_date)::text              AS latest_eta,
        ci.qty::int                                                    AS latest_qty
      FROM shipcore.fc_container_items ci
      JOIN shipcore.fc_containers c ON c.id = ci.container_id
      WHERE c.status = 'complete'
      ORDER BY
        ci.master_sku,
        COALESCE(c.actual_arrival_date, c.eta_date) DESC NULLS LAST,
        c.id DESC
    ) completed ON completed.master_sku = s.master_sku
    ${statsRowsWhere(categoryCodes)}
    ORDER BY s.master_sku
  `, categoryParams);
    return result.rows;
  },

  async getAvailableStockTotals(categoryCodes: DashboardFilters["categoryCodes"]): Promise<AvailStockRow[]> {
    const categoryParams = categoryParamsFor(categoryCodes);
    const result = await primary().query<AvailStockRow>(`
      SELECT
        s.master_sku,
        s.source_type,
        SUM(GREATEST(s.total_qty - COALESCE(alloc.allocated_qty, 0), 0))::int::text AS total_qty
      FROM shipcore.fc_available_stock s
      JOIN shipcore.fc_products p ON p.master_sku = s.master_sku
      LEFT JOIN (
        SELECT source_stock_id, SUM(qty)::int AS allocated_qty
        FROM shipcore.fc_container_item_allocations
        GROUP BY source_stock_id
      ) alloc ON alloc.source_stock_id = s.id
      ${categoryCodes?.length ? "WHERE p.category_code = ANY($1::text[])" : ""}
      GROUP BY s.master_sku, s.source_type
    `, categoryParams);
    return result.rows;
  },

  /** Colour rules from the Min Sales page: a colour planned on a share of another colour's sales. */
  async getSalesReferenceColorRules(): Promise<ColorReferenceRule[]> {
    const result = await primary().query<{
      category_code: ColorRuleCategory; material: string; color: string; reference_color: string; reference_pct: number;
    }>(
      `SELECT category_code, material, color, reference_color, reference_pct::float8 AS reference_pct
       FROM shipcore.fc_sales_reference_color_rules`,
    );
    return result.rows.map((row) => ({
      categoryCode: row.category_code,
      material: row.material || null,
      color: row.color,
      referenceColor: row.reference_color,
      pct: Number(row.reference_pct),
    }));
  },

  async getLastSync(): Promise<string | null> {
    const result = await primary().query<{ last_sync: string | null }>(
      `SELECT to_char(MAX(calculated_at) AT TIME ZONE 'America/Los_Angeles', 'YYYY-MM-DD HH24:MI') AS last_sync FROM shipcore.fc_stats`,
    );
    return result.rows[0]?.last_sync ?? null;
  },

  /** When the velocity snapshot the sales columns were aggregated from was
   *  last pulled from Supabase. Normally equals getLastSync() to the minute,
   *  since refreshStats pulls it first; it trails when that pull was skipped. */
  async getSalesSyncedAt(): Promise<string | null> {
    const result = await primary().query<{ sales_synced_at: string | null }>(
      `SELECT to_char(MAX(synced_at) AT TIME ZONE 'America/Los_Angeles', 'YYYY-MM-DD HH24:MI') AS sales_synced_at FROM shipcore.fc_velocity_link_snapshot`,
    );
    return result.rows[0]?.sales_synced_at ?? null;
  },

  async getContainerCategories(containerIds: number[]): Promise<ContainerCategoryRow[]> {
    if (containerIds.length === 0) return [];
    const result = await primary().query<ContainerCategoryRow>(`
      SELECT ci.container_id::int, p.category_code
      FROM shipcore.fc_container_items ci
      JOIN shipcore.fc_products p ON p.master_sku = ci.master_sku
      WHERE ci.container_id = ANY($1::int[])
        AND ci.qty > 0
        AND p.category_code IS NOT NULL
      GROUP BY ci.container_id, p.category_code
    `, [containerIds]);
    return result.rows;
  },

  // What each container holds outside the categories the view is scoped to:
  // the CBM total above a container column is the container's whole load, on
  // every category view (planning team, 2026-12-04). The grid sums its own
  // rows and adds this. The scope is the exact complement of getStatsRows',
  // Active SKUs only, so an Inactive SKU stays out of the total as it stays
  // off the grid. With no category scope every SKU is a row already.
  async getOtherCategoryCbm(categoryCodes: DashboardFilters["categoryCodes"]): Promise<ContainerOtherCbmRow[]> {
    if (!categoryCodes?.length) return [];
    const result = await primary().query<ContainerOtherCbmRow>(`
      SELECT
        s.container_id::int AS container_id,
        SUM(s.qty * COALESCE(s.cbm_unit, p.cbm_per_unit, 0))::float8 AS other_cbm
      FROM shipcore.fc_container_items s
      JOIN shipcore.fc_containers c ON c.id = s.container_id
      JOIN shipcore.fc_products p ON p.master_sku = s.master_sku
      WHERE c.status NOT IN ('complete', 'cancelled')
        AND s.qty > 0
        AND ${ACTIVE_PRODUCT_ONLY}
        AND NOT COALESCE(${productCategoryWhere(categoryCodes)}, false)
      GROUP BY s.container_id
    `, categoryParamsFor(categoryCodes));
    return result.rows;
  },

  async getCrossData(filters: DashboardFilters & { rawContainers: boolean }): Promise<CrossRow[]> {
    const categoryCodes = filters.categoryCodes;
    const categoryParams = categoryParamsFor(categoryCodes);
    const categoryJoinWhere = categoryCodes?.length ? "AND p.category_code = ANY($1::text[])" : "";
    const result = await primary().query<CrossRow>(`
      SELECT
        ci.id::int                 AS item_id,
        ci.master_sku              AS sku,
        c.container_number         AS container_name,
        ci.qty::int                AS inbound_qty,
        COALESCE(ar.allocated_remaining_qty, 0)::int AS allocated_remaining_qty,
        ci.qty::int                AS avail_qty,
        ci.cbm_unit::float8        AS cbm_unit,
        ci.total_cbm::float8       AS cbm,
        c.eta_date::text           AS eta,
        NULL::int                  AS open_orders,
        NULL::int                  AS est_sales,
        NULL::int                  AS backorder,
        NULL::float8               AS inv_life,
        NULL::text                 AS est_sod,
        NULL::text                 AS plan_sod
      FROM shipcore.fc_container_items ci
      JOIN shipcore.fc_containers c ON c.id = ci.container_id
      JOIN shipcore.fc_products p ON p.master_sku = ci.master_sku
      LEFT JOIN (
        SELECT
          a.container_id,
          s.master_sku,
          SUM(a.qty)::int AS allocated_remaining_qty
        FROM shipcore.fc_container_item_allocations a
        JOIN shipcore.fc_available_stock s ON s.id = a.source_stock_id
        WHERE s.source_type IN ('remaining', 'mistake')
        GROUP BY a.container_id, s.master_sku
      ) ar ON ar.container_id = ci.container_id
           AND ar.master_sku = ci.master_sku
      WHERE ${filters.rawContainers ? `c.status NOT IN ('complete', 'cancelled')` : `c.status IN ${filters.inboundStatuses}`}
        ${categoryJoinWhere}
    `, categoryParams);
    return result.rows;
  },

  // The cells showing a typed 0, for the same containers and categories as
  // getCrossData. A mark usually has no item beside it, which is why it is
  // not a column of that query.
  async getZeroMarks(filters: Pick<DashboardFilters, "categoryCodes" | "inboundStatuses"> & { rawContainers: boolean }): Promise<ZeroMarkRow[]> {
    const categoryCodes = filters.categoryCodes;
    const categoryJoinWhere = categoryCodes?.length ? "AND p.category_code = ANY($1::text[])" : "";
    const result = await primary().query<ZeroMarkRow>(`
      SELECT
        z.master_sku       AS sku,
        c.container_number AS container_name,
        c.eta_date::text   AS eta
      FROM shipcore.fc_container_zero_marks z
      JOIN shipcore.fc_containers c ON c.id = z.container_id
      JOIN shipcore.fc_products p ON p.master_sku = z.master_sku
      WHERE ${filters.rawContainers ? `c.status NOT IN ('complete', 'cancelled')` : `c.status IN ${filters.inboundStatuses}`}
        ${categoryJoinWhere}
    `, categoryParamsFor(categoryCodes));
    return result.rows;
  },

  // West/FBA windows count pre-orders as sales (sales + preorder) and East counts TTM pre-orders (ttm + ttm_preorder);
  // the *_30d_pre columns remain as a breakdown of the 30D column, not an
  // extra bucket. Keep this in step with getSalesVelocity below and with
  // VelocityRepository.querySnapshotByRanges, which the Velocity page reads.
  async getVelocitySnapshot(source: "link" | "custom", asOfDate: string): Promise<VelRow[]> {
    const table = source === "link" ? "shipcore.fc_velocity_link_snapshot" : "shipcore.fc_velocity_custom_snapshot";
    const skuCol = source === "link" ? "link_master_sku" : "custom_master_sku";
    const qtyCol = source === "link" ? "link_qty" : "custom_qty";
    const result = await primary().query<VelRow>(`
      SELECT
        ${skuCol} AS master_sku,
        SUM(CASE WHEN order_type IN ('sales', 'preorder') AND channel NOT IN (${FBA_CHANNELS_SQL}) AND order_date >= $1::date - 89 AND order_date <= $1::date THEN ${qtyCol} ELSE 0 END)::float8 AS west_90d,
        SUM(CASE WHEN order_type IN ('sales', 'preorder') AND channel NOT IN (${FBA_CHANNELS_SQL}) AND order_date >= $1::date - 59 AND order_date <= $1::date THEN ${qtyCol} ELSE 0 END)::float8 AS west_60d,
        SUM(CASE WHEN order_type IN ('sales', 'preorder') AND channel NOT IN (${FBA_CHANNELS_SQL}) AND order_date >= $1::date - 29 AND order_date <= $1::date THEN ${qtyCol} ELSE 0 END)::float8 AS west_30d,
        SUM(CASE WHEN order_type IN ('sales', 'preorder') AND channel NOT IN (${FBA_CHANNELS_SQL}) AND order_date >= $1::date - 14 AND order_date <= $1::date THEN ${qtyCol} ELSE 0 END)::float8 AS west_15d,
        SUM(CASE WHEN order_type IN ('sales', 'preorder') AND channel NOT IN (${FBA_CHANNELS_SQL}) AND order_date >= $1::date - 6  AND order_date <= $1::date THEN ${qtyCol} ELSE 0 END)::float8 AS west_7d,
        SUM(CASE WHEN order_type = 'preorder'                           AND order_date >= $1::date - 29 AND order_date <= $1::date THEN ${qtyCol} ELSE 0 END)::float8 AS west_30d_pre,
        SUM(CASE WHEN order_type IN ('ttm', 'ttm_preorder') AND order_date >= $1::date - 89 AND order_date <= $1::date THEN ${qtyCol} ELSE 0 END)::float8 AS east_90d,
        SUM(CASE WHEN order_type IN ('ttm', 'ttm_preorder') AND order_date >= $1::date - 59 AND order_date <= $1::date THEN ${qtyCol} ELSE 0 END)::float8 AS east_60d,
        SUM(CASE WHEN order_type IN ('ttm', 'ttm_preorder') AND order_date >= $1::date - 29 AND order_date <= $1::date THEN ${qtyCol} ELSE 0 END)::float8 AS east_30d,
        SUM(CASE WHEN order_type IN ('ttm', 'ttm_preorder') AND order_date >= $1::date - 14 AND order_date <= $1::date THEN ${qtyCol} ELSE 0 END)::float8 AS east_15d,
        SUM(CASE WHEN order_type IN ('ttm', 'ttm_preorder') AND order_date >= $1::date - 6  AND order_date <= $1::date THEN ${qtyCol} ELSE 0 END)::float8 AS east_7d,
        SUM(CASE WHEN order_type = 'ttm_preorder' AND order_date >= $1::date - 29 AND order_date <= $1::date THEN ${qtyCol} ELSE 0 END)::float8 AS east_30d_pre,
        (SUM(CASE WHEN order_type IN ('sales','preorder') AND channel NOT IN (${FBA_CHANNELS_SQL}) AND order_date>=$1::date-89 AND order_date<=$1::date THEN ${qtyCol} ELSE 0 END)::numeric/90*0.15+SUM(CASE WHEN order_type IN ('sales','preorder') AND channel NOT IN (${FBA_CHANNELS_SQL}) AND order_date>=$1::date-59 AND order_date<=$1::date THEN ${qtyCol} ELSE 0 END)::numeric/60*0.20+SUM(CASE WHEN order_type IN ('sales','preorder') AND channel NOT IN (${FBA_CHANNELS_SQL}) AND order_date>=$1::date-29 AND order_date<=$1::date THEN ${qtyCol} ELSE 0 END)::numeric/30*0.30+SUM(CASE WHEN order_type IN ('sales','preorder') AND channel NOT IN (${FBA_CHANNELS_SQL}) AND order_date>=$1::date-14 AND order_date<=$1::date THEN ${qtyCol} ELSE 0 END)::numeric/15*0.20+SUM(CASE WHEN order_type IN ('sales','preorder') AND channel NOT IN (${FBA_CHANNELS_SQL}) AND order_date>=$1::date-6 AND order_date<=$1::date THEN ${qtyCol} ELSE 0 END)::numeric/7*0.15)::float8 AS avg_daily_real,
        (SUM(CASE WHEN order_type IN ('sales','preorder') AND channel NOT IN (${FBA_CHANNELS_SQL}) AND order_date>=$1::date-96 AND order_date<=$1::date-7 THEN ${qtyCol} ELSE 0 END)::numeric/90*0.15+SUM(CASE WHEN order_type IN ('sales','preorder') AND channel NOT IN (${FBA_CHANNELS_SQL}) AND order_date>=$1::date-66 AND order_date<=$1::date-7 THEN ${qtyCol} ELSE 0 END)::numeric/60*0.20+SUM(CASE WHEN order_type IN ('sales','preorder') AND channel NOT IN (${FBA_CHANNELS_SQL}) AND order_date>=$1::date-36 AND order_date<=$1::date-7 THEN ${qtyCol} ELSE 0 END)::numeric/30*0.30+SUM(CASE WHEN order_type IN ('sales','preorder') AND channel NOT IN (${FBA_CHANNELS_SQL}) AND order_date>=$1::date-21 AND order_date<=$1::date-7 THEN ${qtyCol} ELSE 0 END)::numeric/15*0.20+SUM(CASE WHEN order_type IN ('sales','preorder') AND channel NOT IN (${FBA_CHANNELS_SQL}) AND order_date>=$1::date-13 AND order_date<=$1::date-7 THEN ${qtyCol} ELSE 0 END)::numeric/7*0.15)::float8 AS avg_daily_prev,
        GREATEST(0.01, SUM(CASE WHEN order_type IN ('ttm','ttm_preorder') AND order_date>=$1::date-89 AND order_date<=$1::date THEN ${qtyCol} ELSE 0 END)::numeric/90*0.15+SUM(CASE WHEN order_type IN ('ttm','ttm_preorder') AND order_date>=$1::date-59 AND order_date<=$1::date THEN ${qtyCol} ELSE 0 END)::numeric/60*0.20+SUM(CASE WHEN order_type IN ('ttm','ttm_preorder') AND order_date>=$1::date-29 AND order_date<=$1::date THEN ${qtyCol} ELSE 0 END)::numeric/30*0.30+SUM(CASE WHEN order_type IN ('ttm','ttm_preorder') AND order_date>=$1::date-14 AND order_date<=$1::date THEN ${qtyCol} ELSE 0 END)::numeric/15*0.20+SUM(CASE WHEN order_type IN ('ttm','ttm_preorder') AND order_date>=$1::date-6 AND order_date<=$1::date THEN ${qtyCol} ELSE 0 END)::numeric/7*0.15)::float8 AS east_avg_real,
        GREATEST(0.01, SUM(CASE WHEN order_type IN ('ttm','ttm_preorder') AND order_date>=$1::date-96 AND order_date<=$1::date-7 THEN ${qtyCol} ELSE 0 END)::numeric/90*0.15+SUM(CASE WHEN order_type IN ('ttm','ttm_preorder') AND order_date>=$1::date-66 AND order_date<=$1::date-7 THEN ${qtyCol} ELSE 0 END)::numeric/60*0.20+SUM(CASE WHEN order_type IN ('ttm','ttm_preorder') AND order_date>=$1::date-36 AND order_date<=$1::date-7 THEN ${qtyCol} ELSE 0 END)::numeric/30*0.30+SUM(CASE WHEN order_type IN ('ttm','ttm_preorder') AND order_date>=$1::date-21 AND order_date<=$1::date-7 THEN ${qtyCol} ELSE 0 END)::numeric/15*0.20+SUM(CASE WHEN order_type IN ('ttm','ttm_preorder') AND order_date>=$1::date-13 AND order_date<=$1::date-7 THEN ${qtyCol} ELSE 0 END)::numeric/7*0.15)::float8 AS east_avg_prev,
        GREATEST(0.01, SUM(CASE WHEN channel IN (${FBA_CHANNELS_SQL}) AND order_type IN ('sales','preorder') AND order_date>=$1::date-89 AND order_date<=$1::date THEN ${qtyCol} ELSE 0 END)::numeric/90*0.15+SUM(CASE WHEN channel IN (${FBA_CHANNELS_SQL}) AND order_type IN ('sales','preorder') AND order_date>=$1::date-59 AND order_date<=$1::date THEN ${qtyCol} ELSE 0 END)::numeric/60*0.20+SUM(CASE WHEN channel IN (${FBA_CHANNELS_SQL}) AND order_type IN ('sales','preorder') AND order_date>=$1::date-29 AND order_date<=$1::date THEN ${qtyCol} ELSE 0 END)::numeric/30*0.30+SUM(CASE WHEN channel IN (${FBA_CHANNELS_SQL}) AND order_type IN ('sales','preorder') AND order_date>=$1::date-14 AND order_date<=$1::date THEN ${qtyCol} ELSE 0 END)::numeric/15*0.20+SUM(CASE WHEN channel IN (${FBA_CHANNELS_SQL}) AND order_type IN ('sales','preorder') AND order_date>=$1::date-6 AND order_date<=$1::date THEN ${qtyCol} ELSE 0 END)::numeric/7*0.15)::float8 AS fba_avg_real,
        GREATEST(0.01, SUM(CASE WHEN channel IN (${FBA_CHANNELS_SQL}) AND order_type IN ('sales','preorder') AND order_date>=$1::date-96 AND order_date<=$1::date-7 THEN ${qtyCol} ELSE 0 END)::numeric/90*0.15+SUM(CASE WHEN channel IN (${FBA_CHANNELS_SQL}) AND order_type IN ('sales','preorder') AND order_date>=$1::date-66 AND order_date<=$1::date-7 THEN ${qtyCol} ELSE 0 END)::numeric/60*0.20+SUM(CASE WHEN channel IN (${FBA_CHANNELS_SQL}) AND order_type IN ('sales','preorder') AND order_date>=$1::date-36 AND order_date<=$1::date-7 THEN ${qtyCol} ELSE 0 END)::numeric/30*0.30+SUM(CASE WHEN channel IN (${FBA_CHANNELS_SQL}) AND order_type IN ('sales','preorder') AND order_date>=$1::date-21 AND order_date<=$1::date-7 THEN ${qtyCol} ELSE 0 END)::numeric/15*0.20+SUM(CASE WHEN channel IN (${FBA_CHANNELS_SQL}) AND order_type IN ('sales','preorder') AND order_date>=$1::date-13 AND order_date<=$1::date-7 THEN ${qtyCol} ELSE 0 END)::numeric/7*0.15)::float8 AS fba_avg_prev,
        SUM(CASE WHEN channel IN (${FBA_CHANNELS_SQL}) AND order_type IN ('sales','preorder') AND order_date>=$1::date-89 AND order_date<=$1::date THEN ${qtyCol} ELSE 0 END)::int AS fba_90d,
        SUM(CASE WHEN channel IN (${FBA_CHANNELS_SQL}) AND order_type IN ('sales','preorder') AND order_date>=$1::date-59 AND order_date<=$1::date THEN ${qtyCol} ELSE 0 END)::int AS fba_60d,
        SUM(CASE WHEN channel IN (${FBA_CHANNELS_SQL}) AND order_type IN ('sales','preorder') AND order_date>=$1::date-29 AND order_date<=$1::date THEN ${qtyCol} ELSE 0 END)::int AS fba_30d,
        SUM(CASE WHEN channel IN (${FBA_CHANNELS_SQL}) AND order_type IN ('sales','preorder') AND order_date>=$1::date-14 AND order_date<=$1::date THEN ${qtyCol} ELSE 0 END)::int AS fba_15d,
        SUM(CASE WHEN channel IN (${FBA_CHANNELS_SQL}) AND order_type IN ('sales','preorder') AND order_date>=$1::date-6  AND order_date<=$1::date THEN ${qtyCol} ELSE 0 END)::int AS fba_7d,
        SUM(CASE WHEN channel IN (${FBA_CHANNELS_SQL}) AND order_type='preorder' AND order_date>=$1::date-29 AND order_date<=$1::date THEN ${qtyCol} ELSE 0 END)::int AS fba_30d_pre
      FROM ${table}
      WHERE ${skuCol} IS NOT NULL AND order_date >= $1::date - 96
      GROUP BY ${skuCol}
    `, [asOfDate]);
    return result.rows;
  },


  // ─── As-of reads: inventory (historical dashboard) ─────────────────
  //
  // vw_coverland_inventory_history is a CHANGE LOG, not a full daily snapshot:
  // a SKU only gets a row on a day its inventory moved (~500 rows/day against
  // ~11.3k distinct SKUs, 472k rows over 383 days). The state "as of D" is
  // therefore each SKU's most recent row at or before D, carried forward. A
  // plain `snapshot_date = D` filter would return a few hundred SKUs and read
  // as though every other SKU held nothing.
  //
  // Checked against coverland_inventory_by_warehouse for D = today: all 11,204
  // current SKUs are covered, 10,907 of them matching the live view exactly.
  // The rest are same-day movements the history has not caught up on, which is
  // inherent to a log that is written once per change.
  //
  // Quantities only exist from 2026-03-28. Every earlier row carries
  // available = 0 for every SKU because the view was originally consumed for
  // out-of-stock detection alone (getOosEpisodes below reads it as a boolean).
  // getInventoryHistoryCoverage reports that floor so the UI can stop callers
  // picking a date where the honest answer is "no data" but the rendered one
  // would be a confident zero.
  async getInventorySnapshotAsOf(asOfDate: string): Promise<InventorySnapshotRow[]> {
    const lookup = getLookupPool();
    if (!lookup) return [];
    // Normalised first, then aggregated: inventoryMasterSkuSql folds the exact
    // remaps onto one master (legacy SWC spellings stay separate), so after
    // picking each master's latest day its rows still have to be summed —
    // matching how getInventoryByWarehouse builds the fc_stats values these
    // numbers stand in for.
    const result = await lookup.query<InventorySnapshotRow>(`
      WITH normalized AS (
        SELECT
          ${inventoryMasterSkuSql("master_sku")} AS master_sku,
          snapshot_date,
          COALESCE(available, 0)::int AS available,
          COALESCE(backorder, 0)::int AS backorder
        FROM ecommerce_data.vw_coverland_inventory_history
        WHERE master_sku IS NOT NULL AND BTRIM(master_sku) <> ''
          AND snapshot_date <= $1::date
      ),
      latest AS (
        SELECT master_sku, MAX(snapshot_date) AS snapshot_date
        FROM normalized
        GROUP BY master_sku
      )
      SELECT
        n.master_sku,
        l.snapshot_date::text   AS snapshot_date,
        SUM(n.available)::int   AS available_stock,
        SUM(n.backorder)::int   AS backorder
      FROM normalized n
      JOIN latest l ON l.master_sku = n.master_sku AND l.snapshot_date = n.snapshot_date
      GROUP BY n.master_sku, l.snapshot_date
    `, [asOfDate]);
    return result.rows;
  },

  // Earliest/latest day the history carries real quantities. Deliberately not
  // MIN(snapshot_date): that is ~8 months earlier and every row there is a
  // zero written for out-of-stock tracking.
  //
  // Memoised per process because it is a full scan of a ~470k-row view (~1s)
  // whose answer moves at most once a day, and every dashboard request wants it
  // so the date picker can refuse dates the history cannot answer.
  async getInventoryHistoryCoverage(): Promise<InventoryHistoryCoverage | null> {
    const now = Date.now();
    if (inventoryCoverageCache && inventoryCoverageCache.expiresAt > now) {
      return inventoryCoverageCache.value;
    }
    const lookup = getLookupPool();
    if (!lookup) return null;
    const result = await lookup.query<InventoryHistoryCoverage>(`
      SELECT MIN(snapshot_date)::text AS min_date,
             MAX(snapshot_date)::text AS max_date
      FROM ecommerce_data.vw_coverland_inventory_history
      WHERE COALESCE(available, 0) > 0
         OR COALESCE(fullerton_qty, 0) > 0
         OR COALESCE(ttmgroup_qty, 0) > 0
    `);
    const value = result.rows[0] ?? null;
    inventoryCoverageCache = { value, expiresAt: now + INVENTORY_COVERAGE_TTL_MS };
    return value;
  },

  // The oldest order date both velocity snapshots can answer for. Taken as
  // the later of the two minimums, since a dashboard row can be sourced from
  // either table depending on its category, and the sync prunes them on the
  // same schedule but not necessarily to the same day.
  async getVelocityHistoryMinDate(): Promise<string | null> {
    const result = await primary().query<{ min_date: string | null }>(`
      SELECT GREATEST(
        (SELECT MIN(order_date) FROM shipcore.fc_velocity_link_snapshot),
        (SELECT MIN(order_date) FROM shipcore.fc_velocity_custom_snapshot)
      )::text AS min_date
    `);
    return result.rows[0]?.min_date ?? null;
  },

  // ─── Stats refresh: Step 1 (inventory) ─────────────────────────────

  async getInventoryByWarehouse() {
    const lookup = getLookupPool();
    if (!lookup) return null;
    const result = await lookup.query(`
      WITH normalized_inventory AS (
        SELECT
          ${inventoryMasterSkuSql("master_sku")} AS master_sku,
          warehouse,
          on_hand,
          available,
          backorder
        FROM ecommerce_data.coverland_inventory_by_warehouse
        -- Rows ShipHero no longer updates are counted too: a product made
        -- inactive there can still be on the shelf (planning/warehouse-feed.ts).
        WHERE master_sku IS NOT NULL AND BTRIM(master_sku) <> ''
      )
      SELECT
        master_sku,
        SUM(CASE WHEN warehouse IN ('Fullerton','Canary','Dream Trans','Linkone') THEN COALESCE(on_hand,   0) ELSE 0 END)::int  AS west_stock,
        SUM(CASE WHEN warehouse IN ('TTM Group','TTM Group Jefferson')    THEN COALESCE(on_hand,   0) ELSE 0 END)::int  AS east_stock,
        SUM(COALESCE(on_hand,   0))::int                                                                                AS total_stock,
        -SUM(COALESCE(backorder, 0))::int                                                                               AS back,
        SUM(CASE WHEN warehouse IN ('Fullerton','Canary','Dream Trans','Linkone') THEN COALESCE(available, 0) ELSE 0 END)::int  AS west_available_stock,
        SUM(CASE WHEN warehouse IN ('TTM Group','TTM Group Jefferson')    THEN COALESCE(available, 0) ELSE 0 END)::int  AS east_available_stock,
        SUM(CASE WHEN warehouse = 'Fullerton'           THEN COALESCE(on_hand,   0) ELSE 0 END)::int                   AS fullerton_stock,
        SUM(CASE WHEN warehouse = 'Canary'              THEN COALESCE(on_hand,   0) ELSE 0 END)::int                   AS canary_stock,
        SUM(CASE WHEN warehouse = 'TTM Group'           THEN COALESCE(on_hand,   0) ELSE 0 END)::int                   AS ttm_stock,
        SUM(CASE WHEN warehouse = 'TTM Group Jefferson' THEN COALESCE(on_hand,   0) ELSE 0 END)::int                   AS ttm_jeff_stock,
        SUM(CASE WHEN warehouse = 'Dream Trans'         THEN COALESCE(on_hand,   0) ELSE 0 END)::int                   AS dream_trans_stock,
        SUM(CASE WHEN warehouse = 'Linkone'             THEN COALESCE(on_hand,   0) ELSE 0 END)::int                   AS linkone_stock,
        SUM(CASE WHEN warehouse = 'Fullerton'           THEN COALESCE(available, 0) ELSE 0 END)::int                   AS fullerton_available_stock,
        SUM(CASE WHEN warehouse = 'Canary'              THEN COALESCE(available, 0) ELSE 0 END)::int                   AS canary_available_stock,
        SUM(CASE WHEN warehouse = 'TTM Group'           THEN COALESCE(available, 0) ELSE 0 END)::int                   AS ttm_available_stock,
        SUM(CASE WHEN warehouse = 'TTM Group Jefferson' THEN COALESCE(available, 0) ELSE 0 END)::int                   AS ttm_jeff_available_stock,
        SUM(CASE WHEN warehouse = 'Dream Trans'         THEN COALESCE(available, 0) ELSE 0 END)::int                   AS dream_trans_available_stock,
        SUM(CASE WHEN warehouse = 'Linkone'             THEN COALESCE(available, 0) ELSE 0 END)::int                   AS linkone_available_stock
      FROM normalized_inventory
      GROUP BY master_sku
    `);
    return result.rows as Record<string, unknown>[];
  },

  // ─── Stats refresh: Step 1b (OOS episodes) ─────────────────────────

  async getOosEpisodes() {
    const lookup = getLookupPool();
    if (!lookup) return [];
    // No trailing-window filter on snapshot_date: fc_inventory_history_snapshot
    // is upsert-only (never deleted from, unlike the velocity snapshots), so
    // an episode that never falls inside a "Sync" click's window is lost
    // forever — it can never be backfilled once older data ages out of a
    // fixed cutoff. Scanning full history (~380 days, ~550k base rows as of
    // writing) only costs ~1s more than a 120-day window, so there's no
    // performance reason to risk that permanent gap.
    const result = await lookup.query<{ master_sku: string; oos_started_on: string; back_in_stock_on: string | null }>(`
      WITH daily AS (
        SELECT
          BTRIM(master_sku) AS master_sku,
          snapshot_date,
          CASE WHEN COALESCE(available, 0) > 0 THEN 'IN STOCK' ELSE 'OUT OF STOCK' END AS status
        FROM ecommerce_data.vw_coverland_inventory_history
        WHERE master_sku IS NOT NULL AND BTRIM(master_sku) <> ''
      ),
      tagged AS (
        SELECT master_sku, snapshot_date, status,
               LAG(status) OVER (PARTITION BY master_sku ORDER BY snapshot_date) AS prev_status
        FROM daily
      ),
      transitions AS (
        SELECT * FROM tagged WHERE prev_status IS DISTINCT FROM status
      ),
      episodes AS (
        SELECT master_sku, snapshot_date AS oos_started_on, status,
               LEAD(snapshot_date) OVER (PARTITION BY master_sku ORDER BY snapshot_date) AS back_in_stock_on
        FROM transitions
      )
      SELECT master_sku, oos_started_on, back_in_stock_on
      FROM episodes
      WHERE status = 'OUT OF STOCK'
    `);
    return result.rows;
  },

  async getOosAgg(): Promise<{ master_sku: string; oos_days_90d: number }[]> {
    const result = await primary().query<{ master_sku: string; oos_days_90d: number }>(`
      SELECT master_sku,
             SUM(
               GREATEST(0,
                 LEAST(COALESCE(back_in_stock_on, CURRENT_DATE), CURRENT_DATE)
                 - GREATEST(oos_started_on, CURRENT_DATE - 89)
               )
             )::int AS oos_days_90d
      FROM shipcore.fc_inventory_history_snapshot
      GROUP BY master_sku
    `);
    return result.rows;
  },

  // ─── Stats refresh: Step 5 (OOS lost demand) ───────────────────────

  async getCategoryChannelRatio(source: "link" | "custom") {
    const [qtyCol, skuCol, table] = source === "link"
      ? ["link_qty", "link_master_sku", "shipcore.fc_velocity_link_snapshot"]
      : ["custom_qty", "custom_master_sku", "shipcore.fc_velocity_custom_snapshot"];
    const SHOPIFY_CHANNELS = `'Coverland B2C','Coverland B2B','Icarcover'`;
    const AMAZON_CHANNELS = `${FBA_CHANNELS_SQL},'Amazon FBM'`;
    const EBAY_CHANNELS = `'Auto_Armor','Advance_Parts'`;
    const result = await primary().query<{ category_code: string; shopify_90d: number; amazon_90d: number; ebay_90d: number; walmart_90d: number }>(`
      SELECT
        COALESCE(p.category_code, 'SC') AS category_code,
        SUM(CASE WHEN v.channel IN (${SHOPIFY_CHANNELS}) AND v.order_date >= CURRENT_DATE - 91 AND v.order_date <= CURRENT_DATE - 2 THEN v.${qtyCol} ELSE 0 END)::numeric AS shopify_90d,
        SUM(CASE WHEN v.channel IN (${AMAZON_CHANNELS})  AND v.order_date >= CURRENT_DATE - 91 AND v.order_date <= CURRENT_DATE - 2 THEN v.${qtyCol} ELSE 0 END)::numeric AS amazon_90d,
        SUM(CASE WHEN v.channel IN (${EBAY_CHANNELS})    AND v.order_date >= CURRENT_DATE - 91 AND v.order_date <= CURRENT_DATE - 2 THEN v.${qtyCol} ELSE 0 END)::numeric AS ebay_90d,
        SUM(CASE WHEN v.channel = 'Walmart'              AND v.order_date >= CURRENT_DATE - 91 AND v.order_date <= CURRENT_DATE - 2 THEN v.${qtyCol} ELSE 0 END)::numeric AS walmart_90d
      FROM ${table} v
      LEFT JOIN shipcore.fc_products p ON p.master_sku = v.${skuCol}
      GROUP BY COALESCE(p.category_code, 'SC')
    `);
    return result.rows;
  },

  async getOosLostDemandRaw(source: "link" | "custom") {
    const [qtyCol, skuCol, table] = source === "link"
      ? ["link_qty", "link_master_sku", "shipcore.fc_velocity_link_snapshot"]
      : ["custom_qty", "custom_master_sku", "shipcore.fc_velocity_custom_snapshot"];
    const SHOPIFY_CHANNELS = `'Coverland B2C','Coverland B2B','Icarcover'`;
    const AMAZON_CHANNELS = `${FBA_CHANNELS_SQL},'Amazon FBM'`;
    const EBAY_CHANNELS = `'Auto_Armor','Advance_Parts'`;
    const result = await primary().query<{
      master_sku: string; category_code: string; clipped_days: number;
      shopify_qty: number; amazon_qty: number; ebay_qty: number; walmart_qty: number;
    }>(`
      WITH episode_clip AS (
        SELECT id AS episode_id, master_sku,
          GREATEST(oos_started_on, CURRENT_DATE - 89) AS clip_start,
          LEAST(COALESCE(back_in_stock_on, CURRENT_DATE), CURRENT_DATE) AS clip_end
        FROM shipcore.fc_inventory_history_snapshot
      ),
      episode_days AS (
        SELECT *, GREATEST(0, clip_end - clip_start) AS clipped_days
        FROM episode_clip
      )
      SELECT
        ed.master_sku,
        COALESCE(p.category_code, 'SC') AS category_code,
        ed.clipped_days::int AS clipped_days,
        COALESCE(SUM(v.${qtyCol}) FILTER (
          WHERE v.channel IN (${SHOPIFY_CHANNELS}) AND v.order_type = 'preorder'
        ), 0)::numeric AS shopify_qty,
        COALESCE(SUM(v.${qtyCol}) FILTER (
          WHERE v.channel IN (${AMAZON_CHANNELS})
        ), 0)::numeric AS amazon_qty,
        COALESCE(SUM(v.${qtyCol}) FILTER (
          WHERE v.channel IN (${EBAY_CHANNELS})
        ), 0)::numeric AS ebay_qty,
        COALESCE(SUM(v.${qtyCol}) FILTER (
          WHERE v.channel = 'Walmart'
        ), 0)::numeric AS walmart_qty
      FROM episode_days ed
      LEFT JOIN shipcore.fc_products p ON p.master_sku = ed.master_sku
      LEFT JOIN ${table} v
        ON v.${skuCol} = ed.master_sku
       AND v.order_date BETWEEN ed.clip_start AND ed.clip_end
      GROUP BY
        ed.episode_id,
        ed.master_sku,
        ed.clip_start,
        ed.clip_end,
        ed.clipped_days,
        COALESCE(p.category_code, 'SC')
    `);
    return result.rows;
  },

  // ─── Stats refresh: Step 1a (a row for every Active SKU) ───────────

  // The dashboard lists stats rows, and the steps of the refresh only write
  // one for a SKU found in the inventory feed or in the sales snapshot. An
  // Active SKU with neither, a product registered ahead of its first
  // container, had no row and so was not on the grid, and the quantity it had
  // in a container was not there with it (planning team, 2026-12-03: 11 floor
  // mats on 10-CA-FLOOR, 23 Active SKUs in all). Insert-only: an existing row
  // keeps its figures, and a new one reads as zero stock and zero sales.
  // Inactive SKUs get none; the dashboard would not show them anyway.
  async insertMissingStatsRows(): Promise<number> {
    const insertSql = (table: "fc_stats" | "fc_stats_custom") => `
      INSERT INTO shipcore.${table} (master_sku)
      SELECT p.master_sku
      FROM shipcore.fc_products p
      WHERE ${ACTIVE_PRODUCT_ONLY}
      ON CONFLICT (master_sku) DO NOTHING
    `;
    const [link, custom] = await Promise.all([
      primary().query(insertSql("fc_stats")),
      primary().query(insertSql("fc_stats_custom")),
    ]);
    return Math.max(link.rowCount ?? 0, custom.rowCount ?? 0);
  },

  // ─── Stats refresh: Step 2 (sales velocity) ────────────────────────

  async zeroVelocityColumns(): Promise<void> {
    const zeroVelocity = `
      west_90d = 0, west_60d = 0, west_30d = 0, west_15d = 0, west_7d = 0, west_30d_pre = 0,
      east_90d = 0, east_60d = 0, east_30d = 0, east_15d = 0, east_7d = 0, east_30d_pre = 0,
      avg_daily_real = 0, avg_daily_prev = 0, avg_daily_curr = 0,
      east_avg_real  = 0, east_avg_prev  = 0, east_avg_curr  = 0,
      total_avg_prev = 0, total_avg_real = 0, total_avg_curr = 0,
      west_fbm_30d   = 0, east_fbm_30d   = 0, total_30d = 0,
      fba_avg_prev   = 0, fba_avg_real   = 0, fba_avg_curr   = 0, fba_30d = 0,
      fba_90d_sales  = 0, fba_60d_sales  = 0, fba_30d_sales = 0,
      fba_15d_sales  = 0, fba_7d_sales   = 0, fba_30d_pre = 0,
      updated_at = NOW()`;
    await Promise.all([
      primary().query(`UPDATE shipcore.fc_stats        SET ${zeroVelocity}`),
      primary().query(`UPDATE shipcore.fc_stats_custom SET ${zeroVelocity}`),
    ]);
  },

  // Same order_type convention as getVelocitySnapshot above: West/FBA = sales + preorder, East = ttm + ttm_preorder.
  async getSalesVelocity(source: "link" | "custom", planningDate: string) {
    const table = source === "link" ? "shipcore.fc_velocity_link_snapshot" : "shipcore.fc_velocity_custom_snapshot";
    const alias = source === "link" ? "vls" : "vcs";
    const skuCol = source === "link" ? "link_master_sku" : "custom_master_sku";
    const qtyCol = source === "link" ? "link_qty" : "custom_qty";
    const result = await primary().query(`
      SELECT
        ${alias}.${skuCol} AS master_sku,
        CASE WHEN MAX(${alias}.is_custom) = 'Y' THEN 'Custom' ELSE 'Original' END AS sales_status,
        SUM(CASE WHEN order_type IN ('sales', 'preorder') AND channel NOT IN (${FBA_CHANNELS_SQL}) AND order_date >= $1::date - 91 AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::numeric AS west_90d,
        SUM(CASE WHEN order_type IN ('sales', 'preorder') AND channel NOT IN (${FBA_CHANNELS_SQL}) AND order_date >= $1::date - 61 AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::numeric AS west_60d,
        SUM(CASE WHEN order_type IN ('sales', 'preorder') AND channel NOT IN (${FBA_CHANNELS_SQL}) AND order_date >= $1::date - 31 AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::numeric AS west_30d,
        SUM(CASE WHEN order_type IN ('sales', 'preorder') AND channel NOT IN (${FBA_CHANNELS_SQL}) AND order_date >= $1::date - 16 AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::numeric AS west_15d,
        SUM(CASE WHEN order_type IN ('sales', 'preorder') AND channel NOT IN (${FBA_CHANNELS_SQL}) AND order_date >= $1::date - 8  AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::numeric AS west_7d,
        SUM(CASE WHEN order_type = 'preorder' AND order_date >= $1::date - 31 AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::numeric AS west_30d_pre,
        SUM(CASE WHEN order_type IN ('ttm', 'ttm_preorder') AND order_date >= $1::date - 91 AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::numeric AS east_90d,
        SUM(CASE WHEN order_type IN ('ttm', 'ttm_preorder') AND order_date >= $1::date - 61 AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::numeric AS east_60d,
        SUM(CASE WHEN order_type IN ('ttm', 'ttm_preorder') AND order_date >= $1::date - 31 AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::numeric AS east_30d,
        SUM(CASE WHEN order_type IN ('ttm', 'ttm_preorder') AND order_date >= $1::date - 16 AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::numeric AS east_15d,
        SUM(CASE WHEN order_type IN ('ttm', 'ttm_preorder') AND order_date >= $1::date - 8  AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::numeric AS east_7d,
        SUM(CASE WHEN order_type = 'ttm_preorder' AND order_date >= $1::date - 31 AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::numeric AS east_30d_pre,
        -- West and East use the same window weights as FBA: 15 / 20 / 30 / 20 / 15.
        -- They were 10 / 15 / 30 / 20 / 15, which adds up to 90%, so both
        -- averages read about a tenth low (planning team, 2026-11-23).
        GREATEST(0.01, (
          SUM(CASE WHEN order_type IN ('sales', 'preorder') AND channel NOT IN (${FBA_CHANNELS_SQL}) AND order_date >= $1::date - 91 AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::numeric / 90 * 0.15 +
          SUM(CASE WHEN order_type IN ('sales', 'preorder') AND channel NOT IN (${FBA_CHANNELS_SQL}) AND order_date >= $1::date - 61 AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::numeric / 60 * 0.20 +
          SUM(CASE WHEN order_type IN ('sales', 'preorder') AND channel NOT IN (${FBA_CHANNELS_SQL}) AND order_date >= $1::date - 31 AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::numeric / 30 * 0.30 +
          SUM(CASE WHEN order_type IN ('sales', 'preorder') AND channel NOT IN (${FBA_CHANNELS_SQL}) AND order_date >= $1::date - 16 AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::numeric / 15 * 0.20 +
          SUM(CASE WHEN order_type IN ('sales', 'preorder') AND channel NOT IN (${FBA_CHANNELS_SQL}) AND order_date >= $1::date - 8  AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::numeric / 7  * 0.15
        )) AS avg_daily_real,
        GREATEST(0.01, (
          SUM(CASE WHEN order_type IN ('sales', 'preorder') AND channel NOT IN (${FBA_CHANNELS_SQL}) AND order_date >= $1::date - 98 AND order_date <= $1::date - 9 THEN ${qtyCol} ELSE 0 END)::numeric / 90 * 0.15 +
          SUM(CASE WHEN order_type IN ('sales', 'preorder') AND channel NOT IN (${FBA_CHANNELS_SQL}) AND order_date >= $1::date - 68 AND order_date <= $1::date - 9 THEN ${qtyCol} ELSE 0 END)::numeric / 60 * 0.20 +
          SUM(CASE WHEN order_type IN ('sales', 'preorder') AND channel NOT IN (${FBA_CHANNELS_SQL}) AND order_date >= $1::date - 38 AND order_date <= $1::date - 9 THEN ${qtyCol} ELSE 0 END)::numeric / 30 * 0.30 +
          SUM(CASE WHEN order_type IN ('sales', 'preorder') AND channel NOT IN (${FBA_CHANNELS_SQL}) AND order_date >= $1::date - 23 AND order_date <= $1::date - 9 THEN ${qtyCol} ELSE 0 END)::numeric / 15 * 0.20 +
          SUM(CASE WHEN order_type IN ('sales', 'preorder') AND channel NOT IN (${FBA_CHANNELS_SQL}) AND order_date >= $1::date - 15 AND order_date <= $1::date - 9 THEN ${qtyCol} ELSE 0 END)::numeric / 7  * 0.15
        )) AS avg_daily_prev,
        GREATEST(0.01, (
          SUM(CASE WHEN order_type IN ('ttm', 'ttm_preorder') AND order_date >= $1::date - 91 AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::numeric / 90 * 0.15 +
          SUM(CASE WHEN order_type IN ('ttm', 'ttm_preorder') AND order_date >= $1::date - 61 AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::numeric / 60 * 0.20 +
          SUM(CASE WHEN order_type IN ('ttm', 'ttm_preorder') AND order_date >= $1::date - 31 AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::numeric / 30 * 0.30 +
          SUM(CASE WHEN order_type IN ('ttm', 'ttm_preorder') AND order_date >= $1::date - 16 AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::numeric / 15 * 0.20 +
          SUM(CASE WHEN order_type IN ('ttm', 'ttm_preorder') AND order_date >= $1::date - 8  AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::numeric / 7  * 0.15
        )) AS east_avg_real,
        GREATEST(0.01, (
          SUM(CASE WHEN order_type IN ('ttm', 'ttm_preorder') AND order_date >= $1::date - 98 AND order_date <= $1::date - 9 THEN ${qtyCol} ELSE 0 END)::numeric / 90 * 0.15 +
          SUM(CASE WHEN order_type IN ('ttm', 'ttm_preorder') AND order_date >= $1::date - 68 AND order_date <= $1::date - 9 THEN ${qtyCol} ELSE 0 END)::numeric / 60 * 0.20 +
          SUM(CASE WHEN order_type IN ('ttm', 'ttm_preorder') AND order_date >= $1::date - 38 AND order_date <= $1::date - 9 THEN ${qtyCol} ELSE 0 END)::numeric / 30 * 0.30 +
          SUM(CASE WHEN order_type IN ('ttm', 'ttm_preorder') AND order_date >= $1::date - 23 AND order_date <= $1::date - 9 THEN ${qtyCol} ELSE 0 END)::numeric / 15 * 0.20 +
          SUM(CASE WHEN order_type IN ('ttm', 'ttm_preorder') AND order_date >= $1::date - 15 AND order_date <= $1::date - 9 THEN ${qtyCol} ELSE 0 END)::numeric / 7  * 0.15
        )) AS east_avg_prev,
        GREATEST(0.01, (
          SUM(CASE WHEN channel IN (${FBA_CHANNELS_SQL}) AND order_type IN ('sales', 'preorder') AND order_date >= $1::date - 91 AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::numeric / 90 * 0.15 +
          SUM(CASE WHEN channel IN (${FBA_CHANNELS_SQL}) AND order_type IN ('sales', 'preorder') AND order_date >= $1::date - 61 AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::numeric / 60 * 0.20 +
          SUM(CASE WHEN channel IN (${FBA_CHANNELS_SQL}) AND order_type IN ('sales', 'preorder') AND order_date >= $1::date - 31 AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::numeric / 30 * 0.30 +
          SUM(CASE WHEN channel IN (${FBA_CHANNELS_SQL}) AND order_type IN ('sales', 'preorder') AND order_date >= $1::date - 16 AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::numeric / 15 * 0.20 +
          SUM(CASE WHEN channel IN (${FBA_CHANNELS_SQL}) AND order_type IN ('sales', 'preorder') AND order_date >= $1::date - 8  AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::numeric / 7  * 0.15
        )) AS fba_avg_real,
        GREATEST(0.01, (
          SUM(CASE WHEN channel IN (${FBA_CHANNELS_SQL}) AND order_type IN ('sales', 'preorder') AND order_date >= $1::date - 98 AND order_date <= $1::date - 9 THEN ${qtyCol} ELSE 0 END)::numeric / 90 * 0.15 +
          SUM(CASE WHEN channel IN (${FBA_CHANNELS_SQL}) AND order_type IN ('sales', 'preorder') AND order_date >= $1::date - 68 AND order_date <= $1::date - 9 THEN ${qtyCol} ELSE 0 END)::numeric / 60 * 0.20 +
          SUM(CASE WHEN channel IN (${FBA_CHANNELS_SQL}) AND order_type IN ('sales', 'preorder') AND order_date >= $1::date - 38 AND order_date <= $1::date - 9 THEN ${qtyCol} ELSE 0 END)::numeric / 30 * 0.30 +
          SUM(CASE WHEN channel IN (${FBA_CHANNELS_SQL}) AND order_type IN ('sales', 'preorder') AND order_date >= $1::date - 23 AND order_date <= $1::date - 9 THEN ${qtyCol} ELSE 0 END)::numeric / 15 * 0.20 +
          SUM(CASE WHEN channel IN (${FBA_CHANNELS_SQL}) AND order_type IN ('sales', 'preorder') AND order_date >= $1::date - 15 AND order_date <= $1::date - 9 THEN ${qtyCol} ELSE 0 END)::numeric / 7  * 0.15
        )) AS fba_avg_prev,
        SUM(CASE WHEN channel IN (${FBA_CHANNELS_SQL}) AND order_type IN ('sales', 'preorder') AND order_date >= $1::date - 91 AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::int AS fba_90d,
        SUM(CASE WHEN channel IN (${FBA_CHANNELS_SQL}) AND order_type IN ('sales', 'preorder') AND order_date >= $1::date - 61 AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::int AS fba_60d,
        SUM(CASE WHEN channel IN (${FBA_CHANNELS_SQL}) AND order_type IN ('sales', 'preorder') AND order_date >= $1::date - 31 AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::int AS fba_30d,
        SUM(CASE WHEN channel IN (${FBA_CHANNELS_SQL}) AND order_type IN ('sales', 'preorder') AND order_date >= $1::date - 16 AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::int AS fba_15d,
        SUM(CASE WHEN channel IN (${FBA_CHANNELS_SQL}) AND order_type IN ('sales', 'preorder') AND order_date >= $1::date - 8  AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::int AS fba_7d,
        SUM(CASE WHEN channel IN (${FBA_CHANNELS_SQL}) AND order_type = 'preorder' AND order_date >= $1::date - 31 AND order_date <= $1::date - 2 THEN ${qtyCol} ELSE 0 END)::int AS fba_30d_pre
      FROM ${table} ${alias}
      WHERE ${alias}.${skuCol} IS NOT NULL
        AND ${alias}.order_date >= $1::date - 98
      GROUP BY ${alias}.${skuCol}
    `, [planningDate]);
    return result.rows as Record<string, unknown>[];
  },

  // ─── Stats refresh: Step 3 (sync SWC products) ─────────────────────

  async upsertSwcProducts(): Promise<void> {
    await primary().query(`
      INSERT INTO shipcore.fc_products
        (master_sku, product_name, category, category_code, status, sales_status,
         moq, order_multiple, cbm_per_unit, case_qty, weight_kg, created_at, updated_at)
      SELECT DISTINCT
        link_master_sku,
        link_master_sku,
        'SWC',
        'SWC',
        'active'::shipcore.fc_product_status,
        'SWC',
        1, 1, 0.078, 1, 2.8,
        NOW(), NOW()
      FROM shipcore.fc_velocity_link_snapshot
      WHERE ${steeringWheelSkuSql("link_master_sku")}
        AND link_master_sku IS NOT NULL
      ON CONFLICT (master_sku) DO UPDATE SET
        category_code = 'SWC',
        -- Only fills a blank. It used to write 'SWC' over whatever was there,
        -- so a Hold / Discontinued / TBD set in SKU Master was gone after the
        -- next Sync (planning team, 2026-11-23).
        sales_status  = COALESCE(NULLIF(BTRIM(fc_products.sales_status), ''), 'SWC'),
        updated_at = NOW()
    `);
  },

  // Stock columns of every row whose SKU the stock read did not return, set
  // to 0. The upsert only writes the SKUs it was given, so a SKU that is not
  // in Workbench's stock would keep the stock it last had: one Workbench has
  // no master product for, or one deleted there.
  async clearStockNotIn(
    table: "shipcore.fc_stats" | "shipcore.fc_stats_custom",
    masterSkus: string[],
    stockColumns: string[],
  ): Promise<number> {
    const result = await primary().query(
      `UPDATE ${table}
          SET ${stockColumns.map((column) => `${column} = 0`).join(", ")},
              updated_at = NOW()
        WHERE master_sku <> ALL($1::text[])
          AND (${stockColumns.map((column) => `COALESCE(${column}, 0) <> 0`).join(" OR ")})`,
      [masterSkus],
    );
    return result.rowCount ?? 0;
  },

  // ─── Shared batch upsert helper ─────────────────────────────────────

  async batchUpsert(
    table: "shipcore.fc_stats" | "shipcore.fc_stats_custom" | "shipcore.fc_inventory_history_snapshot",
    rows: Record<string, unknown>[],
    columns: string[],
    updateSet: string,
    conflictCols: string[] = ["master_sku"],
    batchSize = 500,
  ): Promise<void> {
    for (let i = 0; i < rows.length; i += batchSize) {
      const batch = rows.slice(i, i + batchSize);
      const values = batch
        .map((_, j) => {
          const base = j * columns.length;
          return `(${columns.map((_, k) => `$${base + k + 1}`).join(", ")})`;
        })
        .join(", ");
      const params = batch.flatMap((r) => columns.map((c) => r[c]));
      await primary().query(
        `INSERT INTO ${table} (${columns.join(", ")})
         VALUES ${values}
         ON CONFLICT (${conflictCols.join(", ")}) DO UPDATE SET ${updateSet}`,
        params,
      );
    }
  },
};
