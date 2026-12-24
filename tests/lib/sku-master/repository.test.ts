import { describe, it, expect, vi, beforeEach } from "vitest";

const poolQueryMock = vi.fn();
const clientQueryMock = vi.fn();
const clientReleaseMock = vi.fn();
const clientMock = { query: clientQueryMock, release: clientReleaseMock };
const poolConnectMock = vi.fn(async () => clientMock);
const primaryPoolMock = { query: poolQueryMock, connect: poolConnectMock };

const lookupClientQueryMock = vi.fn();
const lookupClientReleaseMock = vi.fn();
const lookupClientMock = { query: lookupClientQueryMock, release: lookupClientReleaseMock };
const lookupConnectMock = vi.fn(async () => lookupClientMock);
let lookupPoolValue: typeof lookupPoolConnectable | null = { connect: lookupConnectMock };
const lookupPoolConnectable = { connect: lookupConnectMock };

vi.mock("@/lib/db/primary-db", () => ({ getPrimaryPool: vi.fn(() => primaryPoolMock) }));
vi.mock("@/lib/db/supabase-lookup", () => ({ getLookupPool: vi.fn(() => lookupPoolValue) }));

const { SkuMasterRepository, inferProduct } = await import("@/lib/sku-master/repository");

beforeEach(() => {
  vi.clearAllMocks();
  lookupPoolValue = lookupPoolConnectable;
});

describe("inferProduct", () => {
  it("classifies SWC items", () => {
    expect(inferProduct("CA-SWC-1-2").productKey).toBe("swc");
  });

  it("classifies car covers", () => {
    expect(inferProduct("CC-CP-03-M-GR-1TO").productKey).toBe("cc");
    expect(inferProduct("C-SJ-GR-7").productKey).toBe("cc");
    // CA-CC-… car covers used to fall through to Accessories.
    expect(inferProduct("CA-CC-15-TC-K-DGBK-STR").productKey).toBe("cc");
    expect(inferProduct("CA-CC-03-TC-K-BK-1TO").categoryCode).toBe("CC");
  });

  it("classifies seat covers", () => {
    expect(inferProduct("CA-SC-10-B-1TO").productKey).toBe("sc");
    expect(inferProduct("CL-SC-10-F-1TO").productKey).toBe("sc");
  });

  it("classifies the aggregate seat-cover part rows as seat covers, not accessories", () => {
    for (const sku of ["BACK-SEAT-COVER-PARTS", "FRONT-SEAT-COVER-PARTS", "INDV-SEAT-COVER-PART"]) {
      expect(inferProduct(sku).productKey, sku).toBe("sc");
      expect(inferProduct(sku).categoryCode, sku).toBe("SC");
    }
  });

  it("classifies floor mats", () => {
    expect(inferProduct("CA-FM-01").productKey).toBe("fm");
  });

  it("falls back to accessories for anything else", () => {
    expect(inferProduct("UNKNOWN-SKU").productKey).toBe("ac");
  });
});

describe("SkuMasterRepository.buildListFilters", () => {
  const base = {
    page: 1,
    limit: 50,
    offset: 0,
    search: "",
    productValues: [] as string[],
    status: "active" as const,
    salesType: "all" as const,
    typeFilter: "all" as const,
    floorMatTypeFilter: "all" as const,
  };

  it("defaults to TRUE with no filters", () => {
    const { whereClause, params } = SkuMasterRepository.buildListFilters({ ...base, status: "all" });
    expect(whereClause).toBe("TRUE");
    expect(params).toEqual([]);
  });

  it("combines status, search, category, salesType, and type filters", () => {
    const { whereClause, params } = SkuMasterRepository.buildListFilters({
      ...base,
      search: "foo",
      productValues: ["cc", "unknown-key"],
      salesType: "Custom",
      typeFilter: "Hold",
    });

    expect(whereClause).toContain("p.status = $1");
    expect(whereClause).toContain("p.master_sku ILIKE $2");
    expect(whereClause).toContain("p.category_code = ANY($3");
    expect(whereClause).toContain("$4");
    expect(whereClause).toContain("$5");
    expect(params).toEqual(["active", "%foo%", ["CC"], "Custom", "Hold"]);
  });

  it("filters on the Part sales type through the same derived expression", () => {
    const { whereClause, params } = SkuMasterRepository.buildListFilters({ ...base, salesType: "Part" });

    // Part is derived from the SKU, so it needs no extra parameter — the
    // predicate is the same originalOrCustomSql comparison the other types use.
    expect(whereClause).toContain("(^|-)PARTS?(-|$)");
    expect(whereClause).toContain("$2");
    expect(params).toEqual(["active", "Part"]);
  });

  it("treats In Production as the absence of a lifecycle override", () => {
    const { whereClause, params } = SkuMasterRepository.buildListFilters({
      ...base,
      typeFilter: "In Production",
    });

    expect(whereClause).toContain("IS NULL");
    expect(params).not.toContain("In Production");
  });
});

