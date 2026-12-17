import { getPrimaryPool } from "@/lib/db/primary-db";

export const ContainerZeroMarkRepository = {
  async containerExists(containerId: number): Promise<boolean> {
    const result = await getPrimaryPool().query(
      `SELECT 1 FROM shipcore.fc_containers WHERE id = $1`,
      [containerId],
    );
    return (result.rowCount ?? 0) > 0;
  },

  async setMarks(containerId: number, masterSkus: string[], createdBy: string | null): Promise<void> {
    if (masterSkus.length === 0) return;
    await getPrimaryPool().query(
      `INSERT INTO shipcore.fc_container_zero_marks (container_id, master_sku, created_by)
       SELECT $1, sku, $3 FROM UNNEST($2::text[]) AS sku
       ON CONFLICT (container_id, master_sku) DO NOTHING`,
      [containerId, masterSkus, createdBy],
    );
  },

  async clearMarks(containerId: number, masterSkus: string[]): Promise<void> {
    if (masterSkus.length === 0) return;
    await getPrimaryPool().query(
      `DELETE FROM shipcore.fc_container_zero_marks
        WHERE container_id = $1 AND master_sku = ANY($2::text[])`,
      [containerId, masterSkus],
    );
  },
};
