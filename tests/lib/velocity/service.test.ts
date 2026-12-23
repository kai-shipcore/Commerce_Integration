import { describe, it, expect, vi, beforeEach } from "vitest";
import { ServiceUnavailableError } from "@/lib/errors";

const repositoryMock = {
  getLinkSalesVelocity: vi.fn(),
  getCustomSalesForSkus: vi.fn(),
  getCustomSalesTotals: vi.fn(),
  getLinkTtmVelocity: vi.fn(),
  getCustomTtmForSkus: vi.fn(),
  getCustomTtmTotals: vi.fn(),
  getCustomSalesVelocity: vi.fn(),
  getCustomTtmVelocity: vi.fn(),
  getLinkPreOrderVelocity: vi.fn(),
  getCustomPreOrderForSkus: vi.fn(),
  getTtmPreOrderForSkus: vi.fn(),
  getPreOrderTotals: vi.fn(),
  queryChannelVelocity: vi.fn(),
  getDistinctChannels: vi.fn(),
  querySnapshotByRanges: vi.fn(),
  querySnapshotPreorder: vi.fn(),
  getLastSyncedAt: vi.fn(),
  checkoutSyncClient: vi.fn(),
  tryAcquireSyncLock: vi.fn(),
  reclaimStaleLock: vi.fn(),
  releaseSyncLock: vi.fn(),
  fetchLinkRowsFromLookup: vi.fn(),
  fetchCustomRowsFromLookup: vi.fn(),
  fetchLinkForecastRowsFromLookup: vi.fn(),
  fetchSkuHistoryFromLookup: vi.fn(),
  findStoredMasterSkus: vi.fn(),
  upsertLinkSnapshot: vi.fn(),
  upsertCustomSnapshot: vi.fn(),
  deleteStaleSnapshots: vi.fn(),
  fetchFbaWebSkuRowsFromLookup: vi.fn(),
  upsertFbaWebSkuSnapshot: vi.fn(),
  deleteStaleFbaWebSkuSnapshot: vi.fn(),
  queryFbaWebSkuByRanges: vi.fn(),
};

const cacheManagerMock = { get: vi.fn(), set: vi.fn(), delete: vi.fn() };
const getLookupPoolMock = vi.fn();
const releaseClientMock = vi.fn();

vi.mock("@/lib/velocity/repository", async () => {
  const actual = await vi.importActual<typeof import("@/lib/velocity/repository")>("@/lib/velocity/repository");
  return { ...actual, VelocityRepository: repositoryMock };
});
vi.mock("@/lib/redis", () => ({ CacheManager: cacheManagerMock }));
vi.mock("@/lib/db/supabase-lookup", () => ({ getLookupPool: getLookupPoolMock }));

const { VelocityService, SyncInProgressError } = await import("@/lib/velocity/service");

const EMPTY_RESULT = { rows: [], totals: null };

beforeEach(() => {
  vi.clearAllMocks();
  cacheManagerMock.get.mockResolvedValue(null);
  getLookupPoolMock.mockReturnValue({});
  repositoryMock.checkoutSyncClient.mockResolvedValue({ release: releaseClientMock });
  repositoryMock.fetchSkuHistoryFromLookup.mockResolvedValue([]);
});