describe("SkuMasterRepository.findBySku", () => {
  it("returns null when no row matches", async () => {
    poolQueryMock.mockResolvedValue({ rows: [] });
    expect(await SkuMasterRepository.findBySku("MISSING")).toBeNull();
  });

  it("returns the row when found", async () => {
    poolQueryMock.mockResolvedValue({ rows: [{ master_sku: "SKU-1" }] });
    const result = await SkuMasterRepository.findBySku("SKU-1");
    expect(result).toEqual({ master_sku: "SKU-1" });
  });

  // Container Planning upper-cases what is typed; a SKU stored under a name
  // was never found by an exact match (planning team, 2026-12-22).
  it("matches whatever the letter case, the row spelled as asked first", async () => {
    poolQueryMock.mockResolvedValue({ rows: [{ master_sku: "Seat Cover Repackage Box - Black (69*12*59 cm)" }] });
    const result = await SkuMasterRepository.findBySku("SEAT COVER REPACKAGE BOX - BLACK (69*12*59 CM)");
    expect(result).toEqual({ master_sku: "Seat Cover Repackage Box - Black (69*12*59 cm)" });
    const [sql, params] = poolQueryMock.mock.calls[0];
    expect(sql).toContain("UPPER(p.master_sku) = UPPER($1)");
    expect(sql).toContain("ORDER BY (p.master_sku = $1) DESC");
    expect(params).toEqual(["SEAT COVER REPACKAGE BOX - BLACK (69*12*59 CM)"]);
  });
});

describe("SkuMasterRepository.updateProduct", () => {
  it("returns false when no row was updated", async () => {
    poolQueryMock.mockResolvedValue({ rowCount: 0 });
    const found = await SkuMasterRepository.updateProduct("SKU-1", {
      moq: null, orderMultiple: null, cbmPerUnit: null, caseQty: null, weightKg: null, status: null, salesStatus: undefined, salesStatusSpecified: false, floorMatType: undefined, floorMatTypeSpecified: false, salesTypeOverride: undefined,
    });
    expect(found).toBe(false);
  });

  it("returns true when a row was updated", async () => {
    poolQueryMock.mockResolvedValue({ rowCount: 1 });
    const found = await SkuMasterRepository.updateProduct("SKU-1", {
      moq: 5, orderMultiple: null, cbmPerUnit: null, caseQty: null, weightKg: null, status: null, salesStatus: undefined, salesStatusSpecified: false, floorMatType: undefined, floorMatTypeSpecified: false, salesTypeOverride: "Custom",
    });
    expect(found).toBe(true);
    expect(poolQueryMock.mock.calls[0][0]).toContain("sales_type_override");
    expect(poolQueryMock.mock.calls[0][1][10]).toBe("Custom");
  });

  it("carries a saved CBM over to the SKU's container lines in the same statement", async () => {
    poolQueryMock.mockResolvedValue({ rowCount: 1 });
    await SkuMasterRepository.updateProduct("SKU-1", {
      moq: null, orderMultiple: null, cbmPerUnit: 0.000001, caseQty: null, weightKg: null, status: null, salesStatus: undefined, salesStatusSpecified: false, floorMatType: undefined, floorMatTypeSpecified: false, salesTypeOverride: undefined,
    });
    expect(poolQueryMock).toHaveBeenCalledTimes(1);
    const [sql, params] = poolQueryMock.mock.calls[0];
    expect(sql).toContain("UPDATE shipcore.fc_container_items ci");
    expect(sql).toContain("SET cbm_unit = updated.cbm_per_unit::numeric(14,6)");
    // Only when a CBM was sent: saving another field leaves the lines alone.
    expect(sql).toContain("WHERE $4::numeric IS NOT NULL");
    expect(params[3]).toBe(0.000001);
  });

  it("clears an override only when salesStatus was named, and never a non-override value", async () => {
    poolQueryMock.mockResolvedValue({ rowCount: 1 });
    await SkuMasterRepository.updateProduct("SKU-1", {
      moq: null, orderMultiple: null, cbmPerUnit: null, caseQty: null, weightKg: null, status: null, salesStatus: null, salesStatusSpecified: true, floorMatType: undefined, floorMatTypeSpecified: false, salesTypeOverride: undefined,
    });
    const [sql, params] = poolQueryMock.mock.calls[0];
    expect(sql).toContain("WHEN $12::boolean AND sales_status IN ('Hold', 'Discontinued', 'TBD') THEN NULL");
    expect(params[7]).toBeNull();
    expect(params[11]).toBe(true);
  });
});

