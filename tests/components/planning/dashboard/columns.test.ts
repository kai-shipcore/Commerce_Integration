import { describe, expect, it } from "vitest";
import {
  ALL_COLS,
  ALL_GROUP_KEYS,
  DEFAULT_HEADER_HEIGHT,
  DEFAULT_ROW_HEIGHT,
  MAX_HEADER_HEIGHT,
  MAX_ROW_HEIGHT,
  MIN_HEADER_HEIGHT,
  MIN_ROW_HEIGHT,
  WRAPPING_ROW_COLUMN_IDS,
  DEFAULT_FREEZE,
  freezeColumnAfterHiding,
  CON_SUBCOLS,
  conQtyCellText,
  conQtyFilterValue,
  conQtyShown,
  conQtyTotalFor,
  remQtyShown,
  splitsRemainingFromConQty,
  FLOOR_MAT_COLUMN_IDS,
  conSubColumnAppliesToCategories,
  columnAppliesToCategories,
  completeBaseColumnOrder,
  cellColorOverridesForColumns,
  clearCellColorOverridesForColumns,
  ensureAdditionalNotesInColumnOrder,
  normalizeDashboardFilters,
  loadSavedRowHeight,
  matchesAnyLogicalColumnId,
  mergeMovedColumnOrder,
  sameColumnOrder,
  viewStateSubset,
  matchesCategorySelection,
  skuPartsForRow,
  skuMatchesPartFilters,
  hasAnySkuPartFilter,
  baseCategoryForRow,
  emptySkuPartFilters,
  matchesSalesStatusSelection,
  matchesFloorMatTypeSelection,
  matchesUrgencySelection,
  urgencyBands,
  parseUrgencyParam,
  normalizeHeaderHeight,
  normalizeRowHeight,
  normalizeRowHeights,
} from "@/components/planning/dashboard/columns";
import {
  selectAllValues,
  toggleSelection,
  type ToolbarMultiSelectOption,
} from "@/components/planning/dashboard/toolbar-multi-select";
import type { DemandRow, UrgencyFilter } from "@/types/demand-planning";

describe("FBA sales columns", () => {
  it("places the FBA Sales group directly after East FBM Sales", () => {
    expect(ALL_GROUP_KEYS.indexOf("fbasales")).toBe(ALL_GROUP_KEYS.indexOf("esales") + 1);
    const groups = ALL_COLS.map((column) => column.grp);
    const lastEast = groups.lastIndexOf("esales");
    const firstFba = groups.indexOf("fbasales");
    expect(firstFba).toBe(lastEast + 1);
    expect(ALL_COLS.filter((column) => column.grp === "fbasales").map((column) => column.id))
      .toEqual(["f90", "f60", "f30", "f15", "f7", "fpre"]);
  });

  it("inserts new FBA columns after East columns in an existing saved order", () => {
    const migrated = ensureAdditionalNotesInColumnOrder(["sku", "e90", "epre", "wavg_p"]);
    expect(migrated).toEqual([
      "sku", "e90", "epre", "f90", "f60", "f30", "f15", "f7", "fpre", "wavg_p", ...FLOOR_MAT_COLUMN_IDS,
    ]);
  });

  it("inserts the Dream Trans and Linkone columns after the last original warehouse column", () => {
    const migrated = ensureAdditionalNotesInColumnOrder(["sku", "fullerton", "canary", "ttm", "ttm_jeff", "west", "east"]);
    expect(migrated).toEqual([
      "sku", "fullerton", "canary", "ttm", "ttm_jeff", "dream_trans", "linkone", "west", "east", ...FLOOR_MAT_COLUMN_IDS,
    ]);
  });

  it("leaves an order that already places the new warehouse columns alone", () => {
    const order = ["sku", "dream_trans", "fullerton", "linkone", "ttm_jeff", ...FLOOR_MAT_COLUMN_IDS];
    expect(ensureAdditionalNotesInColumnOrder(order)).toEqual(order);
  });
});

describe("floor mat columns", () => {
  it("comes last of the base columns, after S.O.D., so the default freeze does not take them in", () => {
    const ids = ALL_COLS.map((column) => column.id);
    expect(DEFAULT_FREEZE).toBe("sod");
    expect(ids.indexOf("fm_po12")).toBe(ids.indexOf("sod") + 1);
    expect(ids.slice(ids.indexOf("fm_po12"))).toEqual([...FLOOR_MAT_COLUMN_IDS]);
    expect(ALL_GROUP_KEYS.indexOf("fmset")).toBe(ALL_GROUP_KEYS.indexOf("inb") + 1);
  });

  it("slots the set columns after the last base column of a saved order, before the containers", () => {
    expect(
      ensureAdditionalNotesInColumnOrder(["cont_info", "sku", "west", "total", "sod", "FM02::inb_qty", "FM02::avail"]),
    ).toEqual([
      "cont_info", "sku", "west", "loose_on_hand", "total", "sod", ...FLOOR_MAT_COLUMN_IDS, "FM02::inb_qty", "FM02::avail",
    ]);
  });

  it("keeps a saved order that already has them, wherever the user put them", () => {
    // Dragged next to Master SKU and frozen there: must not be moved back out.
    const order = ["sku", "fm_pairs", ...FLOOR_MAT_COLUMN_IDS.filter((id) => id !== "fm_pairs"), "loose_on_hand", "total", "sod"];
    expect(ensureAdditionalNotesInColumnOrder(order)).toEqual(order);
  });

  it("shows the set columns and container sub-columns for Floor Mat only", () => {
    for (const id of [...FLOOR_MAT_COLUMN_IDS, "loose_on_hand"]) {
      expect(ALL_COLS.some((column) => column.id === id), id).toBe(true);
      expect(columnAppliesToCategories(id, ["fm"]), id).toBe(true);
      expect(columnAppliesToCategories(id, ["cc", "fm"]), id).toBe(true);
      expect(columnAppliesToCategories(id, ["sc"]), id).toBe(false);
      expect(columnAppliesToCategories(id, []), id).toBe(false);
    }
    for (const id of ["loose", "fm_1st", "fm_2nd", "fm_after"]) {
      expect(CON_SUBCOLS.some((column) => column.id === id), id).toBe(true);
      expect(conSubColumnAppliesToCategories(id, ["fm"]), id).toBe(true);
      expect(conSubColumnAppliesToCategories(id, ["sc"]), id).toBe(false);
    }
    // Every other sub-column is unaffected.
    expect(conSubColumnAppliesToCategories("avail", ["sc"])).toBe(true);
  });

  it("has the sheet's fixed FM02 / FM03 columns around Current Pairs, in the sheet's order", () => {
    const ids = ALL_COLS.map((column) => column.id);
    const from = ids.indexOf("fm02_1st");
    expect(ids.slice(from, from + 7)).toEqual([
      "fm02_1st", "fm02_2nd", "fm03_1st", "fm03_2nd", "fm_pairs", "fm_pairs_fm02", "fm_pairs_fm03",
    ]);
    expect(ALL_COLS.find((column) => column.id === "fm_pairs_fm02")?.label).toBe("Pairs after\nFM02");
  });

  it("adds the fixed columns next to their neighbours in an order saved before they existed", () => {
    // A user who moved the set columns next to Master SKU keeps them there.
    const before = FLOOR_MAT_COLUMN_IDS.filter((id) => !/^fm0[23]_|^fm_pairs_fm0/.test(id));
    const migrated = ensureAdditionalNotesInColumnOrder(["sku", ...before, "total", "sod"]);
    expect(migrated).toEqual(["sku", ...FLOOR_MAT_COLUMN_IDS, "loose_on_hand", "total", "sod"]);
  });

  it("puts Loose Sets Ordered between Rem. Qty and Open Orders, as on the planning sheet", () => {
    const ids = CON_SUBCOLS.map((column) => column.id);
    expect(ids.indexOf("loose")).toBe(ids.indexOf("remaining") + 1);
    expect(ids.indexOf("loose")).toBeLessThan(ids.indexOf("oo"));
  });
});

