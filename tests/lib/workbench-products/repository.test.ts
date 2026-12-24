import { beforeEach, describe, expect, it, vi } from "vitest";

const primaryQueryMock = vi.fn();
const lookupQueryMock = vi.fn();
let lookupPool: { query: typeof lookupQueryMock } | null;

vi.mock("@/lib/db/primary-db", () => ({ getPrimaryPool: vi.fn(() => ({ query: primaryQueryMock })) }));
vi.mock("@/lib/db/supabase-lookup", () => ({ getLookupPool: vi.fn(() => lookupPool) }));

const { WorkbenchProductRepository } = await import("@/lib/workbench-products/repository");

beforeEach(() => {
  vi.clearAllMocks();
  lookupPool = { query: lookupQueryMock };
});

const viewRow = { id: "p1", sku: "CC-A", production_status: "ON_HOLD", sales_status: "SELLABLE" };

describe("WorkbenchProductRepository reads", () => {
  it("lists registered products and leaves drafts out", async () => {
    lookupQueryMock.mockResolvedValue({ rows: [viewRow] });
    expect(await WorkbenchProductRepository.list()).toEqual([
      { id: "p1", sku: "CC-A", productionStatus: "ON_HOLD", salesStatus: "SELLABLE" },
    ]);
    const sql = String(lookupQueryMock.mock.calls[0][0]);
    expect(sql).toContain("workbench_public.master_product_view");
    expect(sql).toContain("status::text = 'ACTIVE'");
  });

  it("is null, and undefined for one SKU, without a lookup connection", async () => {
    lookupPool = null;
    expect(await WorkbenchProductRepository.list()).toBeNull();
    expect(await WorkbenchProductRepository.findBySku("CC-A")).toBeUndefined();
  });

  it("finds one product whatever its letter case", async () => {
    lookupQueryMock.mockResolvedValue({ rows: [viewRow] });
    expect(await WorkbenchProductRepository.findBySku("cc-a")).toMatchObject({ sku: "CC-A" });
    const [sql, params] = lookupQueryMock.mock.calls[0];
    expect(sql).toContain("UPPER(BTRIM(sku)) = UPPER(BTRIM($1))");
    expect(params).toEqual(["cc-a"]);
    lookupQueryMock.mockResolvedValue({ rows: [] });
    expect(await WorkbenchProductRepository.findBySku("NOPE")).toBeNull();
  });
});

describe("WorkbenchProductRepository writes", () => {
  it("sets status and lifecycle mark only where Workbench says otherwise", async () => {
    primaryQueryMock.mockResolvedValue({ rowCount: 2 });
    const changed = await WorkbenchProductRepository.applyStatuses([
      { id: "p1", sku: "CC-A", productionStatus: "ON_HOLD", salesStatus: "SELLABLE" },
      { id: "p2", sku: "CC-B", productionStatus: "DISCONTINUED", salesStatus: "BLOCKED" },
    ]);
    expect(changed).toBe(2);
    const [sql, params] = primaryQueryMock.mock.calls[0];
    expect(sql).toContain("UPDATE shipcore.fc_products p");
    expect(sql).toContain("WHEN v.production = 'DISCONTINUED' AND v.sales = 'BLOCKED' THEN 'inactive' ELSE 'active'");
    expect(sql).toContain("WHEN v.production = 'DISCONTINUED' THEN 'Discontinued'");
    // TBD went on 2026-12-24: it is still a mark to clear, and is never written.
    expect(sql).toContain("WHEN p.sales_status IN ('Hold', 'Discontinued', 'TBD') THEN NULL");
    expect(sql).not.toContain("THEN 'TBD'");
    expect(sql).toContain("p.sales_status IS DISTINCT FROM");
    expect(params).toEqual([["CC-A", "CC-B"], ["ON_HOLD", "DISCONTINUED"], ["SELLABLE", "BLOCKED"]]);
  });

  it("asks nothing for an empty list", async () => {
    expect(await WorkbenchProductRepository.applyStatuses([])).toBe(0);
    expect(primaryQueryMock).not.toHaveBeenCalled();
  });

  it("counts the Active SKUs that are not in the list", async () => {
    primaryQueryMock.mockResolvedValue({ rows: [{ others: 130, active: 6971 }] });
    expect(await WorkbenchProductRepository.countActiveOthers(["CC-A"])).toEqual({ others: 130, active: 6971 });
    expect(String(primaryQueryMock.mock.calls[0][0])).toContain("WHERE status = 'active'");
  });

  it("sets Inactive the Active SKUs that are not in the list, and deletes nothing", async () => {
    primaryQueryMock.mockResolvedValue({ rowCount: 130 });
    expect(await WorkbenchProductRepository.deactivateOthers(["CC-A"])).toBe(130);
    const [sql, params] = primaryQueryMock.mock.calls[0];
    expect(sql).toContain("SET status = 'inactive'");
    expect(sql).toContain("WHERE status = 'active' AND master_sku <> ALL($1::text[])");
    expect(sql).not.toContain("DELETE");
    expect(params).toEqual([["CC-A"]]);
  });
});

