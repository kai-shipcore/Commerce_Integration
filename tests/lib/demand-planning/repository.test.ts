import { FBA_CHANNELS_SQL } from "@/lib/velocity/channels";
import { describe, it, expect, vi, beforeEach } from "vitest";

const primaryQueryMock = vi.fn();
const lookupQueryMock = vi.fn();
let lookupPool: { query: typeof lookupQueryMock } | null = { query: lookupQueryMock };

vi.mock("@/lib/db/primary-db", () => ({ getPrimaryPool: vi.fn(() => ({ query: primaryQueryMock })) }));
vi.mock("@/lib/db/supabase-lookup", () => ({ getLookupPool: vi.fn(() => lookupPool) }));

const { DemandPlanningRepository } = await import("@/lib/demand-planning/repository");

beforeEach(() => {
  vi.clearAllMocks();
  lookupPool = { query: lookupQueryMock };
});

describe("DemandPlanningRepository.getContainerHeaders", () => {
  it("adds no category filter when categoryCode is null", async () => {
    primaryQueryMock.mockResolvedValue({ rows: [] });
    await DemandPlanningRepository.getContainerHeaders(null);
    const [sql, params] = primaryQueryMock.mock.calls[0];
    expect(sql).not.toContain("product_types");
    expect(params).toEqual([]);
  });

  it("filters on the container's own product types, not on the SKUs it holds", async () => {
    primaryQueryMock.mockResolvedValue({ rows: [] });
    await DemandPlanningRepository.getContainerHeaders(["FM"]);
    const [sql, params] = primaryQueryMock.mock.calls[0];
    expect(sql).toContain("product_types && $1::text[]");
    // An empty container used to pass for every category through a NOT EXISTS
    // on its items; nothing about the items may decide this any more.
    expect(sql).not.toContain("fc_container_items");
    expect(params).toEqual([["FM"]]);
  });

  it("still shows a container with no product type set, on every category", async () => {
    primaryQueryMock.mockResolvedValue({ rows: [] });
    await DemandPlanningRepository.getContainerHeaders(["FM"]);
    const [sql] = primaryQueryMock.mock.calls[0];
    expect(sql).toContain("product_types = '{}'");
  });

  it("passes a whole category group through as one parameter", async () => {
    primaryQueryMock.mockResolvedValue({ rows: [] });
    await DemandPlanningRepository.getContainerHeaders(["CC", "SWC", "AC"]);
    const [, params] = primaryQueryMock.mock.calls[0];
    expect(params).toEqual([["CC", "SWC", "AC"]]);
  });
});

describe("DemandPlanningRepository.getOtherCategoryCbm", () => {
  it("reads nothing with no category scope: every SKU is a grid row already", async () => {
    expect(await DemandPlanningRepository.getOtherCategoryCbm(null)).toEqual([]);
    expect(primaryQueryMock).not.toHaveBeenCalled();
  });

  it("sums Active SKUs outside the view's categories, per container", async () => {
    primaryQueryMock.mockResolvedValue({ rows: [{ container_id: 7, other_cbm: 12.5 }] });
    const rows = await DemandPlanningRepository.getOtherCategoryCbm(["CC", "SWC", "AC"]);
    const [sql, params] = primaryQueryMock.mock.calls[0];
    expect(rows).toEqual([{ container_id: 7, other_cbm: 12.5 }]);
    expect(params).toEqual([["CC", "SWC", "AC"]]);
    // The complement of the rows the grid loads, so nothing is counted twice.
    expect(sql).toContain("AND NOT COALESCE((UPPER(p.category_code) = ANY($1::text[])");
    // An Inactive SKU stays out of the total, as it stays off the grid.
    expect(sql).toContain("p.status = 'active'");
    expect(sql).toContain("c.status NOT IN ('complete', 'cancelled')");
    expect(sql).toContain("COALESCE(s.cbm_unit, p.cbm_per_unit, 0)");
  });
});