describe("Sales Status column", () => {
  it("renders Part with a distinct status class instead of Original styling", () => {
    const statusColumn = ALL_COLS.find((column) => column.id === "status");
    const rendered = statusColumn?.val({ sales_status: "Part" } as never, 0, "ok");

    expect(rendered).toEqual({ html: '<span class="sc sc-part">Part</span>' });
  });
});

describe("Floor Mat Type column", () => {
  it("renders and sorts by the SKU Master's Floor Mat Type", () => {
    const column = ALL_COLS.find((entry) => entry.id === "floor_mat_type");
    const row = { floor_mat_type: "1+2 Set" } as never;

    expect(column?.val(row, 0, "ok")).toBe("1+2 Set");
    expect(column?.sortVal?.(row)).toBe("1+2 Set");
  });

  it("is only included when Floor Mat is among the selected products", () => {
    expect(columnAppliesToCategories("floor_mat_type", ["fm"])).toBe(true);
    expect(columnAppliesToCategories("floor_mat_type", ["sc"])).toBe(false);
    expect(columnAppliesToCategories("floor_mat_type", ["sc", "fm"])).toBe(true);
  });

  it("migrates saved column orders beside Sales Status", () => {
    expect(ensureAdditionalNotesInColumnOrder(["back", "status", "sku"]).slice(0, 5))
      .toEqual(["back", "status", "floor_mat_type", "fixed_size", "sku"]);
  });
});

describe("whole-column colors", () => {
  const colors = {
    "CA-FM-80-FM15118::fm02_2nd": "#F7F3E8",
    "CA-FM-80-FM15165::fm02_2nd": "#F7F3E8",
    "CA-FM-80-FM15118::sku": "#B6D7A8",
    "CA-FM-80-FM15118::FM02::avail": "#FFE599",
  };

  it("finds only cell overrides belonging to the exact selected column", () => {
    expect(cellColorOverridesForColumns(colors, ["fm02_2nd"]).map(([key]) => key)).toEqual([
      "CA-FM-80-FM15118::fm02_2nd",
      "CA-FM-80-FM15165::fm02_2nd",
    ]);
    expect(cellColorOverridesForColumns(colors, ["FM02::avail"]).map(([key]) => key))
      .toEqual(["CA-FM-80-FM15118::FM02::avail"]);
  });

  it("clears those overrides so the new whole-column color can apply", () => {
    expect(clearCellColorOverridesForColumns(colors, ["fm02_2nd"])).toEqual({
      "CA-FM-80-FM15118::sku": "#B6D7A8",
      "CA-FM-80-FM15118::FM02::avail": "#FFE599",
    });
  });
});

describe("matchesAnyLogicalColumnId", () => {
  it("matches a base column by its own id", () => {
    expect(matchesAnyLogicalColumnId("sku", new Set(["sku"]))).toBe(true);
    expect(matchesAnyLogicalColumnId("cbm", new Set(["sku"]))).toBe(false);
  });

  it("matches one container's cell by its physical id", () => {
    const picked = new Set(["CN-2601::inb_qty"]);
    expect(matchesAnyLogicalColumnId("CN-2601::inb_qty", picked)).toBe(true);
    expect(matchesAnyLogicalColumnId("CN-2602::inb_qty", picked)).toBe(false);
    expect(matchesAnyLogicalColumnId("CN-2601::avail", picked)).toBe(false);
  });

  it("spreads a con: sub-column across every container", () => {
    const picked = new Set(["con:inb_qty"]);
    expect(matchesAnyLogicalColumnId("CN-2601::inb_qty", picked)).toBe(true);
    expect(matchesAnyLogicalColumnId("CN-2602::inb_qty", picked)).toBe(true);
    expect(matchesAnyLogicalColumnId("CN-2601::avail", picked)).toBe(false);
  });

  it("never matches a group id, which names no column of its own", () => {
    const picked = new Set(["container:CN-2601"]);
    expect(matchesAnyLogicalColumnId("CN-2601::inb_qty", picked)).toBe(false);
    expect(matchesAnyLogicalColumnId("container:CN-2601", picked)).toBe(false);
  });

  it("matches when any one of several picks matches", () => {
    const picked = new Set(["sku", "con:avail"]);
    expect(matchesAnyLogicalColumnId("CN-2601::avail", picked)).toBe(true);
    expect(matchesAnyLogicalColumnId("sku", picked)).toBe(true);
    expect(matchesAnyLogicalColumnId("cbm", picked)).toBe(false);
  });

  it("matches nothing for an empty selection", () => {
    expect(matchesAnyLogicalColumnId("sku", new Set())).toBe(false);
  });
});

