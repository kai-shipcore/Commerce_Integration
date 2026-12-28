import type { Pool } from "pg";
import { getPrimaryPool } from "@/lib/db/primary-db";

type SqlExecutor = Pick<Pool, "query">;

export type PushableContainerRow = {
  id: string;
  container_number: string;
  status: string;
  /** DP warehouse code (fc_warehouses.warehouse_code), as the container stores it. */
  dest_warehouse: string | null;
  /** fc_warehouses.warehouse_name for that code; null when the code is not in fc_warehouses. */
  dest_warehouse_name: string | null;
  /** YYYY-MM-DD; the planned arrival at the destination warehouse. */
  eta_date: string | null;
  /** YYYY-MM-DD; the planned arrival at the LA / Long Beach port. */
  eta_lax_lgb_date: string | null;
  items: { sku: string; qty: number }[];
  /** Cubic metres; null when not entered. */
  cbm_capacity: number | null;
  note: string | null;
  /** #RRGGBB, as the Timeline stores it. */
  calendar_color: string | null;
  /** The Workbench container this one is saved as; null until its first save there. */
  workbench_container_id: string | null;
  /** The `updatedAt` Workbench gave the container when DP last saved or read it; null when DP has not caught up with it. */
  workbench_updated_at: string | null;
  /** Workbench's own status when DP last saved or read the container; null when it never has. */
  workbench_status?: string | null;
};

// Dates go out as text: node-pg turns a DATE into a local-midnight Date,
// which shifts a day under any non-UTC process timezone.
const SELECT_CONTAINER = `SELECT c.id::text AS id,
              c.container_number,
              c.status::text AS status,
              c.dest_warehouse,
              w.warehouse_name AS dest_warehouse_name,
              to_char(c.eta_date, 'YYYY-MM-DD') AS eta_date,
              to_char(c.eta_lax_lgb_date, 'YYYY-MM-DD') AS eta_lax_lgb_date,
              COALESCE(item_list.items, '[]'::json) AS items,
              c.cbm_capacity::float8 AS cbm_capacity,
              c.note,
              c.calendar_color,
              c.workbench_container_id::text AS workbench_container_id,
              c.workbench_status,
              to_char(c.workbench_updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS workbench_updated_at
         FROM shipcore.fc_containers c
         LEFT JOIN shipcore.fc_warehouses w
           ON upper(w.warehouse_code) = upper(btrim(c.dest_warehouse))
         LEFT JOIN LATERAL (
           SELECT json_agg(json_build_object('sku', i.master_sku, 'qty', i.qty) ORDER BY i.id) AS items
             FROM shipcore.fc_container_items i
            WHERE i.container_id = c.id
         ) item_list ON TRUE`;

export const WorkbenchContainerPushRepository = {
  /** Every container in one of `statuses`, with its full item list. */
  async listContainers(statuses: readonly string[]): Promise<PushableContainerRow[]> {
    const result = await getPrimaryPool().query<PushableContainerRow>(
      `${SELECT_CONTAINER}
        WHERE c.status::text = ANY($1::text[])
        ORDER BY c.id`,
      [statuses],
    );
    return result.rows;
  },

  /**
   * One container with its full item list. Given a transaction's client, it
   * reads what that transaction has written and not yet committed.
   */
  async getContainer(id: string, executor: SqlExecutor = getPrimaryPool()): Promise<PushableContainerRow | null> {
    const result = await executor.query<PushableContainerRow>(
      `${SELECT_CONTAINER}
        WHERE c.id = $1::bigint`,
      [id],
    );
    return result.rows[0] ?? null;
  },

  /** Ids of containers not linked to Workbench yet, in id order after `afterId`. */
  async listUnlinkedContainerIds(afterId: string, limit: number): Promise<string[]> {
    const result = await getPrimaryPool().query<{ id: string }>(
      `SELECT id::text AS id
         FROM shipcore.fc_containers
        WHERE workbench_container_id IS NULL
          AND id > $1::bigint
        ORDER BY id
        LIMIT $2`,
      [afterId, limit],
    );
    return result.rows.map((row) => row.id);
  },

  /** Containers not linked to Workbench yet, by DP status. */
  async countUnlinkedByStatus(): Promise<Record<string, number>> {
    const result = await getPrimaryPool().query<{ status: string; count: number }>(
      `SELECT status::text AS status, count(*)::int AS count
         FROM shipcore.fc_containers
        WHERE workbench_container_id IS NULL
        GROUP BY 1
        ORDER BY 1`,
    );
    return Object.fromEntries(result.rows.map((row) => [row.status, row.count]));
  },

  /**
   * Records which Workbench container this one is, and the `updatedAt`
   * Workbench gave its last save. Null when Workbench held changes DP has not
   * read: the next pull reads the container then.
   */
  async setWorkbenchLink(
    id: string,
    link: { workbenchContainerId: string; updatedAt: string | null; workbenchStatus: string },
    executor: SqlExecutor = getPrimaryPool(),
  ): Promise<void> {
    await executor.query(
      `UPDATE shipcore.fc_containers
          SET workbench_container_id = $2::uuid,
              workbench_updated_at = $3::timestamptz,
              workbench_status = $4
        WHERE id = $1::bigint`,
      [id, link.workbenchContainerId, link.updatedAt, link.workbenchStatus],
    );
  },
};