describe("DemandPlanningRepository.getStatsRows", () => {
  it("uses fc_stats_custom directly in custom mode", async () => {
    primaryQueryMock.mockResolvedValue({ rows: [] });
    await DemandPlanningRepository.getStatsRows({ mode: "custom", categoryCodes: null, inboundStatuses: "('shipped')" });
    const [sql] = primaryQueryMock.mock.calls[0];
    expect(sql).toContain("FROM shipcore.fc_stats_custom s");
  });

  it("returns every stored FBA sales window for today's dashboard", async () => {
    primaryQueryMock.mockResolvedValue({ rows: [] });
    await DemandPlanningRepository.getStatsRows({ mode: "custom", categoryCodes: ["CC"], inboundStatuses: "('shipped')" });
    const [sql] = primaryQueryMock.mock.calls[0];
    for (const column of [
      "fba_90d_sales", "fba_60d_sales", "fba_30d_sales",
      "fba_15d_sales", "fba_7d_sales", "fba_30d_pre",
    ]) {
      expect(sql).toContain(`AS ${column}`);
    }
  });

  it("loads the manual T. Avg current override separately from calculated stats", async () => {
    primaryQueryMock.mockResolvedValue({ rows: [] });
    await DemandPlanningRepository.getStatsRows({ mode: "link", categoryCodes: ["SC"], inboundStatuses: "('shipped')" });
    const [sql] = primaryQueryMock.mock.calls[0];
    expect(sql).toContain("p.total_avg_curr_override::float8");
  });

  it("keeps only SKUs that are Active in SKU Master, with or without a category filter", async () => {
    primaryQueryMock.mockResolvedValue({ rows: [] });
    await DemandPlanningRepository.getStatsRows({ mode: "link", categoryCodes: null, inboundStatuses: "('shipped')" });
    await DemandPlanningRepository.getStatsRows({ mode: "custom", categoryCodes: ["CC"], inboundStatuses: "('shipped')" });
    const [unfiltered, params] = primaryQueryMock.mock.calls[0];
    const [filtered] = primaryQueryMock.mock.calls[1];
    expect(unfiltered).toContain("WHERE p.status = 'active'::shipcore.fc_product_status\n");
    expect(params).toEqual([]);
    expect(filtered).toContain("WHERE p.status = 'active'::shipcore.fc_product_status AND (UPPER(p.category_code) = ANY($1::text[])");
  });

  it("uses fc_stats directly for SC category in link mode", async () => {
    primaryQueryMock.mockResolvedValue({ rows: [] });
    await DemandPlanningRepository.getStatsRows({ mode: "link", categoryCodes: ["SC"], inboundStatuses: "('shipped')" });
    const [sql] = primaryQueryMock.mock.calls[0];
    expect(sql).toContain("FROM shipcore.fc_stats s");
    expect(sql).not.toContain("UNION ALL");
  });

  it("uses a UNION of custom+link for uncategorized link mode", async () => {
    primaryQueryMock.mockResolvedValue({ rows: [] });
    await DemandPlanningRepository.getStatsRows({ mode: "link", categoryCodes: null, inboundStatuses: "('shipped')" });
    const [sql] = primaryQueryMock.mock.calls[0];
    expect(sql).toContain("UNION ALL");
  });

  it("uses the home-stats mirror WHERE clause for FM category", async () => {
    primaryQueryMock.mockResolvedValue({ rows: [] });
    await DemandPlanningRepository.getStatsRows({ mode: "link", categoryCodes: ["FM"], inboundStatuses: "('shipped')" });
    const [sql, params] = primaryQueryMock.mock.calls[0];
    expect(sql).toContain("UPPER(p.category_code) = ANY($1::text[])");
    expect(sql).toContain("'FM' = ANY(string_to_array(UPPER(s.master_sku), '-'))");
    expect(params).toEqual([["FM"]]);
  });

  it("scopes the Car Cover group to its three codes, with CC's SKU-pattern fallback kept", async () => {
    primaryQueryMock.mockResolvedValue({ rows: [] });
    await DemandPlanningRepository.getStatsRows({ mode: "link", categoryCodes: ["CC", "SWC", "AC"], inboundStatuses: "('shipped')" });
    const [sql, params] = primaryQueryMock.mock.calls[0];
    expect(sql).toContain("AND p.category_code = ANY($1::text[])");
    expect(sql).toContain("UPPER(s.master_sku) LIKE 'CC-%'");
    expect(params).toEqual([["CC", "SWC", "AC"]]);
  });

  it("reads a mixed group from each category's own velocity lane", async () => {
    primaryQueryMock.mockResolvedValue({ rows: [] });
    // CC and SWC are planned off custom velocity, AC off link — so the group
    // cannot take either single-table shortcut.
    await DemandPlanningRepository.getStatsRows({ mode: "link", categoryCodes: ["CC", "SWC", "AC"], inboundStatuses: "('shipped')" });
    const [sql] = primaryQueryMock.mock.calls[0];
    expect(sql).toContain("UNION ALL");
  });

  it("still takes the single-table shortcut for a group that shares one lane", async () => {
    primaryQueryMock.mockResolvedValue({ rows: [] });
    await DemandPlanningRepository.getStatsRows({ mode: "link", categoryCodes: ["CC", "SWC"], inboundStatuses: "('shipped')" });
    const [sql, params] = primaryQueryMock.mock.calls[0];
    expect(sql).toContain("FROM shipcore.fc_stats_custom s");
    expect(sql).not.toContain("UNION ALL");
    expect(params).toEqual([["CC", "SWC"]]);
  });

  it("selects Container Info from the most recent completed container per SKU", async () => {
    primaryQueryMock.mockResolvedValue({ rows: [] });
    await DemandPlanningRepository.getStatsRows({ mode: "link", categoryCodes: null, inboundStatuses: "('shipped')" });
    const [sql] = primaryQueryMock.mock.calls[0];
    expect(sql).toContain("SELECT DISTINCT ON (ci.master_sku)");
    expect(sql).toContain("WHERE c.status = 'complete'");
    expect(sql).toContain("COALESCE(c.actual_arrival_date, c.eta_date)::text");
    expect(sql).toContain("COALESCE(c.actual_arrival_date, c.eta_date) DESC NULLS LAST");
    expect(sql).toContain("completed.latest_container");
  });

  it("reports a part SKU as Part, ahead of the order-derived Original/Custom", async () => {
    primaryQueryMock.mockResolvedValue({ rows: [] });
    await DemandPlanningRepository.getStatsRows({ mode: "link", categoryCodes: null, inboundStatuses: "('shipped')" });
    const [sql] = primaryQueryMock.mock.calls[0];
    // Manual override first, then the SKU-derived Part, then the stats value.
    expect(sql).toContain("p.sales_status,");
    expect(sql).toContain("THEN 'Part' END");
    expect(sql).toContain("(^|-)PARTS?(-|$)");
    expect(sql.indexOf("THEN 'Part' END")).toBeLessThan(sql.indexOf("s.sales_status,"));
  });

  // 889 floor mats set to Original on SKU Master stayed Custom on the grid:
  // the override column was not read here (2026-12-16).
  it("reads SKU Master's Original/Custom ahead of the order-derived value", async () => {
    primaryQueryMock.mockResolvedValue({ rows: [] });
    await DemandPlanningRepository.getStatsRows({ mode: "link", categoryCodes: ["FM"], inboundStatuses: "('shipped')" });
    const [sql] = primaryQueryMock.mock.calls[0];
    const lifecycle = sql.indexOf("CASE WHEN p.sales_status NOT IN ('Original', 'Custom') THEN p.sales_status END");
    const override = sql.indexOf("p.sales_type_override,");
    expect(lifecycle).toBeGreaterThan(-1);
    expect(override).toBeGreaterThan(lifecycle);
    expect(override).toBeLessThan(sql.indexOf("s.sales_status,"));
  });
});

