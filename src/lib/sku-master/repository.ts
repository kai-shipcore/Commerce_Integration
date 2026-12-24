import { isCarCoverSku, isSteeringWheelSku } from "@/lib/planning/sku-format";
import { getPrimaryPool } from "@/lib/db/primary-db";
import { readStoredSkuSpellings } from "@/lib/planning/stored-sku";
import { getLookupPool } from "@/lib/db/supabase-lookup";
import { normalizeMasterSku, partMasterSkuSql } from "@/lib/planning/master-sku";
import {
  FLOOR_MAT_TYPES,
  OVERRIDE_SALES_STATUSES,
  type FloorMatType,
  type FloorMatSet,
  type FloorMatSetImportFields,
  type OverrideSalesStatus,
} from "@/lib/planning/floor-mat-sets";
import { FloorMatSetRepository } from "@/lib/sku-master/floor-mat-set-repository";

export type ProductKey = "cc" | "fm" | "sc" | "ac" | "swc";

export interface ProductRow {
  master_sku: string;
  product_name: string;
  category: string | null;
  category_code: string | null;
  status: string;
  sales_status: string | null;
  floor_mat_type: FloorMatType | null;
  original_or_custom: string;
  fixed_size?: boolean;
  moq: number | null;
  order_multiple: number | null;
  cbm_per_unit: string | null;
  case_qty: number | null;
  weight_kg: string | null;
}

export interface ResolvedSkuMasterListQuery {
  page: number;
  limit: number;
  offset: number;
  search: string;
  productValues: string[];
  status: "all" | "active" | "inactive";
  salesType: "all" | "Original" | "Custom" | "Part";
  typeFilter: "all" | "In Production" | OverrideSalesStatus;
  floorMatTypeFilter: "all" | FloorMatType;
  fixedSizeFilter?: "all" | "yes" | "no";
}

export interface ExcelSkuRow extends FloorMatSetImportFields {
  masterSku: string;
  cbmPerUnit?: number;
  moq?: number;
  orderMultiple?: number;
  status?: "active" | "inactive";
  /** The lifecycle mark to set. Null is In Production: the mark is cleared. A blank cell (undefined) leaves it. */
  salesStatus?: OverrideSalesStatus | null;
  floorMatType?: FloorMatType;
  /** Fixed Size column: O ticks it, X unticks it, a blank cell leaves it. */
  fixedSize?: boolean;
  /** Original/Custom column. Stored as the override, and only when it differs
   *  from what the SKU reads as now. A part SKU never carries one. */
  originalOrCustom?: "Original" | "Custom";
}

/** A floor mat set the Excel import resolved to its full next state. */
export interface FloorMatSetWrite {
  masterSku: string;
  set: FloorMatSet;
}

export interface ExistingProductValues {
  cbmPerUnit: number | null;
  moq: number | null;
  orderMultiple: number | null;
  status: "active" | "inactive";
  salesStatus: OverrideSalesStatus | null;
  floorMatType: FloorMatType | null;
  fixedSize: boolean;
  /** What the Original/Custom column shows: the override, else order data, else Original; Part by SKU code. */
  originalOrCustom?: "Original" | "Custom" | "Part";
}

export interface UpdateProductFields {
  moq: number | null;
  orderMultiple: number | null;
  cbmPerUnit: number | null;
  caseQty: number | null;
  weightKg: number | null;
  status: "active" | "inactive" | null;
  salesStatus: string | null | undefined;
  /** True when the request named salesStatus at all: a null then means "back
   *  to In Production", not "leave it". */
  salesStatusSpecified: boolean;
  floorMatType: FloorMatType | null | undefined;
  floorMatTypeSpecified: boolean;
  salesTypeOverride: "Original" | "Custom" | null | undefined;
  /** Null leaves it. */
  fixedSize?: boolean | null;
}

type QueryClient = {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
};

