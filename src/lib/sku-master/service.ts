import {
  SkuMasterRepository,
  inferProduct,
  type ProductRow,
  type ResolvedSkuMasterListQuery,
  type ExcelSkuRow,
  type FloorMatSetWrite,
} from "@/lib/sku-master/repository";
import { FloorMatSetRepository } from "@/lib/sku-master/floor-mat-set-repository";
import { isPartMasterSku, normalizeMasterSku, parseSalesTypeCell } from "@/lib/planning/master-sku";
import {
  FLOOR_MAT_TYPES,
  OVERRIDE_SALES_STATUSES,
  coerceFloorMatSet,
  describeFloorMatSet,
  floorMatSetComponentSkus,
  hasFloorMatSetImportFields,
  isFloorMatType,
  isFloorMatSku,
  mergeFloorMatSetImport,
  parseOverrideSalesStatus,
  parseFloorMatType,
  parsePreOrder,
  parseSkuList,
  sameFloorMatSet,
  splitMultiValue,
  validateFloorMatSet,
  type FloorMatSet,
  type FloorMatSetImportFields,
  type FloorMatType,
  type OverrideSalesStatus,
} from "@/lib/planning/floor-mat-sets";
import { invalidatePlanningDashboardCache } from "@/lib/planning/dashboard-cache";
import { logAudit } from "@/lib/audit";
import { isInProductionLabel, parseSalesStatusLabel } from "@/lib/planning/sku-status-terms";
import { auth } from "@/lib/auth";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { WorkbenchProductService } from "@/lib/workbench-products/service";
import { spellAsStored } from "@/lib/planning/stored-sku";

export interface ListSkuMasterQuery {
  search: string;
  product: string;
  status: string;
  masterSku: string;
  page: number;
  limit: number;
  salesType: string;
  type: string;
  floorMatType: string;
  fixedSize?: string;
}

export interface UpdateSkuMasterInput {
  masterSku: unknown;
  moq: unknown;
  orderMultiple: unknown;
  cbmPerUnit: unknown;
  caseQty: unknown;
  weightKg: unknown;
  status: unknown;
  salesStatus: unknown;
  floorMatType?: unknown;
  originalOrCustom: unknown;
  /** Fixed Size tick. Omitted = leave it. */
  fixedSize?: unknown;
  /** Floor mat set links. Omitted = leave the stored set untouched. */
  floorMatSet?: unknown;
}

const VALID_TYPE_FILTERS: readonly string[] = ["In Production", ...OVERRIDE_SALES_STATUSES];
const VALID_FLOOR_MAT_TYPE_FILTERS: readonly string[] = FLOOR_MAT_TYPES;
const VALID_SALES_STATUSES: readonly string[] = OVERRIDE_SALES_STATUSES;
const VALID_SALES_TYPES = ["Original", "Custom"] as const;

const floorMatOnlyTypeMessage = (masterSku: string, floorMatType: string) =>
  `${floorMatType} is a floor mat type and cannot be set on ${masterSku}`;

/**
 * A Fixed Size cell: O (or yes / true / 1) ticks it, X (or no / false / 0)
 * unticks it, a blank leaves it. Undefined for anything else.
 */
export function parseFixedSizeCell(value: unknown): boolean | null | undefined {
  if (typeof value === "boolean") return value;
  const text = String(value ?? "").trim().toLowerCase();
  if (text === "") return null;
  if (["o", "\u25cb", "\u3147", "y", "yes", "true", "1"].includes(text)) return true;
  if (["x", "n", "no", "false", "0"].includes(text)) return false;
  return undefined;
}

/**
 * An Original/Custom import cell. Part is read from the SKU code and never
 * stored, so the column cannot make a SKU a part or stop it being one: Part on
 * a part SKU is accepted and changes nothing (an exported file carries it),
 * every other mismatch is an error rather than a cell that silently does nothing.
 */