describe("DemandPlanningRepository.getSalesSyncedAt", () => {
  it("reads the newest velocity snapshot pull, formatted like getLastSync", async () => {
    primaryQueryMock.mockResolvedValue({ rows: [{ sales_synced_at: "2026-11-02 10:41" }] });
    expect(await DemandPlanningRepository.getSalesSyncedAt()).toBe("2026-11-02 10:41");
    const [sql] = primaryQueryMock.mock.calls[0];
    expect(sql).toContain("MAX(synced_at)");
    expect(sql).toContain("shipcore.fc_velocity_link_snapshot");
    expect(sql).toContain("America/Los_Angeles");
  });

  it("returns null when the snapshot table is empty", async () => {
    primaryQueryMock.mockResolvedValue({ rows: [{ sales_synced_at: null }] });
    expect(await DemandPlanningRepository.getSalesSyncedAt()).toBeNull();
  });
});

describe("DemandPlanningRepository.getVelocitySnapshot", () => {
  it("queries the link snapshot table with link columns", async () => {
    primaryQueryMock.mockResolvedValue({ rows: [] });
    await DemandPlanningRepository.getVelocitySnapshot("link", "2026-01-01");
    const [sql, params] = primaryQueryMock.mock.calls[0];
    expect(sql).toContain("shipcore.fc_velocity_link_snapshot");
    expect(sql).toContain("link_master_sku AS master_sku");
    expect(params).toEqual(["2026-01-01"]);
  });

  it("queries the custom snapshot table with custom columns", async () => {
    primaryQueryMock.mockResolvedValue({ rows: [] });
    await DemandPlanningRepository.getVelocitySnapshot("custom", "2026-01-01");
    const [sql] = primaryQueryMock.mock.calls[0];
    expect(sql).toContain("shipcore.fc_velocity_custom_snapshot");
    expect(sql).toContain("custom_master_sku AS master_sku");
  });

  it("counts pre-orders inside the West and FBA windows (As-of replay matches the live sync)", async () => {
    primaryQueryMock.mockResolvedValue({ rows: [] });
    await DemandPlanningRepository.getVelocitySnapshot("link", "2026-01-01");
    const [sql] = primaryQueryMock.mock.calls[0];
    expect(sql).toContain(`order_type IN ('sales', 'preorder') AND channel NOT IN (${FBA_CHANNELS_SQL})`);
    expect(sql).toContain(`channel IN (${FBA_CHANNELS_SQL}) AND order_type IN ('sales','preorder')`);
    expect(sql).not.toMatch(/order_type ?= ?'sales'/);
    expect(sql).toContain("order_type IN ('ttm', 'ttm_preorder') AND order_date");
    expect(sql).not.toMatch(/order_type ?= ?'ttm' /);
    expect(sql).toContain("AS west_30d_pre");
    expect(sql).toContain("AS east_30d_pre");
    expect(sql).toContain("AS fba_30d_pre");
    const avgSql = sql.slice(sql.indexOf("AS east_30d_pre"), sql.indexOf("AS fba_90d"));
    expect(avgSql).not.toContain("order_type='preorder'");
    expect(avgSql).not.toContain("order_type='ttm_preorder'");
  });
});