const forecastDashboardViewSql = `
  CREATE VIEW shipcore.fc_forecast_dashboard AS
  SELECT p.master_sku,
      p.sub_category_code,
      p.status AS product_status,
      p.moq,
      p.cbm_per_unit,
      COALESCE(st.total_usable_qty, 0::numeric) AS stock_qty,
      COALESCE(st.total_backorder, 0::numeric) AS backorder_qty,
      COALESCE(ib.inbound_qty, 0::bigint) AS inbound_qty,
      ib.nearest_eta,
      fb.adjusted_daily_forecast AS daily_forecast,
      fb.seasonality_factor,
      CASE
        WHEN fb.adjusted_daily_forecast > 0::numeric THEN round(COALESCE(st.total_usable_qty, 0::numeric) / fb.adjusted_daily_forecast)
        ELSE NULL::numeric
      END AS days_of_cover,
      CURRENT_DATE +
      CASE
        WHEN fb.adjusted_daily_forecast > 0::numeric THEN round(COALESCE(st.total_usable_qty, 0::numeric) / fb.adjusted_daily_forecast)::integer
        ELSE 9999
      END AS est_sold_out_date
    FROM shipcore.fc_products p
      LEFT JOIN shipcore.fc_stock_total st ON st.master_sku::text = p.master_sku::text
      LEFT JOIN shipcore.fc_inbound_qty ib ON ib.master_sku::text = p.master_sku::text
      LEFT JOIN LATERAL (
        SELECT fc_forecast_baselines.adjusted_daily_forecast,
          fc_forecast_baselines.seasonality_factor
        FROM shipcore.fc_forecast_baselines
        WHERE fc_forecast_baselines.master_sku::text = p.master_sku::text
        ORDER BY fc_forecast_baselines.forecast_date DESC
        LIMIT 1
      ) fb ON true
    WHERE p.status = 'active'::shipcore.fc_product_status
`;

// Manual lifecycle override only (Hold/Discontinued/TBD). SWC is an item/category designation (it lives in
// the category filter bar instead, matched directly against the raw column below) rather than a
// lifecycle status, so it's excluded here. Legacy rows where p.sales_status was mistakenly
// written as 'Original'/'Custom' (a footgun in the old single-dropdown UI) are also treated as having
// no override, same as NULL — Original/Custom live in originalOrCustomSql.
// The list is a compile-time constant, never user input, so inlining it is safe.
// TBD was a lifecycle mark until 2026-12-24 and can still be stored on a SKU
// the Sync has not rewritten (one Workbench has no master product for). It is
// still a mark to clear, and it reads Discontinued.
const OVERRIDE_STATUS_SQL_LIST = [...OVERRIDE_SALES_STATUSES, "TBD"].map((value) => `'${value}'`).join(", ");
const FLOOR_MAT_TYPE_SQL_LIST = FLOOR_MAT_TYPES.map((value) => `'${value}'`).join(", ");
const overrideStatusOf = (column: string) =>
  `(CASE WHEN ${column} = 'TBD' THEN 'Discontinued' WHEN ${column} IN (${OVERRIDE_STATUS_SQL_LIST}) THEN ${column} ELSE NULL END)`;
const overrideStatusSql = overrideStatusOf("p.sales_status");
// Original vs Custom is derived purely from actual order/velocity data (the is_custom flag baked
// into fc_stats/fc_stats_custom), independent of any manual override on fc_products.
// Replacement parts are a third sales type, and they take precedence over the
// order-derived value: a part SKU is a part whether or not anyone has ordered
// one (see partMasterSkuSql — the classification is derived from the SKU
// itself, since nothing has written fc_products.sales_status = 'Part' since
// fc_replacement_parts was dropped).
const originalOrCustomSqlFor = (alias: string) =>
  `CASE WHEN ${partMasterSkuSql(`${alias}.master_sku`)} THEN 'Part' ELSE COALESCE(${alias}.sales_type_override, (SELECT sales_status FROM shipcore.fc_stats WHERE master_sku = ${alias}.master_sku LIMIT 1), (SELECT sales_status FROM shipcore.fc_stats_custom WHERE master_sku = ${alias}.master_sku LIMIT 1), 'Original') END`;
const originalOrCustomSql = originalOrCustomSqlFor("p");

const PRODUCT_CATEGORY_MAP: Record<string, string> = { cc: "CC", fm: "FM", sc: "SC", ac: "AC", swc: "SWC" };

const PRODUCT_ROW_SELECT_SQL = `
  p.master_sku,
  p.product_name,
  p.category,
  p.category_code,
  p.status::text AS status,
  ${overrideStatusSql} AS sales_status,
  CASE WHEN p.floor_mat_type IN (${FLOOR_MAT_TYPE_SQL_LIST}) THEN p.floor_mat_type ELSE NULL END AS floor_mat_type,
  ${originalOrCustomSql} AS original_or_custom,
  p.fixed_size,
  p.moq,
  p.order_multiple,
  p.cbm_per_unit::text AS cbm_per_unit,
  p.case_qty,
  p.weight_kg::text AS weight_kg
`;