describe("VelocityService.getChannelVelocity", () => {
  const base = {
    isExport: false, page: 1, limit: 100, search: "", platformSource: "", fulfillmentChannel: "",
    sortByKey: "qty90d", sortOrder: "desc" as const, source: "",
  };

  it("source=link maps rows with the full (customQty*) shape", async () => {
    repositoryMock.getLinkSalesVelocity.mockResolvedValue({
      rows: [{ master_sku: "SKU-1", qty_90d: 1, qty_60d: 2, qty_30d: 3, qty_15d: 4, qty_7d: 5, total_count: "1" }],
      totals: { total_90d: "1", total_60d: "2", total_30d: "3", total_15d: "4", total_7d: "5", sku_count: "1" },
    });

    const result = (await VelocityService.getChannelVelocity({ ...base, source: "link" })) as {
      data: Array<Record<string, unknown>>;
      totals: Record<string, unknown>;
    };

    expect(result.data[0]).toMatchObject({ masterSku: "SKU-1", customMasterSku: null, customQty90d: null });
  });

  it("source=custom maps rows with the simple shape (no customQty fields)", async () => {
    repositoryMock.getCustomSalesVelocity.mockResolvedValue(EMPTY_RESULT);
    const result = await VelocityService.getChannelVelocity({ ...base, source: "custom" });
    expect(result.data).toEqual([]);
    expect(repositoryMock.getCustomSalesVelocity).toHaveBeenCalled();
  });

  it("source=link-ttm returns the cached response without querying on a cache hit", async () => {
    const cached = { data: [], totals: {}, pagination: {} };
    cacheManagerMock.get.mockResolvedValue(cached);

    const result = await VelocityService.getChannelVelocity({ ...base, source: "link-ttm" });

    expect(result).toBe(cached);
    expect(repositoryMock.getLinkTtmVelocity).not.toHaveBeenCalled();
  });

  it("source=link-ttm queries and caches on a miss", async () => {
    repositoryMock.getLinkTtmVelocity.mockResolvedValue(EMPTY_RESULT);
    await VelocityService.getChannelVelocity({ ...base, source: "link-ttm" });
    expect(cacheManagerMock.set).toHaveBeenCalledWith(expect.stringContaining("velocity:link-ttm:"), expect.anything(), 900);
  });

  it("source=link-preorder zeroes out qty60d..qty7d", async () => {
    repositoryMock.getLinkPreOrderVelocity.mockResolvedValue({
      rows: [{ master_sku: "SKU-1", qty_90d: 9, qty_60d: 0, qty_30d: 0, qty_15d: 0, qty_7d: 0, total_count: "1" }],
      totals: { total_90d: "9", total_60d: "0", total_30d: "0", total_15d: "0", total_7d: "0", sku_count: "1" },
    });

    const result = (await VelocityService.getChannelVelocity({ ...base, source: "link-preorder" })) as {
      data: Array<Record<string, unknown>>;
      totals: Record<string, unknown>;
    };

    expect(result.data[0]).toMatchObject({ qty90d: 9, qty60d: 0, ttmCount: null, ttmMasterSku: null });
    expect(result.totals.qty60d).toBe(0);
  });

  it("falls back to the legacy raw query when no source is given", async () => {
    repositoryMock.queryChannelVelocity.mockResolvedValue(EMPTY_RESULT);
    await VelocityService.getChannelVelocity(base);
    expect(repositoryMock.queryChannelVelocity).toHaveBeenCalledWith(
      expect.objectContaining({ platformSource: "", fulfillmentChannel: "" })
    );
  });

  it("clamps limit to 10000 when isExport is true", async () => {
    repositoryMock.queryChannelVelocity.mockResolvedValue(EMPTY_RESULT);
    await VelocityService.getChannelVelocity({ ...base, isExport: true, limit: 5 });
    expect(repositoryMock.queryChannelVelocity).toHaveBeenCalledWith(expect.objectContaining({ limit: 10000 }));
  });
});

describe("VelocityService.getSnapshotData", () => {
  it("returns empty arrays when items or channels are missing", async () => {
    const result = await VelocityService.getSnapshotData({ items: [], channels: ["Amazon"], mode: "sales", rangesCsv: "", combined: false });
    expect(result).toEqual({ link: [], custom: [] });
  });

  it("returns empty preorder shape when items/channels are missing in preorder mode", async () => {
    const result = await VelocityService.getSnapshotData({ items: [], channels: [], mode: "preorder", rangesCsv: "", combined: false });
    expect(result).toEqual({ link: [], custom: [], ttm: [] });
  });

  it("filters out invalid date ranges before querying", async () => {
    repositoryMock.querySnapshotByRanges.mockResolvedValue([]);
    await VelocityService.getSnapshotData({
      items: ["Car Cover"], channels: ["Amazon"], mode: "sales",
      rangesCsv: "2026-01-01:2026-01-31,not-a-date:also-not", combined: false,
    });
    const call = repositoryMock.querySnapshotByRanges.mock.calls[0][0];
    expect(call.ranges).toEqual([{ from: "2026-01-01", to: "2026-01-31" }]);
  });

  it("only queries the custom snapshot for Seat Cover", async () => {
    repositoryMock.querySnapshotByRanges.mockResolvedValue([]);
    await VelocityService.getSnapshotData({
      items: ["Car Cover"], channels: ["Amazon"], mode: "sales",
      rangesCsv: "2026-01-01:2026-01-31", combined: false,
    });
    // only the link query fires; custom snapshot query is skipped for non-Seat-Cover items
    expect(repositoryMock.querySnapshotByRanges).toHaveBeenCalledTimes(1);
  });

  it("preorder mode with combined=true skips the separate ttm query", async () => {
    repositoryMock.querySnapshotPreorder.mockResolvedValue([]);
    await VelocityService.getSnapshotData({
      items: ["Car Cover"], channels: ["Amazon"], mode: "preorder",
      rangesCsv: "2026-01-01:2026-01-31", combined: true,
    });
    // only the combined link query fires (no separate ttm query, no custom for Car Cover)
    expect(repositoryMock.querySnapshotPreorder).toHaveBeenCalledTimes(1);
  });
});

