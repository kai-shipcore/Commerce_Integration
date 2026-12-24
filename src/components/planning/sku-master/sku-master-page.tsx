"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/lib/i18n/i18n-provider";
import { ChevronDown, ChevronUp, Database, Download, FileSpreadsheet, Search, Upload } from "lucide-react";
import * as XLSX from "xlsx";
import type { ProductKey } from "@/features/planning/mock-data";
import { apiPath } from "@/lib/api-path";
import { usePermissions } from "@/lib/hooks/use-permissions";
import { toast } from "sonner";
import { SkuPriceHistoryDrawer } from "@/components/production/sku-price-history-drawer";
import {
  FLOOR_MAT_TYPES,
  emptyFloorMatSet,
  formatPreOrder,
  parseFloorMatType,
  parseOverrideSalesStatus,
  parsePreOrder,
  parseSkuList,
  sameFloorMatSet,
  splitMultiValue,
  type FloorMatSet,
  type FloorMatSetImportFields,
  type FloorMatType,
  type OverrideSalesStatus,
} from "@/lib/planning/floor-mat-sets";
import { parseSalesTypeCell } from "@/lib/planning/master-sku";
import { isInProductionLabel, lifecycleMarkLabel, parseSalesStatusLabel, productionStatusLabel, salesStatusLabel } from "@/lib/planning/sku-status-terms";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

type SkuMasterRow = {
  masterSku: string;
  productName: string;
  productKey: SkuMasterProductKey;
  category: string;
  categoryCode: string;
  status: SkuStatus;
  salesStatus: OverrideSalesStatus | null;
  floorMatType: FloorMatType | null;
  originalOrCustom: OriginalOrCustom;
  // A product whose size does not change: Demand Planning holds its sales
  // while it is sold out (see src/lib/planning/sales-hold.ts).
  fixedSize: boolean;
  moq: number;
  orderMultiple: number;
  cbmPerUnit: number;
  caseQty: number;
  weightKg: number;
  // Floor mat set links (1st/2nd/3rd Row SKUs, Pre-Order flags, old set SKUs).
  // Null for non-floor-mat SKUs and for floor mat SKUs with nothing recorded.
  floorMatSet: FloorMatSet | null;
};

// The screen shows Workbench's two statuses (`sku-status-terms.ts`): Sales
// Status is Sellable / Blocked, stored as active / inactive, and Production
// Status is In Production / On Hold / Discontinued, stored as the lifecycle
// mark in salesStatus (null / Hold / Discontinued). A Blocked SKU is always
// Discontinued.
type SkuStatus = "active" | "inactive";
// Sales Status is a lifecycle override only — Original/Custom are derived
// from actual order data (is_custom flag), never manually assignable, so they live in a separate
// OriginalOrCustom field/column instead. SWC is an item/category designation (surfaced in the
// category filter bar), not a lifecycle status, so it's excluded here too. Floor Mat Type is
// stored independently so a component can be, for example, both 1st Row and Hold.
// Part is derived from the SKU itself (see partMasterSkuSql), not stored.
type OriginalOrCustom = "Original" | "Custom" | "Part";
type StatusFilter = SkuStatus | "all";
// SWC is a real category_code value (see productMeta below), kept page-local rather than widening
// the shared mock-data ProductKey (used elsewhere, e.g. container planning, which doesn't need it).
type SkuMasterProductKey = ProductKey | "swc";
type SkuMasterCategoryFilter = SkuMasterProductKey;
// Trimmed filter-bar type, distinct from the full SalesStatus domain used by the per-row editor below.
type SalesTypeFilter = "all" | "Original" | "Custom" | "Part";
// Filters on the TYPE column (manual override) — distinct from SalesTypeFilter, which filters the
// separate ORIGINAL/CUSTOM column.
type TypeFilter = "all" | "In Production" | OverrideSalesStatus;
type FloorMatTypeFilter = "all" | FloorMatType;

const productMeta: Record<
  SkuMasterProductKey,
  { label: string; icon: string; badgeClass: string; cbmClass: string }
> = {
  cc: {
    label: "Car Cover",
    icon: "CC",
    badgeClass: "bg-[#dcefe8] text-[#047857] dark:bg-emerald-950/70 dark:text-emerald-300",
    cbmClass: "text-[#b56a00]",
  },
  fm: {
    label: "Floor Mat",
    icon: "FM",
    badgeClass: "bg-[#f5ead8] text-[#b56a00] dark:bg-orange-950/70 dark:text-orange-300",
    cbmClass: "text-[#d21f1f]",
  },
  sc: {
    label: "Seat Cover",
    icon: "SC",
    badgeClass: "bg-[#e5e9ff] text-[#2855d9] dark:bg-blue-950/70 dark:text-blue-300",
    cbmClass: "text-[#b56a00]",
  },
  ac: {
    label: "Accessories",
    icon: "AC",
    badgeClass: "bg-[#f0e6ff] text-[#7c3aed] dark:bg-purple-950/70 dark:text-purple-300",
    cbmClass: "text-[#b56a00]",
  },
  swc: {
    label: "SWC",
    icon: "SWC",
    badgeClass: "bg-orange-50 text-orange-700 dark:bg-orange-950/70 dark:text-orange-300",
    cbmClass: "text-[#b56a00]",
  },
};

const CATEGORY_FILTER_OPTIONS: { value: SkuMasterCategoryFilter; label: string }[] = [
  ...(Object.keys(productMeta) as SkuMasterProductKey[]).map((key) => ({ value: key, label: productMeta[key].label })),
];

function categoryFilterSummary(selected: SkuMasterCategoryFilter[], allLabel: string) {
  if (!selected.length) return allLabel;
  const labelByValue = new Map(CATEGORY_FILTER_OPTIONS.map((option) => [option.value, option.label]));
  const labels = selected.map((value) => labelByValue.get(value) ?? value);
  if (labels.length <= 2) return labels.join(", ");
  return `${labels.slice(0, 2).join(", ")} +${labels.length - 2}`;
}

const numberFormatter = new Intl.NumberFormat("en-US");

type ExcelSkuImportRow = FloorMatSetImportFields & {
  masterSku: string;
  cbmPerUnit?: number;
  moq?: number;
  orderMultiple?: number;
  status?: SkuStatus;
  /** Null is In Production: the mark is cleared. A blank cell leaves it. */
  salesStatus?: OverrideSalesStatus | null;
  floorMatType?: FloorMatType;
  /** O ticks Fixed Size, X unticks it; a blank cell leaves it. */
  fixedSize?: boolean;
  /** Original or Custom; a blank cell leaves it. Part is sent as read and checked against the SKU code by the server. */
  originalOrCustom?: OriginalOrCustom;
};

const SKU_IMPORT_TEMPLATE_HEADERS = [
  "Master SKU", "CBM", "MOQ", "Order Multiple", "Sales Status", "Production Status", "Original/Custom", "Floor Mat Type", "Fixed Size",
  "1st Row SKU", "2nd Row SKU", "3rd Row SKU", "1~2 Pre-Order", "3 Pre-Order", "Old Set SKU",
] as const;
// The Floor Mat columns, tinted in the template preview.
const SKU_IMPORT_FLOOR_MAT_COLUMN_START = SKU_IMPORT_TEMPLATE_HEADERS.indexOf("Floor Mat Type");

const SKU_IMPORT_TEMPLATE_ROWS: ReadonlyArray<ReadonlyArray<string | number>> = [
  ["CC-EXAMPLE-001", 0.012345, 12, 6, "Sellable", "On Hold", "Original", "", "O", "", "", "", "", "", ""],
  ["CC-EXAMPLE-002", 0.023456, 10, 5, "Blocked", "Discontinued", "Custom", "", "", "", "", "", "", "", ""],
  [
    "CA-FM-80-EXAMPLE", 0.0957, 5, 5, "Sellable", "In Production", "", "1+2 Set", "",
    "CA-FM-TX-80-S1-EXAMPLE", "CA-FM-TX-80-S2-EXAMPLE",
    "CA-FM-TX-80-S3-EXAMPLE-A|CA-FM-TX-80-S3-EXAMPLE-B", "Yes", "Yes|No", "CA-FM-80-EXAMPLE-C",
  ],
  ["CA-FM-TX-80-S3-EXAMPLE-A", "", "", "", "", "On Hold", "", "3rd Row", "", "", "", "", "", "Yes", ""],
];

type ImportPreviewValue = {
  cbmPerUnit: number | null;
  moq: number | null;
  orderMultiple: number | null;
  status: SkuStatus;
  salesStatus: OverrideSalesStatus | null;
  floorMatType: FloorMatType | null;
  fixedSize: boolean;
  originalOrCustom?: OriginalOrCustom | null;
  // One-line summary of the floor mat set, built by the server.
  floorMatSet: string | null;
};

type ImportPreviewRow = {
  masterSku: string;
  action: "insert" | "update" | "unchanged";
  current: ImportPreviewValue | null;
  next: ImportPreviewValue;
  changedFields: Array<keyof ImportPreviewValue>;
};

type ImportPreview = {
  rows: ImportPreviewRow[];
  summary: { insert: number; update: number; unchanged: number };
  // Linked component SKUs with no SKU Master row: allowed, but usually a typo.
  unknownComponentSkus?: string[];
  // 3rd Row Pre-Order cells that could not be matched to 3rd Row SKUs and were left out.
  floorMatSetWarnings?: string[];
};