describe("raw container detail scope", () => {
  it("keeps all non-complete statuses and the original allocation join", async () => {
    primaryQueryMock.mockResolvedValue({ rows: [] });
    await DemandPlanningRepository.getCrossData({
      mode: "custom", categoryCodes: ["SC", "FM"],
      inboundStatuses: "('shipped', 'packing_received')", rawContainers: true,
    });
    const [sql, params] = primaryQueryMock.mock.calls[0];
    expect(sql).toContain("WHERE c.status NOT IN ('complete', 'cancelled')");
    expect(sql).not.toContain("WHERE c.status IN");
    expect(sql).toContain("COALESCE(ar.allocated_remaining_qty, 0)");
    expect(sql).toContain("s.source_type IN ('remaining', 'mistake')");
    expect(params).toEqual([["SC", "FM"]]);
  });
});

describe("DemandPlanningRepository.getInventoryByWarehouse", () => {
  it("returns null when no lookup pool is available", async () => {
    lookupPool = null;
    const rows = await DemandPlanningRepository.getInventoryByWarehouse();
    expect(rows).toBeNull();
  });

  it("returns rows from the lookup pool when available", async () => {
    lookupQueryMock.mockResolvedValue({ rows: [{ master_sku: "SKU-1" }] });
    const rows = await DemandPlanningRepository.getInventoryByWarehouse();
    expect(rows).toEqual([{ master_sku: "SKU-1" }]);
  });

  // CA-10-SWC-47-BKBK (96) was being added onto CA-SWC-10-47-BKBK (89), so
  // Demand Planning showed 185 against 89 on the Inventory page.
  it("keeps legacy SWC spellings on their own row but still applies the exact remaps", async () => {
    lookupQueryMock.mockResolvedValue({ rows: [] });
    await DemandPlanningRepository.getInventoryByWarehouse();
    const [sql] = lookupQueryMock.mock.calls[0];
    expect(sql).not.toContain("SWC");
    expect(sql).toContain("WHEN master_sku = 'C-SJ-GR-7' THEN 'CC-CS-03-J-GR-1TO'");
    expect(sql).not.toContain("CSP");
  });

  // For one day these rows were dropped as leftovers of removed products. The
  // stock was real (a product inactive in ShipHero), so Demand Planning went
  // back to counting every row.
  it("counts rows the daily update no longer writes", async () => {
    lookupQueryMock.mockResolvedValue({ rows: [] });
    await DemandPlanningRepository.getInventoryByWarehouse();
    const [sql] = lookupQueryMock.mock.calls[0];
    expect(sql).not.toContain("created_at");
  });
});

