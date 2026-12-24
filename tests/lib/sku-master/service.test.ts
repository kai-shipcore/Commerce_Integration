import { describe, it, expect, vi, beforeEach } from "vitest";
import { NotFoundError, ValidationError } from "@/lib/errors";

const repositoryMock = {
  findBySku: vi.fn(),
  countProducts: vi.fn(),
  listProducts: vi.fn(),
  getDistinctMasterSkusFromInventory: vi.fn(),
  upsertProductsFromSync: vi.fn(),
  updateProduct: vi.fn(),
  findExistingValuesBySkus: vi.fn(),
  getStoredSkuSpellings: vi.fn(),
  applyExcelImport: vi.fn(),
  deactivateProduct: vi.fn(),
};

const floorMatSetRepositoryMock = {
  findBySkus: vi.fn(),
  findExistingProductSkus: vi.fn(),
  save: vi.fn(),
};

const logAuditMock = vi.fn();
const authMock = vi.fn();

vi.mock("@/lib/sku-master/repository", async () => {
  const actual = await vi.importActual<typeof import("@/lib/sku-master/repository")>("@/lib/sku-master/repository");
  return { ...actual, SkuMasterRepository: repositoryMock };
});
vi.mock("@/lib/sku-master/floor-mat-set-repository", () => ({ FloorMatSetRepository: floorMatSetRepositoryMock }));
vi.mock("@/lib/audit", () => ({ logAudit: logAuditMock }));
vi.mock("@/lib/auth", () => ({ auth: authMock }));
const invalidateDashboardMock = vi.fn();
vi.mock("@/lib/planning/dashboard-cache", () => ({ invalidatePlanningDashboardCache: invalidateDashboardMock }));

const applyWorkbenchProductsMock = vi.fn();
const sendStatusMock = vi.fn();
vi.mock("@/lib/workbench-products/service", () => ({
  WorkbenchProductService: { apply: applyWorkbenchProductsMock, send: sendStatusMock },
}));

const { SkuMasterService } = await import("@/lib/sku-master/service");

beforeEach(() => {
  vi.clearAllMocks();
  authMock.mockResolvedValue({ user: { id: "u1", name: "Tester", email: "t@example.com" } });
  // SKU Master spells every SKU in upper case unless a test says otherwise.
  repositoryMock.getStoredSkuSpellings.mockResolvedValue(new Map());
  repositoryMock.findExistingValuesBySkus.mockResolvedValue(new Map());
  applyWorkbenchProductsMock.mockResolvedValue({ status: "applied", products: 2, added: 0, statusChanged: 0, deactivated: 0 });
  floorMatSetRepositoryMock.findBySkus.mockResolvedValue(new Map());
  floorMatSetRepositoryMock.findExistingProductSkus.mockResolvedValue(new Set());
});

describe("SkuMasterService.getProduct", () => {
  it("throws NotFoundError when the SKU doesn't exist", async () => {
    repositoryMock.findBySku.mockResolvedValue(null);
    await expect(SkuMasterService.getProduct("MISSING")).rejects.toThrow(NotFoundError);
  });

  it("shapes the row, falling back to inferred defaults for unset fields", async () => {
    repositoryMock.findBySku.mockResolvedValue({
      master_sku: "CA-FM-01",
      product_name: "Floor Mat",
      category: null,
      category_code: null,
      status: "active",
      sales_status: null,
      original_or_custom: "Original",
      moq: null,
      order_multiple: null,
      cbm_per_unit: null,
      case_qty: null,
      weight_kg: null,
    });

    const result = await SkuMasterService.getProduct("CA-FM-01");

    expect(result.productKey).toBe("fm");
    expect(result.moq).toBe(5); // inferred default for fm
    // orderMultiple intentionally falls back to inferred.moq, not a separate value
    expect(result.orderMultiple).toBe(5);
    expect(result.cbmPerUnit).toBe(0.125);
  });
});