describe("SkuMasterRepository.getDistinctMasterSkusFromInventory", () => {
  it("throws when the lookup pool is unavailable", async () => {
    lookupPoolValue = null;
    await expect(SkuMasterRepository.getDistinctMasterSkusFromInventory()).rejects.toThrow(
      "SUPABASE_LOOKUP_DATABASE_URL is not configured"
    );
  });

  it("normalizes and returns distinct master skus", async () => {
    lookupClientQueryMock.mockResolvedValue({ rowCount: 2, rows: [{ master_sku: "C-SJ-GR-7" }, { master_sku: "CA-SC-1" }] });

    const result = await SkuMasterRepository.getDistinctMasterSkusFromInventory();

    expect(result.sourceRowCount).toBe(2);
    // "C-SJ-GR-7" is remapped by normalizeMasterSku to "CC-CS-03-J-GR-1TO"
    expect(result.masterSkus).toContain("CC-CS-03-J-GR-1TO");
    expect(result.masterSkus).toContain("CA-SC-1");
    expect(lookupClientReleaseMock).toHaveBeenCalled();
  });
});

describe("SkuMasterRepository.upsertProductsFromSync", () => {
  it("commits and returns the upserted count on success", async () => {
    clientQueryMock.mockResolvedValue({ rowCount: 3 });

    const result = await SkuMasterRepository.upsertProductsFromSync(["SKU-1", "SKU-2"]);

    expect(result.upserted).toBe(3);
    expect(clientQueryMock).toHaveBeenCalledWith("BEGIN");
    expect(clientQueryMock).toHaveBeenCalledWith("COMMIT");
    expect(clientReleaseMock).toHaveBeenCalled();
  });

  it("inserts new SKUs as active but never overwrites status on an existing row", async () => {
    clientQueryMock.mockResolvedValue({ rowCount: 0 });

    await SkuMasterRepository.upsertProductsFromSync(["SKU-1"]);

    const upsertCall = clientQueryMock.mock.calls.find(([sql]) =>
      typeof sql === "string" && sql.includes("INSERT INTO shipcore.fc_products"));
    const sql = upsertCall?.[0] as string;
    const [insertPart, updatePart] = sql.split("ON CONFLICT (master_sku) DO UPDATE SET");
    expect(insertPart).toContain("'active'");
    // A manual Inactive must survive Sync Inventory (it used to be reset to 'active' here).
    expect(updatePart).not.toMatch(/status\s*=/);
  });

  it("rolls back and rethrows on failure", async () => {
    clientQueryMock
      .mockResolvedValueOnce(undefined) // BEGIN
      .mockRejectedValueOnce(new Error("create temp table failed"));

    await expect(SkuMasterRepository.upsertProductsFromSync(["SKU-1"])).rejects.toThrow("create temp table failed");
    expect(clientQueryMock).toHaveBeenCalledWith("ROLLBACK");
    expect(clientReleaseMock).toHaveBeenCalled();
  });
});

describe("SkuMasterRepository.insertMissingProducts", () => {
  it("commits and returns the inserted count on success", async () => {
    clientQueryMock.mockResolvedValue({ rowCount: 2 });

    const result = await SkuMasterRepository.insertMissingProducts(["SKU-1", "SKU-2"]);

    expect(result.inserted).toBe(2);
    expect(clientQueryMock).toHaveBeenCalledWith("BEGIN");
    expect(clientQueryMock).toHaveBeenCalledWith("COMMIT");
    expect(clientReleaseMock).toHaveBeenCalled();
  });

  it("only inserts rows that don't already exist (WHERE NOT EXISTS, not an upsert)", async () => {
    clientQueryMock.mockResolvedValue({ rowCount: 0 });

    await SkuMasterRepository.insertMissingProducts(["SKU-1"]);

    const insertCall = clientQueryMock.mock.calls.find(([sql]) =>
      typeof sql === "string" && sql.includes("INSERT INTO shipcore.fc_products"));
    expect(insertCall?.[0]).toContain("WHERE NOT EXISTS");
    expect(insertCall?.[0]).not.toContain("DO UPDATE SET");
  });

  it("rolls back and rethrows on failure", async () => {
    clientQueryMock
      .mockResolvedValueOnce(undefined) // BEGIN
      .mockRejectedValueOnce(new Error("create temp table failed"));

    await expect(SkuMasterRepository.insertMissingProducts(["SKU-1"])).rejects.toThrow("create temp table failed");
    expect(clientQueryMock).toHaveBeenCalledWith("ROLLBACK");
    expect(clientReleaseMock).toHaveBeenCalled();
  });
});