describe("DemandPlanningRepository.insertMissingStatsRows", () => {
  // 11 Active floor mats on 10-CA-FLOOR had neither stock nor sales, so no
  // stats row, so no row on the dashboard (planning team, 2026-12-03).
  it("gives every Active SKU a row in both stats tables without touching an existing one", async () => {
    primaryQueryMock.mockResolvedValueOnce({ rowCount: 9 }).mockResolvedValueOnce({ rowCount: 11 });
    expect(await DemandPlanningRepository.insertMissingStatsRows()).toBe(11);
    const sqls = primaryQueryMock.mock.calls.map(([sql]) => String(sql));
    expect(sqls).toHaveLength(2);
    expect(sqls[0]).toContain("INSERT INTO shipcore.fc_stats (master_sku)");
    expect(sqls[1]).toContain("INSERT INTO shipcore.fc_stats_custom (master_sku)");
    for (const sql of sqls) {
      expect(sql).toContain("p.status = 'active'");
      expect(sql).toContain("ON CONFLICT (master_sku) DO NOTHING");
    }
  });
});

describe("DemandPlanningRepository.upsertSwcProducts", () => {
  // Every Sync used to set sales_status back to 'SWC', wiping a Hold,
  // Discontinued or TBD someone had set in SKU Master.
  it("keeps a Sales Status that is already set and only fills a blank", async () => {
    primaryQueryMock.mockResolvedValue({ rows: [] });
    await DemandPlanningRepository.upsertSwcProducts();
    const [sql] = primaryQueryMock.mock.calls[0];
    expect(sql).toContain("sales_status  = COALESCE(NULLIF(BTRIM(fc_products.sales_status), ''), 'SWC')");
    expect(sql).not.toMatch(/sales_status\s*=\s*'SWC',/);
  });
});

describe("DemandPlanningRepository.getOosEpisodes", () => {
  it("returns an empty array when no lookup pool is available", async () => {
    lookupPool = null;
    const rows = await DemandPlanningRepository.getOosEpisodes();
    expect(rows).toEqual([]);
  });
});