describe("normalizeHeaderHeight", () => {
  it("falls back to the default for anything that is not a finite number", () => {
    for (const value of [undefined, null, "45", NaN, Infinity, {}, []]) {
      expect(normalizeHeaderHeight(value)).toBe(DEFAULT_HEADER_HEIGHT);
    }
  });

  it("clamps to the supported range", () => {
    expect(normalizeHeaderHeight(MIN_HEADER_HEIGHT - 10)).toBe(MIN_HEADER_HEIGHT);
    expect(normalizeHeaderHeight(MAX_HEADER_HEIGHT + 500)).toBe(MAX_HEADER_HEIGHT);
    // A drag that runs past the top of the header cannot collapse it away.
    expect(normalizeHeaderHeight(0)).toBe(MIN_HEADER_HEIGHT);
    expect(normalizeHeaderHeight(-120)).toBe(MIN_HEADER_HEIGHT);
  });

  it("rounds fractional drag positions to whole pixels", () => {
    expect(normalizeHeaderHeight(60.4)).toBe(60);
    expect(normalizeHeaderHeight(60.6)).toBe(61);
  });

  it("leaves the untouched default alone, so an existing grid looks unchanged", () => {
    expect(normalizeHeaderHeight(DEFAULT_HEADER_HEIGHT)).toBe(DEFAULT_HEADER_HEIGHT);
  });
});

describe("normalizeRowHeight", () => {
  it("falls back to the default for anything that is not a finite number", () => {
    for (const value of [undefined, null, "40", NaN, Infinity, {}, []]) {
      expect(normalizeRowHeight(value)).toBe(DEFAULT_ROW_HEIGHT);
    }
  });

  it("clamps to the supported range", () => {
    expect(normalizeRowHeight(MIN_ROW_HEIGHT - 10)).toBe(MIN_ROW_HEIGHT);
    expect(normalizeRowHeight(MAX_ROW_HEIGHT + 500)).toBe(MAX_ROW_HEIGHT);
    expect(normalizeRowHeight(0)).toBe(MIN_ROW_HEIGHT);
    expect(normalizeRowHeight(-40)).toBe(MIN_ROW_HEIGHT);
  });

  it("rounds fractional drag positions to whole pixels", () => {
    expect(normalizeRowHeight(48.4)).toBe(48);
    expect(normalizeRowHeight(48.6)).toBe(49);
  });

  it("keeps a value already in range", () => {
    expect(normalizeRowHeight(60)).toBe(60);
    expect(normalizeRowHeight(DEFAULT_ROW_HEIGHT)).toBe(DEFAULT_ROW_HEIGHT);
  });
});

describe("loadSavedRowHeight", () => {
  // The suite runs on the node environment (vitest.config.ts), so this covers
  // the server-render path; the stored-value paths go through
  // normalizeRowHeight, which is tested above.
  it("returns the default when there is no window to read from", () => {
    expect(loadSavedRowHeight()).toBe(DEFAULT_ROW_HEIGHT);
  });
});

describe("WRAPPING_ROW_COLUMN_IDS", () => {
  it("only names columns that exist and are the left-aligned text ones", () => {
    for (const id of WRAPPING_ROW_COLUMN_IDS) {
      const column = ALL_COLS.find((candidate) => candidate.id === id);
      expect(column, id).toBeDefined();
      expect(column?.align, id).toBe("left");
    }
  });
});

describe("normalizeRowHeights", () => {
  it("keeps per-SKU overrides, clamped like a single height", () => {
    expect(normalizeRowHeights({ "CA-SC-10-F-10-BK-1TO": 64, "CC-CS-03-M-GR-1TO": 9000 })).toEqual({
      "CA-SC-10-F-10-BK-1TO": 64,
      "CC-CS-03-M-GR-1TO": MAX_ROW_HEIGHT,
    });
  });

  it("drops entries that are not usable heights", () => {
    expect(normalizeRowHeights({ good: 40, empty: NaN, text: "60", nested: {}, "": 40 })).toEqual({ good: 40 });
  });

  it("returns an empty map for anything that is not an object", () => {
    for (const value of [undefined, null, 40, "x", []]) {
      expect(normalizeRowHeights(value)).toEqual({});
    }
  });
});

describe("Qty/Ctn column", () => {
  it("sits immediately left of CBM", () => {
    const ids = ALL_COLS.map((column) => column.id);
    expect(ids.indexOf("qty_ctn")).toBe(ids.indexOf("cbm") - 1);
  });

  it("reads case_qty, falling back to one per carton", () => {
    const column = ALL_COLS.find((candidate) => candidate.id === "qty_ctn");
    expect(column?.val({ case_qty: 3 } as never, 0, "ok")).toBe(3);
    expect(column?.val({} as never, 0, "ok")).toBe(1);
  });

  it("is offered to the Car Cover group only — every other category packs one per carton", () => {
    expect(columnAppliesToCategories("qty_ctn", ["cc", "swc", "ac"])).toBe(true);
    expect(columnAppliesToCategories("qty_ctn", ["sc"])).toBe(false);
    expect(columnAppliesToCategories("qty_ctn", ["fm"])).toBe(false);
  });

  it("leaves East and FBA sales and averages off a Floor Mat only view", () => {
    const ids = ALL_COLS.filter((column) => ["esales", "fbasales", "eavg", "fba"].includes(column.grp)).map((column) => column.id);
    expect(ids).toHaveLength(18);
    for (const id of ids) {
      expect(columnAppliesToCategories(id, ["fm"]), id).toBe(false);
      expect(columnAppliesToCategories(id, ["sc"]), id).toBe(true);
      expect(columnAppliesToCategories(id, ["fm", "cc"]), id).toBe(true);
    }
  });

  it("leaves every other column alone", () => {
    for (const id of ["cbm", "sku", "row_num", "total", "w30", "wavg_c", "tavg_c", "tot30"]) {
      expect(columnAppliesToCategories(id, ["sc"]), id).toBe(true);
      expect(columnAppliesToCategories(id, ["fm"]), id).toBe(true);
    }
  });
});

