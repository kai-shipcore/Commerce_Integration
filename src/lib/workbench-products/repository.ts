/**
 * Workbench's master products, read through the Supabase lookup DB
 * (`workbench_public.master_product_view`, a foreign view), and their status
 * written onto `shipcore.fc_products`.
 */

import { getPrimaryPool } from "@/lib/db/primary-db";
import { getLookupPool } from "@/lib/db/supabase-lookup";
import {
  dpSalesStatusSql,
  dpStatusSql,
  type WorkbenchProductionStatus,
  type WorkbenchSalesStatus,
} from "@/lib/planning/workbench-product-status";

export type WorkbenchProduct = {
  id: string;
  sku: string;
  productionStatus: WorkbenchProductionStatus;
  salesStatus: WorkbenchSalesStatus;
};

const SELECT_PRODUCT = `
  SELECT id::text AS id, BTRIM(sku) AS sku, production_status::text AS production_status, sales_status::text AS sales_status
    FROM workbench_public.master_product_view
   -- A DRAFT is not a product yet: Workbench refuses it on a container too.
   WHERE status::text = 'ACTIVE' AND sku IS NOT NULL AND BTRIM(sku) <> ''`;

type ProductRow = { id: string; sku: string; production_status: string; sales_status: string };

function toProduct(row: ProductRow): WorkbenchProduct {
  return {
    id: row.id,
    sku: row.sku,
    productionStatus: row.production_status as WorkbenchProductionStatus,
    salesStatus: row.sales_status as WorkbenchSalesStatus,
  };
}

/** What Workbench plans a purchase order with. A figure not entered there is null. */
export type WorkbenchProcurement = {
  id: string;
  sku: string;
  cbmPerUnit: number | null;
  moq: number | null;
  orderMultiple: number | null;
};

// An outer join: a product without figures has no procurement row.
const SELECT_PROCUREMENT = `
  SELECT p.id::text AS id, BTRIM(p.sku) AS sku, r.cbm_per_unit::text AS cbm_per_unit,
         r.minimum_order_quantity AS moq, r.order_multiple
    FROM workbench_public.master_product_view p
    LEFT JOIN workbench_public.master_product_procurement_view r ON r.master_product_id = p.id
   WHERE p.status::text = 'ACTIVE' AND p.sku IS NOT NULL AND BTRIM(p.sku) <> ''`;

type ProcurementRow = { id: string; sku: string; cbm_per_unit: string | null; moq: number | null; order_multiple: number | null };

function toProcurement(row: ProcurementRow): WorkbenchProcurement {
  return {
    id: row.id,
    sku: row.sku,
    cbmPerUnit: row.cbm_per_unit === null ? null : Number(row.cbm_per_unit),
    moq: row.moq,
    orderMultiple: row.order_multiple,
  };
}