function normalizeHeader(value: unknown): string {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

function parseNumberCell(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;

  const normalized = String(value ?? "")
    .trim()
    .replace(/,/g, "")
    .match(/-?\d+(?:\.\d+)?/)?.[0];

  if (!normalized) return null;

  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

/** A Fixed Size cell: O ticks, X unticks, blank (undefined) leaves it; null is a value that is neither. */
function parseFixedSizeCell(value: string): boolean | undefined | null {
  const text = value.trim().toLowerCase();
  if (text === "") return undefined;
  if (["o", "\u25cb", "\u3147", "y", "yes", "true", "1"].includes(text)) return true;
  if (["x", "n", "no", "false", "0"].includes(text)) return false;
  return null;
}

/** Sellable / Blocked, or the active / inactive of files made before 2026-12-24. */
function parseStatusCell(value: unknown): SkuStatus | undefined {
  return parseSalesStatusLabel(value);
}

// Floor mat set columns. Header text is normalized to lowercase a-z0-9 first, so
// "Front (1st Row)" reads "front1strow" and "1~2열 Pre-Order 가능?" reads "12preorder".
// The lists cover the planning sheet's headers, this page's template, and its CSV export.
const FLOOR_MAT_HEADERS = {
  frontSku: ["frontsku", "front1strow", "front1strowsku", "frontrowsku", "1strowsku"],
  rearSku: ["rearsku", "rear2ndrow", "rear2ndrowsku", "rearrowsku", "2ndrowsku"],
  thirdRowSkus: ["3rdrow", "3rdrowsku", "3rdrowskus", "thirdrowsku", "thirdrowskus"],
  preOrder12: ["12preorder", "preorder12", "12rowpreorder"],
  preOrder3: ["3preorder", "preorder3", "3rdrowpreorder"],
  oldSetSkus: ["oldsetsku", "oldsetskus", "oldmastersetsku", "oldmastersetskus"],
} as const;

function findFloorMatHeader(headers: string[], names: readonly string[]): number {
  // The sheet's old-set header carries a Korean note that normalizes to a
  // trailing "setsku", hence the prefix match for that one column.
  return headers.findIndex((header) => names.includes(header) || (names.includes("oldmastersetsku") && header.startsWith("oldmastersetsku")));
}

function parseFloorMatCells(
  masterSku: string,
  cells: { frontSku: unknown; rearSku: unknown; thirdRowSkus: unknown; preOrder12: unknown; preOrder3: unknown; oldSetSkus: unknown }
): FloorMatSetImportFields {
  const fields: FloorMatSetImportFields = {};
  const single = (value: unknown, name: string) => {
    const skus = parseSkuList(value);
    if (skus.length > 1) throw new Error(`${masterSku}: ${name} takes one SKU, got ${skus.length}`);
    return skus[0];
  };
  const frontSku = single(cells.frontSku, "1st Row SKU");
  if (frontSku) fields.frontSku = frontSku;
  const rearSku = single(cells.rearSku, "2nd Row SKU");
  if (rearSku) fields.rearSku = rearSku;
  const thirdRowSkus = parseSkuList(cells.thirdRowSkus);
  if (thirdRowSkus.length > 0) fields.thirdRowSkus = thirdRowSkus;
  const oldSetSkus = parseSkuList(cells.oldSetSkus);
  if (oldSetSkus.length > 0) fields.oldSetSkus = oldSetSkus;

  const preOrder12 = parsePreOrder(String(cells.preOrder12 ?? "").trim());
  if (preOrder12 === undefined) {
    throw new Error(`Invalid 1~2 Row Pre-Order for ${masterSku}: ${String(cells.preOrder12)} (use Yes or No)`);
  }
  if (preOrder12 != null) fields.preOrder12 = preOrder12;

  const preOrder3Values = splitMultiValue(cells.preOrder3).map((part) => {
    const parsed = parsePreOrder(part);
    if (parsed === undefined) throw new Error(`Invalid 3rd Row Pre-Order for ${masterSku}: ${part} (use Yes or No)`);
    return parsed;
  });
  if (preOrder3Values.some((value) => value != null)) fields.preOrder3Values = preOrder3Values;

  return fields;
}

function decimalPlaces(value: number): number {
  const text = String(value).toLowerCase();
  if (text.includes("e-")) return Number(text.split("e-")[1] ?? 0);
  return (text.split(".")[1] ?? "").replace(/0+$/, "").length;
}

function getSheetPriority(sheetName: string): number {
  const normalized = sheetName.toLowerCase();
  if (normalized.includes("only) l -")) return 0;
  if (normalized.startsWith("l -")) return 1;
  if (normalized.startsWith("link -")) return 2;
  if (normalized.startsWith("long plan -")) return 3;
  return 4;
}

function extractExcelSkuRows(workbook: XLSX.WorkBook): ExcelSkuImportRow[] {
  const rowsBySku = new Map<string, ExcelSkuImportRow & { precision: number; sheetPriority: number }>();

  for (const sheetName of workbook.SheetNames) {
    const sheetPriority = getSheetPriority(sheetName);
    const sheet = workbook.Sheets[sheetName];
    const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      blankrows: false,
      defval: "",
      raw: true,
    });

    for (let rowIndex = 0; rowIndex < matrix.length; rowIndex += 1) {
      const headerRow = matrix[rowIndex];
      const normalizedHeaders = headerRow.map(normalizeHeader);
      const masterSkuIndex = normalizedHeaders.findIndex(
        (header) => header === "mastersku" || header.includes("mastersku")
      );

      if (masterSkuIndex < 0) continue;

      const cbmCandidates = normalizedHeaders
        .map((header, index) => ({ header, index }))
        .filter(({ header }) => header === "cbm" || header === "cbmperunit" || header.includes("cbmunit"));
      const cbmIndex =
        cbmCandidates.find((candidate) => candidate.index < masterSkuIndex)?.index ??
        cbmCandidates[0]?.index ??
        -1;
      const moqIndex = normalizedHeaders.findIndex(
        (header) => header === "moq" || header === "minimumorderquantity"
      );
      const orderMultipleIndex = normalizedHeaders.findIndex(
        (header) => header === "ordermultiple" || header === "orderqtymultiple" || header === "ordermultiples"
      );
      const statusIndex = normalizedHeaders.findIndex(
        (header) => header === "status" || header === "productstatus"
      );
      // "Sales Status" is Sellable / Blocked now. In a file made before
      // 2026-12-24 that header held the lifecycle mark (Hold / Discontinued),
      // so a cell under it is read by what it says.
      const salesStatusIndex = normalizedHeaders.findIndex((header) => header === "salesstatus");
      const productionStatusIndex = normalizedHeaders.findIndex((header) => header === "productionstatus");
      const floorMatTypeIndex = normalizedHeaders.findIndex((header) => header === "floormattype");
      const fixedSizeIndex = normalizedHeaders.findIndex((header) => header === "fixedsize");
      // "Original/Custom" in the template, original_or_custom in this page's CSV export.
      // Not the bare "Type" header: that one is the legacy column below.
      const originalOrCustomIndex = normalizedHeaders.findIndex((header) =>
        ["originalcustom", "originalorcustom", "originalcustompart", "salestype"].includes(header)
      );
      // Backward compatibility for files exported before the two attributes
      // were split: Type may contain either a lifecycle status or an FM role.
      const legacyTypeIndex = normalizedHeaders.findIndex((header) => header === "type");

      const floorMatIndex = {
        frontSku: findFloorMatHeader(normalizedHeaders, FLOOR_MAT_HEADERS.frontSku),
        rearSku: findFloorMatHeader(normalizedHeaders, FLOOR_MAT_HEADERS.rearSku),
        thirdRowSkus: findFloorMatHeader(normalizedHeaders, FLOOR_MAT_HEADERS.thirdRowSkus),
        preOrder12: findFloorMatHeader(normalizedHeaders, FLOOR_MAT_HEADERS.preOrder12),
        preOrder3: findFloorMatHeader(normalizedHeaders, FLOOR_MAT_HEADERS.preOrder3),
        oldSetSkus: findFloorMatHeader(normalizedHeaders, FLOOR_MAT_HEADERS.oldSetSkus),
      };
      const hasFloorMatColumns = Object.values(floorMatIndex).some((index) => index >= 0);

      if (cbmIndex < 0 && moqIndex < 0 && orderMultipleIndex < 0 && statusIndex < 0 && salesStatusIndex < 0 && productionStatusIndex < 0 && floorMatTypeIndex < 0 && fixedSizeIndex < 0 && originalOrCustomIndex < 0 && legacyTypeIndex < 0 && !hasFloorMatColumns) continue;

      for (let dataRowIndex = rowIndex + 1; dataRowIndex < matrix.length; dataRowIndex += 1) {
        const dataRow = matrix[dataRowIndex];
        const masterSku = String(dataRow[masterSkuIndex] ?? "").trim().toUpperCase();
        const parsedCbm = cbmIndex >= 0 ? parseNumberCell(dataRow[cbmIndex]) : null;
        const parsedMoq = moqIndex >= 0 ? parseNumberCell(dataRow[moqIndex]) : null;
        const parsedOrderMultiple = orderMultipleIndex >= 0 ? parseNumberCell(dataRow[orderMultipleIndex]) : null;
        const cbmPerUnit = parsedCbm != null && parsedCbm > 0 ? parsedCbm : undefined;
        const moq = parsedMoq != null && Number.isInteger(parsedMoq) && parsedMoq >= 1 ? parsedMoq : undefined;
        const orderMultiple = parsedOrderMultiple != null && Number.isInteger(parsedOrderMultiple) && parsedOrderMultiple >= 1
          ? parsedOrderMultiple
          : undefined;
        const salesStatusCell = salesStatusIndex >= 0 ? String(dataRow[salesStatusIndex] ?? "").trim() : "";
        const salesStatusCellIsSellable = parseStatusCell(salesStatusCell) !== undefined;
        const rawStatus = (statusIndex >= 0 ? String(dataRow[statusIndex] ?? "").trim() : "")
          || (salesStatusCellIsSellable ? salesStatusCell : "");
        const status = parseStatusCell(rawStatus);
        const explicitSalesStatus = productionStatusIndex >= 0 && String(dataRow[productionStatusIndex] ?? "").trim() !== ""
          ? dataRow[productionStatusIndex]
          : salesStatusCellIsSellable ? undefined : salesStatusCell;
        const explicitFloorMatType = floorMatTypeIndex >= 0 ? dataRow[floorMatTypeIndex] : undefined;
        const legacyType = legacyTypeIndex >= 0 ? dataRow[legacyTypeIndex] : undefined;
        const rawSalesStatus = String(explicitSalesStatus ?? "").trim();
        const rawFloorMatType = String(explicitFloorMatType ?? "").trim();
        const rawLegacyType = String(legacyType ?? "").trim();
        const salesStatus: OverrideSalesStatus | null | undefined = isInProductionLabel(rawSalesStatus)
          ? null
          : rawSalesStatus
            ? parseOverrideSalesStatus(rawSalesStatus)
            : parseOverrideSalesStatus(rawLegacyType);
        const floorMatType = rawFloorMatType
          ? parseFloorMatType(rawFloorMatType)
          : parseFloorMatType(rawLegacyType);
        const rawFixedSize = fixedSizeIndex >= 0 ? String(dataRow[fixedSizeIndex] ?? "").trim() : "";
        const fixedSize = parseFixedSizeCell(rawFixedSize);
        if (fixedSize === null) {
          throw new Error(`Invalid Fixed Size for ${masterSku || `row ${dataRowIndex + 1}`}: ${rawFixedSize} (use O or X)`);
        }
        const rawOriginalOrCustom = originalOrCustomIndex >= 0 ? String(dataRow[originalOrCustomIndex] ?? "").trim() : "";
        const parsedOriginalOrCustom = parseSalesTypeCell(rawOriginalOrCustom);
        if (parsedOriginalOrCustom === undefined) {
          throw new Error(`Invalid Original/Custom for ${masterSku || `row ${dataRowIndex + 1}`}: ${rawOriginalOrCustom} (use Original or Custom)`);
        }
        const originalOrCustom = parsedOriginalOrCustom ?? undefined;

        if (rawStatus && !status) {
          throw new Error(`Invalid Sales Status for ${masterSku || `row ${dataRowIndex + 1}`}: ${rawStatus} (use Sellable or Blocked)`);
        }
        if (rawSalesStatus && salesStatus === undefined) {
          throw new Error(`Invalid Production Status for ${masterSku || `row ${dataRowIndex + 1}`}: ${rawSalesStatus} (use In Production, On Hold or Discontinued)`);
        }
        if (rawFloorMatType && !floorMatType) {
          throw new Error(`Invalid Floor Mat Type for ${masterSku || `row ${dataRowIndex + 1}`}: ${rawFloorMatType}`);
        }
        if (rawLegacyType && !salesStatus && !floorMatType) {
          throw new Error(`Invalid legacy Type for ${masterSku || `row ${dataRowIndex + 1}`}: ${rawLegacyType}`);
        }

        if (!masterSku || !masterSku.includes("-")) continue;
        const cell = (index: number) => (index >= 0 ? dataRow[index] : "");
        const floorMatFields = hasFloorMatColumns
          ? parseFloorMatCells(masterSku, {
              frontSku: cell(floorMatIndex.frontSku),
              rearSku: cell(floorMatIndex.rearSku),
              thirdRowSkus: cell(floorMatIndex.thirdRowSkus),
              preOrder12: cell(floorMatIndex.preOrder12),
              preOrder3: cell(floorMatIndex.preOrder3),
              oldSetSkus: cell(floorMatIndex.oldSetSkus),
            })
          : {};
        if (
          cbmPerUnit == null && moq == null && orderMultiple == null && status == null && salesStatus === undefined && floorMatType == null && fixedSize === undefined && originalOrCustom === undefined &&
          Object.keys(floorMatFields).length === 0
        ) continue;

        const precision = cbmPerUnit == null ? 0 : decimalPlaces(cbmPerUnit);
        const existing = rowsBySku.get(masterSku);
        if (
          !existing ||
          sheetPriority < existing.sheetPriority ||
          (sheetPriority === existing.sheetPriority && precision > existing.precision)
        ) {
          rowsBySku.set(masterSku, { masterSku, cbmPerUnit, moq, orderMultiple, status, salesStatus, floorMatType, fixedSize, originalOrCustom, ...floorMatFields, precision, sheetPriority });
        }
      }

      break;
    }
  }

  return [...rowsBySku.values()].map((entry) => {
    const row: ExcelSkuImportRow & { precision?: number; sheetPriority?: number } = { ...entry };
    delete row.precision;
    delete row.sheetPriority;
    return row;
  });
}