describe("SkuMasterService.listProducts", () => {
  const baseQuery = { search: "", product: "", status: "active", masterSku: "", page: 1, limit: 50, salesType: "all", type: "all", floorMatType: "all" };

  it("rejects an invalid status filter", async () => {
    await expect(SkuMasterService.listProducts({ ...baseQuery, status: "bogus" })).rejects.toThrow(ValidationError);
  });

  it("rejects an invalid salesType filter", async () => {
    await expect(SkuMasterService.listProducts({ ...baseQuery, salesType: "bogus" })).rejects.toThrow(ValidationError);
  });

  it("accepts Part as a sales type and passes it through to the repository", async () => {
    repositoryMock.countProducts.mockResolvedValue(0);
    repositoryMock.listProducts.mockResolvedValue([]);

    await SkuMasterService.listProducts({ ...baseQuery, salesType: "Part" });

    expect(repositoryMock.listProducts.mock.calls[0][0]).toMatchObject({ salesType: "Part" });
  });

  it("rejects an invalid type filter", async () => {
    await expect(SkuMasterService.listProducts({ ...baseQuery, type: "bogus" })).rejects.toThrow(ValidationError);
  });

  it("clamps limit to a 20-200 range and parses the product CSV", async () => {
    repositoryMock.countProducts.mockResolvedValue(0);
    repositoryMock.listProducts.mockResolvedValue([]);

    await SkuMasterService.listProducts({ ...baseQuery, limit: 999, product: "cc, sc ," });

    const resolvedArg = repositoryMock.countProducts.mock.calls[0][0];
    expect(resolvedArg.limit).toBe(200);
    expect(resolvedArg.productValues).toEqual(["cc", "sc"]);
  });

  it("returns shaped rows with pagination", async () => {
    repositoryMock.countProducts.mockResolvedValue(1);
    repositoryMock.listProducts.mockResolvedValue([
      { master_sku: "CA-SC-1", product_name: "Seat Cover", category: "Seat Cover", category_code: "SC", status: "active", sales_status: null, original_or_custom: "Original", moq: 5, order_multiple: 5, cbm_per_unit: "0.048", case_qty: 1, weight_kg: "0.9" },
    ]);

    const result = await SkuMasterService.listProducts(baseQuery);

    expect(result.data).toHaveLength(1);
    expect(result.data[0].masterSku).toBe("CA-SC-1");
    expect(result.pagination).toEqual({ page: 1, limit: 50, total: 1, totalPages: 1 });
  });
});

describe("SkuMasterService.syncFromInventory", () => {
  it("pulls distinct skus from inventory and upserts them", async () => {
    repositoryMock.getDistinctMasterSkusFromInventory.mockResolvedValue({ sourceRowCount: 10, masterSkus: ["A", "B"] });
    repositoryMock.upsertProductsFromSync.mockResolvedValue({ upserted: 2 });

    const result = await SkuMasterService.syncFromInventory();

    expect(repositoryMock.upsertProductsFromSync).toHaveBeenCalledWith(["A", "B"]);
    expect(result).toMatchObject({ sourceRows: 10, upserted: 2 });
  });
});

describe("SkuMasterService.updateProduct", () => {
  it("throws ValidationError when masterSku is missing", async () => {
    await expect(SkuMasterService.updateProduct({ masterSku: "" } as never, null)).rejects.toThrow(ValidationError);
  });

  it("throws ValidationError for an invalid salesStatus", async () => {
    await expect(
      SkuMasterService.updateProduct({ masterSku: "SKU-1", salesStatus: "bogus" } as never, null)
    ).rejects.toThrow(ValidationError);
  });

  it("throws ValidationError for an invalid status", async () => {
    await expect(
      SkuMasterService.updateProduct({ masterSku: "SKU-1", status: "bogus" } as never, null)
    ).rejects.toThrow(ValidationError);
  });

  it("treats an echoed Part classification as no override change and still saves other fields", async () => {
    repositoryMock.updateProduct.mockResolvedValue(true);

    await SkuMasterService.updateProduct(
      { masterSku: "CA-SC-PART-BB-F-DB", originalOrCustom: "Part", status: "inactive" } as never,
      null
    );

    expect(repositoryMock.updateProduct).toHaveBeenCalledWith(
      "CA-SC-PART-BB-F-DB",
      expect.objectContaining({ status: "inactive", salesTypeOverride: undefined })
    );
  });

  it("still rejects an unknown classification", async () => {
    await expect(
      SkuMasterService.updateProduct({ masterSku: "SKU-1", originalOrCustom: "Bogus" } as never, null)
    ).rejects.toThrow("Invalid originalOrCustom");
  });

  it("reads a named null salesStatus as In Production, and a missing one as no change", async () => {
    repositoryMock.updateProduct.mockResolvedValue(true);

    await SkuMasterService.updateProduct({ masterSku: "SKU-1", salesStatus: null } as never, null);
    expect(repositoryMock.updateProduct).toHaveBeenLastCalledWith(
      "SKU-1",
      expect.objectContaining({ salesStatus: null, salesStatusSpecified: true })
    );

    await SkuMasterService.updateProduct({ masterSku: "SKU-1", moq: 5 } as never, null);
    expect(repositoryMock.updateProduct).toHaveBeenLastCalledWith(
      "SKU-1",
      expect.objectContaining({ salesStatus: undefined, salesStatusSpecified: false })
    );
  });

  it("passes an Original/Custom override to the repository", async () => {
    repositoryMock.updateProduct.mockResolvedValue(true);

    await SkuMasterService.updateProduct(
      { masterSku: "SKU-1", originalOrCustom: "Custom" } as never,
      null
    );

    expect(repositoryMock.updateProduct).toHaveBeenCalledWith(
      "SKU-1",
      expect.objectContaining({ salesTypeOverride: "Custom" })
    );
  });

  it("throws NotFoundError when the repository finds no matching row", async () => {
    repositoryMock.updateProduct.mockResolvedValue(false);
    await expect(SkuMasterService.updateProduct({ masterSku: "SKU-1" } as never, null)).rejects.toThrow(NotFoundError);
  });

  // CBM, MOQ and order multiple are Workbench's and are edited there (Taeho,
  // 2026-12-24): a request that still names them saves its other fields.
  it("clamps numeric fields, leaves CBM, MOQ and order multiple alone, and logs an audit entry", async () => {
    repositoryMock.updateProduct.mockResolvedValue(true);

    await SkuMasterService.updateProduct(
      { masterSku: "SKU-1", moq: 7, orderMultiple: 7, cbmPerUnit: 0.2, weightKg: -1, caseQty: 0, status: "ACTIVE" } as never,
      "1.2.3.4"
    );

    expect(repositoryMock.updateProduct).toHaveBeenCalledWith("SKU-1", expect.objectContaining({
      moq: null, orderMultiple: null, caseQty: 1, weightKg: 0, cbmPerUnit: null, status: "active",
    }));
    expect(logAuditMock.mock.calls.at(-1)?.[0].after).not.toHaveProperty("moq");
    expect(logAuditMock).toHaveBeenCalledWith(expect.objectContaining({ entityId: "SKU-1", action: "update", ip: "1.2.3.4" }));
  });

  it("logs a delete action when status is set to inactive", async () => {
    repositoryMock.updateProduct.mockResolvedValue(true);

    await SkuMasterService.updateProduct({ masterSku: "SKU-1", status: "inactive" } as never, null);

    expect(logAuditMock).toHaveBeenCalledWith(expect.objectContaining({ action: "delete" }));
  });
});