/**
 * Pure product-classification rule: infers category/MOQ/CBM defaults from a
 * master SKU's naming pattern. Used both when shaping DB rows for display
 * (fallback for unset fields) and when building rows to insert during sync/
 * Excel import.
 */
export function inferProduct(masterSku: string): {
  productKey: ProductKey;
  category: string;
  categoryCode: string;
  moq: number;
  cbmPerUnit: number;
  caseQty: number;
  weightKg: number;
} {
  const sku = masterSku.toUpperCase();

  // CA-SWC-… today, CA-SW-… in the unified format (see sku-format.ts).
  if (isSteeringWheelSku(sku)) {
    return { productKey: "swc", category: "SWC", categoryCode: "SWC", moq: 1, cbmPerUnit: 0.078, caseQty: 1, weightKg: 2.8 };
  }

  // A handful of car covers were keyed CA-CC-… (the accessories prefix on a
  // car-cover body, e.g. CA-CC-15-TC-K-DGBK-STR). They are car covers; without
  // this they fall through to Accessories and plan with its MOQ/CBM.
  if (isCarCoverSku(sku) || sku === "C-SJ-GR-7") {
    return { productKey: "cc", category: "Car Cover", categoryCode: "CC", moq: 3, cbmPerUnit: 0.078, caseQty: 3, weightKg: 2.8 };
  }

  if (sku.startsWith("CA-SC-") || sku.startsWith("CL-SC-")) {
    return { productKey: "sc", category: "Seat Cover", categoryCode: "SC", moq: 5, cbmPerUnit: 0.048, caseQty: 1, weightKg: 0.9 };
  }

  if (sku.startsWith("CA-FM-")) {
    return { productKey: "fm", category: "Floor Mat", categoryCode: "FM", moq: 5, cbmPerUnit: 0.125, caseQty: 1, weightKg: 1.4 };
  }

  // The aggregate seat-cover part rows (BACK-/FRONT-SEAT-COVER-PARTS,
  // INDV-SEAT-COVER-PART) do not carry the CA-SC- prefix, so they used to fall
  // through to Accessories and turned up under Car Cover once that group
  // absorbed AC. They are seat covers by any reading of their name.
  if (sku.includes("SEAT-COVER-PART")) {
    return { productKey: "sc", category: "Seat Cover", categoryCode: "SC", moq: 5, cbmPerUnit: 0.048, caseQty: 1, weightKg: 0.9 };
  }

  return { productKey: "ac", category: "Accessories", categoryCode: "AC", moq: 1, cbmPerUnit: 0.05, caseQty: 1, weightKg: 0.5 };
}

async function ensureCbmPrecision(client: QueryClient) {
  const result = await client.query(`
    SELECT numeric_scale
    FROM information_schema.columns
    WHERE table_schema = 'shipcore'
      AND table_name = 'fc_products'
      AND column_name = 'cbm_per_unit'
  `);
  const scale = Number(result.rows[0]?.numeric_scale ?? 0);

  if (scale < 6) {
    await client.query("DROP VIEW IF EXISTS shipcore.fc_forecast_dashboard");
    await client.query(`
      ALTER TABLE shipcore.fc_products
      ALTER COLUMN cbm_per_unit TYPE NUMERIC(14,6)
      USING cbm_per_unit::NUMERIC(14,6)
    `);
    await client.query(forecastDashboardViewSql);
  }
}

/**
 * Pure data access for the SKU Master admin feature (`shipcore.fc_products`
 * on the primary DB). Caching/validation/audit orchestration are Service
 * concerns (see sku-master/service.ts) — this repository only runs queries.
 */