const isFloorMatRow = (row: Pick<SkuMasterRow, "productKey">) => row.productKey === "fm";

// What the editor holds can contain half-typed entries (a blank 3rd Row line,
// a lowercase SKU). This is the form that is compared and sent.
function cleanFloorMatSet(set: FloorMatSet | null): FloorMatSet {
  const source = set ?? emptyFloorMatSet();
  const sku = (value: string | null) => (value ?? "").trim().toUpperCase() || null;
  return {
    frontSku: sku(source.frontSku),
    rearSku: sku(source.rearSku),
    preOrder12: source.preOrder12,
    preOrder3: source.preOrder3,
    thirdRows: source.thirdRows
      .map((row) => ({ sku: row.sku.trim().toUpperCase(), preOrder: row.preOrder }))
      .filter((row) => row.sku),
    oldSetSkus: parseSkuList(source.oldSetSkus),
  };
}

export function SkuMasterPage() {
  const { pick } = useI18n();
  const { can, ready } = usePermissions();
  const [rows, setRows] = useState<SkuMasterRow[]>([]);
  const [query, setQuery] = useState("");
  const [product, setProduct] = useState<SkuMasterCategoryFilter[]>([]);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("active");
  const [salesTypeFilter, setSalesTypeFilter] = useState<SalesTypeFilter>("all");
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("all");
  const [floorMatTypeFilter, setFloorMatTypeFilter] = useState<FloorMatTypeFilter>("all");
  const [fixedSizeFilter, setFixedSizeFilter] = useState<"all" | "yes" | "no">("all");
  const [isCategoryDropdownOpen, setIsCategoryDropdownOpen] = useState(false);
  const [categoryDropdownPos, setCategoryDropdownPos] = useState<{ top: number; left: number } | null>(null);
  const categoryFilterRef = useRef<HTMLDivElement>(null);
  const editingPanelRef = useRef<HTMLDivElement>(null);
  const [editingSku, setEditingSku] = useState<string | null>(null);
  const [editingSnapshot, setEditingSnapshot] = useState<SkuMasterRow | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [previewingImport, setPreviewingImport] = useState(false);
  const [importDialogOpen, setImportDialogOpen] = useState(false);
  const [syncDialogOpen, setSyncDialogOpen] = useState(false);
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null);
  const [pendingImportRows, setPendingImportRows] = useState<ExcelSkuImportRow[]>([]);
  const [message, setMessage] = useState("");
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const [summaryCollapsed, setSummaryCollapsed] = useState(true);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(50);
  const [selectedPriceSku, setSelectedPriceSku] = useState<SkuMasterRow | null>(null);
  const [pagination, setPagination] = useState({
    page: 1,
    limit: 50,
    total: 0,
    totalPages: 1,
  });

  async function fetchRows() {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (query.trim()) params.set("search", query.trim());
      if (product.length) params.set("product", product.join(","));
      if (statusFilter !== "active") params.set("status", statusFilter);
      if (salesTypeFilter !== "all") params.set("salesType", salesTypeFilter);
      if (typeFilter !== "all") params.set("type", typeFilter);
      if (floorMatTypeFilter !== "all") params.set("floorMatType", floorMatTypeFilter);
      if (fixedSizeFilter !== "all") params.set("fixedSize", fixedSizeFilter);
      params.set("page", String(page));
      params.set("limit", String(limit));
      const res = await fetch(apiPath(`/api/planning/sku-master?${params.toString()}`), { cache: "no-store" });
      const json = await res.json();
      if (!json.success) throw new Error(json.error ?? pick("SKU 마스터를 불러오지 못했습니다.", "Failed to load SKU master"));
      setRows(json.data);
      setPagination(json.pagination ?? { page, limit, total: json.data.length, totalPages: 1 });
    } catch (error) {
      setRows([]);
      setMessage(error instanceof Error ? error.message : pick("SKU 마스터를 불러오지 못했습니다.", "Failed to load SKU master"));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchRows();
    }, 200);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, product, statusFilter, salesTypeFilter, typeFilter, floorMatTypeFilter, fixedSizeFilter, page, limit]);

  useEffect(() => {
    if (!isCategoryDropdownOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && categoryFilterRef.current?.contains(target)) return;
      setIsCategoryDropdownOpen(false);
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [isCategoryDropdownOpen]);

  function toggleCategoryFilter(value: SkuMasterCategoryFilter) {
    setProduct((current) => current.includes(value) ? current.filter((v) => v !== value) : [...current, value]);
    setPage(1);
  }

  const visibleSkus = useMemo(
    () => rows,
    [rows]
  );

  const stats = useMemo(() => {
    const missingCbm = rows.filter((sku) => !sku.cbmPerUnit || sku.cbmPerUnit <= 0).length;
    const averageCbm = rows.length
      ? rows.reduce((sum, sku) => sum + sku.cbmPerUnit, 0) / rows.length
      : 0;
    const productTypes = product.length === 0 ? Object.keys(productMeta).length : product.length;
    return { missingCbm, averageCbm, productTypes };
  }, [product, rows]);

  const canViewPriceHistory = ready && can("invoice-price-control", "read");
  const canEditSkuMaster = ready && can("sku-master", "edit");

  function updateRow(
    masterSku: string,
    patch: Partial<Pick<SkuMasterRow, "cbmPerUnit" | "moq" | "orderMultiple" | "caseQty" | "weightKg" | "status" | "salesStatus" | "floorMatType" | "originalOrCustom" | "fixedSize" | "floorMatSet">>
  ) {
    setRows((current) => current.map((sku) => (sku.masterSku === masterSku ? { ...sku, ...patch } : sku)));
  }

  function startEditing(row: SkuMasterRow) {
    if (editingSku === row.masterSku) return;
    if (editingSnapshot) {
      setRows((current) =>
        current.map((sku) => (sku.masterSku === editingSnapshot.masterSku ? editingSnapshot : sku))
      );
    }
    setEditingSku(row.masterSku);
    setEditingSnapshot({ ...row });
    if (isFloorMatRow(row)) {
      window.requestAnimationFrame(() => {
        editingPanelRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      });
    }
  }

  function cancelEditing() {
    if (editingSnapshot) {
      setRows((current) =>
        current.map((sku) => (sku.masterSku === editingSnapshot.masterSku ? editingSnapshot : sku))
      );
    }
    setEditingSku(null);
    setEditingSnapshot(null);
  }

  function revertEditingSnapshot() {
    if (editingSnapshot) {
      setRows((current) =>
        current.map((sku) => (sku.masterSku === editingSnapshot.masterSku ? editingSnapshot : sku))
      );
    }
    setEditingSku(null);
    setEditingSnapshot(null);
  }

  async function saveRow(row: SkuMasterRow): Promise<boolean> {
    if (!can("sku-master", "edit")) {
      toast.error(pick("이 작업을 수행할 권한이 없습니다.", "You don't have permission to perform this action."));
      revertEditingSnapshot();
      return false;
    }
    try {
      // Sent only when the links actually changed: an untouched floor mat row
      // must save the same way a row without set links does.
      const nextSet = cleanFloorMatSet(row.floorMatSet);
      const setChanged =
        isFloorMatRow(row) && !sameFloorMatSet(cleanFloorMatSet(editingSnapshot?.floorMatSet ?? null), nextSet);
      const res = await fetch(apiPath("/api/planning/sku-master"), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          masterSku: row.masterSku,
          floorMatSet: setChanged ? nextSet : undefined,
          cbmPerUnit: row.cbmPerUnit,
          moq: row.moq,
          orderMultiple: row.orderMultiple,
          caseQty: row.caseQty,
          weightKg: row.weightKg,
          status: row.status,
          salesStatus: row.salesStatus,
          floorMatType: row.floorMatType,
          fixedSize: row.fixedSize,
          // "Part" is derived from the SKU code on the server, never a stored override.
          // Sending it back tripped the Original/Custom validation and blocked every
          // edit (status, CBM, MOQ, ...) on part SKUs.
          originalOrCustom: row.originalOrCustom === "Part" ? undefined : row.originalOrCustom,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error ?? pick("SKU 저장에 실패했습니다.", "Failed to save SKU"));
      if (setChanged) updateRow(row.masterSku, { floorMatSet: nextSet });
      return true;
    } catch (error) {
      revertEditingSnapshot();
      toast.error(error instanceof Error ? error.message : pick("SKU 저장에 실패했습니다.", "Failed to save SKU"));
      return false;
    }
  }

  async function syncFromInventory() {
    if (!can("sku-master", "edit")) {
      toast.error(pick("이 작업을 수행할 권한이 없습니다.", "You don't have permission to perform this action."));
      return;
    }
    setSyncing(true);
    setMessage("");
    try {
      const res = await fetch(apiPath("/api/planning/sku-master"), { method: "POST" });
      const json = await res.json();
      if (!json.success) throw new Error(json.error ?? pick("SKU 마스터 동기화에 실패했습니다.", "Failed to sync SKU master"));
      setMessage(pick(`coverland_inventory에서 SKU ${json.upserted ?? 0}개를 동기화했습니다.`, `Synced ${json.upserted ?? 0} SKUs from coverland_inventory`));
      await fetchRows();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : pick("SKU 마스터 동기화에 실패했습니다.", "Failed to sync SKU master"));
    } finally {
      setSyncing(false);
    }
  }

  async function previewImportFile(file: File) {
    if (!can("sku-master", "edit")) {
      toast.error(pick("이 작업을 수행할 권한이 없습니다.", "You don't have permission to perform this action."));
      return;
    }
    setPreviewingImport(true);
    setMessage("");

    try {
      const buffer = await file.arrayBuffer();
      const workbook = XLSX.read(buffer, { type: "array" });
      const importRows = extractExcelSkuRows(workbook);

      if (importRows.length === 0) {
        throw new Error(pick("파일에서 업데이트할 수 있는 유효한 행을 찾지 못했습니다.", "No valid rows with updatable values were found in the file"));
      }

      const res = await fetch(apiPath("/api/planning/sku-master"), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ preview: true, rows: importRows }),
      });
      const json = await res.json();

      if (!res.ok || !json.success || !json.data) {
        throw new Error(json.error ?? pick("가져오기 미리보기에 실패했습니다.", "Failed to preview import"));
      }
      setPendingImportRows(importRows);
      setImportPreview(json.data as ImportPreview);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : pick("가져오기 미리보기에 실패했습니다.", "Failed to preview import"));
    } finally {
      setPreviewingImport(false);
      if (importInputRef.current) importInputRef.current.value = "";
    }
  }

  async function applyImport() {
    if (pendingImportRows.length === 0 || !importPreview) return;
    const actionableSkus = new Set(
      importPreview.rows.filter((row) => row.action !== "unchanged").map((row) => row.masterSku)
    );
    const rowsToApply = pendingImportRows.filter((row) => actionableSkus.has(row.masterSku));
    if (rowsToApply.length === 0) return;
    setImporting(true);
    setMessage("");
    try {
      const res = await fetch(apiPath("/api/planning/sku-master"), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rows: rowsToApply }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error ?? pick("엑셀 가져오기에 실패했습니다.", "Failed to import file"));
      }
      setMessage(
        pick(
          `SKU 행 ${numberFormatter.format(json.imported ?? rowsToApply.length)}개를 반영했습니다 ` +
          `(${numberFormatter.format(json.updated ?? 0)}개 수정, ${numberFormatter.format(json.inserted ?? 0)}개 추가)`,
          `Applied ${numberFormatter.format(json.imported ?? rowsToApply.length)} SKU rows ` +
          `(${numberFormatter.format(json.updated ?? 0)} updated, ${numberFormatter.format(json.inserted ?? 0)} inserted)`
        )
      );
      setImportPreview(null);
      setPendingImportRows([]);
      await fetchRows();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : pick("엑셀 가져오기에 실패했습니다.", "Failed to import file"));
    } finally {
      setImporting(false);
    }
  }

  function downloadImportTemplate() {
    const worksheet = XLSX.utils.aoa_to_sheet([
      [...SKU_IMPORT_TEMPLATE_HEADERS],
      ...SKU_IMPORT_TEMPLATE_ROWS.map((row) => [...row]),
    ]);
    // One width per SKU_IMPORT_TEMPLATE_HEADERS column, in order.
    worksheet["!cols"] = [
      { wch: 28 }, { wch: 12 }, { wch: 10 }, { wch: 16 }, { wch: 12 }, { wch: 16 }, { wch: 16 }, { wch: 16 }, { wch: 12 },
      { wch: 28 }, { wch: 28 }, { wch: 52 }, { wch: 14 }, { wch: 14 }, { wch: 28 },
    ];

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "SKU Master Import");
    XLSX.writeFile(workbook, "sku-master-import-template.xlsx");
  }

  async function downloadCsv() {
    setDownloading(true);
    setMessage("");
    try {
      const exportLimit = 200;
      const totalPages = Math.max(1, Math.ceil(pagination.total / exportLimit));
      const exportRows: SkuMasterRow[] = [];

      for (let exportPage = 1; exportPage <= totalPages; exportPage += 1) {
        const params = new URLSearchParams();
        if (query.trim()) params.set("search", query.trim());
        if (product.length) params.set("product", product.join(","));
        if (statusFilter !== "active") params.set("status", statusFilter);
        if (salesTypeFilter !== "all") params.set("salesType", salesTypeFilter);
        if (typeFilter !== "all") params.set("type", typeFilter);
        if (floorMatTypeFilter !== "all") params.set("floorMatType", floorMatTypeFilter);
        if (fixedSizeFilter !== "all") params.set("fixedSize", fixedSizeFilter);
        params.set("page", String(exportPage));
        params.set("limit", String(exportLimit));

        const res = await fetch(apiPath(`/api/planning/sku-master?${params.toString()}`), { cache: "no-store" });
        const json = await res.json();
        if (!json.success) throw new Error(json.error ?? pick("SKU 마스터 내보내기에 실패했습니다.", "Failed to export SKU master"));
        exportRows.push(...json.data);
      }

      const headers = [
        "product_type",
        "master_sku",
        "product_name",
        "category",
        "category_code",
        "sales_status",
        "production_status",
        "original_or_custom",
        "floor_mat_type",
        "fixed_size",
        "cbm_per_unit",
        "moq",
        "order_multiple",
        "case_qty",
        "weight_kg",
        // Floor mat set links. Multi-value cells use "|" so the file can be re-imported.
        "front_sku",
        "rear_sku",
        "third_row_skus",
        "preorder_1_2",
        "preorder_3",
        "old_set_skus",
      ];
      const lines = [
        headers.join(","),
        ...exportRows.map((sku) =>
          [
            productMeta[sku.productKey]?.label ?? sku.productKey,
            sku.masterSku,
            sku.productName,
            sku.category,
            sku.categoryCode,
            salesStatusLabel(sku.status),
            productionStatusLabel(sku.status, sku.salesStatus),
            sku.originalOrCustom,
            sku.floorMatType ?? "",
            sku.fixedSize ? "O" : "",
            sku.cbmPerUnit,
            sku.moq,
            sku.orderMultiple,
            sku.caseQty,
            sku.weightKg,
            sku.floorMatSet?.frontSku ?? "",
            sku.floorMatSet?.rearSku ?? "",
            sku.floorMatSet?.thirdRows.map((row) => row.sku).join("|") ?? "",
            formatPreOrder(sku.floorMatSet?.preOrder12),
            sku.floorMatSet
              ? sku.floorMatSet.thirdRows.length > 0
                ? sku.floorMatSet.thirdRows.map((row) => formatPreOrder(row.preOrder)).join("|")
                : formatPreOrder(sku.floorMatSet.preOrder3)
              : "",
            sku.floorMatSet?.oldSetSkus.join("|") ?? "",
          ]
            .map(formatCsvCell)
            .join(",")
        ),
      ];
      const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `sku-master-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      setMessage(pick(`SKU ${numberFormatter.format(exportRows.length)}개를 CSV로 다운로드했습니다.`, `Downloaded ${numberFormatter.format(exportRows.length)} SKUs as CSV`));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : pick("CSV 다운로드에 실패했습니다.", "Failed to download CSV"));
    } finally {
      setDownloading(false);
    }
  }

  return (
    <>
    <section className="sku-master-fullbleed flex min-h-[calc(100vh-7rem)] flex-col overflow-hidden rounded-2xl border border-[#e2dfd8] bg-[#f5f4f0] shadow-sm">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-[#e2dfd8] bg-white px-5 py-4">
        <div className="flex items-start gap-2">
          <Database className="mt-1 h-5 w-5" />
          <div>
            <h1 className="text-lg font-semibold">{pick("SKU 마스터 관리", "SKU Master Management")}</h1>
            <p className="mt-1 text-xs text-muted-foreground">
              {pick("CBM 및 MOQ를 관리합니다. 행을 클릭하여 값을 수정하세요.", "Manage CBM and MOQ. Click a row to edit values inline.")}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setPage(1);
            }}
            placeholder={pick("SKU 검색...", "Search SKU...")}
            className="form-input h-9 w-52 bg-white"
          />
          {query ? (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setPage(1);
              }}
              className="inline-flex h-9 items-center gap-2 rounded-md px-2 text-xs font-semibold text-foreground hover:bg-[#f0eee9]"
              aria-label="Reset SKU search"
            >
              <span>{pick("초기화", "Reset")}</span>
              <span className="text-sm font-normal" aria-hidden="true">X</span>
            </button>
          ) : null}
          <div ref={categoryFilterRef} className="relative">
            <details open={isCategoryDropdownOpen}>
              <summary
                aria-label="Category filter"
                onClick={(event) => {
                  event.preventDefault();
                  setIsCategoryDropdownOpen((open) => {
                    const next = !open;
                    if (next) {
                      const rect = categoryFilterRef.current?.getBoundingClientRect();
                      if (rect) setCategoryDropdownPos({ top: rect.bottom + 4, left: rect.left });
                    }
                    return next;
                  });
                }}
                className="form-input flex h-9 w-36 list-none items-center justify-between gap-1 bg-white text-xs cursor-pointer"
              >
                <span className="truncate">{categoryFilterSummary(product, pick("전체", "All"))}</span>
                <span className="shrink-0 text-[10px] text-muted-foreground">▼</span>
              </summary>
              {/*
                position: fixed (not absolute) — an ancestor toolbar row uses overflowX: auto,
                which forces overflowY to compute as auto too and clips absolutely-positioned
                popovers. Same fix applied in demand-planning-dashboard.tsx.
              */}
              <div
                className="fixed z-50 min-w-[160px] rounded-md border border-[#cccac4] bg-white p-1.5 shadow-lg"
                style={{ top: categoryDropdownPos?.top ?? 0, left: categoryDropdownPos?.left ?? 0 }}
              >
                {CATEGORY_FILTER_OPTIONS.map((option) => {
                  const checked = product.includes(option.value);
                  return (
                    <label
                      key={option.value}
                      className={`flex items-center gap-2 rounded px-1.5 py-1 text-xs cursor-pointer ${checked ? "bg-[#eef2ff] text-[#1a5cdb]" : "text-foreground"}`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleCategoryFilter(option.value)}
                        className="h-3.5 w-3.5 cursor-pointer accent-[#1a5cdb]"
                      />
                      <span className={checked ? "font-semibold" : ""}>{option.label}</span>
                    </label>
                  );
                })}
              </div>
            </details>
          </div>
          <select
            value={statusFilter}
            onChange={(event) => {
              setStatusFilter(event.target.value as StatusFilter);
              setPage(1);
            }}
            className="form-input h-9 w-32 bg-white text-xs"
          >
            <option value="active">Sellable</option>
            <option value="inactive">Blocked</option>
            <option value="all">{pick("Sales Status: 전체", "All Sales Statuses")}</option>
          </select>
          <select
            value={typeFilter}
            onChange={(event) => {
              setTypeFilter(event.target.value as TypeFilter);
              setPage(1);
            }}
            className="form-input h-9 w-36 bg-white text-xs"
          >
            <option value="all">{pick("Production Status: 전체", "All Production Statuses")}</option>
            <option value="In Production">In Production</option>
            <option value="Hold">On Hold</option>
            <option value="Discontinued">Discontinued</option>
          </select>
          <select
            value={floorMatTypeFilter}
            onChange={(event) => {
              setFloorMatTypeFilter(event.target.value as FloorMatTypeFilter);
              setPage(1);
            }}
            className="form-input h-9 w-40 bg-white text-xs"
          >
            <option value="all">{pick("전체 Floor Mat 유형", "All Floor Mat Types")}</option>
            {FLOOR_MAT_TYPES.map((floorMatType) => (
              <option key={floorMatType} value={floorMatType}>{floorMatType}</option>
            ))}
          </select>
          <select
            value={fixedSizeFilter}
            onChange={(event) => {
              setFixedSizeFilter(event.target.value as "all" | "yes" | "no");
              setPage(1);
            }}
            className="form-input h-9 w-36 bg-white text-xs"
          >
            <option value="all">{pick("전체 Fixed Size", "All Fixed Size")}</option>
            <option value="yes">{pick("Fixed Size만 (O)", "Fixed Size only (O)")}</option>
            <option value="no">{pick("Fixed Size 아님", "Not Fixed Size")}</option>
          </select>
          <select
            value={salesTypeFilter}
            onChange={(event) => {
              setSalesTypeFilter(event.target.value as SalesTypeFilter);
              setPage(1);
            }}
            className="form-input h-9 w-36 bg-white text-xs"
          >
            <option value="all">{pick("전체 (오리지널/커스텀/부품)", "All (Original/Custom/Part)")}</option>
            <option value="Original">Original</option>
            <option value="Custom">Custom</option>
            <option value="Part">Part</option>
          </select>
          <button
            type="button"
            onClick={downloadCsv}
            disabled={downloading}
            className="h-9 rounded-md border border-[#cccac4] bg-white px-3 text-xs font-medium hover:bg-[#f0eee9]"
          >
            {downloading ? pick("다운로드 중...", "Downloading...") : pick("CSV 다운로드", "Download CSV")}
          </button>
          <input
            ref={importInputRef}
            type="file"
            accept=".xlsx,.xls,.csv,text/csv"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) {
                setImportDialogOpen(false);
                void previewImportFile(file);
              }
            }}
          />
          <button
            type="button"
            onClick={() => setImportDialogOpen(true)}
            disabled={importing || previewingImport}
            className="h-9 rounded-md border border-[#cccac4] bg-white px-3 text-xs font-medium hover:bg-[#f0eee9] disabled:opacity-50"
          >
            {previewingImport
              ? pick("검토 중...", "Reviewing...")
              : importing
                ? pick("가져오는 중...", "Importing...")
                : pick("엑셀 가져오기", "Excel Import")}
          </button>
          <button
            type="button"
            onClick={() => setSyncDialogOpen(true)}
            disabled={syncing || importing}
            className="h-9 rounded-md bg-[#1a5cdb] px-4 text-xs font-semibold text-white hover:bg-[#1650c4]"
          >
            {syncing ? pick("동기화 중...", "Syncing...") : pick("재고 동기화", "Sync Inventory")}
          </button>
        </div>
      </header>

      <Dialog open={syncDialogOpen} onOpenChange={setSyncDialogOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{pick("SKU Master 재고 동기화", "Sync SKU Master from Inventory")}</DialogTitle>
            <DialogDescription>
              {pick(
                "외부 재고 데이터에서 Master SKU 정보를 가져와 SKU Master를 업데이트합니다.",
                "This sync imports Master SKU information from external inventory data and updates the SKU Master."
              )}
            </DialogDescription>
          </DialogHeader>
          <ul className="list-disc space-y-2 pl-5 text-sm leading-6 text-[#3f3d38] marker:text-[#77736b]">
            <li>{pick("새로운 SKU를 SKU Master에 추가합니다.", "Adds new SKUs to the SKU Master.")}</li>
            <li>{pick("기존 SKU의 제품 정보를 최신 데이터로 갱신합니다.", "Updates existing SKU product information with the latest data.")}</li>
            <li className="font-medium text-amber-800">{pick("동기화된 기존 SKU는 Active 상태로 변경됩니다.", "Existing SKUs included in the sync will be changed to Active.")}</li>
            <li>{pick("실제 재고 수량은 변경하지 않습니다.", "Actual inventory quantities will not be changed.")}</li>
            <li>{pick("수동으로 설정한 Production Status, Floor Mat Type 및 세트 연결 정보는 유지됩니다.", "Manually configured Production Status, Floor Mat Type, and set links will be preserved.")}</li>
          </ul>
          <p className="text-sm font-medium text-[#1a1917]">
            {pick("계속 진행하시겠습니까?", "Would you like to continue?")}
          </p>
          <DialogFooter>
            <button
              type="button"
              onClick={() => setSyncDialogOpen(false)}
              className="h-9 rounded-md border border-[#cccac4] bg-white px-4 text-xs font-semibold hover:bg-[#f0eee9]"
            >
              {pick("취소", "Cancel")}
            </button>
            <button
              type="button"
              onClick={() => {
                setSyncDialogOpen(false);
                void syncFromInventory();
              }}
              className="h-9 rounded-md bg-[#1a5cdb] px-4 text-xs font-semibold text-white hover:bg-[#1650c4]"
            >
              {pick("동기화 실행", "Run Sync")}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={importDialogOpen} onOpenChange={setImportDialogOpen}>
        <DialogContent className="max-h-[92vh] overflow-hidden p-0 sm:max-w-[min(96vw,1400px)]">
          <DialogHeader className="border-b border-[#e2dfd8] bg-[#f8f7f3] px-6 py-5 pr-12">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-emerald-100 text-emerald-700">
                <FileSpreadsheet className="h-5 w-5" />
              </div>
              <div className="space-y-1.5">
                <DialogTitle>{pick("SKU Master 엑셀 가져오기", "SKU Master Excel Import")}</DialogTitle>
                <DialogDescription>
                  {pick(
                    "일반 SKU 기준값과 Sales Status, Production Status, Original/Custom, Floor Mat 유형·세트 연결 정보를 같은 템플릿에서 가져올 수 있습니다. 아래 형식과 예시를 확인해 주세요.",
                    "Import regular SKU reference values, Sales Status, Production Status, Original/Custom, Floor Mat Type, and set links from the same template. Review the format and examples below."
                  )}
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>

          <div className="space-y-5 overflow-y-auto px-6 py-5">
            <div>
              <div className="mb-2 flex items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-foreground">{pick("현재 템플릿 미리보기", "Current Template Preview")}</h3>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {pick("오른쪽으로 스크롤하면 Floor Mat 세트 연결 컬럼과 예시를 확인할 수 있습니다.", "Scroll right to review the Floor Mat set-link columns and examples.")}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700">
                    {pick("Floor Mat 컬럼 포함", "Floor Mat columns included")}
                  </span>
                  <span className="rounded-full bg-red-50 px-2.5 py-1 text-[11px] font-semibold text-red-700">
                    {pick("첫 행 헤더 필수", "Header row required")}
                  </span>
                </div>
              </div>
              <div className="overflow-x-auto rounded-lg border border-[#d8d6ce]">
                <table className="w-full min-w-[2160px] border-collapse text-left text-sm">
                  <thead className="bg-[#292724] text-white">
                    <tr>
                      {SKU_IMPORT_TEMPLATE_HEADERS.map((header, index) => (
                        <th
                          key={header}
                          className={`whitespace-nowrap border-r border-white/15 px-4 py-2.5 font-semibold last:border-r-0 ${index >= SKU_IMPORT_FLOOR_MAT_COLUMN_START ? "bg-emerald-900" : ""}`}
                        >
                          {header}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="font-mono text-xs">
                    {SKU_IMPORT_TEMPLATE_ROWS.map((row, rowIndex) => (
                      <tr key={String(row[0])} className={`border-t border-[#e2dfd8] ${rowIndex % 2 === 0 ? "bg-white" : "bg-[#faf9f6]"}`}>
                        {SKU_IMPORT_TEMPLATE_HEADERS.map((header, columnIndex) => (
                          <td
                            key={header}
                            className={`whitespace-nowrap border-r border-[#e2dfd8] px-4 py-2.5 last:border-r-0 ${columnIndex >= SKU_IMPORT_FLOOR_MAT_COLUMN_START ? "bg-emerald-50/40" : ""}`}
                          >
                            {row[columnIndex] === "" ? <span className="text-slate-300">—</span> : row[columnIndex]}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="rounded-lg border border-blue-200 bg-blue-50/70 px-4 py-3 text-xs leading-5 text-blue-950">
              <ul className="list-disc space-y-1 pl-4">
                <li>{pick("지원 파일: .xlsx, .xls 또는 .csv", "Supported files: .xlsx, .xls, or .csv")}</li>
                <li>{pick("Master SKU는 필수이며, 나머지는 입력된 컬럼만 업데이트됩니다.", "Master SKU is required; only populated value columns are updated.")}</li>
                <li>{pick("CBM은 0보다 큰 숫자, MOQ와 주문 배수는 1 이상의 정수로 입력해 주세요.", "CBM must be greater than zero; MOQ and Order Multiple must be integers of at least 1.")}</li>
                <li>{pick("Sales Status는 Sellable 또는 Blocked, Production Status는 In Production, On Hold, Discontinued를 입력합니다 (Workbench와 같은 용어). 상태를 바꾸면 Workbench에도 기록됩니다.", "Sales Status accepts Sellable or Blocked. Production Status accepts In Production, On Hold or Discontinued, the same words as Workbench. A changed status is written to Workbench too.")}</li>
                <li>{pick(
                  "Original/Custom은 Original 또는 Custom을 입력합니다. Part는 SKU 코드(PART 포함)로 자동 인식되므로 여기서 지정하거나 해제할 수 없습니다.",
                  "Original/Custom accepts Original or Custom. Part is read from the SKU code (a SKU with PART in it), so it cannot be set or removed here."
                )}</li>
                <li>{pick(
                  "Floor Mat Type은 1+2 Set, 1+2+3 Set, 1st Row, 2nd Row, 3rd Row입니다. 세트 SKU 행에는 오른쪽 6개 컬럼으로 부품 SKU와 Pre-Order 여부를 연결합니다.",
                  "Floor Mat types are 1+2 Set, 1+2+3 Set, 1st Row, 2nd Row, and 3rd Row. On a set SKU row, use the six columns on the right to link component SKUs and Pre-Order availability."
                )}</li>
                <li>{pick(
                  "여러 3rd Row SKU와 Old Set SKU는 | 또는 줄바꿈으로 구분합니다. 3 Pre-Order의 Yes/No는 3rd Row SKU와 같은 순서·개수로 입력해 주세요.",
                  "Separate multiple 3rd Row and Old Set SKUs with | or line breaks. Enter 3 Pre-Order Yes/No values in the same order and count as the 3rd Row SKUs."
                )}</li>
                <li>{pick("동일 SKU가 여러 번 나오면 우선순위가 높은 시트의 값이 적용됩니다.", "If a SKU appears more than once, the value from the higher-priority sheet is used.")}</li>
              </ul>
            </div>
          </div>

          <DialogFooter className="border-t border-[#e2dfd8] bg-[#f8f7f3] px-6 py-4 sm:justify-between">
            <button
              type="button"
              onClick={downloadImportTemplate}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-md border border-[#cccac4] bg-white px-4 text-xs font-semibold hover:bg-[#f0eee9]"
            >
              <Download className="h-4 w-4" />
              {pick("템플릿 다운로드", "Download Template")}
            </button>
            <button
              type="button"
              onClick={() => importInputRef.current?.click()}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-md bg-[#1a5cdb] px-5 text-xs font-semibold text-white hover:bg-[#1650c4]"
            >
              <Upload className="h-4 w-4" />
              {pick("엑셀 / CSV 파일 선택", "Choose Excel / CSV File")}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={importPreview !== null}
        onOpenChange={(open) => {
          if (!open && !importing) {
            setImportPreview(null);
            setPendingImportRows([]);
          }
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-hidden p-0 sm:max-w-5xl">
          <DialogHeader className="border-b border-[#e2dfd8] bg-[#f8f7f3] px-6 py-5 pr-12">
            <DialogTitle>{pick("SKU Master 변경 미리보기", "SKU Master Change Preview")}</DialogTitle>
            <DialogDescription>
              {pick(
                "아직 데이터베이스에 반영되지 않았습니다. 변경 내용을 확인한 후 적용해 주세요.",
                "Nothing has been written to the database yet. Review the changes before applying them."
              )}
            </DialogDescription>
          </DialogHeader>

          {importPreview ? (
            <>
              <div className="grid grid-cols-3 border-b border-[#e2dfd8] bg-white">
                <ImportPreviewStat
                  label={pick("신규 추가", "New")}
                  value={importPreview.summary.insert}
                  className="text-emerald-700"
                />
                <ImportPreviewStat
                  label={pick("기존 수정", "Updated")}
                  value={importPreview.summary.update}
                  className="border-l border-[#e2dfd8] text-blue-700"
                />
                <ImportPreviewStat
                  label={pick("변경 없음", "Unchanged")}
                  value={importPreview.summary.unchanged}
                  className="border-l border-[#e2dfd8] text-slate-500"
                />
              </div>

              {importPreview.unknownComponentSkus?.length ? (
                <div className="border-b border-amber-200 bg-amber-50 px-6 py-2.5 text-xs leading-5 text-amber-900">
                  <span className="font-semibold">
                    {pick(
                      `SKU 마스터에 없는 연결 SKU ${importPreview.unknownComponentSkus.length}개 (오타인지 확인해 주세요): `,
                      `${importPreview.unknownComponentSkus.length} linked SKU(s) are not in SKU Master (check for typos): `
                    )}
                  </span>
                  <span className="font-mono">
                    {importPreview.unknownComponentSkus.slice(0, 20).join(", ")}
                    {importPreview.unknownComponentSkus.length > 20 ? " …" : ""}
                  </span>
                </div>
              ) : null}

              {importPreview.floorMatSetWarnings?.length ? (
                <div className="max-h-28 overflow-auto border-b border-amber-200 bg-amber-50 px-6 py-2.5 text-xs leading-5 text-amber-900">
                  <div className="font-semibold">
                    {pick(
                      `3열 Pre-Order 값과 3열 SKU 개수가 맞지 않아 가져오지 않은 행 ${importPreview.floorMatSetWarnings.length}개 (나머지 값은 반영됩니다):`,
                      `${importPreview.floorMatSetWarnings.length} row(s) whose 3rd Row Pre-Order values do not match their 3rd Row SKUs were left out (the rest of each row is imported):`
                    )}
                  </div>
                  {importPreview.floorMatSetWarnings.map((warning) => (
                    <div key={warning} className="font-mono">{warning}</div>
                  ))}
                </div>
              ) : null}

              <div className="max-h-[55vh] overflow-auto">
                <table className="w-full min-w-[1240px] border-collapse text-left text-xs">
                  <thead className="sticky top-0 z-10 bg-[#292724] text-white">
                    <tr>
                      <th className="px-4 py-3 font-semibold">{pick("작업", "Action")}</th>
                      <th className="px-4 py-3 font-semibold">Master SKU</th>
                      <th className="px-4 py-3 font-semibold">CBM</th>
                      <th className="px-4 py-3 font-semibold">MOQ</th>
                      <th className="px-4 py-3 font-semibold">Order Multiple</th>
                      <th className="px-4 py-3 font-semibold">Sales Status</th>
                      <th className="px-4 py-3 font-semibold">Production Status</th>
                      <th className="px-4 py-3 font-semibold">Original/Custom</th>
                      <th className="px-4 py-3 font-semibold">Floor Mat Type</th>
                      <th className="px-4 py-3 font-semibold">Fixed Size</th>
                      <th className="px-4 py-3 font-semibold">{pick("세트 연결", "Set Links")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {importPreview.rows.map((row) => (
                      <tr key={row.masterSku} className="border-b border-[#e2dfd8] bg-white last:border-b-0 hover:bg-[#faf9f6]">
                        <td className="px-4 py-3">
                          <span className={`inline-flex rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                            row.action === "insert"
                              ? "bg-emerald-100 text-emerald-700"
                              : row.action === "update"
                                ? "bg-blue-100 text-blue-700"
                                : "bg-slate-100 text-slate-500"
                          }`}>
                            {row.action === "insert"
                              ? pick("신규", "New")
                              : row.action === "update"
                                ? pick("수정", "Update")
                                : pick("동일", "Same")}
                          </span>
                        </td>
                        <td className="px-4 py-3 font-mono font-semibold">{row.masterSku}</td>
                        <ImportValueChange
                          current={row.current?.cbmPerUnit ?? null}
                          next={row.next.cbmPerUnit}
                          changed={row.changedFields.includes("cbmPerUnit")}
                          decimals={6}
                        />
                        <ImportValueChange
                          current={row.current?.moq ?? null}
                          next={row.next.moq}
                          changed={row.changedFields.includes("moq")}
                        />
                        <ImportValueChange
                          current={row.current?.orderMultiple ?? null}
                          next={row.next.orderMultiple}
                          changed={row.changedFields.includes("orderMultiple")}
                        />
                        <ImportValueChange
                          current={row.current ? salesStatusLabel(row.current.status) : null}
                          next={salesStatusLabel(row.next.status)}
                          changed={row.changedFields.includes("status")}
                        />
                        <ImportValueChange
                          current={row.current ? lifecycleMarkLabel(row.current.salesStatus) : null}
                          next={lifecycleMarkLabel(row.next.salesStatus)}
                          changed={row.changedFields.includes("salesStatus")}
                        />
                        <ImportValueChange
                          current={row.current?.originalOrCustom ?? null}
                          next={row.next.originalOrCustom ?? null}
                          changed={row.changedFields.includes("originalOrCustom")}
                        />
                        <ImportValueChange
                          current={row.current?.floorMatType ?? null}
                          next={row.next.floorMatType}
                          changed={row.changedFields.includes("floorMatType")}
                        />
                        <ImportValueChange
                          current={row.current ? (row.current.fixedSize ? "O" : "") : null}
                          next={row.next.fixedSize ? "O" : ""}
                          changed={row.changedFields.includes("fixedSize")}
                        />
                        <ImportValueChange
                          current={row.current?.floorMatSet ?? null}
                          next={row.next.floorMatSet}
                          changed={row.changedFields.includes("floorMatSet")}
                          wrap
                        />
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <DialogFooter className="border-t border-[#e2dfd8] bg-[#f8f7f3] px-6 py-4">
                <button
                  type="button"
                  disabled={importing}
                  onClick={() => {
                    setImportPreview(null);
                    setPendingImportRows([]);
                  }}
                  className="h-10 rounded-md border border-[#cccac4] bg-white px-5 text-xs font-semibold hover:bg-[#f0eee9] disabled:opacity-50"
                >
                  {pick("취소", "Cancel")}
                </button>
                <button
                  type="button"
                  disabled={importing || importPreview.summary.insert + importPreview.summary.update === 0}
                  onClick={() => void applyImport()}
                  className="h-10 rounded-md bg-[#1a5cdb] px-5 text-xs font-semibold text-white hover:bg-[#1650c4] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {importing
                    ? pick("적용 중...", "Applying...")
                    : pick(
                        `${numberFormatter.format(importPreview.summary.insert + importPreview.summary.update)}건 확인 후 적용`,
                        `Confirm & Apply ${numberFormatter.format(importPreview.summary.insert + importPreview.summary.update)}`
                      )}
                </button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      <div className="border-b border-[#e2dfd8] bg-[#f0eee9] dark:border-slate-700 dark:bg-slate-900">
        <button
          type="button"
          onClick={() => setSummaryCollapsed((current) => !current)}
          className="flex w-full flex-wrap items-center justify-between gap-3 px-5 py-2 text-left transition-colors hover:bg-[#ebe8df] dark:hover:bg-slate-800"
          aria-expanded={!summaryCollapsed}
        >
          <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
            <span className="font-semibold text-[#1a1917] dark:text-slate-50">{pick("요약", "Summary")}</span>
            <span className="text-muted-foreground">
              {pick("전체", "Total")} <span className="font-mono font-semibold text-foreground">{numberFormatter.format(pagination.total)}</span>
            </span>
            <span className="text-muted-foreground">
              {pick("이 페이지", "Page")} <span className="font-mono font-semibold text-foreground">{numberFormatter.format(visibleSkus.length)}</span>
            </span>
            <span className="text-muted-foreground">
              {pick("CBM 누락", "Missing CBM")} <span className="font-mono font-semibold text-foreground">{stats.missingCbm}</span>
            </span>
            <span className="text-muted-foreground">
              {pick("평균 CBM", "Avg CBM")} <span className="font-mono font-semibold text-foreground">{stats.averageCbm.toFixed(6)}</span>
            </span>
            <span className="text-muted-foreground">
              {pick("유형", "Types")} <span className="font-mono font-semibold text-foreground">{stats.productTypes}</span>
            </span>
          </span>
          {summaryCollapsed ? (
            <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronUp className="h-4 w-4 shrink-0 text-muted-foreground" />
          )}
        </button>
        {!summaryCollapsed ? (
          <div className="grid grid-cols-2 border-t border-[#e2dfd8] dark:border-slate-700 md:grid-cols-4">
            <SkuStat
              label={pick("전체 SKU", "Total SKUs")}
              value={numberFormatter.format(pagination.total)}
              sub={loading ? pick("불러오는 중...", "Loading...") : `${numberFormatter.format(visibleSkus.length)} ${pick("개 표시 중", "on this page")}`}
            />
            <SkuStat
              label={pick("CBM 누락", "Missing CBM")}
              value={stats.missingCbm.toString()}
              sub={stats.missingCbm ? pick("검토 필요", "Needs review") : pick("모두 입력됨", "All entered")}
            />
            <SkuStat label={pick("평균 CBM", "Average CBM")} value={stats.averageCbm.toFixed(6)} sub="m3 / unit" />
            <SkuStat label={pick("제품 유형", "Product Types")} value={stats.productTypes.toString()} sub={pick("유형", "types")} />
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#e2dfd8] bg-white px-5 py-2 text-xs text-muted-foreground">
        <div>
          {pick("표시 중", "Showing")}{" "}
          <span className="font-semibold text-foreground">
            {pagination.total === 0 ? 0 : (pagination.page - 1) * pagination.limit + 1}
            {" - "}
            {Math.min(pagination.page * pagination.limit, pagination.total)}
          </span>{" "}
          {pick("/ 전체", "of")} <span className="font-semibold text-foreground">{pagination.total}</span>
        </div>
        <div className="flex items-center gap-2">
          <span>{pick("행", "Rows")}</span>
          <select
            value={limit}
            onChange={(event) => {
              setLimit(Number(event.target.value));
              setPage(1);
            }}
            className="h-8 rounded-md border border-[#cccac4] bg-white px-2 text-xs outline-none focus:border-[#1a5cdb]"
          >
            <option value={50}>50</option>
            <option value={100}>100</option>
            <option value={200}>200</option>
          </select>
          <button
            type="button"
            disabled={loading || pagination.page <= 1}
            onClick={() => setPage((current) => Math.max(1, current - 1))}
            className="rounded-md border border-[#cccac4] bg-white px-3 py-1.5 font-medium text-foreground hover:bg-[#f0eee9] disabled:cursor-not-allowed disabled:opacity-40"
          >
            {pick("이전", "Prev")}
          </button>
          <span className="min-w-20 text-center">
            {pick("페이지", "Page")} <span className="font-semibold text-foreground">{pagination.page}</span> / {pagination.totalPages}
          </span>
          <button
            type="button"
            disabled={loading || pagination.page >= pagination.totalPages}
            onClick={() => setPage((current) => Math.min(pagination.totalPages, current + 1))}
            className="rounded-md border border-[#cccac4] bg-white px-3 py-1.5 font-medium text-foreground hover:bg-[#f0eee9] disabled:cursor-not-allowed disabled:opacity-40"
          >
            {pick("다음", "Next")}
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto bg-white">
        <div className="grid w-full grid-cols-[minmax(0,.9fr)_minmax(0,1.6fr)_minmax(0,.95fr)_minmax(0,1.15fr)_minmax(0,.85fr)_minmax(0,1fr)_minmax(0,.8fr)_minmax(0,1fr)_minmax(0,.6fr)_minmax(0,.7fr)_minmax(0,.6fr)_minmax(0,1.1fr)] border-b border-[#e2dfd8] bg-white text-[11px] font-semibold uppercase tracking-[0.04em] text-muted-foreground [&>*]:min-w-0 [&>*]:truncate">
          <div className="px-4 py-3">{pick("제품", "Product")}</div>
          <div className="px-4 py-3">{pick("마스터 SKU", "Master SKU")}</div>
          <div className="px-4 py-3">Sales Status</div>
          <div className="px-4 py-3">Production Status</div>
          <div className="px-4 py-3">Floor Mat Type</div>
          <div className="px-4 py-3">{pick("오리지널/커스텀", "Original/Custom")}</div>
          <div
            className="px-4 py-3"
            title={pick(
              "사이즈 변동이 없어 Custom으로 바뀌지 않는 제품. O인 SKU는 품절로 세일즈가 떨어져도 Demand Planning이 품절 전 세일즈를 유지합니다.",
              "A product whose size does not change, so it never sells as Custom. Demand Planning keeps the sales an O SKU had before it sold out.",
            )}
          >
            Fixed Size
          </div>
          <div className="px-4 py-3">{pick("CBM / 단위", "CBM / Unit")}</div>
          <div className="px-4 py-3">{pick("최소 주문량", "MOQ")}</div>
          <div className="px-4 py-3">{pick("주문 배수", "Order Mult")}</div>
          <div className="px-4 py-3">{pick("케이스 수량", "Case Qty")}</div>
          <div className="px-4 py-3 text-right">{pick("작업", "Actions")}</div>
        </div>

        {visibleSkus.map((sku) => (
          <div key={sku.masterSku} className="w-full border-b border-[#e2dfd8] last:border-b-0">
          <div
            onClick={() => {
              if (canEditSkuMaster) startEditing(sku);
            }}
            className={`grid w-full grid-cols-[minmax(0,.9fr)_minmax(0,1.6fr)_minmax(0,.95fr)_minmax(0,1.15fr)_minmax(0,.85fr)_minmax(0,1fr)_minmax(0,.8fr)_minmax(0,1fr)_minmax(0,.6fr)_minmax(0,.7fr)_minmax(0,.6fr)_minmax(0,1.1fr)] items-center text-sm transition-colors [&>*]:min-w-0 ${editingSku === sku.masterSku ? "bg-[#f3f7ff] ring-1 ring-inset ring-[#1a5cdb]/25" : canEditSkuMaster ? "cursor-pointer hover:bg-[#faf8f2]" : ""}`}
          >
            <div className="px-4 py-3">
              <ProductBadge product={sku.productKey} />
            </div>
            <div className="truncate px-4 py-3 font-mono text-xs font-semibold" title={sku.masterSku}>{sku.masterSku}</div>
            <EditableStatus
              active={editingSku === sku.masterSku}
              value={sku.status}
              onChange={(value) => updateRow(sku.masterSku, { status: value })}
            />
            <EditableSalesStatus
              active={editingSku === sku.masterSku}
              value={sku.salesStatus}
              blocked={sku.status === "inactive"}
              onChange={(value) => updateRow(sku.masterSku, { salesStatus: value })}
            />
            <EditableFloorMatType
              active={editingSku === sku.masterSku}
              value={sku.floorMatType}
              enabled={isFloorMatRow(sku)}
              onChange={(value) => updateRow(sku.masterSku, { floorMatType: value })}
            />
            <EditableOriginalOrCustom
              active={editingSku === sku.masterSku}
              value={sku.originalOrCustom}
              onChange={(value) => updateRow(sku.masterSku, { originalOrCustom: value })}
            />
            <EditableFixedSize
              active={editingSku === sku.masterSku}
              value={sku.fixedSize}
              onChange={(value) => updateRow(sku.masterSku, { fixedSize: value })}
            />
            <EditableNumber
              active={editingSku === sku.masterSku}
              value={sku.cbmPerUnit}
              decimals={6}
              className={`font-mono font-semibold ${productMeta[sku.productKey].cbmClass}`}
              inputClassName="w-32"
              onChange={(value) => updateRow(sku.masterSku, { cbmPerUnit: value })}
            />
            <EditableNumber
              active={editingSku === sku.masterSku}
              value={sku.moq}
              decimals={0}
              onChange={(value) => updateRow(sku.masterSku, { moq: value })}
            />
            <EditableNumber
              active={editingSku === sku.masterSku}
              value={sku.orderMultiple}
              decimals={0}
              onChange={(value) => updateRow(sku.masterSku, { orderMultiple: value })}
            />
            <EditableNumber
              active={editingSku === sku.masterSku}
              value={sku.caseQty}
              decimals={0}
              onChange={(value) => updateRow(sku.masterSku, { caseQty: value })}
            />
            <div className="flex min-w-0 flex-nowrap justify-end gap-2 px-4 py-3">
              {editingSku === sku.masterSku ? (
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    cancelEditing();
                  }}
                  className="whitespace-nowrap rounded-md border border-[#cccac4] bg-white px-2.5 py-1 text-xs hover:bg-[#f0eee9]"
                >
                  {pick("취소", "Cancel")}
                </button>
              ) : null}
              {canViewPriceHistory && editingSku !== sku.masterSku ? (
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    setSelectedPriceSku(sku);
                  }}
                  className="whitespace-nowrap rounded-md border border-[#cccac4] bg-white px-2.5 py-1 text-xs font-medium text-[#1d3fb7] hover:bg-[#f0eee9]"
                >
                  {pick("가격 이력", "Price")}
                </button>
              ) : null}
              {editingSku === sku.masterSku ? (
                <button
                  type="button"
                  onClick={async (event) => {
                    event.stopPropagation();
                    const saved = await saveRow(sku);
                    if (saved) {
                      setEditingSku(null);
                      setEditingSnapshot(null);
                      setMessage(pick(`${sku.masterSku} 저장됨`, `Saved ${sku.masterSku}`));
                    }
                  }}
                  className="whitespace-nowrap rounded-md bg-[#1a5cdb] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#1650c4]"
                >
                  {pick("완료", "Done")}
                </button>
              ) : null}
            </div>
          </div>
          {isFloorMatRow(sku) && editingSku === sku.masterSku ? (
            <div ref={editingPanelRef}>
              <FloorMatSetEditor
                value={sku.floorMatSet ?? emptyFloorMatSet()}
                onChange={(value) => updateRow(sku.masterSku, { floorMatSet: value })}
              />
            </div>
          ) : isFloorMatRow(sku) && sku.floorMatSet ? (
            <FloorMatSetSummary value={sku.floorMatSet} />
          ) : null}
          </div>
        ))}

        {visibleSkus.length === 0 ? (
          <div className="flex min-h-[360px] flex-col items-center justify-center gap-2 text-muted-foreground">
            <Search className="h-10 w-10 opacity-40" aria-hidden="true" />
            <div className="text-sm font-medium">{loading ? pick("SKU 마스터 불러오는 중...", "Loading SKU master...") : pick("일치하는 SKU 없음", "No matching SKUs")}</div>
            <div className="text-xs">
              {loading ? pick("fc_products 읽는 중", "Reading fc_products") : pick("재고 동기화를 클릭하거나 SKU 검색어를 변경하세요.", "Click Sync Inventory or change the SKU search term.")}
            </div>
          </div>
        ) : null}
      </div>
      {message ? (
        <div className="border-t border-[#e2dfd8] bg-white px-5 py-2 text-xs text-muted-foreground">{message}</div>
      ) : null}
    </section>
    <SkuPriceHistoryDrawer
      open={Boolean(selectedPriceSku)}
      sku={selectedPriceSku?.masterSku ?? null}
      productLabel={selectedPriceSku ? productMeta[selectedPriceSku.productKey].label : undefined}
      onClose={() => setSelectedPriceSku(null)}
    />
    </>
  );
}

function formatCsvCell(value: string | number) {
  const text = String(value ?? "");
  return `"${text.replace(/"/g, '""')}"`;
}

function SkuStat({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="border-r border-[#e2dfd8] px-5 py-3 last:border-r-0 dark:border-slate-700">
      <div className="text-[10px] uppercase tracking-[0.04em] text-muted-foreground">{label}</div>
      <div className="mt-1 text-xl font-semibold">{value}</div>
      <div className="text-xs text-muted-foreground">{sub}</div>
    </div>
  );
}

function ProductBadge({ product }: { product: SkuMasterProductKey }) {
  const meta = productMeta[product];
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-lg px-2 py-0.5 text-[11px] font-semibold ${meta.badgeClass}`}>
      {meta.label}
    </span>
  );
}

function StatusBadge({ status }: { status: SkuStatus }) {
  const { pick } = useI18n();
  const active = status === "active";
  return (
    <span
      className={
        `inline-flex rounded-lg px-2 py-0.5 text-[11px] font-semibold ` +
        (active
          ? "bg-[#dcefe8] text-[#047857] dark:bg-emerald-950/70 dark:text-emerald-300"
          : "bg-[#eee9df] text-[#7a7061] dark:bg-stone-900/70 dark:text-stone-300")
      }
    >
      {salesStatusLabel(status)}
    </span>
  );
}

function EditableStatus({
  active,
  value,
  onChange,
}: {
  active: boolean;
  value: SkuStatus;
  onChange: (value: SkuStatus) => void;
}) {
  const { pick } = useI18n();
  if (active) {
    return (
      <div className="px-4 py-3">
        <select
          value={value}
          onChange={(event) => onChange(event.target.value as SkuStatus)}
          className="h-8 rounded-md border border-[#cccac4] bg-white px-2 text-xs outline-none focus:border-[#1a5cdb]"
        >
          <option value="active">Sellable</option>
          <option value="inactive">Blocked</option>
        </select>
      </div>
    );
  }

  return (
    <div className="px-4 py-3">
      <StatusBadge status={value} />
    </div>
  );
}

function EditableFixedSize({ active, value, onChange }: { active: boolean; value: boolean; onChange: (value: boolean) => void }) {
  if (active) {
    return (
      <div className="px-4 py-3" onClick={(event) => event.stopPropagation()}>
        <input
          type="checkbox"
          aria-label="Fixed Size"
          checked={value}
          onChange={(event) => onChange(event.target.checked)}
          className="h-4 w-4 cursor-pointer accent-[#1a5cdb]"
        />
      </div>
    );
  }
  return <div className="px-4 py-3 text-center font-semibold">{value ? "O" : ""}</div>;
}

const SALES_STATUS_OPTIONS: OverrideSalesStatus[] = ["Hold", "Discontinued"];

/** The Production Status cell. A Blocked SKU is Discontinued, whatever mark it keeps. */
function EditableSalesStatus({
  active,
  value,
  blocked,
  onChange,
}: {
  active: boolean;
  value: OverrideSalesStatus | null;
  blocked: boolean;
  onChange: (value: OverrideSalesStatus | null) => void;
}) {
  if (blocked) {
    return (
      <div className="px-4 py-3">
        <span
          title="Blocked is always Discontinued"
          className="inline-flex items-center whitespace-nowrap rounded bg-red-100 px-2 py-0.5 text-xs font-medium text-red-600"
        >
          Discontinued
        </span>
      </div>
    );
  }
  if (active) {
    return (
      <div className="px-4 py-3">
        <select
          value={value ?? ""}
          onChange={(e) => onChange(e.target.value === "" ? null : e.target.value as OverrideSalesStatus)}
          className="h-8 rounded-md border border-[#cccac4] bg-white px-2 text-xs outline-none focus:border-[#1a5cdb]"
        >
          <option value="">In Production</option>
          {SALES_STATUS_OPTIONS.map((s) => (
            <option key={s} value={s}>{lifecycleMarkLabel(s)}</option>
          ))}
        </select>
      </div>
    );
  }

  const badge: Record<OverrideSalesStatus, string> = {
    Hold:         "bg-amber-100 text-amber-700",
    Discontinued: "bg-red-100 text-red-600",
  };

  return (
    <div className="px-4 py-3">
      {value ? (
        <span className={`inline-flex items-center whitespace-nowrap rounded px-2 py-0.5 text-xs font-medium ${badge[value]}`}>
          {lifecycleMarkLabel(value)}
        </span>
      ) : (
        <span className="inline-flex items-center whitespace-nowrap rounded bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-700">
          In Production
        </span>
      )}
    </div>
  );
}

function EditableFloorMatType({ active, value, enabled, onChange }: {
  active: boolean;
  value: FloorMatType | null;
  enabled: boolean;
  onChange: (value: FloorMatType | null) => void;
}) {
  if (active && enabled) {
    return (
      <div className="px-4 py-3">
        <select value={value ?? ""} onChange={(event) => onChange(event.target.value === "" ? null : event.target.value as FloorMatType)} className="h-8 w-28 max-w-full rounded-md border border-[#cccac4] bg-white px-2 text-xs outline-none focus:border-[#1a5cdb]">
          <option value="">—</option>
          {FLOOR_MAT_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
        </select>
      </div>
    );
  }
  return <div className="px-4 py-3 text-xs text-muted-foreground">{value ?? "—"}</div>;
}

function PreOrderBadge({ value }: { value: boolean | null }) {
  if (value == null) return null;
  return (
    <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${value ? "bg-emerald-100 text-emerald-700" : "bg-slate-100 text-slate-500"}`}>
      {formatPreOrder(value)}
    </span>
  );
}

/** Read-only line under a floor mat row that has set links recorded. */
function FloorMatSetSummary({ value }: { value: FloorMatSet }) {
  const { pick } = useI18n();
  const label = "text-[10px] font-semibold uppercase tracking-[0.04em] text-muted-foreground";
  return (
    <div className="flex flex-wrap items-start gap-x-6 gap-y-1.5 bg-[#faf9f6] px-4 pb-2.5 pl-[196px] pt-1 text-xs">
      {value.frontSku ? (
        <div>
          <div className={label}>{pick("1열 (Front)", "1st Row (Front)")}</div>
          <div className="font-mono">{value.frontSku}</div>
        </div>
      ) : null}
      {value.rearSku ? (
        <div>
          <div className={label}>{pick("2열 (Rear)", "2nd Row (Rear)")}</div>
          <div className="font-mono">{value.rearSku}</div>
        </div>
      ) : null}
      {value.preOrder12 != null ? (
        <div>
          <div className={label}>{pick("1~2열 Pre-Order", "1~2 Row Pre-Order")}</div>
          <PreOrderBadge value={value.preOrder12} />
        </div>
      ) : null}
      {value.thirdRows.length > 0 ? (
        <div>
          <div className={label}>{pick("3열 · Pre-Order", "3rd Row · Pre-Order")}</div>
          {value.thirdRows.map((row) => (
            <div key={row.sku} className="flex items-center gap-2">
              <span className="font-mono">{row.sku}</span>
              <PreOrderBadge value={row.preOrder} />
            </div>
          ))}
        </div>
      ) : value.preOrder3 != null ? (
        <div>
          <div className={label}>{pick("3열 Pre-Order", "3rd Row Pre-Order")}</div>
          <PreOrderBadge value={value.preOrder3} />
        </div>
      ) : null}
      {value.oldSetSkus.length > 0 ? (
        <div>
          <div className={label}>{pick("이전 세트 SKU", "Old Set SKU")}</div>
          {value.oldSetSkus.map((sku) => (
            <div key={sku} className="font-mono">{sku}</div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function PreOrderSelect({ value, onChange, label }: { value: boolean | null; onChange: (value: boolean | null) => void; label: string }) {
  return (
    <select
      aria-label={label}
      value={value == null ? "" : value ? "yes" : "no"}
      onChange={(event) => onChange(event.target.value === "" ? null : event.target.value === "yes")}
      className="h-8 rounded-md border border-[#cccac4] bg-white px-2 text-xs outline-none focus:border-[#1a5cdb]"
    >
      <option value="">—</option>
      <option value="yes">Yes</option>
      <option value="no">No</option>
    </select>
  );
}

/** Edit panel under a floor mat row: component links, Pre-Order flags, old set SKUs. */
function FloorMatSetEditor({ value, onChange }: { value: FloorMatSet; onChange: (value: FloorMatSet) => void }) {
  const { pick } = useI18n();
  const label = "mb-1 block text-[10px] font-semibold uppercase tracking-[0.04em] text-muted-foreground";
  const input = "h-8 w-64 rounded-md border border-[#cccac4] bg-white px-2 font-mono text-xs outline-none focus:border-[#1a5cdb]";
  const smallButton = "h-8 rounded-md border border-[#cccac4] bg-white px-2 text-xs hover:bg-[#f0eee9] disabled:cursor-not-allowed disabled:opacity-40";

  const setThirdRows = (thirdRows: FloorMatSet["thirdRows"]) => onChange({ ...value, thirdRows });
  const moveThirdRow = (index: number, offset: number) => {
    const next = [...value.thirdRows];
    const [row] = next.splice(index, 1);
    next.splice(index + offset, 0, row);
    setThirdRows(next);
  };

  return (
    <div
      onClick={(event) => event.stopPropagation()}
      className="flex flex-wrap items-start gap-x-6 gap-y-3 border-t border-dashed border-[#e2dfd8] bg-[#f7f9ff] px-4 py-3 pl-[196px] text-xs"
    >
      <label>
        <span className={label}>{pick("1열 (Front) SKU", "1st Row (Front) SKU")}</span>
        <input
          value={value.frontSku ?? ""}
          onChange={(event) => onChange({ ...value, frontSku: event.target.value.toUpperCase() || null })}
          placeholder="CA-FM-TX-80-S1-…"
          className={input}
        />
      </label>
      <label>
        <span className={label}>{pick("2열 (Rear) SKU", "2nd Row (Rear) SKU")}</span>
        <input
          value={value.rearSku ?? ""}
          onChange={(event) => onChange({ ...value, rearSku: event.target.value.toUpperCase() || null })}
          placeholder={pick("없으면 비워 두세요", "Leave blank if none")}
          className={input}
        />
      </label>
      <div>
        <span className={label}>{pick("1~2열 Pre-Order 가능?", "1~2 Row Pre-Order?")}</span>
        <PreOrderSelect
          label="1~2 Row Pre-Order"
          value={value.preOrder12}
          onChange={(preOrder12) => onChange({ ...value, preOrder12 })}
        />
      </div>
      <div>
        <span className={label}>{pick("3열 SKU · 3열 Pre-Order 가능?", "3rd Row SKU · 3rd Row Pre-Order?")}</span>
        <div className="space-y-1.5">
          {value.thirdRows.map((row, index) => (
            <div key={index} className="flex items-center gap-1.5">
              <input
                aria-label={`3rd Row SKU ${index + 1}`}
                value={row.sku}
                onChange={(event) =>
                  setThirdRows(value.thirdRows.map((entry, i) => (i === index ? { ...entry, sku: event.target.value.toUpperCase() } : entry)))
                }
                placeholder="CA-FM-TX-80-S3-…"
                className={input}
              />
              <PreOrderSelect
                label={`3rd Row Pre-Order ${index + 1}`}
                value={row.preOrder}
                onChange={(preOrder) =>
                  setThirdRows(value.thirdRows.map((entry, i) => (i === index ? { ...entry, preOrder } : entry)))
                }
              />
              <button type="button" aria-label="Move up" disabled={index === 0} onClick={() => moveThirdRow(index, -1)} className={smallButton}>↑</button>
              <button type="button" aria-label="Move down" disabled={index === value.thirdRows.length - 1} onClick={() => moveThirdRow(index, 1)} className={smallButton}>↓</button>
              <button
                type="button"
                aria-label="Remove 3rd Row SKU"
                onClick={() => setThirdRows(value.thirdRows.filter((_, i) => i !== index))}
                className={smallButton}
              >
                ✕
              </button>
            </div>
          ))}
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => setThirdRows([...value.thirdRows, { sku: "", preOrder: null }])} className={smallButton}>
              {pick("+ 3열 SKU 추가", "+ Add 3rd Row SKU")}
            </button>
            {value.thirdRows.length === 0 ? (
              <>
                <span className="text-muted-foreground">{pick("이 SKU 자체의 3열 Pre-Order:", "3rd Row Pre-Order for this SKU itself:")}</span>
                <PreOrderSelect
                  label="3rd Row Pre-Order"
                  value={value.preOrder3}
                  onChange={(preOrder3) => onChange({ ...value, preOrder3 })}
                />
              </>
            ) : null}
          </div>
        </div>
      </div>
      <label>
        <span className={label}>{pick("이전 세트 SKU (한 줄에 하나)", "Old Set SKU (one per line)")}</span>
        <textarea
          value={value.oldSetSkus.join("\n")}
          onChange={(event) => onChange({ ...value, oldSetSkus: event.target.value.toUpperCase().split("\n") })}
          rows={Math.max(2, value.oldSetSkus.length)}
          className="w-64 rounded-md border border-[#cccac4] bg-white px-2 py-1.5 font-mono text-xs outline-none focus:border-[#1a5cdb]"
        />
      </label>
    </div>
  );
}

function OriginalOrCustomBadge({ value }: { value: OriginalOrCustom }) {
  const badge: Record<OriginalOrCustom, string> = {
    Original: "bg-gray-100 text-gray-600",
    Custom:   "bg-blue-100 text-blue-700",
    // Purple, matching .sc-part on the Demand Planning grid.
    Part:     "bg-purple-100 text-purple-700",
  };
  return (
    <div className="px-4 py-3">
      <span className={`inline-flex items-center rounded px-2 py-0.5 text-xs font-medium ${badge[value]}`}>
        {value}
      </span>
    </div>
  );
}

function EditableOriginalOrCustom({
  active,
  value,
  onChange,
}: {
  active: boolean;
  value: OriginalOrCustom;
  onChange: (value: "Original" | "Custom") => void;
}) {
  if (!active || value === "Part") return <OriginalOrCustomBadge value={value} />;

  return (
    <div className="px-4 py-3">
      <select
        aria-label="Original or Custom"
        value={value}
        onClick={(event) => event.stopPropagation()}
        onChange={(event) => onChange(event.target.value as "Original" | "Custom")}
        className="h-8 rounded-md border border-[#cccac4] bg-white px-2 text-xs outline-none focus:border-[#1a5cdb] focus:ring-2 focus:ring-[#1a5cdb]/20"
      >
        <option value="Original">Original</option>
        <option value="Custom">Custom</option>
      </select>
    </div>
  );
}

function ImportPreviewStat({
  label,
  value,
  className = "",
}: {
  label: string;
  value: number;
  className?: string;
}) {
  return (
    <div className={`px-5 py-3 ${className}`}>
      <div className="text-[11px] font-semibold uppercase tracking-wide">{label}</div>
      <div className="mt-0.5 font-mono text-xl font-bold">{numberFormatter.format(value)}</div>
    </div>
  );
}

function ImportValueChange({
  current,
  next,
  changed,
  decimals = 0,
  wrap = false,
}: {
  current: number | string | null;
  next: number | string | null;
  changed: boolean;
  decimals?: number;
  /** Long text (the set summary) wraps instead of staying on one line. */
  wrap?: boolean;
}) {
  const format = (value: number | string | null) => value == null
    ? "—"
    : typeof value === "number" && decimals > 0
      ? value.toFixed(decimals)
      : typeof value === "number"
        ? numberFormatter.format(value)
        : value;

  return (
    <td className={`px-4 py-3 font-mono ${changed ? "bg-amber-50" : ""} ${wrap ? "min-w-[280px]" : ""}`}>
      {changed ? (
        <span className={wrap ? "flex flex-col gap-1" : "inline-flex items-center gap-2 whitespace-nowrap"}>
          <span className="text-slate-400 line-through">{format(current)}</span>
          <span className="text-slate-400">→</span>
          <span className="font-semibold text-blue-700">{format(next)}</span>
        </span>
      ) : (
        <span className="text-slate-600">{format(next)}</span>
      )}
    </td>
  );
}

function EditableNumber({
  active,
  value,
  decimals,
  suffix,
  className = "",
  inputClassName = "w-20",
  compact = false,
  onChange,
}: {
  active: boolean;
  value: number;
  decimals: number;
  suffix?: string;
  className?: string;
  inputClassName?: string;
  compact?: boolean;
  onChange: (value: number) => void;
}) {
  if (active) {
    return (
      <div className={`${compact ? "" : "px-4 py-3"} inline-flex min-w-0 items-center whitespace-nowrap`}>
        <input
          type="number"
          step={decimals === 0 ? 1 : 10 ** -decimals}
          value={value}
          onChange={(event) => onChange(Number(event.target.value))}
          className={`h-8 ${inputClassName} min-w-0 max-w-full rounded-md border border-[#cccac4] bg-white px-2 text-sm outline-none focus:border-[#1a5cdb]`}
        />
        {suffix ? <span className="ml-1 whitespace-nowrap text-xs text-muted-foreground">{suffix}</span> : null}
      </div>
    );
  }

  return (
    <div className={`${compact ? "" : "px-4 py-3"} whitespace-nowrap`}>
      <span className={className}>{value.toFixed(decimals)}</span>
      {suffix ? <span className="ml-0.5 whitespace-nowrap text-xs text-muted-foreground">{suffix}</span> : null}
    </div>
  );
}