describe("normalizeDashboardFilters", () => {
  it("restores what was stored", () => {
    const filters = normalizeDashboardFilters({
      columnFilters: { sku: { mode: "values", values: ["A"] } },
      salesStatusFilter: ["Original", "Custom"],
      floorMatTypeFilter: ["1+2 Set", "3rd Row"],
      urgencyFilter: ["crit", "warn"],
      skuPartFilters: { seat: ["FRONT"], color: ["BK"] },
    });
    expect(filters.columnFilters.size).toBe(1);
    expect(filters.salesStatusFilter).toEqual(["Original", "Custom"]);
    expect(filters.floorMatTypeFilter).toEqual(["1+2 Set", "3rd Row"]);
    expect(filters.urgencyFilter).toEqual(["crit", "warn"]);
    // A flat blob names no category. Its keys are Seat Cover's vocabulary,
    // and `sc` is the first category that can account for all of them.
    expect(filters.skuPartFilters.sc?.seat).toEqual(["FRONT"]);
    expect(filters.skuPartFilters.sc?.color).toEqual(["BK"]);
    expect(filters.skuPartFilters.sc?.make).toEqual([]);
    expect(filters.skuPartFilters.cc).toBeUndefined();
  });

  it("reads a per-category blob back as it was written", () => {
    const filters = normalizeDashboardFilters({
      skuPartFilters: { cc: { fabric: ["15"] }, sc: { no: ["15"] } },
    });
    expect(filters.skuPartFilters.cc?.fabric).toEqual(["15"]);
    expect(filters.skuPartFilters.sc?.no).toEqual(["15"]);
    expect(filters.skuPartFilters.fm).toBeUndefined();
  });

  it("sends a flat Car Cover blob to Car Cover, not to the default category", () => {
    const filters = normalizeDashboardFilters({ skuPartFilters: { fabric: ["15"] } });
    expect(filters.skuPartFilters.cc?.fabric).toEqual(["15"]);
    expect(filters.skuPartFilters.sc).toBeUndefined();
  });

  it("drops a flat blob no single category can account for", () => {
    // `seat` is Seat Cover's, `fabric` is Car Cover's; assigning both to
    // either one would filter that category on a key it has no values for.
    const filters = normalizeDashboardFilters({
      skuPartFilters: { seat: ["F"], fabric: ["15"] },
    });
    expect(filters.skuPartFilters).toEqual({});
  });

  it("restores a stored sort, and treats an unreadable one as none", () => {
    const withSort = normalizeDashboardFilters({
      sort: { key: "tot30", kind: "sales-group", order: { first: "Custom", originalDir: "asc", customDir: "desc" } },
    });
    expect(withSort.sort).toEqual({
      key: "tot30",
      kind: "sales-group",
      order: { first: "Custom", originalDir: "asc", customDir: "desc" },
    });
    expect(normalizeDashboardFilters({ sort: { key: "tot30", kind: "value" } }).sort).toBeNull();
    expect(normalizeDashboardFilters({}).sort).toBeNull();
  });

  it("falls back to no filters for anything unreadable", () => {
    for (const value of [null, undefined, "x", 5, []]) {
      const filters = normalizeDashboardFilters(value);
      expect(filters.columnFilters.size).toBe(0);
      expect(filters.salesStatusFilter).toEqual([]);
      expect(filters.floorMatTypeFilter).toEqual([]);
      expect(filters.urgencyFilter).toEqual([]);
    }
  });

  it("rejects values outside the known sets rather than trusting storage", () => {
    const filters = normalizeDashboardFilters({
      salesStatusFilter: ["Original", "bogus"],
      floorMatTypeFilter: ["1st Row", "bogus"],
      urgencyFilter: ["crit", "bogus"],
      skuPartFilters: { seat: "FRONT", unknownKey: ["x"] },
    });
    expect(filters.salesStatusFilter).toEqual(["Original"]);
    expect(filters.floorMatTypeFilter).toEqual(["1st Row"]);
    expect(filters.urgencyFilter).toEqual(["crit"]);
    // Nothing readable carried a value, so no category is claimed at all.
    expect(filters.skuPartFilters).toEqual({});
  });
});

describe("skuPartsForRow", () => {
  it("splits a Car Cover into vehicle / fabric / size / color / color type", () => {
    // Per the SKU FORMAT spec: CC-<vehicle&mirror>-<fabric>-<size>-<color>-<type>,
    // so the 15 people call "size 15" is Pongee, the FABRIC.
    expect(skuPartsForRow(row({ sku: "CC-CN-15-M-LGBK-STR", category_code: "CC" })))
      .toMatchObject({ formula: "CN", fabric: "15", size: "M", color: "LGBK", type: "STR" });
  });

  it("reads a Custom Cover's model code as its size", () => {
    // The second CC is "Custom Cover", not a repeated category.
    expect(skuPartsForRow(row({ sku: "CC-CC-15-CHCM14-DGBK-STR", category_code: "CC" })))
      .toMatchObject({ formula: "CC", fabric: "15", size: "CHCM14", color: "DGBK" });
  });

  it("falls back to the row's own parts when a Seat Cover SKU does not match the pattern", () => {
    // ~360 CA/CL-SC SKUs carry no [F|B|R|E]+digits+color+tone run. They used to
    // come back all-blank, which no SKU filter can ever match, so they vanished
    // the moment one was set.
    const parts = skuPartsForRow(row({
      sku: "CA-SC-10-SOMETHING-ELSE-ENTIRELY",
      category_code: "SC",
      seat: "F", no: 15, color: "BK", tone: "1TO",
    }));
    expect(parts).toMatchObject({ seat: "F", no: "15", color: "BK", tone: "1TO" });
  });
});

