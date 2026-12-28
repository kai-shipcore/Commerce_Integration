import type { Pool } from "pg";
import { getPrimaryPool } from "@/lib/db/primary-db";

type SqlExecutor = Pick<Pool, "query">;

/** A DP container as the pull compares it with Workbench. */
export type LinkedContainerRow = {
  id: string;
  container_number: string;
  workbench_container_id: string | null;
  /** ISO text; null until the first save or read through Workbench, or when a save left changes from Workbench unread. */
  workbench_updated_at: string | null;
  /** Null for a container linked before DP kept Workbench's status. */
  workbench_status: string | null;
};

export type ContainerItemRow = { id: string; master_sku: string; qty: number };

export type DpWarehouseRow = { warehouse_code: string; warehouse_name: string | null };

/** What the pull writes on the container row. */
export type PulledContainerFields = {
  containerNumber: string;
  status: string;
  workbenchStatus: string;
  destWarehouse: string;
  etaDate: string | null;
  etaLaxLgbDate: string | null;
  /** Null keeps DP's: the column is required and Workbench may hold none. */
  cbmCapacity: number | null;
  note: string | null;
  calendarColor: string | null;
  workbenchContainerId: string;
  workbenchUpdatedAt: string;
};

export const WorkbenchContainerPullRepository = {
  /** Every DP container with its link to Workbench, if any. */
  async listContainers(): Promise<LinkedContainerRow[]> {
    const result = await getPrimaryPool().query<LinkedContainerRow>(
      `SELECT id::text AS id,
              container_number,
              workbench_container_id::text AS workbench_container_id,
              to_char(workbench_updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS workbench_updated_at,
              workbench_status
         FROM shipcore.fc_containers
        ORDER BY id`,
    );
    return result.rows;
  },

  /** The same, for one container, locked for the rest of the transaction. */
  async lockContainer(id: string, executor: SqlExecutor): Promise<LinkedContainerRow | null> {
    const result = await executor.query<LinkedContainerRow>(
      `SELECT id::text AS id,
              container_number,
              workbench_container_id::text AS workbench_container_id,
              to_char(workbench_updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS workbench_updated_at,
              workbench_status
         FROM shipcore.fc_containers
        WHERE id = $1::bigint
        FOR UPDATE`,
      [id],
    );
    return result.rows[0] ?? null;
  },

  async listWarehouses(): Promise<DpWarehouseRow[]> {
    const result = await getPrimaryPool().query<DpWarehouseRow>(
      `SELECT warehouse_code, warehouse_name FROM shipcore.fc_warehouses`,
    );
    return result.rows;
  },

  /** The container's destination as DP stores it, a warehouse code. */
  async getDestWarehouse(id: string, executor: SqlExecutor): Promise<string | null> {
    const result = await executor.query<{ dest_warehouse: string | null }>(
      `SELECT dest_warehouse FROM shipcore.fc_containers WHERE id = $1::bigint`,
      [id],
    );
    return result.rows[0]?.dest_warehouse ?? null;
  },

  /** The id of the container holding this number, other than `exceptId`. */
  async findIdByNumber(containerNumber: string, exceptId: string | null, executor: SqlExecutor): Promise<string | null> {
    const result = await executor.query<{ id: string }>(
      `SELECT id::text AS id
         FROM shipcore.fc_containers
        WHERE container_number = $1
          AND ($2::bigint IS NULL OR id <> $2::bigint)
        LIMIT 1`,
      [containerNumber, exceptId],
    );
    return result.rows[0]?.id ?? null;
  },

  async insertContainer(fields: PulledContainerFields, executor: SqlExecutor): Promise<string> {
    const result = await executor.query<{ id: string }>(
      `INSERT INTO shipcore.fc_containers
         (container_number, status, workbench_status, dest_warehouse, eta_date, eta_lax_lgb_date,
          cbm_capacity, note, calendar_color, workbench_container_id, workbench_updated_at,
          created_at, updated_at)
       VALUES ($1, $2::shipcore.fc_container_status, $3, $4, $5::date, $6::date,
               COALESCE($7::numeric, 67.5), $8, $9, $10::uuid, $11::timestamptz,
               NOW(), NOW())
       RETURNING id::text AS id`,
      [
        fields.containerNumber,
        fields.status,
        fields.workbenchStatus,
        fields.destWarehouse,
        fields.etaDate,
        fields.etaLaxLgbDate,
        fields.cbmCapacity,
        fields.note,
        fields.calendarColor,
        fields.workbenchContainerId,
        fields.workbenchUpdatedAt,
      ],
    );
    return result.rows[0]!.id;
  },

  async updateContainer(id: string, fields: PulledContainerFields, executor: SqlExecutor): Promise<void> {
    await executor.query(
      `UPDATE shipcore.fc_containers
          SET container_number = $2,
              status = $3::shipcore.fc_container_status,
              workbench_status = $4,
              dest_warehouse = $5,
              eta_date = $6::date,
              eta_lax_lgb_date = $7::date,
              cbm_capacity = COALESCE($8::numeric, cbm_capacity),
              note = $9,
              calendar_color = $10,
              workbench_container_id = $11::uuid,
              workbench_updated_at = $12::timestamptz,
              updated_at = NOW()
        WHERE id = $1::bigint`,
      [
        id,
        fields.containerNumber,
        fields.status,
        fields.workbenchStatus,
        fields.destWarehouse,
        fields.etaDate,
        fields.etaLaxLgbDate,
        fields.cbmCapacity,
        fields.note,
        fields.calendarColor,
        fields.workbenchContainerId,
        fields.workbenchUpdatedAt,
      ],
    );
  },

  /** The container is DP's alone again: no Workbench id, stamp or status. */
  async clearLink(id: string, executor: SqlExecutor = getPrimaryPool()): Promise<void> {
    await executor.query(
      `UPDATE shipcore.fc_containers
          SET workbench_container_id = NULL,
              workbench_updated_at = NULL,
              workbench_status = NULL
        WHERE id = $1::bigint`,
      [id],
    );
  },

  /**
   * Has the next pull read every linked container again, whatever Workbench's
   * `updatedAt`: for after a write that went past the saves (the sheet
   * import), where DP may hold what Workbench did not take.
   */
  async readAllAgain(executor: SqlExecutor = getPrimaryPool()): Promise<number> {
    const result = await executor.query(
      `UPDATE shipcore.fc_containers
          SET workbench_updated_at = NULL
        WHERE workbench_container_id IS NOT NULL
          AND workbench_updated_at IS NOT NULL`,
    );
    return result.rowCount ?? 0;
  },

  /** Ids of DP drafts linked to a Workbench container, in id order after `afterId`. */
  async listLinkedDraftIds(afterId: string, limit: number): Promise<string[]> {
    const result = await getPrimaryPool().query<{ id: string }>(
      `SELECT id::text AS id
         FROM shipcore.fc_containers
        WHERE status = 'draft'
          AND workbench_container_id IS NOT NULL
          AND id > $1::bigint
        ORDER BY id
        LIMIT $2`,
      [afterId, limit],
    );
    return result.rows.map((row) => row.id);
  },

  /** Ids of linked Final containers DP has as Loaded in Workbench, in id order after `afterId`. */
  async listLoadedFinalIds(afterId: string, limit: number): Promise<string[]> {
    const result = await getPrimaryPool().query<{ id: string }>(
      `SELECT id::text AS id
         FROM shipcore.fc_containers
        WHERE status = 'packing_received'
          AND workbench_container_id IS NOT NULL
          AND workbench_status = 'CARGO_LOADED'
          AND id > $1::bigint
        ORDER BY id
        LIMIT $2`,
      [afterId, limit],
    );
    return result.rows.map((row) => row.id);
  },

  async listItems(containerId: string, executor: SqlExecutor): Promise<ContainerItemRow[]> {
    const result = await executor.query<ContainerItemRow>(
      `SELECT id::text AS id, master_sku, qty
         FROM shipcore.fc_container_items
        WHERE container_id = $1::bigint
        ORDER BY id`,
      [containerId],
    );
    return result.rows;
  },

  async setItemQuantity(itemId: string, qty: number, executor: SqlExecutor): Promise<void> {
    await executor.query(
      `UPDATE shipcore.fc_container_items SET qty = $2::int, updated_at = NOW() WHERE id = $1::bigint`,
      [itemId, qty],
    );
  },

  async deleteItems(itemIds: string[], executor: SqlExecutor): Promise<void> {
    if (itemIds.length === 0) return;
    await executor.query(`DELETE FROM shipcore.fc_container_items WHERE id = ANY($1::bigint[])`, [itemIds]);
  },
};