describe("SkuMasterService excel import", () => {
  it("throws ValidationError when no rows are valid", async () => {
    await expect(SkuMasterService.previewExcelImport([{ masterSku: "" }])).rejects.toThrow(ValidationError);
    await expect(SkuMasterService.applyExcelImport([])).rejects.toThrow(ValidationError);
  });

  it("previews an insert for a brand-new SKU", async () => {
    repositoryMock.findExistingValuesBySkus.mockResolvedValue(new Map());

    const result = await SkuMasterService.previewExcelImport([{ masterSku: "ca-fm-99", status: "active" }]);

    expect(result.summary).toEqual({ insert: 1, update: 0, unchanged: 0 });
    expect(result.rows[0]).toMatchObject({ masterSku: "CA-FM-99", action: "insert" });
  });

  it("reads the Fixed Size column: O ticks, X unticks, a blank leaves it", async () => {
    repositoryMock.findExistingValuesBySkus.mockResolvedValue(
      new Map([
        ["CA-SC-1", { cbmPerUnit: 0.1, moq: 5, orderMultiple: 5, status: "active", salesStatus: null, floorMatType: null, fixedSize: false }],
        ["CA-SC-2", { cbmPerUnit: 0.1, moq: 5, orderMultiple: 5, status: "active", salesStatus: null, floorMatType: null, fixedSize: true }],
        ["CA-SC-3", { cbmPerUnit: 0.1, moq: 5, orderMultiple: 5, status: "active", salesStatus: null, floorMatType: null, fixedSize: true }],
      ])
    );

    const result = await SkuMasterService.previewExcelImport([
      { masterSku: "CA-SC-1", fixedSize: "O" },
      { masterSku: "CA-SC-2", fixedSize: "x" },
      { masterSku: "CA-SC-3", fixedSize: "", status: "active" },
    ]);

    expect(result.rows.map((row) => [row.masterSku, row.next.fixedSize, row.changedFields])).toEqual([
      ["CA-SC-1", true, ["fixedSize"]],
      ["CA-SC-2", false, ["fixedSize"]],
      ["CA-SC-3", true, []],
    ]);
    await expect(
      SkuMasterService.previewExcelImport([{ masterSku: "CA-SC-1", fixedSize: "maybe" }])
    ).rejects.toThrow("Invalid Fixed Size");
  });

  it("reads the Original/Custom column and shows a change only where it differs", async () => {
    const base = { cbmPerUnit: 0.1, moq: 5, orderMultiple: 5, status: "active", salesStatus: null, floorMatType: null, fixedSize: false };
    repositoryMock.findExistingValuesBySkus.mockResolvedValue(
      new Map([
        ["CA-SC-1", { ...base, originalOrCustom: "Original" }],
        ["CA-SC-2", { ...base, originalOrCustom: "Custom" }],
        ["CA-SC-3", { ...base, originalOrCustom: "Custom" }],
        ["CA-SC-PART-ARM5-BR", { ...base, originalOrCustom: "Part" }],
      ])
    );

    const result = await SkuMasterService.previewExcelImport([
      { masterSku: "CA-SC-1", originalOrCustom: "custom" },
      { masterSku: "CA-SC-2", originalOrCustom: "Custom" },
      { masterSku: "CA-SC-3", originalOrCustom: "", status: "active" },
      { masterSku: "CA-SC-PART-ARM5-BR", originalOrCustom: "Part", fixedSize: "O" },
      { masterSku: "CA-SC-NEW", originalOrCustom: "Custom" },
    ]);

    expect(result.rows.map((row) => [row.masterSku, row.action, row.next.originalOrCustom, row.changedFields.includes("originalOrCustom")])).toEqual([
      ["CA-SC-1", "update", "Custom", true],
      ["CA-SC-2", "unchanged", "Custom", false],
      ["CA-SC-3", "unchanged", "Custom", false],
      ["CA-SC-PART-ARM5-BR", "update", "Part", false],
      ["CA-SC-NEW", "insert", "Custom", true],
    ]);
  });

  it("rejects an Original/Custom cell that cannot apply to the SKU", async () => {
    await expect(
      SkuMasterService.previewExcelImport([{ masterSku: "CA-SC-1", originalOrCustom: "Hold" }])
    ).rejects.toThrow("Invalid Original/Custom");
    await expect(
      SkuMasterService.previewExcelImport([{ masterSku: "CA-SC-1", originalOrCustom: "Part" }])
    ).rejects.toThrow("cannot be set to Part");
    await expect(
      SkuMasterService.previewExcelImport([{ masterSku: "CA-SC-PART-ARM5-BR", originalOrCustom: "Original" }])
    ).rejects.toThrow("is a Part");
  });

  it("passes Original/Custom to the repository and drops Part", async () => {
    repositoryMock.applyExcelImport.mockResolvedValue({ updated: 2, inserted: 0 });

    await SkuMasterService.applyExcelImport([
      { masterSku: "CA-SC-1", originalOrCustom: "CUSTOM" },
      { masterSku: "CA-SC-PART-ARM5-BR", originalOrCustom: "Part", fixedSize: "O" },
    ]);

    const rows = repositoryMock.applyExcelImport.mock.calls.at(-1)?.[0];
    expect(rows).toEqual([
      expect.objectContaining({ masterSku: "CA-SC-1", originalOrCustom: "Custom" }),
      expect.objectContaining({ masterSku: "CA-SC-PART-ARM5-BR", originalOrCustom: undefined, fixedSize: true }),
    ]);
  });

  it("normalizes and previews imported Status and Type values", async () => {
    repositoryMock.findExistingValuesBySkus.mockResolvedValue(
      new Map([["CA-FM-99", {
        cbmPerUnit: 0.1,
        moq: 10,
        orderMultiple: 10,
        status: "active",
        salesStatus: null,
      }]])
    );

    const result = await SkuMasterService.previewExcelImport([
      { masterSku: "ca-fm-99", status: "INACTIVE", salesStatus: "discontinued" },
    ]);

    expect(result.rows[0]).toMatchObject({
      action: "update",
      next: { status: "inactive", salesStatus: "Discontinued" },
      changedFields: ["status", "salesStatus"],
    });
  });

  it("rejects invalid imported Status and Sales Status values", async () => {
    await expect(
      SkuMasterService.previewExcelImport([{ masterSku: "CA-FM-99", status: "archived" }])
    ).rejects.toThrow("Invalid Sales Status");
    await expect(
      SkuMasterService.previewExcelImport([{ masterSku: "CA-FM-99", salesStatus: "Original" }])
    ).rejects.toThrow("Invalid Production Status");
  });

  it("previews unchanged when imported values match the existing row", async () => {
    repositoryMock.findExistingValuesBySkus.mockResolvedValue(
      new Map([["CA-FM-99", { cbmPerUnit: 0.1, moq: 10, orderMultiple: 10, status: "active" }]])
    );

    const result = await SkuMasterService.previewExcelImport([{ masterSku: "ca-fm-99", status: "active" }]);

    expect(result.rows[0]).toMatchObject({ action: "unchanged", changedFields: [] });
  });

  // parseExcelRows upper-cases the SKU column; a SKU stored under a name must
  // update its own row, not add an upper-case twin (planning team, 2026-12-22).
  it("imports a row under SKU Master's spelling of the SKU", async () => {
    const stored = "Seat Cover Repackage Box - Black (69*12*59 cm)";
    repositoryMock.getStoredSkuSpellings.mockResolvedValue(new Map([[stored.toUpperCase(), stored]]));
    repositoryMock.applyExcelImport.mockResolvedValue({ updated: 1, inserted: 1 });

    await SkuMasterService.applyExcelImport([
      { masterSku: stored, fixedSize: "O" },
      { masterSku: "ca-ac-new", fixedSize: "O" },
    ]);

    expect(repositoryMock.getStoredSkuSpellings).toHaveBeenCalledWith([stored.toUpperCase(), "CA-AC-NEW"]);
    const rows = repositoryMock.applyExcelImport.mock.calls.at(-1)?.[0] as Array<{ masterSku: string }>;
    expect(rows.map((row) => row.masterSku)).toEqual([stored, "CA-AC-NEW"]);
  });

  it("applies the import via the repository", async () => {
    repositoryMock.applyExcelImport.mockResolvedValue({ updated: 1, inserted: 2 });

    const result = await SkuMasterService.applyExcelImport([{ masterSku: "ca-fm-99", fixedSize: "O" }]);

    expect(result).toEqual({ imported: 1, upserted: 3, updated: 1, inserted: 2 });
    expect(repositoryMock.applyExcelImport).toHaveBeenCalledWith(
      [expect.objectContaining({ masterSku: "CA-FM-99", fixedSize: true })],
      [],
      null
    );
    expect(invalidateDashboardMock).toHaveBeenCalled();
  });
});