describe("DemandPlanningRepository.getOosLostDemandRaw", () => {
  it.each([
    ["link", "shipcore.fc_velocity_link_snapshot", "link_master_sku", "link_qty"],
    ["custom", "shipcore.fc_velocity_custom_snapshot", "custom_master_sku", "custom_qty"],
  ] as const)("aggregates %s marketplace quantities from one joined snapshot scan", async (source, table, skuColumn, qtyColumn) => {
    primaryQueryMock.mockResolvedValue({ rows: [] });

    await DemandPlanningRepository.getOosLostDemandRaw(source);

    const [sql] = primaryQueryMock.mock.calls[0];
    expect(sql).toContain(`LEFT JOIN ${table} v`);
    expect(sql).toContain(`ON v.${skuColumn} = ed.master_sku`);
    expect(sql).toContain(`SUM(v.${qtyColumn}) FILTER`);
    expect(sql).toContain("ed.episode_id");
    expect(sql).toContain("GROUP BY");
    expect(sql).not.toContain("SELECT SUM(v.");
  });
});

describe("DemandPlanningRepository.getSalesVelocity", () => {
  it("substitutes $1::date for CURRENT_DATE and passes planningDate", async () => {
    primaryQueryMock.mockResolvedValue({ rows: [] });
    await DemandPlanningRepository.getSalesVelocity("link", "2026-03-01");
    const [sql, params] = primaryQueryMock.mock.calls[0];
    expect(sql).not.toContain("CURRENT_DATE");
    expect(sql).toContain("$1::date - 91");
    expect(params).toEqual(["2026-03-01"]);
  });

  it("counts pre-orders inside the West and FBA sales windows, with the pre column as a breakdown", async () => {
    primaryQueryMock.mockResolvedValue({ rows: [] });
    await DemandPlanningRepository.getSalesVelocity("custom", "2026-03-01");
    const [sql] = primaryQueryMock.mock.calls[0];
    expect(sql).toContain(`channel IN (${FBA_CHANNELS_SQL}) AND order_type IN ('sales', 'preorder')`);
    expect(sql).toContain(`order_type IN ('sales', 'preorder') AND channel NOT IN (${FBA_CHANNELS_SQL})`);
    expect(sql).not.toContain("order_type = 'sales'");
    expect(sql).toContain("order_type = 'preorder'");
    expect(sql).toContain("order_type IN ('ttm', 'ttm_preorder') AND order_date");
    expect(sql).not.toMatch(/order_type = 'ttm' /);
    expect(sql).toContain("AS west_30d_pre");
    expect(sql).toContain("order_type = 'ttm_preorder'");
    expect(sql).toContain("AS east_30d_pre");
    expect(sql).toContain("AS fba_30d_pre");
    // The averages must not add the pre-order buckets on top of windows that already hold them.
    const avgSql = sql.slice(sql.indexOf("AS east_30d_pre"), sql.indexOf("AS fba_90d"));
    expect(avgSql).not.toContain("order_type = 'preorder'");
    expect(avgSql).not.toContain("order_type = 'ttm_preorder'");
    expect(sql).toContain("/ 90 * 0.15");
    expect(sql).toContain("/ 60 * 0.20");
    // West and East were weighted 10 / 15 / 30 / 20 / 15 (90% in all) while FBA
    // had 15 / 20: every average now uses FBA's weights.
    expect(sql).not.toContain("/ 90 * 0.10");
    expect(sql).not.toContain("/ 60 * 0.15");
    expect(sql).not.toContain(`channel IN (${FBA_CHANNELS_SQL}) AND order_date`);
  });
});

describe("DemandPlanningRepository.batchUpsert", () => {
  it("splits rows into batches and builds one INSERT per batch", async () => {
    primaryQueryMock.mockResolvedValue({ rows: [] });
    const rows = Array.from({ length: 3 }, (_, i) => ({ master_sku: `SKU-${i}`, qty: i }));
    await DemandPlanningRepository.batchUpsert("shipcore.fc_stats", rows, ["master_sku", "qty"], "qty = EXCLUDED.qty", ["master_sku"], 2);
    expect(primaryQueryMock).toHaveBeenCalledTimes(2);
    const [firstSql, firstParams] = primaryQueryMock.mock.calls[0];
    expect(firstSql).toContain("INSERT INTO shipcore.fc_stats");
    expect(firstParams).toEqual(["SKU-0", 0, "SKU-1", 1]);
  });
});