describe("skuMatchesPartFilters", () => {
  const carCover = row({ sku: "CC-CC-15-CHCM14-DGBK-STR", category_code: "CC" });
  const seatCover = row({ sku: "CA-SC-10-F-15-BK-1TO", category_code: "SC" });

  it("does not judge a Car Cover by a Seat Cover's filter", () => {
    // The reported bug: picking Seat Cover "Size" 15 (the `no` key) wiped out
    // every Car Cover row, because a Car Cover has no `no` and "" matches
    // nothing. Each category is now asked only about its own keys.
    const filters = { sc: { ...emptySkuPartFilters(), no: ["15"] } };
    expect(skuMatchesPartFilters(seatCover, filters)).toBe(true);
    expect(skuMatchesPartFilters(carCover, filters)).toBe(true);
  });

  it("still narrows within the category the filter belongs to", () => {
    const filters = { sc: { ...emptySkuPartFilters(), no: ["99"] } };
    expect(skuMatchesPartFilters(seatCover, filters)).toBe(false);
    expect(skuMatchesPartFilters(carCover, filters)).toBe(true);
  });

  it("filters Car Covers on their own fabric key", () => {
    const filters = { cc: { ...emptySkuPartFilters(), fabric: ["15"] } };
    expect(skuMatchesPartFilters(carCover, filters)).toBe(true);
    expect(skuMatchesPartFilters(
      row({ sku: "CC-CS-03-M-GR-1TO", category_code: "CC" }), filters,
    )).toBe(false);
  });

  it("applies both categories' filters at once, each to its own rows", () => {
    const filters = {
      sc: { ...emptySkuPartFilters(), no: ["15"] },
      cc: { ...emptySkuPartFilters(), fabric: ["3"] },
    };
    expect(skuMatchesPartFilters(seatCover, filters)).toBe(true);
    expect(skuMatchesPartFilters(carCover, filters)).toBe(false);
  });

  it("passes everything when nothing is selected", () => {
    expect(skuMatchesPartFilters(carCover, {})).toBe(true);
    expect(hasAnySkuPartFilter({})).toBe(false);
    expect(hasAnySkuPartFilter({ cc: { ...emptySkuPartFilters(), fabric: ["15"] } })).toBe(true);
  });

  it("routes SWC rows to the Car Cover filters they are built from", () => {
    const swc = row({ sku: "CA-SWC-10-BK-1TO", category_code: "SWC" });
    expect(baseCategoryForRow(swc)).toBe("cc");
  });
});

/** Only the fields the filter predicates read. */
function row(overrides: Partial<DemandRow> = {}): DemandRow {
  return {
    sku: "CA-SC-10-B-02-BK-1TO",
    sales_status: "Original",
    back: 0,
    ...overrides,
  } as DemandRow;
}

describe("normalizeDashboardFilters — reading what the single-choice selects stored", () => {
  it("reads each old product code as the one status it stood for", () => {
    const read = (productFilter: unknown) => normalizeDashboardFilters({ productFilter }).salesStatusFilter;
    expect(read("orig")).toEqual(["Original"]);
    expect(read("cust")).toEqual(["Custom"]);
    expect(read("part")).toEqual(["Part"]);
  });

  it("reads the old 'all' as no narrowing", () => {
    expect(normalizeDashboardFilters({ productFilter: "all" }).salesStatusFilter).toEqual([]);
    expect(normalizeDashboardFilters({ productFilter: "bogus" }).salesStatusFilter).toEqual([]);
  });

  it("reads a single stored urgency as a one-band selection", () => {
    expect(normalizeDashboardFilters({ urgencyFilter: "crit" }).urgencyFilter).toEqual(["crit"]);
    expect(normalizeDashboardFilters({ urgencyFilter: null }).urgencyFilter).toEqual([]);
    expect(normalizeDashboardFilters({ urgencyFilter: "bogus" }).urgencyFilter).toEqual([]);
  });

  it("prefers the new key when a blob carries both", () => {
    const filters = normalizeDashboardFilters({
      salesStatusFilter: ["Hold", "Discontinued"],
      productFilter: "orig",
    });
    expect(filters.salesStatusFilter).toEqual(["Hold", "Discontinued"]);
  });
});

describe("parseUrgencyParam", () => {
  it("reads the single value the home dashboard cards send", () => {
    expect(parseUrgencyParam("crit")).toEqual(["crit"]);
    expect(parseUrgencyParam("over")).toEqual(["over"]);
  });

  it("reads a comma list, and drops what it does not know", () => {
    expect(parseUrgencyParam("crit,warn")).toEqual(["crit", "warn"]);
    expect(parseUrgencyParam(" CRIT , bogus ")).toEqual(["crit"]);
    expect(parseUrgencyParam("crit,crit")).toEqual(["crit"]);
  });

  it("reads nothing as no selection", () => {
    expect(parseUrgencyParam(null)).toEqual([]);
    expect(parseUrgencyParam("")).toEqual([]);
    expect(parseUrgencyParam("nonsense")).toEqual([]);
  });

  it("reads Replacing Soon", () => {
    expect(parseUrgencyParam("rs")).toEqual(["rs"]);
  });
});

describe("matchesUrgencySelection — Replacing Soon", () => {
  it("keeps only the SKUs registered on the Replacing Soon page", () => {
    expect(matchesUrgencySelection(row({ replacing_soon_days: 30 }), ["rs"])).toBe(true);
    expect(matchesUrgencySelection(row({ replacing_soon_days: 0 }), ["rs"])).toBe(true);
    expect(matchesUrgencySelection(row({ replacing_soon_days: null }), ["rs"])).toBe(false);
    expect(matchesUrgencySelection(row({}), ["rs"])).toBe(false);
  });

  it("is an OR with the urgency bands, like BackOrder", () => {
    expect(matchesUrgencySelection(row({ replacing_soon_days: 30 }), ["bo", "rs"])).toBe(true);
    expect(matchesUrgencySelection(row({ replacing_soon_days: null, back: -3 }), ["bo", "rs"])).toBe(true);
  });
});