describe("VelocityService.getFbaWebSkuData", () => {
  const base = { items: ["Seat Cover"], mode: "sales", rangesCsv: "2026-01-01:2026-01-31", combined: false };

  it("drops non-FBA channels and returns nothing when no FBA channel is left", async () => {
    const result = await VelocityService.getFbaWebSkuData({ ...base, channels: ["Walmart", "Amazon FBM"] });
    expect(result).toEqual({ link: [], custom: [] });
    expect(repositoryMock.queryFbaWebSkuByRanges).not.toHaveBeenCalled();
  });

  it("reads link and custom (Seat Cover) with the sales order types, FBA channels only", async () => {
    repositoryMock.queryFbaWebSkuByRanges.mockResolvedValue([{ web_sku: "AF-1", master_sku: "CA-SC-1", qty_0: 5 }]);
    const result = await VelocityService.getFbaWebSkuData({
      ...base, channels: ["Walmart", "Amazon FBA USA", "Amazon FBA Canada"],
    });
    const calls = repositoryMock.queryFbaWebSkuByRanges.mock.calls.map((c) => c[0]);
    expect(calls.map((c) => c.source)).toEqual(["link", "custom"]);
    expect(calls[0].channels).toEqual(["Amazon FBA USA", "Amazon FBA Canada"]);
    expect(calls[0].orderTypes).toEqual(["sales", "preorder"]);
    expect(result.link).toEqual([{ webSku: "AF-1", masterSku: "CA-SC-1", qtys: [5] }]);
  });

  it("preorder mode reads preorder, ttm_preorder and custom separately", async () => {
    repositoryMock.queryFbaWebSkuByRanges.mockResolvedValue([]);
    const result = await VelocityService.getFbaWebSkuData({ ...base, mode: "preorder", channels: ["Amazon FBA USA"] });
    const types = repositoryMock.queryFbaWebSkuByRanges.mock.calls.map((c) => [c[0].source, c[0].orderTypes]);
    expect(types).toEqual([["link", ["preorder"]], ["link", ["ttm_preorder"]], ["custom", ["preorder"]]]);
    expect(result).toEqual({ link: [], custom: [], ttm: [] });
  });
});

describe("VelocityService enrichment caching", () => {
  it("getCustomEnrich returns the cached value on a hit", async () => {
    const cached = { data: {}, customTotals: {} };
    cacheManagerMock.get.mockResolvedValue(cached);
    const result = await VelocityService.getCustomEnrich(["SKU-1"], "");
    expect(result).toBe(cached);
    expect(repositoryMock.getCustomSalesForSkus).not.toHaveBeenCalled();
  });

  it("getCustomEnrich queries and caches on a miss", async () => {
    repositoryMock.getCustomSalesForSkus.mockResolvedValue(new Map());
    repositoryMock.getCustomSalesTotals.mockResolvedValue(null);
    await VelocityService.getCustomEnrich(["SKU-1"], "");
    expect(cacheManagerMock.set).toHaveBeenCalled();
  });

  it("getCustomEnrichUncached never touches the cache", async () => {
    repositoryMock.getCustomSalesForSkus.mockResolvedValue(new Map());
    repositoryMock.getCustomSalesTotals.mockResolvedValue(null);
    await VelocityService.getCustomEnrichUncached(["SKU-1"], "");
    expect(cacheManagerMock.get).not.toHaveBeenCalled();
    expect(cacheManagerMock.set).not.toHaveBeenCalled();
  });
});