describe("DemandPlanningRepository.clearStockNotIn", () => {
  it("zeroes the stock columns of the rows whose SKU is not listed, and only rows that hold something", async () => {
    primaryQueryMock.mockResolvedValue({ rows: [], rowCount: 17 });
    const cleared = await DemandPlanningRepository.clearStockNotIn("shipcore.fc_stats", ["SKU-1", "SKU-2"], ["total_stock", "back"]);
    expect(cleared).toBe(17);
    const [sql, params] = primaryQueryMock.mock.calls[0];
    expect(sql).toContain("UPDATE shipcore.fc_stats");
    expect(sql).toContain("SET total_stock = 0, back = 0");
    expect(sql).toContain("WHERE master_sku <> ALL($1::text[])");
    expect(sql).toContain("COALESCE(total_stock, 0) <> 0 OR COALESCE(back, 0) <> 0");
    expect(params).toEqual([["SKU-1", "SKU-2"]]);
  });
});

describe("DemandPlanningRepository.getInventorySnapshotAsOf", () => {
  it("takes each SKU's latest row at or before the as-of date", async () => {
    lookupQueryMock.mockResolvedValue({ rows: [] });
    await DemandPlanningRepository.getInventorySnapshotAsOf("2026-08-12");
    const [sql, params] = lookupQueryMock.mock.calls[0];
    expect(sql).toContain("ecommerce_data.vw_coverland_inventory_history");
    // The view only records a SKU on days it moved, so an equality filter
    // would drop every SKU that happened not to move that day.
    expect(sql).toContain("snapshot_date <= $1::date");
    expect(sql).toContain("MAX(snapshot_date)");
    expect(params).toEqual(["2026-08-12"]);
  });

  it("sums the rows that normalise onto one master SKU", async () => {
    lookupQueryMock.mockResolvedValue({ rows: [] });
    await DemandPlanningRepository.getInventorySnapshotAsOf("2026-08-12");
    const [sql] = lookupQueryMock.mock.calls[0];
    expect(sql).toContain("SUM(n.available)::int");
    expect(sql).toContain("SUM(n.backorder)::int");
    expect(sql).toContain("GROUP BY n.master_sku, l.snapshot_date");
  });

  it("does not fold legacy SWC spellings onto the current SKU", async () => {
    lookupQueryMock.mockResolvedValue({ rows: [] });
    await DemandPlanningRepository.getInventorySnapshotAsOf("2026-08-12");
    const [sql] = lookupQueryMock.mock.calls[0];
    expect(sql).not.toContain("SWC");
    expect(sql).toContain("WHEN master_sku = 'C-SJ-GR-7' THEN 'CC-CS-03-J-GR-1TO'");
    expect(sql).not.toContain("CSP");
  });

  it("returns nothing when the lookup DB is not configured", async () => {
    lookupPool = null;
    await expect(DemandPlanningRepository.getInventorySnapshotAsOf("2026-08-12")).resolves.toEqual([]);
    expect(lookupQueryMock).not.toHaveBeenCalled();
  });
});

describe("DemandPlanningRepository.getInventoryHistoryCoverage", () => {
  it("skips the zero rows written for out-of-stock tracking, and memoises the answer", async () => {
    lookupQueryMock.mockResolvedValue({ rows: [{ min_date: "2026-03-28", max_date: "2026-09-16" }] });

    const first = await DemandPlanningRepository.getInventoryHistoryCoverage();
    const [sql] = lookupQueryMock.mock.calls[0];
    expect(sql).toContain("COALESCE(available, 0) > 0");
    expect(first).toEqual({ min_date: "2026-03-28", max_date: "2026-09-16" });

    // A full scan of the view, for an answer that moves once a day at most.
    const second = await DemandPlanningRepository.getInventoryHistoryCoverage();
    expect(second).toEqual(first);
    expect(lookupQueryMock).toHaveBeenCalledTimes(1);
  });
});
