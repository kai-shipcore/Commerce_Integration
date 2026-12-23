/**
 * Moves what Demand Pilot keeps under a renamed master SKU's old code to its
 * current code: SKU Master settings, container lines, tabs, Remaining /
 * Mistake stock, notes, floor mat set links and saved view state. Old -> new
 * comes from Workbench's SKU history, as in the Velocity sync, which moves
 * the sales. The old SKU is then set Inactive and its leftover stock cleared.
 *
 *   npx tsx scripts/move-renamed-skus.ts                     preview
 *   npx tsx scripts/move-renamed-skus.ts --apply --backup <new file>
 *
 * The preview runs the same statements on temporary copies of the tables and
 * changes nothing. --apply writes every affected row to the backup file, then
 * changes them in one transaction. Run a Demand Planning Sync afterwards.
 *
 * Settings are copied only onto a new SKU nobody has edited since the Sync
 * added it, so a second run does not undo later edits.
 */
import "dotenv/config";
import { writeFileSync } from "node:fs";
import type { PoolClient } from "pg";
import { getPrimaryPool } from "../src/lib/db/primary-db";
import { getLookupPool } from "../src/lib/db/supabase-lookup";
import { buildSkuAliasMap } from "../src/lib/planning/sku-history";
import { rewriteRenamedSkus } from "../src/lib/planning/renamed-sku-move";
import { VelocityRepository } from "../src/lib/velocity/repository";

const APPLY = process.argv.includes("--apply");
const backupIndex = process.argv.indexOf("--backup");
const BACKUP = backupIndex > 0 ? process.argv[backupIndex + 1] : undefined;

const STOCK_COLUMNS = [
  "back", "west_stock", "east_stock", "total_stock", "west_available_stock", "east_available_stock",
  "fullerton_stock", "canary_stock", "ttm_stock", "ttm_jeff_stock", "dream_trans_stock", "linkone_stock",
  "fullerton_available_stock", "canary_available_stock", "ttm_available_stock", "ttm_jeff_available_stock",
  "dream_trans_available_stock", "linkone_available_stock",
];
// Everything in fc_products but its identity and the two timestamps.
const NOT_COPIED = new Set(["id", "master_sku", "product_name", "created_at", "updated_at"]);

/** Rows keyed by master SKU, and what makes a row unique next to it. */
const KEYED_TABLES: { table: string; within: string[] }[] = [
  { table: "fc_container_items", within: ["container_id"] },
  { table: "fc_container_zero_marks", within: ["container_id"] },
  { table: "fc_planning_scenario_items", within: ["scenario_id", "container_id"] },
  { table: "fc_available_stock", within: [] },
  { table: "fc_planning_sku_notes", within: [] },
  { table: "fc_floor_mat_sets", within: [] },
];
const JSON_TABLES: { table: string; column: string; key: string[] }[] = [
  { table: "fc_planning_scenarios", column: "view_state", key: ["id"] },
  { table: "fc_user_preferences", column: "value", key: ["user_id", "key"] },
];
const TABLES = [
  "fc_products", "fc_stats", "fc_stats_custom",
  ...KEYED_TABLES.map((t) => t.table), ...JSON_TABLES.map((t) => t.table),
];

const t = (table: string) => (APPLY ? `shipcore.${table}` : `pg_temp.${table}`);

async function loadAliases(): Promise<{ aliases: Map<string, string>; inFeed: Set<string> }> {
  const lookup = getLookupPool();
  if (!lookup) throw new Error("SUPABASE_LOOKUP_DATABASE_URL is not set");
  const [history, feed] = await Promise.all([
    VelocityRepository.fetchSkuHistoryFromLookup(lookup),
    lookup.query<{ sku: string }>(`SELECT DISTINCT UPPER(BTRIM(master_sku)) AS sku FROM ecommerce_data.coverland_inventory_by_warehouse`),
  ]);
  return { aliases: buildSkuAliasMap(history), inFeed: new Set(feed.rows.map((row) => row.sku)) };
}

async function run(client: PoolClient, name: string, sql: string, params: unknown[] = []): Promise<void> {
  const result = await client.query(sql, params);
  console.log(`${String(result.rowCount ?? 0).padStart(6)}  ${name}`);
}

async function backUp(client: PoolClient, file: string): Promise<void> {
  const data: Record<string, unknown[]> = {};
  data.moves = (await client.query(`SELECT * FROM sku_move`)).rows;
  for (const table of ["fc_products", "fc_stats", "fc_stats_custom", ...KEYED_TABLES.map((k) => k.table)]) {
    data[table] = (await client.query(
      `SELECT x.* FROM shipcore.${table} x WHERE x.master_sku IN (SELECT old_sku FROM sku_move UNION SELECT new_sku FROM sku_move)`,
    )).rows;
  }
  for (const { table } of JSON_TABLES) data[table] = (await client.query(`SELECT * FROM shipcore.${table}`)).rows;
  // wx: never over an earlier backup.
  writeFileSync(file, JSON.stringify(data), { flag: "wx" });
  console.log(`backup written: ${file}`);
}