describe("SkuMasterRepository.applyExcelImport", () => {
  it("skips the CBM precision migration when scale is already sufficient", async () => {
    clientQueryMock.mockImplementation(async (sql: string) => {
      if (sql.includes("numeric_scale")) return { rows: [{ numeric_scale: 6 }] };
      if (sql.includes("UPDATE shipcore.fc_products")) return { rowCount: 1 };
      if (sql.includes("INSERT INTO shipcore.fc_products")) return { rowCount: 2 };
      return { rows: [] };
    });

    const result = await SkuMasterRepository.applyExcelImport([
      { masterSku: "SKU-1", moq: 5, status: "inactive", salesStatus: "Discontinued", originalOrCustom: "Custom" },
    ]);

    expect(result).toEqual({ updated: 1, inserted: 2 });
    expect(clientQueryMock).not.toHaveBeenCalledWith(expect.stringContaining("ALTER TABLE"));
    expect(clientQueryMock).toHaveBeenCalledWith("COMMIT");

    const stagingInsert = clientQueryMock.mock.calls.find(([sql, params]) =>
      typeof sql === "string" && sql.includes("INSERT INTO stg_excel_sku") && Array.isArray(params));
    expect(stagingInsert?.[1]?.[7]).toEqual(["inactive"]);
    expect(stagingInsert?.[1]?.[8]).toEqual(["Discontinued"]);

    const productUpdate = clientQueryMock.mock.calls.find(([sql]) =>
      typeof sql === "string" && sql.includes("UPDATE shipcore.fc_products"));
    expect(productUpdate?.[0]).toContain("status = COALESCE(stg.imported_status");
    expect(productUpdate?.[0]).toContain("ELSE COALESCE(stg.imported_sales_status, product.sales_status)");
    // In Production in the file ('' in staging) clears a lifecycle mark and nothing else.
    expect(productUpdate?.[0]).toContain("WHEN stg.imported_sales_status = '' THEN");
    expect(productUpdate?.[0]).toContain("CASE WHEN product.sales_status IN ('Hold', 'Discontinued', 'TBD') THEN NULL ELSE product.sales_status END");
    // Original/Custom: staged, and stored only where it differs from what the SKU reads as now.
    expect(stagingInsert?.[1]?.[16]).toEqual(["Custom"]);
    expect(productUpdate?.[0]).toContain("stg.imported_sales_type IS DISTINCT FROM (CASE WHEN BTRIM(product.master_sku)");
    expect(productUpdate?.[0]).toContain("ELSE product.sales_type_override");

    // An imported CBM goes on to the container lines, inside the transaction.
    const calls = clientQueryMock.mock.calls.map(([sql]) => String(sql));
    const lineUpdate = calls.findIndex((sql) => sql.includes("UPDATE shipcore.fc_container_items ci"));
    expect(calls[lineUpdate]).toContain("SET cbm_unit = stg.imported_cbm_per_unit::numeric(14,6)");
    expect(lineUpdate).toBeGreaterThan(calls.findIndex((sql) => sql.includes("UPDATE shipcore.fc_products")));
    expect(lineUpdate).toBeLessThan(calls.indexOf("COMMIT"));
  });

  it("runs the CBM precision migration when scale is insufficient", async () => {
    clientQueryMock.mockImplementation(async (sql: string) => {
      if (sql.includes("numeric_scale")) return { rows: [{ numeric_scale: 2 }] };
      return { rows: [], rowCount: 0 };
    });

    await SkuMasterRepository.applyExcelImport([{ masterSku: "SKU-1" }]);

    expect(clientQueryMock).toHaveBeenCalledWith(expect.stringContaining("ALTER TABLE"));
    expect(clientQueryMock).toHaveBeenCalledWith(expect.stringContaining("CREATE VIEW"));
  });
});

describe("SkuMasterRepository.deactivateProduct", () => {
  it("issues the soft-delete update", async () => {
    poolQueryMock.mockResolvedValue({ rowCount: 1 });

    await SkuMasterRepository.deactivateProduct("SKU-1");

    expect(poolQueryMock).toHaveBeenCalledWith(expect.stringContaining("status = 'inactive'"), ["SKU-1"]);
  });
});