const SET = {
  frontSku: "CA-FM-TX-80-S1-A",
  rearSku: "CA-FM-TX-80-S2-A",
  preOrder12: true,
  preOrder3: null,
  thirdRows: [
    { sku: "CA-FM-TX-80-S3-A", preOrder: true },
    { sku: "CA-FM-TX-80-S3-B", preOrder: false },
  ],
  oldSetSkus: ["CA-FM-80-OLD-C"],
};

describe("SkuMasterService floor mat sets", () => {
  it("attaches the stored set to floor mat rows in the list", async () => {
    repositoryMock.countProducts.mockResolvedValue(2);
    repositoryMock.listProducts.mockResolvedValue([
      { master_sku: "CA-FM-80-FM1", product_name: "", category: null, category_code: "FM", status: "active", sales_status: null, floor_mat_type: "1+2 Set", original_or_custom: "Original", moq: 5, order_multiple: 5, cbm_per_unit: "0.1", case_qty: 1, weight_kg: "1" },
      { master_sku: "CA-SC-1", product_name: "", category: null, category_code: "SC", status: "active", sales_status: null, original_or_custom: "Original", moq: 5, order_multiple: 5, cbm_per_unit: "0.1", case_qty: 1, weight_kg: "1" },
    ]);
    floorMatSetRepositoryMock.findBySkus.mockResolvedValue(new Map([["CA-FM-80-FM1", SET]]));

    const result = await SkuMasterService.listProducts({
      search: "", product: "", status: "active", masterSku: "", page: 1, limit: 50, salesType: "all", type: "all", floorMatType: "1+2 Set",
    });

    // Only floor mat SKUs are looked up.
    expect(floorMatSetRepositoryMock.findBySkus).toHaveBeenCalledWith(["CA-FM-80-FM1"]);
    expect(result.data[0]).toMatchObject({ floorMatType: "1+2 Set", floorMatSet: SET });
    expect(result.data[1].floorMatSet).toBeNull();
  });

  it("accepts a floor mat type on a floor mat SKU and rejects it elsewhere", async () => {
    repositoryMock.updateProduct.mockResolvedValue(true);

    await SkuMasterService.updateProduct({ masterSku: "CA-FM-80-FM1", floorMatType: "1st Row" } as never, null);
    expect(repositoryMock.updateProduct).toHaveBeenCalledWith("CA-FM-80-FM1", expect.objectContaining({ floorMatType: "1st Row" }));

    await expect(
      SkuMasterService.updateProduct({ masterSku: "CA-SC-1", floorMatType: "1st Row" } as never, null)
    ).rejects.toThrow("floor mat type");
  });

  it("saves the set, invalidates the dashboard cache, and audits it", async () => {
    repositoryMock.updateProduct.mockResolvedValue(true);
    floorMatSetRepositoryMock.findExistingProductSkus.mockResolvedValue(
      new Set(["CA-FM-TX-80-S1-A", "CA-FM-TX-80-S2-A", "CA-FM-TX-80-S3-A", "CA-FM-TX-80-S3-B"])
    );

    await SkuMasterService.updateProduct(
      {
        masterSku: "CA-FM-80-FM1",
        floorMatSet: { ...SET, frontSku: " ca-fm-tx-80-s1-a ", thirdRows: [{ sku: "CA-FM-TX-80-S3-A", preOrder: "Yes" }, { sku: "CA-FM-TX-80-S3-B", preOrder: "None" }, { sku: "" }] },
      } as never,
      null
    );

    expect(floorMatSetRepositoryMock.save).toHaveBeenCalledWith("CA-FM-80-FM1", SET, "Tester");
    expect(invalidateDashboardMock).toHaveBeenCalled();
    expect(logAuditMock).toHaveBeenCalledWith(
      expect.objectContaining({ after: expect.objectContaining({ floorMatSet: expect.stringContaining("1st: CA-FM-TX-80-S1-A") }) })
    );
  });

  it("leaves the stored set alone when floorMatSet is omitted", async () => {
    repositoryMock.updateProduct.mockResolvedValue(true);
    await SkuMasterService.updateProduct({ masterSku: "CA-FM-80-FM1", moq: 3 } as never, null);
    expect(floorMatSetRepositoryMock.save).not.toHaveBeenCalled();
  });

  it("rejects a set before writing anything", async () => {
    // Component not in SKU Master.
    await expect(
      SkuMasterService.updateProduct({ masterSku: "CA-FM-80-FM1", floorMatSet: { frontSku: "CA-FM-TX-80-S1-TYPO" } } as never, null)
    ).rejects.toThrow("Not in SKU Master: CA-FM-TX-80-S1-TYPO");
    // Same SKU as front and rear.
    await expect(
      SkuMasterService.updateProduct({ masterSku: "CA-FM-80-FM1", floorMatSet: { frontSku: "CA-FM-X", rearSku: "CA-FM-X" } } as never, null)
    ).rejects.toThrow("cannot be the same");
    // Set links on a non-floor-mat SKU.
    await expect(
      SkuMasterService.updateProduct({ masterSku: "CA-SC-1", floorMatSet: { frontSku: "CA-FM-X" } } as never, null)
    ).rejects.toThrow("not a floor mat SKU");

    expect(repositoryMock.updateProduct).not.toHaveBeenCalled();
    expect(floorMatSetRepositoryMock.save).not.toHaveBeenCalled();
  });

  it("previews imported set columns, flagging unknown component SKUs", async () => {
    repositoryMock.findExistingValuesBySkus.mockResolvedValue(
      new Map([["CA-FM-80-FM1", { cbmPerUnit: 0.1, moq: 5, orderMultiple: 5, status: "active", salesStatus: null }]])
    );
    floorMatSetRepositoryMock.findExistingProductSkus.mockResolvedValue(new Set(["CA-FM-TX-80-S1-A", "CA-FM-TX-80-S3-A", "CA-FM-TX-80-S3-B"]));

    const result = await SkuMasterService.previewExcelImport([
      {
        masterSku: "ca-fm-80-fm1",
        floorMatType: "1+2 set",
        frontSku: "ca-fm-tx-80-s1-a",
        rearSku: "CA-FM-TX-80-S2-A",
        thirdRowSkus: "CA-FM-TX-80-S3-A|CA-FM-TX-80-S3-B",
        preOrder12: "Yes",
        preOrder3Values: "Yes|None",
        oldSetSkus: ["CA-FM-80-OLD-C"],
      },
    ]);

    expect(result.rows[0]).toMatchObject({
      action: "update",
      next: { floorMatType: "1+2 Set", floorMatSet: expect.stringContaining("3rd: CA-FM-TX-80-S3-A (Yes), CA-FM-TX-80-S3-B (No)") },
      changedFields: ["floorMatType", "floorMatSet"],
    });
    expect(result.unknownComponentSkus).toEqual(["CA-FM-TX-80-S2-A"]);
  });

  it("merges imported set columns over the stored set and writes only changed sets", async () => {
    repositoryMock.applyExcelImport.mockResolvedValue({ updated: 2, inserted: 0 });
    floorMatSetRepositoryMock.findBySkus.mockResolvedValue(new Map([["CA-FM-80-FM1", SET], ["CA-FM-80-FM2", SET]]));

    await SkuMasterService.applyExcelImport([
      // Only the rear changes; everything else is kept.
      { masterSku: "CA-FM-80-FM1", rearSku: "CA-FM-TX-80-S2-NEW" },
      // Same value as stored: nothing to write.
      { masterSku: "CA-FM-80-FM2", frontSku: "CA-FM-TX-80-S1-A" },
    ]);

    expect(repositoryMock.applyExcelImport).toHaveBeenCalledWith(
      expect.any(Array),
      [{ masterSku: "CA-FM-80-FM1", set: { ...SET, rearSku: "CA-FM-TX-80-S2-NEW" } }],
      "Tester"
    );
  });

  it("rejects set columns on a non-floor-mat SKU and bad Pre-Order values", async () => {
    await expect(
      SkuMasterService.previewExcelImport([{ masterSku: "CA-SC-1", frontSku: "CA-FM-X" }])
    ).rejects.toThrow("not a floor mat SKU");
    await expect(
      SkuMasterService.previewExcelImport([{ masterSku: "CA-FM-80-FM1", preOrder12: "maybe" }])
    ).rejects.toThrow("Invalid 1~2 Row Pre-Order");
  });

  it("imports the rest of a row whose 3rd Row Pre-Order values do not match its 3rd Row SKUs", async () => {
    repositoryMock.findExistingValuesBySkus.mockResolvedValue(new Map());
    floorMatSetRepositoryMock.findExistingProductSkus.mockResolvedValue(new Set(["CA-FM-F", "CA-FM-A"]));

    // The planning sheet has cells like this: two values, one 3rd Row SKU.
    const rows = [{ masterSku: "CA-FM-80-FM1", frontSku: "CA-FM-F", thirdRowSkus: "CA-FM-A", preOrder3Values: "None\nYes" }];
    const result = await SkuMasterService.previewExcelImport(rows);

    expect(result.floorMatSetWarnings).toEqual([
      "CA-FM-80-FM1: 2 3rd Row Pre-Order values for 1 3rd Row SKU(s); 3rd Row Pre-Order not imported for this SKU",
    ]);
    // The link itself, and the row's other columns, still go through.
    expect(result.rows[0].next).toMatchObject({ floorMatSet: "1st: CA-FM-F / 3rd: CA-FM-A" });

    repositoryMock.applyExcelImport.mockResolvedValue({ updated: 0, inserted: 1 });
    await SkuMasterService.applyExcelImport(rows);
    expect(repositoryMock.applyExcelImport).toHaveBeenCalledWith(
      expect.any(Array),
      [{ masterSku: "CA-FM-80-FM1", set: expect.objectContaining({ frontSku: "CA-FM-F", thirdRows: [{ sku: "CA-FM-A", preOrder: null }] }) }],
      "Tester"
    );
  });
});