describe("matchesSalesStatusSelection", () => {
  it("lets everything through when nothing is ticked", () => {
    for (const status of ["Original", "Custom", "Part", "SWC", "Hold", "Discontinued"] as const) {
      expect(matchesSalesStatusSelection(row({ sales_status: status }), [])).toBe(true);
    }
  });

  it("is an OR over the ticked statuses", () => {
    const picked = ["Original", "Custom"] as const;
    expect(matchesSalesStatusSelection(row({ sales_status: "Original" }), [...picked])).toBe(true);
    expect(matchesSalesStatusSelection(row({ sales_status: "Custom" }), [...picked])).toBe(true);
    // The combination the toolbar could not express before: Original and
    // Custom, with SWC and Discontinued left out.
    expect(matchesSalesStatusSelection(row({ sales_status: "SWC" }), [...picked])).toBe(false);
    expect(matchesSalesStatusSelection(row({ sales_status: "Discontinued" }), [...picked])).toBe(false);
  });

  it("can pick the statuses the old select had no option for", () => {
    for (const status of ["SWC", "Hold", "Discontinued"] as const) {
      expect(matchesSalesStatusSelection(row({ sales_status: status }), [status])).toBe(true);
      expect(matchesSalesStatusSelection(row({ sales_status: "Original" }), [status])).toBe(false);
    }
  });
});

describe("matchesFloorMatTypeSelection", () => {
  it("lets everything through when no Floor Mat Type is selected", () => {
    expect(matchesFloorMatTypeSelection(row({ category_code: "FM", floor_mat_type: "1+2 Set" }), [])).toBe(true);
  });

  it("narrows Floor Mat rows by the independent SKU Master field", () => {
    expect(matchesFloorMatTypeSelection(row({ category_code: "FM", floor_mat_type: "1+2 Set" }), ["1+2 Set"])).toBe(true);
    expect(matchesFloorMatTypeSelection(row({ category_code: "FM", floor_mat_type: "3rd Row" }), ["1+2 Set"])).toBe(false);
    expect(matchesFloorMatTypeSelection(row({ category_code: "FM", floor_mat_type: null }), ["1+2 Set"])).toBe(false);
  });

  it("keeps non-Floor Mat rows in mixed-category views", () => {
    expect(matchesFloorMatTypeSelection(row({ category_code: "SC", floor_mat_type: null }), ["1+2 Set"])).toBe(true);
  });
});

describe("Exclude Replacing Soon", () => {
  const registered = { replacing_soon_days: 10 };

  it("drops registered SKUs, 0 days included, and keeps every other row", () => {
    expect(matchesUrgencySelection(row(registered), ["no_rs"])).toBe(false);
    expect(matchesUrgencySelection(row({ replacing_soon_days: 0 }), ["no_rs"])).toBe(false);
    expect(matchesUrgencySelection(row({ replacing_soon_days: null }), ["no_rs"])).toBe(true);
  });

  it("narrows the other choices instead of adding to them", () => {
    expect(matchesUrgencySelection(row({ ...registered, back: -3 }), ["bo", "no_rs"])).toBe(false);
    expect(matchesUrgencySelection(row({ back: -3 }), ["bo", "no_rs"])).toBe(true);
    expect(matchesUrgencySelection(row({ back: 0 }), ["bo", "no_rs"])).toBe(false);
  });

  it("is not a selection of its own, so the zero-sales rule still applies", () => {
    expect(urgencyBands(["no_rs"])).toEqual([]);
    expect(urgencyBands(["bo", "no_rs"])).toEqual(["bo"]);
  });

  it("ticking one of the pair unticks the other; Select all excludes nothing", () => {
    const options: ToolbarMultiSelectOption<UrgencyFilter>[] = [
      { value: "bo", label: "BackOrder" },
      { value: "rs", label: "Replacing Soon" },
      { value: "no_rs", label: "Exclude Replacing Soon", excludes: "rs" },
    ];
    expect(toggleSelection(options, ["bo", "rs"], "no_rs")).toEqual(["bo", "no_rs"]);
    expect(toggleSelection(options, ["no_rs"], "rs")).toEqual(["rs"]);
    expect(toggleSelection(options, ["bo", "no_rs"], "no_rs")).toEqual(["bo"]);
    expect(selectAllValues(options)).toEqual(["bo", "rs"]);
  });
});

describe("matchesUrgencySelection", () => {
  const critical = row({ back: -5 });
  const warning = row({ sod_days_raw: 45 } as Partial<DemandRow>);
  const healthy = row({ sod_days_raw: 100 } as Partial<DemandRow>);
  const overstocked = row({ sod_days_raw: 400 } as Partial<DemandRow>);

  it("lets everything through when nothing is ticked, healthy rows included", () => {
    for (const candidate of [critical, warning, healthy, overstocked]) {
      expect(matchesUrgencySelection(candidate, [])).toBe(true);
    }
  });

  it("is an OR over the ticked bands", () => {
    expect(matchesUrgencySelection(warning, ["crit", "warn"])).toBe(true);
    expect(matchesUrgencySelection(critical, ["crit", "warn"])).toBe(true);
    expect(matchesUrgencySelection(healthy, ["crit", "warn"])).toBe(false);
  });

  it("offers Overstock, which the old select had no option for at all", () => {
    expect(matchesUrgencySelection(overstocked, ["over"])).toBe(true);
    expect(matchesUrgencySelection(healthy, ["over"])).toBe(false);
  });

  it("reads BackOrder off the row rather than the urgency band", () => {
    expect(matchesUrgencySelection(critical, ["bo"])).toBe(true);
    expect(matchesUrgencySelection(row({ back: 3 }), ["bo"])).toBe(false);
    // A back-ordered row is also "crit" by urgStatus, so ticking both adds
    // nothing to ticking crit alone. Worth pinning: it looks like a bug.
    expect(matchesUrgencySelection(critical, ["crit"])).toBe(true);
  });
});

