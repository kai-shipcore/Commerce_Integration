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