export const SkuMasterRepository = {
  // Letter case is ignored: Container Planning upper-cases what is typed, and a
  // SKU the inventory feed brought in under a name ("Seat Cover Repackage Box -
  // Black (69*12*59 cm)") is stored as written, so an exact match never found
  // it (planning team, 2026-12-22). The row comes back in its stored spelling.
  // Two rows that differ only by case: the one spelled as asked, then the
  // upper-case one.
  async findBySku(masterSku: string): Promise<ProductRow | null> {
    const pool = getPrimaryPool();
    const result = await pool.query<ProductRow>(
      `SELECT ${PRODUCT_ROW_SELECT_SQL}
       FROM shipcore.fc_products p
       WHERE UPPER(p.master_sku) = UPPER($1) AND p.status = 'active'
       ORDER BY (p.master_sku = $1) DESC, (p.master_sku = UPPER(p.master_sku)) DESC
       LIMIT 1`,
      [masterSku]
    );
    return result.rows[0] ?? null;
  },

  buildListFilters(resolved: ResolvedSkuMasterListQuery): { whereClause: string; params: unknown[] } {
    const filters: string[] = [];
    const params: unknown[] = [];

    if (resolved.status !== "all") {
      params.push(resolved.status);
      filters.push(`p.status = $${params.length}::shipcore.fc_product_status`);
    }

    if (resolved.search) {
      params.push(`%${resolved.search}%`);
      filters.push(`p.master_sku ILIKE $${params.length}`);
    }

    // Merged category filter: SWC is a real category_code value (see "swc" in
    // PRODUCT_CATEGORY_MAP), so it flows through categoryCodes like the others.
    const categoryCodes = resolved.productValues
      .map((v) => PRODUCT_CATEGORY_MAP[v])
      .filter((code): code is string => Boolean(code));

    if (categoryCodes.length) {
      params.push(categoryCodes);
      filters.push(`p.category_code = ANY($${params.length}::text[])`);
    }

    if (resolved.salesType !== "all") {
      params.push(resolved.salesType);
      filters.push(`${originalOrCustomSql} = $${params.length}`);
    }

    if (resolved.typeFilter !== "all") {
      if (resolved.typeFilter === "In Production") {
        filters.push(`${overrideStatusSql} IS NULL`);
      } else {
        params.push(resolved.typeFilter);
        filters.push(`${overrideStatusSql} = $${params.length}`);
      }
    }

    if (resolved.floorMatTypeFilter !== "all") {
      params.push(resolved.floorMatTypeFilter);
      filters.push(`p.floor_mat_type = $${params.length}`);
    }

    if (resolved.fixedSizeFilter && resolved.fixedSizeFilter !== "all") {
      filters.push(resolved.fixedSizeFilter === "yes" ? "p.fixed_size" : "NOT p.fixed_size");
    }

    return { whereClause: filters.length > 0 ? filters.join(" AND ") : "TRUE", params };
  },

  async countProducts(resolved: ResolvedSkuMasterListQuery): Promise<number> {
    const pool = getPrimaryPool();
    const { whereClause, params } = this.buildListFilters(resolved);
    const result = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM shipcore.fc_products p WHERE ${whereClause}`,
      params
    );
    return Number(result.rows[0]?.count ?? 0);
  },

  async listProducts(resolved: ResolvedSkuMasterListQuery): Promise<ProductRow[]> {
    const pool = getPrimaryPool();
    const { whereClause, params } = this.buildListFilters(resolved);
    const dataParams = [...params, resolved.limit, resolved.offset];
    const limitParam = dataParams.length - 1;
    const offsetParam = dataParams.length;

    const result = await pool.query<ProductRow>(
      `SELECT ${PRODUCT_ROW_SELECT_SQL}
       FROM shipcore.fc_products p
       WHERE ${whereClause}
       ORDER BY p.category_code NULLS LAST, p.master_sku
       LIMIT $${limitParam} OFFSET $${offsetParam}`,
      dataParams
    );
    return result.rows;
  },

  async getDistinctMasterSkusFromInventory(): Promise<{ sourceRowCount: number; masterSkus: string[] }> {
    const lookup = getLookupPool();
    if (!lookup) {
      throw new Error("SUPABASE_LOOKUP_DATABASE_URL is not configured");
    }
    const client = await lookup.connect();
    try {
      const source = await client.query<{ master_sku: string }>(
        `SELECT DISTINCT btrim(master_sku) AS master_sku
         FROM ecommerce_data.coverland_inventory_by_warehouse
         WHERE master_sku IS NOT NULL AND btrim(master_sku) <> ''
         ORDER BY btrim(master_sku)`
      );
      return {
        sourceRowCount: source.rowCount ?? source.rows.length,
        masterSkus: source.rows.map((row) => normalizeMasterSku(row.master_sku)),
      };
    } finally {
      client.release();
    }
  },

  /**
   * Sync Inventory on the SKU Master page. New master SKUs are inserted as
   * `active`; rows that already exist only get blank product_name / category
   * filled in. Status is deliberately NOT touched on conflict: this used to
   * force `status = 'active'`, which reverted every manual Inactive the moment
   * someone clicked Sync (CC-03-CLSS-J-GR-1TO, 2026-11). Deactivation is a
   * user decision and survives a sync; reactivation is done via Edit.
   */
  async upsertProductsFromSync(masterSkus: string[]): Promise<{ upserted: number }> {
    const primary = getPrimaryPool();
    const client = await primary.connect();

    const rows = [...new Map(masterSkus.map((masterSku) => [masterSku, { masterSku, ...inferProduct(masterSku) }])).values()];

    try {
      await client.query("BEGIN");
      await client.query(`
        CREATE TEMP TABLE stg_fc_products (
          master_sku TEXT,
          product_name TEXT,
          category TEXT,
          category_code TEXT,
          moq INT,
          order_multiple INT,
          cbm_per_unit NUMERIC,
          case_qty INT,
          weight_kg NUMERIC
        ) ON COMMIT DROP
      `);

      if (rows.length > 0) {
        await client.query(
          `INSERT INTO stg_fc_products
             (master_sku, product_name, category, category_code, moq, order_multiple, cbm_per_unit, case_qty, weight_kg)
           SELECT
             unnest($1::text[]),
             unnest($2::text[]),
             unnest($3::text[]),
             unnest($4::text[]),
             unnest($5::int[]),
             unnest($6::int[]),
             unnest($7::numeric[]),
             unnest($8::int[]),
             unnest($9::numeric[])`,
          [
            rows.map((row) => row.masterSku),
            rows.map((row) => row.masterSku),
            rows.map((row) => row.category),
            rows.map((row) => row.categoryCode),
            rows.map((row) => row.moq),
            rows.map((row) => row.moq),
            rows.map((row) => row.cbmPerUnit),
            rows.map((row) => row.caseQty),
            rows.map((row) => row.weightKg),
          ]
        );
      }

      const upsert = await client.query(`
        INSERT INTO shipcore.fc_products (
          master_sku, product_name, category, category_code, status,
          moq, order_multiple, cbm_per_unit, case_qty, weight_kg,
          created_at, updated_at
        )
        SELECT
          master_sku, product_name, category, category_code, 'active',
          moq, order_multiple, cbm_per_unit, case_qty, weight_kg,
          NOW(), NOW()
        FROM stg_fc_products
        ON CONFLICT (master_sku) DO UPDATE SET
          product_name = COALESCE(NULLIF(shipcore.fc_products.product_name, ''), EXCLUDED.product_name),
          category = COALESCE(shipcore.fc_products.category, EXCLUDED.category),
          category_code = COALESCE(shipcore.fc_products.category_code, EXCLUDED.category_code),
          updated_at = NOW()
      `);

      await client.query("COMMIT");
      return { upserted: upsert.rowCount ?? 0 };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  },

  /**
   * Pure backfill for master SKUs discovered in real inventory/sales/pre-order
   * data (see refreshStats) that have no `fc_products` row at all yet — the
   * gap that let 30 real SKUs go unclassified until a manual audit caught it.
   * Unlike upsertProductsFromSync, this never touches a SKU that already has
   * a row: it only INSERTs where none exists, so it can safely run on every
   * automatic "Sync" without silently reactivating a SKU someone deliberately
   * marked inactive via deactivateProduct.
   */
  async insertMissingProducts(masterSkus: string[]): Promise<{ inserted: number }> {
    const primary = getPrimaryPool();
    const client = await primary.connect();

    const rows = [...new Map(masterSkus.map((masterSku) => [masterSku, { masterSku, ...inferProduct(masterSku) }])).values()];

    try {
      await client.query("BEGIN");
      await client.query(`
        CREATE TEMP TABLE stg_fc_products_backfill (
          master_sku TEXT,
          product_name TEXT,
          category TEXT,
          category_code TEXT,
          moq INT,
          order_multiple INT,
          cbm_per_unit NUMERIC,
          case_qty INT,
          weight_kg NUMERIC
        ) ON COMMIT DROP
      `);

      if (rows.length > 0) {
        await client.query(
          `INSERT INTO stg_fc_products_backfill
             (master_sku, product_name, category, category_code, moq, order_multiple, cbm_per_unit, case_qty, weight_kg)
           SELECT
             unnest($1::text[]),
             unnest($2::text[]),
             unnest($3::text[]),
             unnest($4::text[]),
             unnest($5::int[]),
             unnest($6::int[]),
             unnest($7::numeric[]),
             unnest($8::int[]),
             unnest($9::numeric[])`,
          [
            rows.map((row) => row.masterSku),
            rows.map((row) => row.masterSku),
            rows.map((row) => row.category),
            rows.map((row) => row.categoryCode),
            rows.map((row) => row.moq),
            rows.map((row) => row.moq),
            rows.map((row) => row.cbmPerUnit),
            rows.map((row) => row.caseQty),
            rows.map((row) => row.weightKg),
          ]
        );
      }

      const inserted = await client.query(`
        INSERT INTO shipcore.fc_products (
          master_sku, product_name, category, category_code, status,
          moq, order_multiple, cbm_per_unit, case_qty, weight_kg,
          created_at, updated_at
        )
        SELECT
          stg.master_sku, stg.product_name, stg.category, stg.category_code, 'active',
          stg.moq, stg.order_multiple, stg.cbm_per_unit, stg.case_qty, stg.weight_kg,
          NOW(), NOW()
        FROM stg_fc_products_backfill stg
        WHERE NOT EXISTS (
          SELECT 1 FROM shipcore.fc_products p WHERE p.master_sku = stg.master_sku
        )
        ON CONFLICT (master_sku) DO NOTHING
      `);

      await client.query("COMMIT");
      return { inserted: inserted.rowCount ?? 0 };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  },

  async updateProduct(masterSku: string, fields: UpdateProductFields): Promise<boolean> {
    const pool = getPrimaryPool();
    // One statement, so the product and its container lines change together.
    // A container line keeps its own copy of the CBM (fc_container_items.cbm_unit,
    // taken from here when the SKU was added), and Container Planning and the
    // Demand Planning container header read that copy. A CBM saved here used
    // to stop at fc_products, so those two kept the old figure for good
    // (CA-LP-15-L-01-BK-1TO, 2026-12-18: 0.000001 here, 0.05 in FM05-CA-FLOOR).
    // The CBM cell on the Demand Planning grid already carried it over
    // (PlanningDashboardRepository.cascadeContainerItemsCbm).
    const result = await pool.query(
      `WITH updated AS (
       UPDATE shipcore.fc_products
       SET moq = COALESCE($2, moq),
           order_multiple = COALESCE($3, order_multiple),
           cbm_per_unit = COALESCE($4, cbm_per_unit),
           case_qty = COALESCE($5, case_qty),
           weight_kg = COALESCE($6, weight_kg),
           status = COALESCE($7::shipcore.fc_product_status, status),
           -- A null with the field named clears the override (back to In
           -- Production). It used to mean "leave it", so a Hold could be
           -- changed to another override but never removed. Only an override
           -- is cleared: the page shows 'SWC' as no override too, and saving
           -- any other field of that row must not blank it.
           sales_status = CASE
             WHEN $8::text IS NOT NULL THEN $8::text
             WHEN $12::boolean AND sales_status IN (${OVERRIDE_STATUS_SQL_LIST}) THEN NULL
             ELSE sales_status
           END,
           floor_mat_type = CASE WHEN $10::boolean THEN $9::text ELSE floor_mat_type END,
           sales_type_override = CASE WHEN $11::text IS NOT NULL THEN $11::text ELSE sales_type_override END,
           fixed_size = COALESCE($13::boolean, fixed_size),
           updated_at = NOW()
       WHERE master_sku = $1
       RETURNING master_sku, cbm_per_unit
       ),
       container_lines AS (
         UPDATE shipcore.fc_container_items ci
         SET cbm_unit = updated.cbm_per_unit::numeric(14,6),
             updated_at = NOW()
         FROM updated
         WHERE $4::numeric IS NOT NULL
           AND ci.master_sku = updated.master_sku
           AND updated.cbm_per_unit > 0
           AND ci.cbm_unit IS DISTINCT FROM updated.cbm_per_unit::numeric(14,6)
       )
       SELECT master_sku FROM updated`,
      [
        masterSku,
        fields.moq,
        fields.orderMultiple,
        fields.cbmPerUnit,
        fields.caseQty,
        fields.weightKg,
        fields.status,
        fields.salesStatus ?? null,
        fields.floorMatType ?? null,
        fields.floorMatTypeSpecified,
        fields.salesTypeOverride ?? null,
        fields.salesStatusSpecified,
        fields.fixedSize ?? null,
      ]
    );
    return (result.rowCount ?? 0) > 0;
  },

  /** SKU Master's spelling of each SKU, by the SKU in upper case (see stored-sku.ts). */
  getStoredSkuSpellings(skus: string[]): Promise<Map<string, string>> {
    return readStoredSkuSpellings(skus, getPrimaryPool());
  },

  async findExistingValuesBySkus(masterSkus: string[]): Promise<Map<string, ExistingProductValues>> {
    const pool = getPrimaryPool();
    const result = await pool.query<{
      master_sku: string;
      cbm_per_unit: string | null;
      moq: number | null;
      order_multiple: number | null;
      status: "active" | "inactive";
      sales_status: OverrideSalesStatus | null;
      floor_mat_type: FloorMatType | null;
      fixed_size: boolean;
      original_or_custom: "Original" | "Custom" | "Part" | null;
    }>(
      `SELECT p.master_sku, p.cbm_per_unit::text, p.moq, p.order_multiple, p.fixed_size,
              p.status::text AS status,
              ${overrideStatusSql} AS sales_status,
              CASE WHEN p.floor_mat_type IN (${FLOOR_MAT_TYPE_SQL_LIST}) THEN p.floor_mat_type ELSE NULL END AS floor_mat_type,
              ${originalOrCustomSql} AS original_or_custom
       FROM shipcore.fc_products p
       WHERE p.master_sku = ANY($1::text[])`,
      [masterSkus]
    );
    return new Map(
      result.rows.map((row) => [
        row.master_sku,
        {
          cbmPerUnit: row.cbm_per_unit == null ? null : Number(row.cbm_per_unit),
          moq: row.moq,
          orderMultiple: row.order_multiple,
          status: row.status,
          salesStatus: row.sales_status,
          floorMatType: row.floor_mat_type,
          fixedSize: row.fixed_size === true,
          originalOrCustom: row.original_or_custom ?? "Original",
        },
      ])
    );
  },

  /**
   * `floorMatSets` are written in the same transaction, after the product
   * rows exist (fc_floor_mat_sets.master_sku references fc_products).
   */
  async applyExcelImport(
    rows: ExcelSkuRow[],
    floorMatSets: FloorMatSetWrite[] = [],
    actor: string | null = null
  ): Promise<{ updated: number; inserted: number }> {
    const pool = getPrimaryPool();
    const client = await pool.connect();

    try {
      await client.query("BEGIN");
      await client.query(`
        CREATE TEMP TABLE stg_excel_sku (
          master_sku TEXT PRIMARY KEY,
          product_name TEXT,
          category TEXT,
          category_code TEXT,
          imported_moq INT,
          imported_order_multiple INT,
          imported_cbm_per_unit NUMERIC,
          imported_status shipcore.fc_product_status,
          imported_sales_status TEXT,
          imported_floor_mat_type TEXT,
          imported_fixed_size BOOLEAN,
          imported_sales_type TEXT,
          default_moq INT,
          default_order_multiple INT,
          default_cbm_per_unit NUMERIC,
          case_qty INT,
          weight_kg NUMERIC
        ) ON COMMIT DROP
      `);

      await ensureCbmPrecision(client);

      const inferredRows = rows.map((row) => {
        const defaults = inferProduct(row.masterSku);
        return {
          ...defaults,
          masterSku: row.masterSku,
          importedCbmPerUnit: row.cbmPerUnit ?? null,
          importedMoq: row.moq ?? null,
          importedOrderMultiple: row.orderMultiple ?? null,
          importedStatus: row.status ?? null,
          importedSalesStatus: row.salesStatus === null ? "" : row.salesStatus ?? null,
          importedFloorMatType: row.floorMatType ?? null,
          importedFixedSize: row.fixedSize ?? null,
          importedSalesType: row.originalOrCustom ?? null,
        };
      });

      await client.query(
        `INSERT INTO stg_excel_sku
           (master_sku, product_name, category, category_code,
            imported_moq, imported_order_multiple, imported_cbm_per_unit, imported_status, imported_sales_status, imported_floor_mat_type,
            default_moq, default_order_multiple, default_cbm_per_unit,
            case_qty, weight_kg, imported_fixed_size, imported_sales_type)
         SELECT
           unnest($1::text[]),
           unnest($2::text[]),
           unnest($3::text[]),
           unnest($4::text[]),
           unnest($5::int[]),
           unnest($6::int[]),
           unnest($7::numeric[]),
           unnest($8::shipcore.fc_product_status[]),
           unnest($9::text[]),
           unnest($10::text[]),
           unnest($11::int[]),
           unnest($12::int[]),
           unnest($13::numeric[]),
           unnest($14::int[]),
           unnest($15::numeric[]),
           unnest($16::boolean[]),
           unnest($17::text[])`,
        [
          inferredRows.map((row) => row.masterSku),
          inferredRows.map((row) => row.masterSku),
          inferredRows.map((row) => row.category),
          inferredRows.map((row) => row.categoryCode),
          inferredRows.map((row) => row.importedMoq),
          inferredRows.map((row) => row.importedOrderMultiple),
          inferredRows.map((row) => row.importedCbmPerUnit),
          inferredRows.map((row) => row.importedStatus),
          inferredRows.map((row) => row.importedSalesStatus),
          inferredRows.map((row) => row.importedFloorMatType),
          inferredRows.map((row) => row.moq),
          inferredRows.map((row) => row.moq),
          inferredRows.map((row) => row.cbmPerUnit),
          inferredRows.map((row) => row.caseQty),
          inferredRows.map((row) => row.weightKg),
          inferredRows.map((row) => row.importedFixedSize),
          inferredRows.map((row) => row.importedSalesType),
        ]
      );

      const updatedResult = await client.query(`
        UPDATE shipcore.fc_products product
        SET
          cbm_per_unit = COALESCE(stg.imported_cbm_per_unit, product.cbm_per_unit),
          moq = COALESCE(stg.imported_moq, product.moq),
          order_multiple = COALESCE(stg.imported_order_multiple, product.order_multiple),
          status = COALESCE(stg.imported_status, product.status),
          -- '' in the staging row is In Production: a lifecycle mark is
          -- cleared, anything else in the column (SWC, Part) is left.
          sales_status = CASE
            WHEN stg.imported_sales_status = '' THEN
              CASE WHEN product.sales_status IN (${OVERRIDE_STATUS_SQL_LIST}) THEN NULL ELSE product.sales_status END
            ELSE COALESCE(stg.imported_sales_status, product.sales_status)
          END,
          floor_mat_type = COALESCE(stg.imported_floor_mat_type, product.floor_mat_type),
          fixed_size = COALESCE(stg.imported_fixed_size, product.fixed_size),
          -- Written only when the cell differs from what the SKU reads as now.
          -- A file exported and imported back carries every SKU's current
          -- value: storing those would pin each one as an override, and a SKU
          -- read as Original from order data would stop following it.
          sales_type_override = CASE
            WHEN stg.imported_sales_type IS NOT NULL
              AND stg.imported_sales_type IS DISTINCT FROM (${originalOrCustomSqlFor("product")})
              THEN stg.imported_sales_type
            ELSE product.sales_type_override
          END,
          product_name = COALESCE(NULLIF(product.product_name, ''), stg.product_name),
          category = COALESCE(product.category, stg.category),
          category_code = COALESCE(product.category_code, stg.category_code),
          updated_at = NOW()
        FROM stg_excel_sku stg
        WHERE product.master_sku = stg.master_sku
      `);

      // A CBM in the file goes on to the container lines of that SKU, as a
      // single edit does (see updateProduct). Only rows whose file had a CBM.
      await client.query(`
        UPDATE shipcore.fc_container_items ci
        SET cbm_unit = stg.imported_cbm_per_unit::numeric(14,6),
            updated_at = NOW()
        FROM stg_excel_sku stg
        WHERE ci.master_sku = stg.master_sku
          AND stg.imported_cbm_per_unit > 0
          AND ci.cbm_unit IS DISTINCT FROM stg.imported_cbm_per_unit::numeric(14,6)
      `);

      const insertedResult = await client.query(`
        INSERT INTO shipcore.fc_products (
          master_sku, product_name, category, category_code, status,
          moq, order_multiple, cbm_per_unit, case_qty, weight_kg, sales_status, floor_mat_type, fixed_size,
          sales_type_override,
          created_at, updated_at
        )
        SELECT
          master_sku, product_name, category, category_code, COALESCE(imported_status, 'active'::shipcore.fc_product_status),
          COALESCE(imported_moq, default_moq),
          COALESCE(imported_order_multiple, default_order_multiple),
          COALESCE(imported_cbm_per_unit, default_cbm_per_unit),
          case_qty, weight_kg, NULLIF(imported_sales_status, ''), imported_floor_mat_type, COALESCE(imported_fixed_size, FALSE),
          imported_sales_type,
          NOW(), NOW()
        FROM stg_excel_sku stg
        WHERE NOT EXISTS (
          SELECT 1 FROM shipcore.fc_products product WHERE product.master_sku = stg.master_sku
        )
        ON CONFLICT (master_sku) DO NOTHING
      `);

      for (const { masterSku, set } of floorMatSets) {
        await FloorMatSetRepository.save(masterSku, set, actor, client);
      }

      await client.query("COMMIT");
      return { updated: updatedResult.rowCount ?? 0, inserted: insertedResult.rowCount ?? 0 };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  },

  async deactivateProduct(masterSku: string): Promise<void> {
    const pool = getPrimaryPool();
    await pool.query(
      `UPDATE shipcore.fc_products
       SET status = 'inactive', updated_at = NOW()
       WHERE master_sku = $1`,
      [masterSku]
    );
  },
};