describe("SkuMasterService.deactivateProduct", () => {
  it("throws ValidationError when masterSku is empty", async () => {
    await expect(SkuMasterService.deactivateProduct("", null)).rejects.toThrow(ValidationError);
  });

  it("deactivates and logs an audit entry", async () => {
    await SkuMasterService.deactivateProduct("SKU-1", "9.9.9.9");

    expect(repositoryMock.deactivateProduct).toHaveBeenCalledWith("SKU-1");
    expect(logAuditMock).toHaveBeenCalledWith(expect.objectContaining({ action: "delete", entityId: "SKU-1", ip: "9.9.9.9" }));
    expect(invalidateDashboardMock).toHaveBeenCalled();
  });
});

describe("SkuMasterService status change reaches Demand Planning", () => {
  it("clears the planning dashboard cache after setting a SKU inactive via Edit", async () => {
    repositoryMock.updateProduct.mockResolvedValue(true);
    await SkuMasterService.updateProduct({ masterSku: "SKU-1", status: "inactive" } as never, null);
    expect(invalidateDashboardMock).toHaveBeenCalled();
  });

  it("does not clear the cache when the SKU was not found", async () => {
    repositoryMock.updateProduct.mockResolvedValue(false);
    await expect(
      SkuMasterService.updateProduct({ masterSku: "SKU-1", status: "inactive" } as never, null)
    ).rejects.toThrow(NotFoundError);
    expect(invalidateDashboardMock).not.toHaveBeenCalled();
  });
});

