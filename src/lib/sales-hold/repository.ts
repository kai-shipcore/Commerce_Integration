import { getPrimaryPool } from "@/lib/db/primary-db";
import type { SalesHoldState } from "@/lib/planning/sales-hold";

/**
 * Data access for shipcore.fc_sales_hold: the day-to-day state of the sales
 * hold on Fixed Size SKUs (see src/lib/planning/sales-hold.ts). Queries only.
 */
export const SalesHoldRepository = {
  async countFixedSizeProducts(): Promise<number> {
    const result = await getPrimaryPool().query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM shipcore.fc_products WHERE fixed_size`,
    );
    return Number(result.rows[0]?.count ?? 0);
  },

  /** Drops the state of SKUs that are no longer Fixed Size, so ticking one again starts clean. */
  async deleteNotFixedSize(): Promise<number> {
    const result = await getPrimaryPool().query(
      `DELETE FROM shipcore.fc_sales_hold h
       USING shipcore.fc_products p
       WHERE p.master_sku = h.master_sku AND NOT p.fixed_size`,
    );
    return result.rowCount ?? 0;
  },

  async findAll(): Promise<Map<string, SalesHoldState>> {
    const result = await getPrimaryPool().query<{
      master_sku: string;
      reference_value: number;
      stage: number | null;
      held_since: string | null;
      restocked_on: string | null;
      evaluated_on: string;
    }>(
      `SELECT master_sku,
              reference_value::float8 AS reference_value,
              stage,
              to_char(held_since, 'YYYY-MM-DD')   AS held_since,
              to_char(restocked_on, 'YYYY-MM-DD') AS restocked_on,
              to_char(evaluated_on, 'YYYY-MM-DD') AS evaluated_on
       FROM shipcore.fc_sales_hold`,
    );
    return new Map(
      result.rows.map((row) => [
        row.master_sku,
        {
          referenceValue: Number(row.reference_value),
          stage: row.stage === null ? null : Number(row.stage),
          heldSince: row.held_since,
          restockedOn: row.restocked_on,
          evaluatedOn: row.evaluated_on,
        },
      ]),
    );
  },

  async save(states: Array<{ masterSku: string; state: SalesHoldState }>): Promise<void> {
    if (states.length === 0) return;
    await getPrimaryPool().query(
      `INSERT INTO shipcore.fc_sales_hold
         (master_sku, reference_value, stage, held_since, restocked_on, evaluated_on, updated_at)
       SELECT sku, reference_value, stage, held_since, restocked_on, evaluated_on, NOW()
       FROM unnest($1::text[], $2::numeric[], $3::smallint[], $4::date[], $5::date[], $6::date[])
         AS t(sku, reference_value, stage, held_since, restocked_on, evaluated_on)
       ON CONFLICT (master_sku) DO UPDATE SET
         reference_value = EXCLUDED.reference_value,
         stage           = EXCLUDED.stage,
         held_since      = EXCLUDED.held_since,
         restocked_on    = EXCLUDED.restocked_on,
         evaluated_on    = EXCLUDED.evaluated_on,
         updated_at      = NOW()`,
      [
        states.map(({ masterSku }) => masterSku),
        states.map(({ state }) => state.referenceValue),
        states.map(({ state }) => state.stage),
        states.map(({ state }) => state.heldSince),
        states.map(({ state }) => state.restockedOn),
        states.map(({ state }) => state.evaluatedOn),
      ],
    );
  },
};