describe("matchesCategorySelection", () => {
  it("lets everything through when nothing is ticked", () => {
    expect(matchesCategorySelection(row({ category_code: "FM" }), [])).toBe(true);
  });

  it("matches on the stored category code", () => {
    expect(matchesCategorySelection(row({ category_code: "CC" }), ["cc"])).toBe(true);
    expect(matchesCategorySelection(row({ category_code: "CC" }), ["sc"])).toBe(false);
    expect(matchesCategorySelection(row({ category_code: "CC" }), ["sc", "cc"])).toBe(true);
  });

  it("falls back to the SKU string when the row has no category", () => {
    expect(matchesCategorySelection(row({ sku: "CC-1234" }), ["cc"])).toBe(true);
    expect(matchesCategorySelection(row({ sku: "CA-FM-9" }), ["fm"])).toBe(true);
    expect(matchesCategorySelection(row({ sku: "SOMETHING-ELSE" }), ["ac"])).toBe(true);
  });

  it("treats a ticked SWC as additive, pulling in rows from other categories", () => {
    const swcRow = row({ category_code: "SC", sales_status: "SWC" });
    expect(matchesCategorySelection(swcRow, ["swc"])).toBe(true);
    expect(matchesCategorySelection(row({ category_code: "SC" }), ["swc"])).toBe(false);
  });
});

describe("completeBaseColumnOrder", () => {
  it("restores unplaced Basic Info columns before the next group and freeze boundary", () => {
    const saved = ["back", "status", "sku", "sod", "B::avail", "A::avail"];
    const visible = new Set([...saved, "row_num", "cbm"]);
    const layout = completeBaseColumnOrder(saved);
    expect(layout.filter(id => visible.has(id))).toEqual([
      "back", "status", "sku", "row_num", "cbm", "sod", "B::avail", "A::avail",
    ]);
    expect(freezeColumnAfterHiding("sod", layout, id => visible.has(id) && id !== "sod")).toBe("cbm");
    expect(saved).not.toContain("row_num");
  });

  it("keeps explicit positions, including moved fields and a formula between containers", () => {
    const saved = ["cbm", "sku", "total", "row_num", "A::avail", "formula_1", "B::avail"];
    const layout = completeBaseColumnOrder(saved);
    expect(layout.filter(id => saved.includes(id))).toEqual(saved);
    expect(new Set(layout).size).toBe(layout.length);
    expect(completeBaseColumnOrder(layout)).toEqual(layout);
  });

  it("restores a completely missing group and leaves the default layout alone", () => {
    expect(completeBaseColumnOrder([])).toEqual([]);
    const layout = completeBaseColumnOrder(["total", "sod", "Base::avail"]);
    expect(layout.filter(id => ["row_num", "sku", "total", "w30", "sod", "Base::avail"].includes(id)))
      .toEqual(["row_num", "sku", "total", "w30", "sod", "Base::avail"]);
  });
});

describe("mergeMovedColumnOrder", () => {
  it("takes the dragged order as the new one", () => {
    expect(mergeMovedColumnOrder(["a", "b", "c"], ["c", "a", "b"])).toEqual(["c", "a", "b"]);
  });

  it("keeps columns the grid did not report, which is where hidden ones live", () => {
    // AG Grid reports displayed columns only, so a hidden column is absent
    // from the drag result and would be dropped by a plain assignment.
    expect(mergeMovedColumnOrder(["a", "hidden", "b"], ["b", "a"])).toEqual(["b", "a", "hidden"]);
  });

  it("is stable when nothing actually moved", () => {
    const current = ["a", "b", "c"];
    expect(sameColumnOrder(mergeMovedColumnOrder(current, current), current)).toBe(true);
  });

  it("puts an unreported column back after the column it followed, not at the far end", () => {
    // A drag in the Seat Cover view: the floor mat columns are not on screen.
    // They used to land after the container columns.
    const current = ["sku", "total", "sod", "fm_front", "fm_rear", "FM02::inb_qty", "FM02::avail"];
    const dragged = ["total", "sku", "sod", "FM02::inb_qty", "FM02::avail"];
    expect(mergeMovedColumnOrder(current, dragged)).toEqual([
      "total", "sku", "sod", "fm_front", "fm_rear", "FM02::inb_qty", "FM02::avail",
    ]);
  });

  it("keeps a hidden container sub-column inside its container", () => {
    const current = ["sku", "A::inb_qty", "A::loose", "A::avail", "B::inb_qty", "B::avail"];
    const dragged = ["sku", "B::inb_qty", "B::avail", "A::inb_qty", "A::avail"];
    expect(mergeMovedColumnOrder(current, dragged)).toEqual([
      "sku", "B::inb_qty", "B::avail", "A::inb_qty", "A::loose", "A::avail",
    ]);
  });

  it("keeps unreported columns that came first at the front", () => {
    expect(mergeMovedColumnOrder(["hidden", "a", "b"], ["b", "a"])).toEqual(["hidden", "b", "a"]);
  });

  it("takes a column the saved order did not know yet where the grid put it", () => {
    expect(mergeMovedColumnOrder(["a", "b"], ["a", "new", "b"])).toEqual(["a", "new", "b"]);
  });
});

describe("freezeColumnAfterHiding", () => {
  const shown = (hidden: string[]) => (id: string) => !hidden.includes(id);

  it("leaves the freeze alone while its column is still shown", () => {
    expect(freezeColumnAfterHiding("total", [], shown(["west", "east"]))).toBe("total");
  });

  it("moves the freeze to the nearest shown column before it in the display order", () => {
    // Frozen through the last floor mat column, which sits right after Master SKU here.
    const order = ["back", "status", "sku", "fm_front", "fm_rear", "fm_pairs", "total", "tavg_c", "sod"];
    expect(freezeColumnAfterHiding("fm_pairs", order, shown(["fm_pairs"]))).toBe("fm_rear");
    // Hiding several at once, the freeze column among them.
    expect(freezeColumnAfterHiding("fm_pairs", order, shown(["fm_rear", "fm_pairs"]))).toBe("fm_front");
  });

  it("does not jump to an unrelated column further right", () => {
    // The old rule picked the last shown column of ALL_COLS: here that would be S.O.D.
    const order = ["back", "status", "sku", "fm_front", "fm_pairs", "total", "tavg_c", "sod"];
    const next = freezeColumnAfterHiding("fm_pairs", order, shown(["fm_pairs"]));
    expect(next).toBe("fm_front");
    expect(next).not.toBe("sod");
  });

  it("falls forward when nothing before it is shown", () => {
    expect(freezeColumnAfterHiding("back", ["back", "status", "sku"], shown(["back"]))).toBe("status");
  });

  it("uses the default column order when none is saved", () => {
    // ALL_COLS order: ... status, floor_mat_type, fixed_size, sku, ...
    expect(freezeColumnAfterHiding("sku", [], shown(["sku"]))).toBe("fixed_size");
  });

  it("ignores container and formula ids in a saved order", () => {
    expect(freezeColumnAfterHiding("sod", ["sku", "FM02::avail", "sod"], shown(["sod"]))).toBe("sku");
  });
});