function parseOriginalOrCustomCell(masterSku: string, value: unknown): "Original" | "Custom" | undefined {
  const label = masterSku || "SKU row";
  const parsed = parseSalesTypeCell(value);
  if (parsed === undefined) {
    throw new ValidationError(`Invalid Original/Custom for ${label}: ${String(value)} (use Original or Custom)`);
  }
  if (parsed === null) return undefined;
  const isPart = isPartMasterSku(masterSku);
  if (parsed === "Part") {
    if (!masterSku || isPart) return undefined;
    throw new ValidationError(
      `${label} cannot be set to Part: a part is a SKU with PART in its code. Use Original or Custom.`
    );
  }
  if (isPart) {
    throw new ValidationError(`${label} is a Part (PART in its SKU code) and cannot be set to ${parsed}`);
  }
  return parsed;
}

/** Reads one import cell that may be a string, an array, or absent. */
function importCell(value: unknown): string | unknown[] | null {
  if (Array.isArray(value)) return value.length > 0 ? value : null;
  const text = String(value ?? "").trim();
  return text === "" ? null : text;
}

function parseSetImportFields(masterSku: string, row: Record<string, unknown> | null | undefined): FloorMatSetImportFields {
  const fields: FloorMatSetImportFields = {};
  const label = masterSku || "SKU row";

  const single = (value: unknown, name: string) => {
    const cell = importCell(value);
    if (cell == null) return undefined;
    const skus = parseSkuList(cell);
    if (skus.length > 1) throw new ValidationError(`${label}: ${name} takes one SKU, got ${skus.length}`);
    return skus[0];
  };
  const frontSku = single(row?.frontSku, "1st Row SKU");
  if (frontSku) fields.frontSku = frontSku;
  const rearSku = single(row?.rearSku, "2nd Row SKU");
  if (rearSku) fields.rearSku = rearSku;

  const third = importCell(row?.thirdRowSkus);
  if (third != null) {
    const skus = parseSkuList(third);
    if (skus.length > 0) fields.thirdRowSkus = skus;
  }
  const old = importCell(row?.oldSetSkus);
  if (old != null) {
    const skus = parseSkuList(old);
    if (skus.length > 0) fields.oldSetSkus = skus;
  }

  const preOrder12Raw = row?.preOrder12;
  if (typeof preOrder12Raw === "boolean" || importCell(preOrder12Raw) != null) {
    const parsed = parsePreOrder(preOrder12Raw);
    if (parsed == null) {
      throw new ValidationError(`Invalid 1~2 Row Pre-Order for ${label}: ${String(preOrder12Raw)} (use Yes or No)`);
    }
    fields.preOrder12 = parsed;
  }

  const preOrder3Raw = row?.preOrder3Values ?? row?.preOrder3;
  const preOrder3Cell = typeof preOrder3Raw === "boolean" ? [preOrder3Raw] : importCell(preOrder3Raw);
  if (preOrder3Cell != null) {
    const parts: unknown[] = Array.isArray(preOrder3Cell) ? preOrder3Cell : splitMultiValue(preOrder3Cell);
    const values = parts.map((part) => {
      const parsed = parsePreOrder(part);
      if (parsed === undefined) {
        throw new ValidationError(`Invalid 3rd Row Pre-Order for ${label}: ${String(part)} (use Yes or No)`);
      }
      return parsed;
    });
    if (values.some((value) => value != null)) fields.preOrder3Values = values;
  }

  return fields;
}

function shapeProduct(row: ProductRow, floorMatSet: FloorMatSet | null = null) {
  const inferred = inferProduct(row.master_sku);
  return {
    masterSku: row.master_sku,
    productName: row.product_name,
    productKey: (row.category_code?.toLowerCase() ?? inferred.productKey) as typeof inferred.productKey,
    category: row.category ?? inferred.category,
    categoryCode: row.category_code ?? inferred.categoryCode,
    status: row.status ?? "active",
    salesStatus: row.sales_status ?? null,
    floorMatType: row.floor_mat_type ?? null,
    originalOrCustom: row.original_or_custom ?? "Original",
    fixedSize: row.fixed_size === true,
    moq: Number(row.moq ?? inferred.moq),
    // Intentional: falls back to inferred.moq (not a distinct "inferred order multiple"),
    // matching the pre-refactor route — inferProduct never returns an orderMultiple default.
    orderMultiple: Number(row.order_multiple ?? inferred.moq),
    cbmPerUnit: Number(row.cbm_per_unit ?? inferred.cbmPerUnit),
    caseQty: Number(row.case_qty ?? inferred.caseQty),
    weightKg: Number(row.weight_kg ?? inferred.weightKg),
    floorMatSet,
  };
}