export const WorkbenchProductRepository = {
  /** Every registered master product; null without a lookup connection. */
  async list(): Promise<WorkbenchProduct[] | null> {
    const lookup = getLookupPool();
    if (!lookup) return null;
    const result = await lookup.query<ProductRow>(SELECT_PRODUCT);
    return result.rows.map(toProduct);
  },

  /** One master product by its SKU, whatever its letter case; `undefined` when the lookup DB cannot be asked. */
  async findBySku(masterSku: string): Promise<WorkbenchProduct | null | undefined> {
    const lookup = getLookupPool();
    if (!lookup) return undefined;
    const result = await lookup.query<ProductRow>(
      `${SELECT_PRODUCT} AND UPPER(BTRIM(sku)) = UPPER(BTRIM($1)) LIMIT 1`,
      [masterSku],
    );
    return result.rows[0] ? toProduct(result.rows[0]) : null;
  },

  /** Sets status and lifecycle mark on the SKUs whose Workbench status says otherwise. */
  async applyStatuses(products: WorkbenchProduct[]): Promise<number> {
    if (products.length === 0) return 0;
    const result = await getPrimaryPool().query(
      `UPDATE shipcore.fc_products p
          SET status = ${dpStatusSql("v.production", "v.sales")}::shipcore.fc_product_status,
              sales_status = ${dpSalesStatusSql("v.production", "v.sales", "p.sales_status")},
              updated_at = NOW()
         FROM (SELECT unnest($1::text[]) AS sku, unnest($2::text[]) AS production, unnest($3::text[]) AS sales) v
        WHERE p.master_sku = v.sku
          AND (p.status::text <> ${dpStatusSql("v.production", "v.sales")}
               OR p.sales_status IS DISTINCT FROM ${dpSalesStatusSql("v.production", "v.sales", "p.sales_status")})`,
      [products.map((p) => p.sku), products.map((p) => p.productionStatus), products.map((p) => p.salesStatus)],
    );
    return result.rowCount ?? 0;
  },

  /**
   * Every master product's CBM, MOQ and order multiple; null without a lookup
   * connection. A product Workbench has no figures for has no row there, and a
   * figure not entered is null.
   */
  async listProcurement(): Promise<WorkbenchProcurement[] | null> {
    const lookup = getLookupPool();
    if (!lookup) return null;
    const result = await lookup.query<ProcurementRow>(SELECT_PROCUREMENT);
    return result.rows.map(toProcurement);
  },

  /**
   * Sets CBM, MOQ and order multiple on the SKUs where Workbench's differ. A
   * figure Workbench has not entered leaves the one here. A changed CBM goes
   * on to the SKU's container lines, as an edit on SKU Master does.
   */
  async applyProcurement(figures: WorkbenchProcurement[]): Promise<number> {
    const entered = figures.filter((f) => f.cbmPerUnit !== null || f.moq !== null || f.orderMultiple !== null);
    if (entered.length === 0) return 0;
    const result = await getPrimaryPool().query(
      `WITH updated AS (
         UPDATE shipcore.fc_products p
            SET cbm_per_unit = COALESCE(v.cbm, p.cbm_per_unit),
                moq = COALESCE(v.moq, p.moq),
                order_multiple = COALESCE(v.multiple, p.order_multiple),
                updated_at = NOW()
           FROM (SELECT unnest($1::text[]) AS sku, unnest($2::numeric[]) AS cbm,
                        unnest($3::int[]) AS moq, unnest($4::int[]) AS multiple) v
          WHERE p.master_sku = v.sku
            AND ((v.cbm IS NOT NULL AND p.cbm_per_unit IS DISTINCT FROM v.cbm)
              OR (v.moq IS NOT NULL AND p.moq IS DISTINCT FROM v.moq)
              OR (v.multiple IS NOT NULL AND p.order_multiple IS DISTINCT FROM v.multiple))
         RETURNING p.master_sku, p.cbm_per_unit
       ),
       container_lines AS (
         UPDATE shipcore.fc_container_items ci
            SET cbm_unit = updated.cbm_per_unit::numeric(14,6), updated_at = NOW()
           FROM updated
          WHERE ci.master_sku = updated.master_sku
            AND updated.cbm_per_unit > 0
            AND ci.cbm_unit IS DISTINCT FROM updated.cbm_per_unit::numeric(14,6)
       )
       SELECT master_sku FROM updated`,
      [
        entered.map((f) => f.sku),
        entered.map((f) => f.cbmPerUnit),
        entered.map((f) => f.moq),
        entered.map((f) => f.orderMultiple),
      ],
    );
    return result.rowCount ?? 0;
  },

  /** Of the Active SKUs here, how many are not in the list. */
  async countActiveOthers(masterSkus: string[]): Promise<{ others: number; active: number }> {
    const result = await getPrimaryPool().query<{ others: number; active: number }>(
      `SELECT COUNT(*) FILTER (WHERE master_sku <> ALL($1::text[]))::int AS others, COUNT(*)::int AS active
         FROM shipcore.fc_products
        WHERE status = 'active'`,
      [masterSkus],
    );
    return result.rows[0] ?? { others: 0, active: 0 };
  },

  /**
   * Sets Inactive every Active SKU that is not in the list. Nothing is
   * deleted: the row keeps its settings, and its sales and container lines
   * stay where they are (Taeho, 2026-12-23).
   */
  async deactivateOthers(masterSkus: string[]): Promise<number> {
    const result = await getPrimaryPool().query(
      `UPDATE shipcore.fc_products
          SET status = 'inactive', updated_at = NOW()
        WHERE status = 'active' AND master_sku <> ALL($1::text[])`,
      [masterSkus],
    );
    return result.rowCount ?? 0;
  },
};