// CBM, MOQ and order multiple are Workbench's (Taeho, 2026-12-24).
describe("WorkbenchProductRepository CBM, MOQ and order multiple", () => {
  const figureRow = { id: "p1", sku: "CC-A", cbm_per_unit: "0.048000", moq: 5, order_multiple: 5 };

  it("lists every product's figures through an outer join, a figure not entered as null", async () => {
    lookupQueryMock.mockResolvedValue({ rows: [figureRow, { id: "p2", sku: "CC-B", cbm_per_unit: null, moq: null, order_multiple: null }] });
    expect(await WorkbenchProductRepository.listProcurement()).toEqual([
      { id: "p1", sku: "CC-A", cbmPerUnit: 0.048, moq: 5, orderMultiple: 5 },
      { id: "p2", sku: "CC-B", cbmPerUnit: null, moq: null, orderMultiple: null },
    ]);
    const sql = String(lookupQueryMock.mock.calls[0][0]);
    expect(sql).toContain("LEFT JOIN workbench_public.master_product_procurement_view");
    expect(sql).toContain("status::text = 'ACTIVE'");
  });

  it("is null without a lookup connection", async () => {
    lookupPool = null;
    expect(await WorkbenchProductRepository.listProcurement()).toBeNull();
  });

  it("writes only where a figure differs, leaves a figure Workbench has not entered, and carries a changed CBM to the container lines", async () => {
    primaryQueryMock.mockResolvedValue({ rowCount: 2 });
    const changed = await WorkbenchProductRepository.applyProcurement([
      { id: "p1", sku: "CC-A", cbmPerUnit: 0.048, moq: 5, orderMultiple: 5 },
      { id: "p2", sku: "CC-B", cbmPerUnit: null, moq: null, orderMultiple: null },
      { id: "p3", sku: "CC-C", cbmPerUnit: null, moq: 9, orderMultiple: null },
    ]);
    expect(changed).toBe(2);
    const [sql, params] = primaryQueryMock.mock.calls[0];
    expect(sql).toContain("cbm_per_unit = COALESCE(v.cbm, p.cbm_per_unit)");
    expect(sql).toContain("v.moq IS NOT NULL AND p.moq IS DISTINCT FROM v.moq");
    expect(sql).toContain("UPDATE shipcore.fc_container_items");
    // The product with no figure at all is not sent.
    expect(params).toEqual([["CC-A", "CC-C"], [0.048, null], [5, 9], [5, null]]);
  });

  it("asks nothing when Workbench has no figure entered", async () => {
    expect(await WorkbenchProductRepository.applyProcurement([{ id: "p2", sku: "CC-B", cbmPerUnit: null, moq: null, orderMultiple: null }])).toBe(0);
    expect(primaryQueryMock).not.toHaveBeenCalled();
  });
});