async function move(client: PoolClient, aliases: Map<string, string>): Promise<void> {
  const columns = (await client.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns WHERE table_schema = 'shipcore' AND table_name = 'fc_products'`,
  )).rows.map((row) => row.column_name).filter((column) => !NOT_COPIED.has(column));

  await run(client, "SKUs: settings and status copied to the new code", `
    UPDATE ${t("fc_products")} n
       SET ${columns.map((c) => `"${c}" = o."${c}"`).join(", ")},
           product_name = CASE WHEN o.product_name = o.master_sku THEN n.product_name ELSE o.product_name END,
           updated_at = NOW()
      FROM sku_move m JOIN ${t("fc_products")} o ON o.master_sku = m.old_sku
     WHERE n.master_sku = m.new_sku AND n.updated_at = n.created_at`);
  await run(client, "old SKUs set Inactive", `
    UPDATE ${t("fc_products")} o SET status = 'inactive', updated_at = NOW()
      FROM sku_move m WHERE o.master_sku = m.old_sku AND o.status = 'active'`);

  for (const { table, within } of KEYED_TABLES) {
    const taken = `EXISTS (SELECT 1 FROM ${t(table)} y WHERE y.master_sku = m.new_sku${within.map((c) => ` AND y.${c} = x.${c}`).join("")})`;
    // Remaining / Mistake stock can hold several rows of one SKU.
    const free = table === "fc_available_stock" ? "" : `AND NOT ${taken}`;
    await run(client, `${table}: rows moved`, `
      UPDATE ${t(table)} x SET master_sku = m.new_sku FROM sku_move m WHERE x.master_sku = m.old_sku ${free}`);
    const left = await client.query(`SELECT x.* FROM ${t(table)} x JOIN sku_move m ON m.old_sku = x.master_sku`);
    if (left.rowCount) console.log(`        ${table}: ${left.rowCount} LEFT, the new code is already there:`, left.rows.slice(0, 10));
  }

  // The parts a set is made of. old_set_skus records the old code on purpose.
  for (const column of ["front_sku", "rear_sku"]) {
    await run(client, `fc_floor_mat_sets.${column}`, `
      UPDATE ${t("fc_floor_mat_sets")} s SET ${column} = m.new_sku FROM sku_move m WHERE s.${column} = m.old_sku`);
  }
  const jsonColumns = [{ table: "fc_floor_mat_sets", column: "third_rows", key: ["master_sku"] }, ...JSON_TABLES];
  for (const { table, column, key } of jsonColumns) {
    const rows = (await client.query(`SELECT ${key.join(", ")}, ${column} AS json FROM ${t(table)} WHERE ${column} IS NOT NULL FOR UPDATE`)).rows;
    let changed = 0;
    for (const row of rows) {
      const next = JSON.stringify(rewriteRenamedSkus(row.json, aliases));
      if (next === JSON.stringify(row.json)) continue;
      await client.query(
        `UPDATE ${t(table)} SET ${column} = $1::jsonb WHERE ${key.map((k, i) => `${k} = $${i + 2}`).join(" AND ")}`,
        [next, ...key.map((k) => row[k])],
      );
      changed += 1;
    }
    console.log(`${String(changed).padStart(6)}  ${table}.${column}`);
  }

  for (const table of ["fc_stats", "fc_stats_custom"]) {
    await run(client, `${table}: leftover stock cleared on old SKUs`, `
      UPDATE ${t(table)} s SET ${STOCK_COLUMNS.map((c) => `${c} = 0`).join(", ")}, updated_at = NOW()
        FROM sku_move m
       WHERE s.master_sku = m.old_sku AND NOT m.old_in_feed
         AND (${STOCK_COLUMNS.map((c) => `s.${c} <> 0`).join(" OR ")})`);
  }
}

async function main() {
  if (APPLY && !BACKUP) throw new Error("--apply needs --backup <file>");
  const { aliases, inFeed } = await loadAliases();
  if (aliases.size === 0) throw new Error("Workbench's SKU history lists no renamed SKU");

  const client = await getPrimaryPool().connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '10s'");
    const busy = await client.query(
      `SELECT 1 FROM shipcore.fc_planning_stats_refresh_jobs WHERE status NOT IN ('succeeded', 'failed') LIMIT 1`,
    );
    if (APPLY && busy.rowCount) throw new Error("A Demand Planning Sync is running. Try again when it is done.");

    const pairs = [...aliases];
    await client.query(`
      CREATE TEMP TABLE sku_move ON COMMIT DROP AS
      SELECT o.master_sku AS old_sku, n.master_sku AS new_sku, a.old_in_feed
        FROM UNNEST($1::text[], $2::text[], $3::boolean[]) AS a(old_key, new_key, old_in_feed)
        JOIN shipcore.fc_products o ON UPPER(o.master_sku) = a.old_key
        JOIN shipcore.fc_products n ON UPPER(n.master_sku) = UPPER(a.new_key)`,
      [pairs.map(([old]) => old), pairs.map(([, now]) => now), pairs.map(([old]) => inFeed.has(old))],
    );
    const found = (await client.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM sku_move`)).rows[0].n;
    console.log(`${APPLY ? "APPLY" : "PREVIEW (temporary copies, nothing is changed)"}`);
    console.log(`${aliases.size} renamed SKUs, ${found} with both codes in SKU Master\n`);

    if (APPLY) await backUp(client, BACKUP!);
    else for (const table of TABLES) await client.query(`CREATE TEMP TABLE ${table} ON COMMIT DROP AS SELECT * FROM shipcore.${table}`);

    await move(client, aliases);

    const after = await client.query(`
      SELECT m.new_sku IS NOT NULL AS renamed_to, p.status::text, COUNT(*)::int AS skus
        FROM ${t("fc_products")} p LEFT JOIN sku_move m ON m.new_sku = p.master_sku
       WHERE p.category_code = 'FM' GROUP BY 1, 2 ORDER BY 1, 2`);
    console.log("\nFloor mats afterwards:");
    console.table(after.rows);

    await client.query(APPLY ? "COMMIT" : "ROLLBACK");
    console.log(APPLY ? "Committed. Now run a Demand Planning Sync." : "Preview only: nothing was changed.");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

main().then(() => process.exit(0), (error) => {
  console.error(error);
  process.exit(1);
});