describe("SkuMasterService sends a status change to Workbench first", () => {
  const existing = (status: "active" | "inactive", salesStatus: string | null) =>
    new Map([["SKU-1", { status, salesStatus }]]);

  it("sends the new status before saving an edit", async () => {
    repositoryMock.findExistingValuesBySkus.mockResolvedValue(existing("active", null));
    repositoryMock.updateProduct.mockResolvedValue(true);

    await SkuMasterService.updateProduct({ masterSku: "SKU-1", salesStatus: "Hold" } as never, null);

    expect(sendStatusMock).toHaveBeenCalledWith("SKU-1", "active", "Hold", "Tester");
    expect(sendStatusMock.mock.invocationCallOrder[0]).toBeLessThan(repositoryMock.updateProduct.mock.invocationCallOrder[0]);
  });

  it("saves nothing when Workbench refuses", async () => {
    repositoryMock.findExistingValuesBySkus.mockResolvedValue(existing("inactive", null));
    sendStatusMock.mockRejectedValueOnce(new ValidationError("SKU-1 is not a master product in Workbench."));

    await expect(SkuMasterService.updateProduct({ masterSku: "SKU-1", status: "active" } as never, null)).rejects.toThrow(ValidationError);
    expect(repositoryMock.updateProduct).not.toHaveBeenCalled();
  });

  it("sends nothing when the edit leaves the status as it is", async () => {
    repositoryMock.findExistingValuesBySkus.mockResolvedValue(existing("active", "Hold"));
    repositoryMock.updateProduct.mockResolvedValue(true);

    await SkuMasterService.updateProduct({ masterSku: "SKU-1", status: "active", salesStatus: "Hold", moq: 5 } as never, null);
    await SkuMasterService.updateProduct({ masterSku: "SKU-1", moq: 6 } as never, null);

    expect(sendStatusMock).not.toHaveBeenCalled();
    expect(repositoryMock.updateProduct).toHaveBeenCalledTimes(2);
  });

  it("sends Inactive before deactivating", async () => {
    repositoryMock.findExistingValuesBySkus.mockResolvedValue(existing("active", "Discontinued"));

    await SkuMasterService.deactivateProduct("SKU-1", null);

    expect(sendStatusMock).toHaveBeenCalledWith("SKU-1", "inactive", "Discontinued", "Tester");
    expect(sendStatusMock.mock.invocationCallOrder[0]).toBeLessThan(repositoryMock.deactivateProduct.mock.invocationCallOrder[0]);
  });

  it("applies Workbench's master products after Sync Inventory", async () => {
    repositoryMock.getDistinctMasterSkusFromInventory.mockResolvedValue({ sourceRowCount: 3, masterSkus: ["A"] });
    repositoryMock.upsertProductsFromSync.mockResolvedValue({ upserted: 1 });

    const result = await SkuMasterService.syncFromInventory();

    expect(result).toEqual({
      sourceRows: 3,
      upserted: 1,
      workbenchProducts: { status: "applied", products: 2, added: 0, statusChanged: 0, deactivated: 0 },
    });
    expect(repositoryMock.upsertProductsFromSync.mock.invocationCallOrder[0])
      .toBeLessThan(applyWorkbenchProductsMock.mock.invocationCallOrder[0]);
  });
});