/**
 * Business logic for the SKU Master admin feature: validates filters,
 * shapes Repository rows into the API response contract, orchestrates the
 * inventory-sync/Excel-import flows, and writes audit log entries for
 * mutations. Repository has no knowledge of any of this.
 */
export const SkuMasterService = {
  async getProduct(masterSku: string) {
    const row = await SkuMasterRepository.findBySku(masterSku);
    if (!row) throw new NotFoundError(`SKU does not exist in fc_products: ${masterSku}`);
    const sets = isFloorMatSku(row.master_sku) ? await FloorMatSetRepository.findBySkus([row.master_sku]) : null;
    return shapeProduct(row, sets?.get(row.master_sku) ?? null);
  },

  async listProducts(query: ListSkuMasterQuery) {
    const status = (query.status || "active").toLowerCase();
    if (status !== "all" && status !== "active" && status !== "inactive") {
      throw new ValidationError("Invalid status filter");
    }

    const salesType = query.salesType || "all";
    if (salesType !== "all" && salesType !== "Original" && salesType !== "Custom" && salesType !== "Part") {
      throw new ValidationError("Invalid salesType filter");
    }

    const typeFilter = query.type || "all";
    if (typeFilter !== "all" && !VALID_TYPE_FILTERS.includes(typeFilter)) {
      throw new ValidationError("Invalid type filter");
    }

    const floorMatTypeFilter = query.floorMatType || "all";
    if (floorMatTypeFilter !== "all" && !VALID_FLOOR_MAT_TYPE_FILTERS.includes(floorMatTypeFilter)) {
      throw new ValidationError("Invalid floorMatType filter");
    }

    const fixedSizeFilter = query.fixedSize || "all";
    if (fixedSizeFilter !== "all" && fixedSizeFilter !== "yes" && fixedSizeFilter !== "no") {
      throw new ValidationError("Invalid fixedSize filter");
    }

    const page = Math.max(1, Number(query.page || 1));
    const limit = Math.min(200, Math.max(20, Number(query.limit || 50)));
    const productValues = query.product ? query.product.split(",").map((v) => v.trim()).filter(Boolean) : [];

    const resolved: ResolvedSkuMasterListQuery = {
      page,
      limit,
      offset: (page - 1) * limit,
      search: query.search.trim(),
      productValues,
      status: status as ResolvedSkuMasterListQuery["status"],
      salesType: salesType as ResolvedSkuMasterListQuery["salesType"],
      typeFilter: typeFilter as ResolvedSkuMasterListQuery["typeFilter"],
      floorMatTypeFilter: floorMatTypeFilter as ResolvedSkuMasterListQuery["floorMatTypeFilter"],
      fixedSizeFilter,
    };

    const [total, rows] = await Promise.all([
      SkuMasterRepository.countProducts(resolved),
      SkuMasterRepository.listProducts(resolved),
    ]);

    const floorMatSkus = rows.map((row) => row.master_sku).filter(isFloorMatSku);
    const sets = await FloorMatSetRepository.findBySkus(floorMatSkus);

    return {
      data: rows.map((row) => shapeProduct(row, sets.get(row.master_sku) ?? null)),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    };
  },

  // Still fills names and categories from the ShipHero feed. Which SKUs are
  // Active is Workbench's since 2026-12-23, so its master products are applied
  // right after: a SKU the feed adds that Workbench lacks is Inactive at once,
  // not after the next Demand Planning Sync.
  async syncFromInventory() {
    const { sourceRowCount, masterSkus } = await SkuMasterRepository.getDistinctMasterSkusFromInventory();
    const { upserted } = await SkuMasterRepository.upsertProductsFromSync(masterSkus);
    const workbenchProducts = await WorkbenchProductService.apply();
    return { sourceRows: sourceRowCount, upserted, workbenchProducts };
  },

  // A status or lifecycle mark changed here goes to Workbench before it is
  // saved: the Sync reads the status back from there and would undo the edit.
  async sendStatusToWorkbench(
    masterSku: string,
    change: { status?: "active" | "inactive" | null; salesStatus?: string | null; salesStatusSpecified?: boolean },
    existing: { status: "active" | "inactive"; salesStatus: string | null } | undefined,
    actor: string | null,
  ) {
    const status = change.status ?? existing?.status ?? "active";
    const salesStatus = change.salesStatusSpecified ? change.salesStatus ?? null : existing?.salesStatus ?? null;
    if (existing && existing.status === status && existing.salesStatus === salesStatus) return;
    await WorkbenchProductService.send(masterSku, status, salesStatus, actor);
  },

  async updateProduct(input: UpdateSkuMasterInput, ip: string | null) {
    const masterSku = String(input.masterSku ?? "").trim();
    if (!masterSku) throw new ValidationError("masterSku is required");

    const moq = input.moq == null ? null : Math.max(1, Number(input.moq));
    const orderMultiple = input.orderMultiple == null ? null : Math.max(1, Number(input.orderMultiple));
    const caseQty = input.caseQty == null ? null : Math.max(1, Number(input.caseQty));
    const cbmPerUnit = input.cbmPerUnit == null ? null : Math.max(0.000001, Number(input.cbmPerUnit));
    const weightKg = input.weightKg == null ? null : Math.max(0, Number(input.weightKg));
    const statusValue = input.status == null ? null : String(input.status).trim().toLowerCase();
    // Named with null or "" is "In Production": the override is cleared. Only
    // a request that leaves the field out keeps the stored one.
    const salesStatusSpecified = Object.prototype.hasOwnProperty.call(input, "salesStatus");
    const salesStatusRaw = input.salesStatus == null ? "" : String(input.salesStatus).trim();
    const salesStatusValue = salesStatusSpecified ? (salesStatusRaw === "" ? null : salesStatusRaw) : undefined;
    const floorMatTypeSpecified = Object.prototype.hasOwnProperty.call(input, "floorMatType");
    const floorMatTypeRaw = input.floorMatType == null ? null : String(input.floorMatType).trim();
    const floorMatTypeValue = floorMatTypeSpecified
      ? floorMatTypeRaw === "" ? null : floorMatTypeRaw
      : undefined;
    const salesTypeRaw = input.originalOrCustom == null ? undefined : String(input.originalOrCustom).trim();
    // "Part" is derived from the SKU code (see originalOrCustomSql) and is what the UI
    // displays for part SKUs; a client echoing it back means "no override change", not
    // a request to store it. Rejecting it blocked every edit on part SKUs.
    const salesTypeOverride = salesTypeRaw === "" ? null : salesTypeRaw === "Part" ? undefined : salesTypeRaw ?? undefined;

    // Original/Custom are derived from order data (see shapeProduct/originalOrCustomSql) and must
    // never be written manually; Part/SWC are auto-detected — only override statuses are settable here.
    if (salesStatusValue != null && !VALID_SALES_STATUSES.includes(salesStatusValue)) {
      throw new ValidationError("Invalid salesStatus");
    }
    if (floorMatTypeValue != null && !isFloorMatType(floorMatTypeValue)) {
      throw new ValidationError("Invalid floorMatType");
    }
    if (floorMatTypeValue != null && !isFloorMatSku(masterSku)) {
      throw new ValidationError(floorMatOnlyTypeMessage(masterSku, floorMatTypeValue));
    }
    if (salesTypeOverride != null && !VALID_SALES_TYPES.includes(salesTypeOverride as (typeof VALID_SALES_TYPES)[number])) {
      throw new ValidationError("Invalid originalOrCustom");
    }

    if (statusValue !== null && statusValue !== "active" && statusValue !== "inactive") {
      throw new ValidationError("Invalid status");
    }
    if (input.fixedSize != null && typeof input.fixedSize !== "boolean") {
      throw new ValidationError("Invalid fixedSize");
    }
    const fixedSize = typeof input.fixedSize === "boolean" ? input.fixedSize : null;

    // Set links are validated before anything is written, so a bad link never
    // leaves the product half-saved.
    let floorMatSet: FloorMatSet | undefined;
    if (input.floorMatSet !== undefined && input.floorMatSet !== null) {
      try {
        floorMatSet = coerceFloorMatSet(input.floorMatSet);
      } catch (error) {
        throw new ValidationError(error instanceof Error ? error.message : "Invalid floor mat set");
      }
      const problem = validateFloorMatSet(masterSku, floorMatSet);
      if (problem) throw new ValidationError(problem);
      const components = floorMatSetComponentSkus(floorMatSet);
      const known = await FloorMatSetRepository.findExistingProductSkus(components);
      const unknown = components.filter((sku) => !known.has(sku));
      if (unknown.length > 0) {
        throw new ValidationError(`Not in SKU Master: ${unknown.join(", ")}`);
      }
    }

    const session = await auth();
    const actor = session?.user?.name ?? session?.user?.email ?? session?.user?.id ?? null;
    if (statusValue !== null || salesStatusSpecified) {
      const existing = (await SkuMasterRepository.findExistingValuesBySkus([masterSku])).get(masterSku);
      // A SKU that is not here is the NotFoundError below, not Workbench's business.
      if (existing) {
        await this.sendStatusToWorkbench(
          masterSku,
          { status: statusValue as "active" | "inactive" | null, salesStatus: salesStatusValue, salesStatusSpecified },
          existing,
          actor,
        );
      }
    }

    const found = await SkuMasterRepository.updateProduct(masterSku, {
      moq,
      orderMultiple,
      cbmPerUnit,
      caseQty,
      weightKg,
      status: statusValue as "active" | "inactive" | null,
      salesStatus: salesStatusValue,
      salesStatusSpecified,
      floorMatType: floorMatTypeValue as FloorMatType | null | undefined,
      floorMatTypeSpecified,
      salesTypeOverride: salesTypeOverride as "Original" | "Custom" | null | undefined,
      fixedSize,
    });

    if (!found) throw new NotFoundError("SKU not found");

    if (floorMatSet) {
      await FloorMatSetRepository.save(masterSku, floorMatSet, actor);
    }
    // Status, MOQ, CBM, Floor Mat Type, Fixed Size and set links all feed the planning grid.
    await invalidatePlanningDashboardCache();

    void logAudit({
      entityType: "sku",
      entityId: masterSku,
      entityLabel: masterSku,
      userId: session?.user?.id ?? null,
      userName: session?.user?.name ?? null,
      userEmail: session?.user?.email ?? null,
      action: statusValue === "inactive" ? "delete" : "update",
      after: Object.fromEntries(
        Object.entries({
          moq, orderMultiple, cbmPerUnit, caseQty, weightKg, status: statusValue, salesStatus: salesStatusValue,
          floorMatType: floorMatTypeValue, originalOrCustom: salesTypeOverride, fixedSize,
          floorMatSet: floorMatSet ? describeFloorMatSet(floorMatSet) ?? "(cleared)" : undefined,
        })
          .filter(([, v]) => v != null)
      ),
      ip,
    });
  },

  parseExcelRows(rawRows: unknown[]): ExcelSkuRow[] {
    const rowsBySku = new Map<string, ExcelSkuRow>();

    for (const rawRow of rawRows) {
      const row = rawRow as Record<string, unknown> | null | undefined;
      const masterSku = normalizeMasterSku(String(row?.masterSku ?? "").trim().toUpperCase());
      const parsedCbm = Number(row?.cbmPerUnit);
      const parsedMoq = Number(row?.moq);
      const parsedOrderMultiple = Number(row?.orderMultiple);
      const cbmPerUnit = Number.isFinite(parsedCbm) && parsedCbm > 0 ? parsedCbm : undefined;
      const moq = Number.isInteger(parsedMoq) && parsedMoq >= 1 ? parsedMoq : undefined;
      const orderMultiple = Number.isInteger(parsedOrderMultiple) && parsedOrderMultiple >= 1 ? parsedOrderMultiple : undefined;
      // Sellable / Blocked, or the old active / inactive.
      const rawStatus = String(row?.status ?? "").trim();
      const status = parseSalesStatusLabel(rawStatus);
      // The Production Status: On Hold / Discontinued set the mark, In
      // Production (sent as null too) clears it, a blank cell leaves it.
      const clearsSalesStatus = row?.salesStatus === null || isInProductionLabel(row?.salesStatus);
      const rawSalesStatus = clearsSalesStatus ? "" : String(row?.salesStatus ?? "").trim();
      const salesStatus: OverrideSalesStatus | null | undefined = clearsSalesStatus
        ? null
        : parseOverrideSalesStatus(rawSalesStatus);
      const rawFloorMatType = String(row?.floorMatType ?? "").trim();
      const floorMatType: FloorMatType | undefined = parseFloorMatType(rawFloorMatType);

      if (rawStatus && !status) {
        throw new ValidationError(`Invalid Sales Status for ${masterSku || "SKU row"}: ${rawStatus} (use Sellable or Blocked)`);
      }
      if (rawSalesStatus && !salesStatus) {
        throw new ValidationError(`Invalid Production Status for ${masterSku || "SKU row"}: ${rawSalesStatus} (use In Production, On Hold or Discontinued)`);
      }
      if (rawFloorMatType && !floorMatType) {
        throw new ValidationError(`Invalid Floor Mat Type for ${masterSku || "SKU row"}: ${rawFloorMatType}`);
      }
      if (floorMatType && !isFloorMatSku(masterSku)) {
        throw new ValidationError(floorMatOnlyTypeMessage(masterSku || "SKU row", floorMatType));
      }
      const parsedFixedSize = parseFixedSizeCell(row?.fixedSize);
      if (parsedFixedSize === undefined) {
        throw new ValidationError(`Invalid Fixed Size for ${masterSku || "SKU row"}: ${String(row?.fixedSize)} (use O or X)`);
      }
      const fixedSize = parsedFixedSize ?? undefined;
      const originalOrCustom = parseOriginalOrCustomCell(masterSku, row?.originalOrCustom);
      const setFields = parseSetImportFields(masterSku, row);
      const hasSetFields = hasFloorMatSetImportFields(setFields);

      if (
        !masterSku ||
        (cbmPerUnit == null && moq == null && orderMultiple == null && status == null && salesStatus === undefined && floorMatType == null && fixedSize == null && originalOrCustom == null && !hasSetFields)
      ) {
        continue;
      }
      if (hasSetFields && !isFloorMatSku(masterSku)) {
        throw new ValidationError(`${masterSku} is not a floor mat SKU; set links and Pre-Order flags apply to CA-FM- SKUs only`);
      }

      rowsBySku.set(masterSku, { masterSku, cbmPerUnit, moq, orderMultiple, status, salesStatus, floorMatType, fixedSize, originalOrCustom, ...setFields });
    }

    return [...rowsBySku.values()];
  },

  /**
   * `parseExcelRows` upper-cases the Master SKU column. A SKU stored under a
   * name ("Seat Cover Repackage Box - Black (69*12*59 cm)") is put back in its
   * stored spelling here, so the import updates that row and does not add an
   * upper-case twin next to it (planning team, 2026-12-22). A SKU that SKU
   * Master does not have stays upper case and is added as before.
   */
  async readExcelRows(rawRows: unknown[]): Promise<ExcelSkuRow[]> {
    const rows = this.parseExcelRows(rawRows);
    if (rows.length === 0) return rows;
    const stored = spellAsStored(await SkuMasterRepository.getStoredSkuSpellings(rows.map((row) => row.masterSku)));
    return rows.map((row) => ({ ...row, masterSku: stored(row.masterSku) }));
  },

  /**
   * Resolves each import row's floor mat set columns into the full set that
   * would be stored, merged over what is stored now. Rows with no set columns
   * are absent from the result.
   *
   * 3rd Row Pre-Order values that cannot be matched to 3rd Row SKUs (the
   * planning sheet has cells with one value for two SKUs, or two for one) are
   * left out for that row and reported in `warnings`, rather than failing the
   * file: the team imports that same sheet for CBM, and a mismatched
   * Pre-Order cell must not block it.
   */
  async resolveFloorMatSetImports(rows: ExcelSkuRow[]) {
    const setRows = rows.filter(hasFloorMatSetImportFields);
    const existing = await FloorMatSetRepository.findBySkus(setRows.map((row) => row.masterSku));
    const resolved = new Map<string, { current: FloorMatSet | null; next: FloorMatSet; changed: boolean }>();
    const warnings: string[] = [];

    for (const row of setRows) {
      const current = existing.get(row.masterSku) ?? null;
      let next: FloorMatSet;
      try {
        next = mergeFloorMatSetImport(row.masterSku, current, row);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Invalid floor mat set";
        if (!row.preOrder3Values) throw new ValidationError(message);
        warnings.push(`${message}; 3rd Row Pre-Order not imported for this SKU`);
        next = mergeFloorMatSetImport(row.masterSku, current, { ...row, preOrder3Values: undefined });
      }
      const problem = validateFloorMatSet(row.masterSku, next);
      if (problem) throw new ValidationError(problem);
      resolved.set(row.masterSku, { current, next, changed: !sameFloorMatSet(current, next) });
    }

    return { resolved, warnings };
  },

  async previewExcelImport(rawRows: unknown[]) {
    const rows = await this.readExcelRows(rawRows);
    if (rows.length === 0) {
      throw new ValidationError("No valid Master SKU / CBM / MOQ / Order Multiple / Status / Original/Custom / Floor Mat Type / Fixed Size rows found");
    }

    const [existingBySku, { resolved: setsBySku, warnings: floorMatSetWarnings }] = await Promise.all([
      SkuMasterRepository.findExistingValuesBySkus(rows.map((row) => row.masterSku)),
      this.resolveFloorMatSetImports(rows),
    ]);

    // Component SKUs that have no SKU Master row yet. Not an error (a new
    // component can be linked before it appears in inventory), but most often
    // a typo, so the preview lists them.
    const importedSkus = new Set(rows.map((row) => row.masterSku));
    const componentSkus = [...new Set([...setsBySku.values()].flatMap(({ next }) => floorMatSetComponentSkus(next)))];
    const knownComponents = await FloorMatSetRepository.findExistingProductSkus(componentSkus);
    const unknownComponentSkus = componentSkus.filter((sku) => !knownComponents.has(sku) && !importedSkus.has(sku));

    const previewRows = rows.map((row) => {
      const existing = existingBySku.get(row.masterSku) ?? null;
      const defaults = inferProduct(row.masterSku);
      const set = setsBySku.get(row.masterSku) ?? null;
      const next = {
        cbmPerUnit: existing ? row.cbmPerUnit ?? existing.cbmPerUnit : row.cbmPerUnit ?? defaults.cbmPerUnit,
        moq: existing ? row.moq ?? existing.moq : row.moq ?? defaults.moq,
        orderMultiple: existing ? row.orderMultiple ?? existing.orderMultiple : row.orderMultiple ?? defaults.moq,
        status: existing ? row.status ?? existing.status : row.status ?? "active",
        // undefined is a blank cell (left as it is); null is In Production.
        salesStatus: existing
          ? row.salesStatus === undefined ? existing.salesStatus : row.salesStatus
          : row.salesStatus ?? null,
        floorMatType: existing ? row.floorMatType ?? existing.floorMatType : row.floorMatType ?? null,
        fixedSize: existing ? row.fixedSize ?? existing.fixedSize : row.fixedSize ?? false,
        // A new SKU has no order data yet, so it reads Original unless the file says Custom.
        originalOrCustom: existing
          ? row.originalOrCustom ?? existing.originalOrCustom
          : isPartMasterSku(row.masterSku) ? "Part" : row.originalOrCustom ?? "Original",
        floorMatSet: set ? describeFloorMatSet(set.next) : null,
      };
      const current = existing ? { ...existing, floorMatSet: set ? describeFloorMatSet(set.current) : null } : null;
      const changedFields = existing
        ? [
            existing.cbmPerUnit !== next.cbmPerUnit ? "cbmPerUnit" : null,
            existing.moq !== next.moq ? "moq" : null,
            existing.orderMultiple !== next.orderMultiple ? "orderMultiple" : null,
            existing.status !== next.status ? "status" : null,
            existing.salesStatus !== next.salesStatus ? "salesStatus" : null,
            existing.floorMatType !== next.floorMatType ? "floorMatType" : null,
            existing.fixedSize !== next.fixedSize ? "fixedSize" : null,
            existing.originalOrCustom !== next.originalOrCustom ? "originalOrCustom" : null,
            set?.changed ? "floorMatSet" : null,
          ].filter((field): field is string => field !== null)
        : ["cbmPerUnit", "moq", "orderMultiple", "status", "salesStatus", "floorMatType", ...(next.fixedSize ? ["fixedSize"] : []), ...(row.originalOrCustom ? ["originalOrCustom"] : []), ...(set ? ["floorMatSet"] : [])];
      const action: "insert" | "update" | "unchanged" = existing
        ? changedFields.length > 0
          ? "update"
          : "unchanged"
        : "insert";

      return { masterSku: row.masterSku, action, current, next, changedFields };
    });

    const summary = previewRows.reduce(
      (counts, row) => ({ ...counts, [row.action]: counts[row.action] + 1 }),
      { insert: 0, update: 0, unchanged: 0 }
    );

    return { rows: previewRows, summary, unknownComponentSkus, floorMatSetWarnings };
  },

  async applyExcelImport(rawRows: unknown[]) {
    const rows = await this.readExcelRows(rawRows);
    if (rows.length === 0) {
      throw new ValidationError("No valid Master SKU / CBM / MOQ / Order Multiple / Status / Original/Custom / Floor Mat Type / Fixed Size rows found");
    }

    const { resolved: setsBySku } = await this.resolveFloorMatSetImports(rows);
    const floorMatSets: FloorMatSetWrite[] = [...setsBySku.entries()]
      .filter(([, set]) => set.changed)
      .map(([masterSku, set]) => ({ masterSku, set: set.next }));
    const statusRows = rows.filter((row) => row.status != null || row.salesStatus !== undefined);
    const session = floorMatSets.length > 0 || statusRows.length > 0 ? await auth() : null;
    const actor = session?.user?.name ?? session?.user?.email ?? session?.user?.id ?? null;

    // Workbench first, one SKU at a time, and only the rows whose status the
    // file changes. A refusal stops the import with nothing saved here; the
    // SKUs already sent keep Workbench's new status, which the next Sync reads.
    if (statusRows.length > 0) {
      const existing = await SkuMasterRepository.findExistingValuesBySkus(statusRows.map((row) => row.masterSku));
      for (const row of statusRows) {
        await this.sendStatusToWorkbench(
          row.masterSku,
          { status: row.status ?? null, salesStatus: row.salesStatus ?? null, salesStatusSpecified: row.salesStatus !== undefined },
          existing.get(row.masterSku),
          actor,
        );
      }
    }

    const { updated, inserted } = await SkuMasterRepository.applyExcelImport(rows, floorMatSets, actor);
    await invalidatePlanningDashboardCache();
    return { imported: rows.length, upserted: updated + inserted, updated, inserted };
  },

  async deactivateProduct(masterSku: string, ip: string | null) {
    if (!masterSku) throw new ValidationError("masterSku is required");

    const session = await auth();
    const existing = (await SkuMasterRepository.findExistingValuesBySkus([masterSku])).get(masterSku);
    await this.sendStatusToWorkbench(
      masterSku,
      { status: "inactive" },
      existing,
      session?.user?.name ?? session?.user?.email ?? session?.user?.id ?? null,
    );

    await SkuMasterRepository.deactivateProduct(masterSku);
    await invalidatePlanningDashboardCache();

    void logAudit({
      entityType: "sku",
      entityId: masterSku,
      entityLabel: masterSku,
      userId: session?.user?.id ?? null,
      userName: session?.user?.name ?? null,
      userEmail: session?.user?.email ?? null,
      action: "delete",
      before: { status: "active" },
      after: { status: "inactive" },
      ip,
    });
  },
};