describe("VelocityService.runSync", () => {
  it("throws ServiceUnavailableError when the lookup pool is unavailable", async () => {
    getLookupPoolMock.mockReturnValue(null);
    await expect(VelocityService.runSync(false)).rejects.toThrow(ServiceUnavailableError);
  });

  it("throws SyncInProgressError when the lock can't be acquired and isn't stale", async () => {
    repositoryMock.tryAcquireSyncLock.mockResolvedValue(false);
    repositoryMock.reclaimStaleLock.mockResolvedValue({ reclaimed: false, holdSeconds: 42 });

    await expect(VelocityService.runSync(false)).rejects.toThrow(SyncInProgressError);
    await expect(VelocityService.runSync(false)).rejects.toMatchObject({ holdSeconds: 42 });
    expect(releaseClientMock).toHaveBeenCalled(); // client still released even when lock wasn't ours
  });

  it("retries the lock after reclaiming a stale one", async () => {
    repositoryMock.tryAcquireSyncLock.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    repositoryMock.reclaimStaleLock.mockResolvedValue({ reclaimed: true, holdSeconds: 1000 });
    repositoryMock.fetchLinkRowsFromLookup.mockResolvedValue([]);
    repositoryMock.fetchCustomRowsFromLookup.mockResolvedValue([]);
    repositoryMock.fetchLinkForecastRowsFromLookup.mockResolvedValue([]);
    repositoryMock.upsertLinkSnapshot.mockResolvedValue(0);
    repositoryMock.upsertCustomSnapshot.mockResolvedValue(0);
    repositoryMock.deleteStaleSnapshots.mockResolvedValue({ linkDeleted: 0, customDeleted: 0 });
    repositoryMock.fetchFbaWebSkuRowsFromLookup.mockResolvedValue([]);
    repositoryMock.upsertFbaWebSkuSnapshot.mockResolvedValue(0);
    repositoryMock.deleteStaleFbaWebSkuSnapshot.mockResolvedValue(0);

    const result = await VelocityService.runSync(false);

    expect(result).toEqual({ linkUpserted: 0, customUpserted: 0, linkDeleted: 0, customDeleted: 0, skuRenames: 0, caPrefixFolds: 0 });
    expect(repositoryMock.releaseSyncLock).toHaveBeenCalled();
  });

  it("fetches, upserts, deletes stale rows, and invalidates cache on success", async () => {
    repositoryMock.tryAcquireSyncLock.mockResolvedValue(true);
    repositoryMock.fetchLinkRowsFromLookup.mockResolvedValue([{ link_master_sku: "A" }]);
    repositoryMock.fetchCustomRowsFromLookup.mockResolvedValue([{ custom_master_sku: "B" }]);
    repositoryMock.fetchLinkForecastRowsFromLookup.mockResolvedValue([]);
    repositoryMock.upsertLinkSnapshot.mockResolvedValue(1);
    repositoryMock.upsertCustomSnapshot.mockResolvedValue(1);
    repositoryMock.deleteStaleSnapshots.mockResolvedValue({ linkDeleted: 2, customDeleted: 3 });
    const webRows = [{ web_sku: "AF-1", master_sku: "A" }];
    repositoryMock.fetchFbaWebSkuRowsFromLookup.mockResolvedValue(webRows);
    repositoryMock.upsertFbaWebSkuSnapshot.mockResolvedValue(1);
    repositoryMock.deleteStaleFbaWebSkuSnapshot.mockResolvedValue(0);

    const result = await VelocityService.runSync(true);

    // The FBA web-SKU snapshot is refreshed in the same run, from both views, with the same window.
    expect(repositoryMock.fetchFbaWebSkuRowsFromLookup).toHaveBeenCalledWith(expect.anything(), "link", "");
    expect(repositoryMock.fetchFbaWebSkuRowsFromLookup).toHaveBeenCalledWith(expect.anything(), "custom", "");
    expect(repositoryMock.upsertFbaWebSkuSnapshot).toHaveBeenCalledWith(webRows, "link", expect.any(Date));
    expect(repositoryMock.upsertFbaWebSkuSnapshot).toHaveBeenCalledWith(webRows, "custom", expect.any(Date));
    expect(repositoryMock.deleteStaleFbaWebSkuSnapshot).toHaveBeenCalledWith(expect.any(Date), true);

    expect(result).toEqual({ linkUpserted: 1, customUpserted: 1, linkDeleted: 2, customDeleted: 3, skuRenames: 0, caPrefixFolds: 0 });
    expect(cacheManagerMock.delete).toHaveBeenCalledWith("oos-preorder:sku-list:v4");
    expect(cacheManagerMock.delete).toHaveBeenCalledWith("oos-recovery:sku-list");
    expect(repositoryMock.releaseSyncLock).toHaveBeenCalled();
    expect(releaseClientMock).toHaveBeenCalled();
  });

  const stubEmptySync = () => {
    repositoryMock.tryAcquireSyncLock.mockResolvedValue(true);
    repositoryMock.fetchLinkRowsFromLookup.mockResolvedValue([]);
    repositoryMock.fetchCustomRowsFromLookup.mockResolvedValue([]);
    repositoryMock.fetchLinkForecastRowsFromLookup.mockResolvedValue([]);
    repositoryMock.fetchFbaWebSkuRowsFromLookup.mockResolvedValue([]);
    repositoryMock.upsertLinkSnapshot.mockResolvedValue(0);
    repositoryMock.upsertCustomSnapshot.mockResolvedValue(0);
    repositoryMock.upsertFbaWebSkuSnapshot.mockResolvedValue(0);
    repositoryMock.deleteStaleSnapshots.mockResolvedValue({ linkDeleted: 0, customDeleted: 0 });
    repositoryMock.deleteStaleFbaWebSkuSnapshot.mockResolvedValue(0);
  };

  it("writes a renamed SKU's sales under its current code, added to that code's own", async () => {
    stubEmptySync();
    const day = new Date("2026-11-10T00:00:00Z");
    const sale = (sku: string, qty: number) => ({
      order_date: day, item_category: "Car Cover", channel: "Coverland B2C", order_type: "sales",
      link_master_sku: sku, link_qty: qty, is_custom: "N",
    });
    repositoryMock.fetchLinkRowsFromLookup.mockResolvedValue([sale("CC-CN-15-B-BKLG-STR", 3), sale("CA-CC-15-CN-B-BKLG-STR", 4)]);
    repositoryMock.fetchSkuHistoryFromLookup.mockResolvedValue([
      { masterProductId: "p1", sku: "CC-CN-15-B-BKLG-STR", validFrom: "2026-01-01", validTo: "2026-11-10", currentSku: null },
      { masterProductId: "p1", sku: "CA-CC-15-CN-B-BKLG-STR", validFrom: "2026-11-10", validTo: null, currentSku: null },
    ]);

    const result = await VelocityService.runSync(false);

    expect(repositoryMock.upsertLinkSnapshot.mock.calls[0][0]).toEqual([sale("CA-CC-15-CN-B-BKLG-STR", 7)]);
    expect(result.skuRenames).toBe(1);
  });

  it("still syncs, on the codes as ordered, when the rename history cannot be read", async () => {
    stubEmptySync();
    const rows = [{ link_master_sku: "A", link_qty: 1 }];
    repositoryMock.fetchLinkRowsFromLookup.mockResolvedValue(rows);
    repositoryMock.fetchSkuHistoryFromLookup.mockRejectedValue(new Error("permission denied for foreign table"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = await VelocityService.runSync(false);

    expect(repositoryMock.upsertLinkSnapshot.mock.calls[0][0]).toBe(rows);
    expect(result.skuRenames).toBe(0);
    warn.mockRestore();
  });
});

describe("VelocityService.getLastSyncedAt", () => {
  it("delegates to the repository", async () => {
    repositoryMock.getLastSyncedAt.mockResolvedValue(null);
    expect(await VelocityService.getLastSyncedAt()).toBeNull();
  });
});