describe("SkuMasterService excel import reads Workbench's status words", () => {
  it("reads Sellable / Blocked and On Hold / Discontinued, and the old words", () => {
    const rows = SkuMasterService.parseExcelRows([
      { masterSku: "CA-SC-1", status: "Blocked", salesStatus: "Discontinued" },
      { masterSku: "CA-SC-2", status: "Sellable", salesStatus: "On Hold" },
      { masterSku: "CA-SC-3", status: "inactive", salesStatus: "Hold" },
      { masterSku: "CA-SC-4", salesStatus: "TBD" },
    ]);

    expect(rows.map((row) => [row.masterSku, row.status, row.salesStatus])).toEqual([
      ["CA-SC-1", "inactive", "Discontinued"],
      ["CA-SC-2", "active", "Hold"],
      ["CA-SC-3", "inactive", "Hold"],
      ["CA-SC-4", undefined, "Discontinued"],
    ]);
  });

  it("reads In Production as the mark cleared, and a blank cell as left alone", () => {
    const rows = SkuMasterService.parseExcelRows([
      { masterSku: "CA-SC-1", salesStatus: "In Production" },
      { masterSku: "CA-SC-2", salesStatus: null },
      { masterSku: "CA-SC-3", salesStatus: "", fixedSize: "O" },
    ]);

    expect(rows.map((row) => [row.masterSku, row.salesStatus])).toEqual([
      ["CA-SC-1", null],
      ["CA-SC-2", null],
      ["CA-SC-3", undefined],
    ]);
  });

  it("refuses a status that is neither", () => {
    expect(() => SkuMasterService.parseExcelRows([{ masterSku: "CA-SC-1", status: "Paused" }]))
      .toThrow("Invalid Sales Status for CA-SC-1: Paused (use Sellable or Blocked)");
    expect(() => SkuMasterService.parseExcelRows([{ masterSku: "CA-SC-1", salesStatus: "Paused" }]))
      .toThrow("Invalid Production Status for CA-SC-1: Paused (use In Production, On Hold or Discontinued)");
  });

  it("sends a cleared mark to Workbench before the import is saved", async () => {
    repositoryMock.findExistingValuesBySkus.mockResolvedValue(new Map([["CA-SC-1", { status: "active", salesStatus: "Hold" }]]));
    repositoryMock.applyExcelImport.mockResolvedValue({ inserted: 0, updated: 1 });

    await SkuMasterService.applyExcelImport([{ masterSku: "CA-SC-1", salesStatus: "In Production" }]);

    expect(sendStatusMock).toHaveBeenCalledWith("CA-SC-1", "active", null, "Tester");
    expect(sendStatusMock.mock.invocationCallOrder[0]).toBeLessThan(repositoryMock.applyExcelImport.mock.invocationCallOrder[0]);
  });
});