describe("sameColumnOrder", () => {
  it("compares position, not membership", () => {
    expect(sameColumnOrder(["a", "b"], ["a", "b"])).toBe(true);
    expect(sameColumnOrder(["a", "b"], ["b", "a"])).toBe(false);
    expect(sameColumnOrder(["a"], ["a", "b"])).toBe(false);
    expect(sameColumnOrder([], [])).toBe(true);
  });
});

describe("viewStateSubset", () => {
  const blob = { width: 1, height: 2, colour: "red" };

  it("takes only the keys asked for", () => {
    expect(viewStateSubset(blob, ["width"])).toEqual({ width: 1 });
    expect(viewStateSubset(blob, ["width", "colour"])).toEqual({ width: 1, colour: "red" });
  });

  it("keeps a key that is absent from the blob, as undefined", () => {
    // An undo step has to be able to say "this had no value before", which is
    // different from "leave this alone" — the latter is the key not appearing.
    const subset = viewStateSubset(blob, ["missing"]);
    expect("missing" in subset).toBe(true);
    expect(subset.missing).toBeUndefined();
  });

  it("takes nothing for no keys", () => {
    expect(viewStateSubset(blob, [])).toEqual({});
  });
});

describe("Con. Qty / Rem. Qty split (Floor Mat)", () => {
  const fm = { sku: "CA-FM-80-FM10563", category_code: "FM", remaining: 4, mistake: 1 } as unknown as DemandRow;
  const sc = { sku: "CA-SC-10-F-10-BK-1TO", category_code: "SC", remaining: 4, mistake: 1 } as unknown as DemandRow;
  const cell = (inbound_qty: number | null, allocated_remaining_qty: number | null) =>
    ({ inbound_qty, allocated_remaining_qty }) as never;
  const container = { name: "FM02", status: "draft" } as never;
  const base = { name: "Base", status: "baseline" } as never;
  const sub = (id: string) => CON_SUBCOLS.find((column) => column.id === id)!;

  it("shows new production under Con. Qty and the remaining stock used there under Rem. Qty", () => {
    // The team's example: 30 in the container, 5 of them from remaining stock.
    expect(sub("inb_qty").val(cell(30, 5), container, fm)).toBe(25);
    expect(sub("remaining").val(cell(30, 5), container, fm)).toBe(5);
    expect(conQtyShown(fm, { inbound_qty: 30, allocated_remaining_qty: 5 }) + remQtyShown(fm, { inbound_qty: 30, allocated_remaining_qty: 5 }, false)).toBe(30);
  });

  it("shows a typed 0 where the cell would be blank, and the quantity where there is one", () => {
    const marked = (inbound_qty: number | null, allocated_remaining_qty: number | null) =>
      ({ inbound_qty, allocated_remaining_qty, zero_mark: true }) as never;
    expect(sub("inb_qty").val(marked(null, null), container, sc)).toBe(0);
    expect(sub("inb_qty").val(cell(null, null), container, sc)).toBe("");
    expect(sub("inb_qty").val(marked(12, 0), container, sc)).toBe(12);
    // Floor Mat, everything from remaining stock: nothing newly produced.
    expect(sub("inb_qty").val(marked(7, 7), container, fm)).toBe(0);
    expect(sub("inb_qty").val(marked(30, 5), container, fm)).toBe(25);
  });

  it("gives a column filter a blank for an empty cell and 0 for a typed 0", () => {
    expect(conQtyFilterValue(0, false)).toBeNull();
    expect(conQtyFilterValue(0, undefined)).toBeNull();
    expect(conQtyFilterValue(0, true)).toBe(0);
    expect(conQtyFilterValue(5, true)).toBe(5);
  });

  it("reads an emptied cell and a typed 0 as different entries", () => {
    expect(conQtyCellText(0, false)).toBe("");
    expect(conQtyCellText(0, true)).toBe("0");
    expect(conQtyCellText(0, undefined)).toBe("");
    expect(conQtyCellText(15, true)).toBe("15");
  });

  it("leaves Con. Qty blank when the whole quantity comes from remaining stock", () => {
    expect(sub("inb_qty").val(cell(7, 7), container, fm)).toBe("");
    expect(sub("remaining").val(cell(7, 7), container, fm)).toBe(7);
  });

  it("shows no Rem. Qty under Base, or in a container that uses none", () => {
    expect(sub("remaining").val(cell(null, null), base, fm)).toBe("");
    expect(sub("remaining").val(cell(10, 0), container, fm)).toBe("");
    expect(sub("inb_qty").val(cell(10, 0), container, fm)).toBe(10);
  });

  it("keeps other categories as they were: the total, and the unused remaining stock in every container", () => {
    expect(sub("inb_qty").val(cell(30, 5), container, sc)).toBe(30);
    expect(sub("remaining").val(cell(30, 5), container, sc)).toBe(5); // 4 remaining + 1 mistake
    expect(sub("remaining").val(cell(null, null), base, sc)).toBe(5);
  });

  it("adds the remaining stock already used to a quantity entered for Floor Mat", () => {
    expect(splitsRemainingFromConQty(fm)).toBe(true);
    expect(conQtyTotalFor(fm, 25, 5)).toBe(30);
    expect(conQtyTotalFor(fm, 0, 7)).toBe(7); // clearing Con. Qty keeps the remaining stock in the container
    expect(conQtyTotalFor(fm, 10, 0)).toBe(10);
    expect(conQtyTotalFor(sc, 25, 5)).toBe(25);
  });
});
