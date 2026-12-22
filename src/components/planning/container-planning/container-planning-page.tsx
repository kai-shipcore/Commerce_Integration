"use client";

import { workbenchRevertBlock, workbenchStatusWord, workbenchStepBlock, workbenchStepWord } from "@/lib/planning/workbench-container-status";
import { isCarCoverSku, isSteeringWheelSku } from "@/lib/planning/sku-format";
import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { warnIfNotInWorkbench } from "@/features/planning/workbench-container-note";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { useI18n } from "@/lib/i18n/i18n-provider";
import { usePermissions } from "@/lib/hooks/use-permissions";
import { CalendarRange, ChevronDown, ChevronUp, Download, FileSpreadsheet, History, List, PackageOpen, Plus, Ship, Trash2, Upload, X } from "lucide-react";
import {
  containerStatusLabels,
  mockSkus,
  type ContainerStatus,
  type MockContainer,
  type ProductKey,
} from "@/features/planning/mock-data";
import { apiPath } from "@/lib/api-path";
import { ContainerHistoryTab } from "../container-timeline/container-history-tab";
import { ContainerColorPicker } from "@/components/planning/container-color-picker";
import { offsetContainerDate } from "@/lib/planning/container-schedule-dates";
import { ScenarioApi, type ScenarioSummary } from "@/features/planning/scenarios";
import {
  CONTAINER_PRODUCT_TYPES,
  CONTAINER_PRODUCT_TYPE_LABELS,
  normalizeContainerProductTypes,
  type ContainerProductType,
} from "@/lib/planning/container-product-types";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

type ContainerItem = MockContainer["items"][number];
/** Where an Import lands. `null` is Live — the real container plan, which is
 *  the only thing this page displays. Any other id is a Demand Planning tab,
 *  whose quantities live in that tab's overlay and never reach Live until it
 *  is applied there. */
type ImportTarget = { id: string | null; name: string };
/** The target used when there is nothing to choose between — no Demand
 *  Planning tabs, or no permission to write them. */
const LIVE_IMPORT_TARGET: ImportTarget = { id: null, name: "Live" };
// SWC is a real category_code value (see src/app/api/planning/sku-master/route.ts), kept page-local
// rather than widening the shared mock-data ProductKey.
type ContainerProductKey = ProductKey | "swc";
type PlanningProductFilter = ContainerProductKey | "empty" | null;
type ContainerListSortKey = "date" | "name";
type ContainerListSortDirection = "asc" | "desc";

type ContainerFormState = {
  number: string;
  eta: string;
  estLoading: string;
  etdNgb: string;
  etaLaxLgb: string;
  status: ContainerStatus;
  cbmCapacity: string;
  factory: string;
  destination: string;
  note: string;
  productTypes: ContainerProductType[];
};

const defaultFormState: ContainerFormState = {
  productTypes: [],
  number: "",
  eta: "",
  estLoading: "",
  etdNgb: "",
  etaLaxLgb: "",
  status: "draft",
  cbmCapacity: "80",
  factory: "",
  destination: "",
  note: "",
};

const statusOptions: Array<{ value: ContainerStatus; label: string; shortLabel: string }> = [
  { value: "draft", label: "Container Draft (Pre-Plan)", shortLabel: "Draft" },
  { value: "final-list-sent", label: "Final List Sent to Factory", shortLabel: "Final" },
  { value: "packing-list-received", label: "Shipped", shortLabel: "Shipped" },
  { value: "complete", label: "Stock-in completed", shortLabel: "Complete" },
];

const STATUS_ORDER: ContainerStatus[] = [
  "draft",
  "final-list-sent",
  "packing-list-received",
  "complete",
];

const statusColors: Record<ContainerStatus, string> = {
  draft: "#d4537e",
  "final-list-sent": "#ef9f27",
  "packing-list-received": "#378add",
  complete: "#22a666",
};

const statusPillClasses: Record<ContainerStatus, string> = {
  draft: "bg-[#fce4ec] text-[#880e4f] dark:bg-pink-950/60 dark:text-pink-300",
  "final-list-sent": "bg-[#fef3e2] text-[#8a5300] dark:bg-amber-950/60 dark:text-amber-300",
  "packing-list-received": "bg-[#ebf0fd] text-[#1a4db0] dark:bg-blue-950/60 dark:text-blue-300",
  complete: "bg-[#e6f7ee] text-[#166534] dark:bg-emerald-950/60 dark:text-emerald-300",
};

type InlineSkuDraft = {
  sku: string;
  qty: string;
  cbm: string;
  skuMemo: string;
};

type InlineEditDraft = {
  sku: string;
  qty: string;
  cbm: string;
  skuMemo: string;
};

type SkuMasterLookup = {
  masterSku: string;
  cbmPerUnit: number;
  categoryCode?: string | null;
  /** SKU Master's status: "active" or "inactive". */
  status?: string;
};

type StockSourceType = "remaining" | "mistake";

type StockAllocation = {
  id: string;
  stockId: string;
  sourceType: StockSourceType;
  referenceNo: string;
  qty: number;
  cbm: number;
};

type AvailableStockRow = {
  id: string;
  sourceType: StockSourceType;
  referenceNo: string;
  plNo?: string | null;
  masterSku: string;
  totalQty: number;
  availableQty: number;
  allocatedToContainer: number;
  cbm: number;
  note: string | null;
};

type ApiContainer = {
  id: string;
  containerNumber: string;
  etaDate: string | null;
  estLoadingDate: string | null;
  etdNgbDate: string | null;
  etaLaxLgbDate: string | null;
  confirmedDate: string | null;
  confirmedTime: string | null;
  status: string;
  workbenchStatus?: string | null;
  calendarColor: string | null;
  packingListFileId: string | null;
  packingListFileName: string | null;
  cbmCapacity: number;
  factoryName: string | null;
  origin: string | null;
  destWarehouse: string | null;
  note: string | null;
  productTypes?: string[];
  heldProductTypes?: string[];
  items?: Array<{ id?: string; sku: string; qty: number; cbm: number; skuMemo?: string | null; categoryCode?: string | null; remainingStockQty?: number; allocations?: StockAllocation[] }>;
};

type FactoryOption = {
  id: string;
  factoryCode: string;
  factoryName: string;
};

type WarehouseOption = {
  id: string;
  warehouseCode: string;
  warehouseName: string;
  isActive: boolean;
};

type ContainerListTab = "active" | "completed";

const productBadgeClasses: Record<ContainerProductKey, string> = {
  sc: "bg-[#e6f5f0] text-[#0a5e45] dark:bg-emerald-950/60 dark:text-emerald-300",
  cc: "bg-[#ebf0fd] text-[#1a4db0] dark:bg-blue-950/60 dark:text-blue-300",
  fm: "bg-[#fef3e2] text-[#8a5300] dark:bg-amber-950/60 dark:text-amber-300",
  ac: "bg-[#f0e6ff] text-[#7c3aed] dark:bg-purple-950/60 dark:text-purple-300",
  swc: "bg-orange-50 text-orange-700 dark:bg-orange-950/60 dark:text-orange-300",
};

const productLabels: Record<ContainerProductKey, string> = {
  fm: "Floor Mat",
  cc: "Car Cover",
  sc: "Seat Cover",
  ac: "Accessories",
  swc: "SWC",
};

const productShortLabels: Record<ContainerProductKey, string> = {
  fm: "FM",
  cc: "CC",
  sc: "SC",
  ac: "AC",
  swc: "SWC",
};

// One chip per product type a container can be set to. SWC and Accessories
// were left out while the filter guessed a container's products from its SKUs
// (and guessed Seat Cover for an accessory). Now that it reads the container's
// own setting, a container set to one of those two would otherwise match no
// chip at all.
const productFilterOrder: ContainerProductKey[] = ["fm", "cc", "sc", "swc", "ac"];

const productFilterColors: Record<ContainerProductKey, string> = {
  cc: "#1a4db0",
  fm: "#8a5300",
  sc: "#0a5e45",
  ac: "#7c3aed",
  swc: "#c2410c",
};

const productFilterIcons: Record<ContainerProductKey, string> = {
  cc: "🚗",
  fm: "🧩",
  sc: "💺",
  ac: "🎁",
  swc: "🔧",
};

const SKU_LIST_COLLAPSED_STORAGE_KEY = "container-planning-sku-list-collapsed";
const TIMELINE_CACHE_KEY = "container-timeline:data:v2";

function updateTimelineColorCache(containerId: string, calendarColor: string | null) {
  try {
    const raw = window.sessionStorage.getItem(TIMELINE_CACHE_KEY);
    if (!raw) return;
    const cached = JSON.parse(raw) as { containers?: Array<{ id?: unknown; calendarColor?: string | null }>; cachedAt?: number };
    if (!Array.isArray(cached.containers) || typeof cached.cachedAt !== "number") return;
    cached.containers = cached.containers.map((container) =>
      String(container.id ?? "") === containerId ? { ...container, calendarColor } : container
    );
    window.sessionStorage.setItem(TIMELINE_CACHE_KEY, JSON.stringify(cached));
  } catch {
    // A fresh Timeline API request remains the fallback when session storage is unavailable.
  }
}

// SKU Master's category for each SKU this page has seen: from the container
// list (every line carries it) and from the SKU Master lookup that runs when
// a SKU is typed. The tag on a line used to be guessed from the SKU text
// alone, and the guess for anything it did not recognise was Seat Cover, so
// an Accessories SKU read SC (CA-LP-15-L-01-BK-1TO, 2026-12-18).
const productKeyBySku = new Map<string, ContainerProductKey>();

function rememberProductKey(sku: string, categoryCode: string | null | undefined) {
  const key = String(categoryCode ?? "").trim().toLowerCase();
  if (key in productBadgeClasses) productKeyBySku.set(sku.trim().toUpperCase(), key as ContainerProductKey);
}

// SKU Master's spelling of each SKU this page has read, by the SKU in upper
// case. The SKU fields upper-case what is typed, and nearly every master SKU
// is upper case, but one stored under a name ("Seat Cover Repackage Box -
// Black (69*12*59 cm)") has to be sent back as stored (planning team,
// 2026-12-22).
const storedSkuByUpper = new Map<string, string>();

function rememberStoredSku(sku: string) {
  const stored = sku.trim();
  if (stored) storedSkuByUpper.set(stored.toUpperCase(), stored);
}

function storedSku(sku: string): string {
  const key = sku.trim().toUpperCase();
  return storedSkuByUpper.get(key) ?? key;
}

function inferProductKey(sku: string): ContainerProductKey {
  const known = productKeyBySku.get(sku.trim().toUpperCase());
  if (known) return known;
  // Only a SKU that is not in SKU Master (yet) is read from its text.
  const matchedSku = mockSkus.find((item) => item.id === sku);
  if (matchedSku) return matchedSku.product;
  const normalized = sku.toUpperCase();
  if (isSteeringWheelSku(normalized)) return "swc";
  if (normalized.startsWith("CC") || isCarCoverSku(normalized)) return "cc";
  if (normalized.startsWith("CA-FM")) return "fm";
  return "sc";
}

function getContainerProducts(container: MockContainer): Set<ContainerProductKey> {
  const products = new Set<ContainerProductKey>();
  for (const item of container.items) {
    products.add(inferProductKey(item.sku));
  }
  if (products.size === 0) {
    const normalizedNumber = container.number.toUpperCase();
    if (normalizedNumber.includes("FLOOR") || normalizedNumber.includes("-FM")) products.add("fm");
    else if (normalizedNumber.includes("SEAT") || normalizedNumber.includes("-SC")) products.add("sc");
    else if (normalizedNumber.includes("COVER") || normalizedNumber.includes("-CC")) products.add("cc");
  }
  return products;
}

/** Whether a container belongs under a product chip. Its own product type
 *  setting decides; one that has none yet (an empty container from before the
 *  setting existed) falls back to the old guess from its SKUs and number. */
function containerMatchesProduct(container: MockContainer, product: ContainerProductKey): boolean {
  const productTypes = normalizeContainerProductTypes(container.productTypes);
  if (productTypes.length > 0) return productTypes.includes(product.toUpperCase() as ContainerProductType);
  return getContainerProducts(container).has(product);
}

function formatNumber(value: number) {
  return new Intl.NumberFormat("en-US").format(value);
}

function normalizeContainerStatus(status: string): ContainerStatus {
  const normalized = status.toLowerCase().replace(/_/g, "-");
  // Cancelled in Workbench: listed with the completed ones and locked like
  // them; its label is Workbench's ("Cancelled").
  if (normalized === "cancelled") return "complete";
  if (normalized === "complete" || normalized === "completed" || normalized === "received-complete") {
    return "complete";
  }
  if (normalized === "final-list-sent" || normalized === "final" || normalized === "sent" || normalized === "packing-received") {
    return "final-list-sent";
  }
  if (
    normalized === "packing-list-received" ||
    normalized === "packing-list" ||
    normalized === "shipped" ||
    normalized === "received"
  ) {
    return "packing-list-received";
  }
  return "draft";
}

function mapApiContainer(container: ApiContainer): MockContainer {
  for (const item of container.items ?? []) {
    rememberProductKey(item.sku, item.categoryCode);
    rememberStoredSku(item.sku);
  }
  return {
    id: container.id,
    number: container.containerNumber,
    poNumbers: [],
    eta: container.etaDate ?? "",
    estLoadingDate: container.estLoadingDate ?? undefined,
    etdNgbDate: container.etdNgbDate ?? undefined,
    etaLaxLgbDate: container.etaLaxLgbDate ?? undefined,
    confirmedDate: container.confirmedDate ?? null,
    confirmedTime: container.confirmedTime ?? null,
    status: normalizeContainerStatus(container.status),
    workbenchStatus: container.workbenchStatus ?? null,
    calendarColor: container.calendarColor,
    packingListFileId: container.packingListFileId,
    packingListFileName: container.packingListFileName,
    cbmCapacity: container.cbmCapacity || 80,
    factory: container.factoryName ?? "",
    origin: container.origin ?? "",
    destination: container.destWarehouse ?? "",
    note: container.note ?? "",
    productTypes: normalizeContainerProductTypes(container.productTypes),
    heldProductTypes: normalizeContainerProductTypes(container.heldProductTypes),
    items: (container.items ?? []).map((item) => ({
      id: item.id,
      sku: item.sku,
      qty: Number(item.qty ?? 0),
      cbm: Number(item.cbm ?? 0),
      skuMemo: item.skuMemo ?? undefined,
      categoryCode: item.categoryCode ?? null,
      remainingStockQty: item.remainingStockQty ?? 0,
      allocations: (item.allocations ?? []).map((allocation) => ({
        ...allocation,
        qty: Number(allocation.qty ?? 0),
        cbm: Number(allocation.cbm ?? 0),
      })),
    })),
  };
}

function parseNumberCell(value: unknown) {
  const parsed = Number.parseFloat(String(value ?? "").replace(/,/g, "").trim());
  return Number.isFinite(parsed) ? parsed : 0;
}

function todayLabel() {
  return new Date().toISOString().slice(0, 10);
}

function safeFilePart(value: string) {
  return value.trim().replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, "_") || "container";
}

function safeExcelFilename(value: string) {
  return value.trim().replace(/[\\/:*?"<>|]+/g, "-") || "containers";
}

function parseContainerSequence(value: string) {
  const match = value.match(/\d+/);
  return match ? Number.parseInt(match[0], 10) : Number.MAX_SAFE_INTEGER;
}

function compareContainersForExport(a: MockContainer, b: MockContainer) {
  const bySequence = parseContainerSequence(a.number) - parseContainerSequence(b.number);
  if (bySequence !== 0) return bySequence;
  return a.number.localeCompare(b.number);
}

function formatExportDate(dateValue: string) {
  const [year, month, day] = dateValue.split("-").map((part) => Number.parseInt(part, 10));
  if (!year || !month || !day) return todayLabel().replace(/-/g, ".");
  return `${month}.${String(day).padStart(2, "0")}.${year}`;
}

function detectImportFormat(rows: unknown[][]): "packing-list" | "final-order" | "template" {
  const firstCell = String(rows[0]?.[0] ?? "").trim();
  const lastCell = String(rows[0]?.[(rows[0] as unknown[]).length - 1] ?? "").trim();
  if (firstCell === "Container") return "packing-list";
  if (firstCell === "Master SKU" && lastCell === "Remaining Stock") return "final-order";
  return "template";
}

export function ContainerPlanningPage() {
  const { pick } = useI18n();
  const { data: session } = useSession();
  const { can } = usePermissions();
  const canEditContainers = can("container-planning", "edit");
  const canDeleteContainers = can("container-planning", "delete");
  // Writing a Demand Planning tab is that page's permission, not this one's —
  // the tab API checks demand-planning.edit regardless of what is offered here.
  const canEditDemandPlanning = can("demand-planning", "edit");
  const searchParams = useSearchParams();
  const targetContainerId = searchParams.get("containerId");
  const targetSku = searchParams.get("sku")?.trim().toUpperCase() ?? "";

  const [containers, setContainers] = useState<MockContainer[]>([]);
  const [scenarioTabs, setScenarioTabs] = useState<ScenarioSummary[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(targetContainerId);
  const [loadingContainers, setLoadingContainers] = useState(true);
  const [containersError, setContainersError] = useState<string | null>(null);
  const [warehouses, setWarehouses] = useState<WarehouseOption[]>([]);
  const [loadingWarehouses, setLoadingWarehouses] = useState(true);
  const [factories, setFactories] = useState<FactoryOption[]>([]);
  const [isFormOpen, setIsFormOpen] = useState(() => searchParams.get("action") === "add");
  const [editingContainerId, setEditingContainerId] = useState<string | null>(null);
  const [savingContainer, setSavingContainer] = useState(false);
  const [statusModalContainerId, setStatusModalContainerId] = useState<string | null>(null);
  const [bulkStatusModalOpen, setBulkStatusModalOpen] = useState(false);
  const [availableStockContainerId, setAvailableStockContainerId] = useState<string | null>(null);
  const [form, setForm] = useState<ContainerFormState>(defaultFormState);
  const [draftItems, setDraftItems] = useState<ContainerItem[]>([]);
  const [skuInput, setSkuInput] = useState("");
  const [qtyInput, setQtyInput] = useState("");
  const [cbmInput, setCbmInput] = useState("");
  const [memoInput, setMemoInput] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [query, setQuery] = useState(() => searchParams.get("q") ?? "");
  const [statusFilter, setStatusFilter] = useState<Set<ContainerStatus>>(() => {
    const s = searchParams.get("status");
    if (!s) return new Set();
    const valid: ContainerStatus[] = ["packing-list-received", "final-list-sent", "draft", "complete"];
    const parsed = s.split(",").filter((v): v is ContainerStatus => valid.includes(v as ContainerStatus));
    return new Set(parsed);
  });
  const [productFilter, setProductFilter] = useState<PlanningProductFilter>(() => {
    if (targetContainerId) return null;
    const p = searchParams.get("product");
    if (p === "all") return null;
    if (p === "sc" || p === "cc" || p === "fm" || p === "swc" || p === "ac" || p === "empty") return p;
    return "fm";
  });
  const [containerListTab, setContainerListTab] = useState<ContainerListTab>(() => {
    const s = searchParams.get("status");
    if (s) {
      const parts = s.split(",");
      if (parts.length === 1 && parts[0] === "complete") return "completed";
    }
    return "active";
  });
  const [inlineSkuDrafts, setInlineSkuDrafts] = useState<Record<string, InlineSkuDraft | undefined>>({});
  const [inlineEditDrafts, setInlineEditDrafts] = useState<Record<string, InlineEditDraft | undefined>>({});
  const [skuListCollapsed, setSkuListCollapsed] = useState<boolean | null>(() => (targetSku ? false : null));
  const [summaryCollapsed, setSummaryCollapsed] = useState(true);
  const [exportContainerIds, setExportContainerIds] = useState<string[]>([]);
  const [containerListSort, setContainerListSort] = useState<{
    key: ContainerListSortKey;
    direction: ContainerListSortDirection;
  }>({ key: "date", direction: "asc" });

  useEffect(() => {
    if (targetSku) return;

    const timeoutId = window.setTimeout(() => {
      setSkuListCollapsed(window.localStorage.getItem(SKU_LIST_COLLAPSED_STORAGE_KEY) === "true");
    }, 0);
    return () => window.clearTimeout(timeoutId);
  }, [targetSku]);

  useEffect(() => {
    if (skuListCollapsed === null) return;
    window.localStorage.setItem(SKU_LIST_COLLAPSED_STORAGE_KEY, String(skuListCollapsed));
  }, [skuListCollapsed]);

  const totalUnits = containers.reduce(
    (sum, container) => sum + container.items.reduce((inner, item) => inner + item.qty, 0),
    0
  );
  const totalCbm = containers.reduce(
    (sum, container) =>
      sum + container.items.reduce((inner, item) => inner + item.qty * item.cbm, 0),
    0
  );
  const activeContainers = containers.filter((container) => container.status !== "complete").length;
  const completedContainers = containers.length - activeContainers;

  const { thisMonthInbound, nextMonthInbound } = useMemo(() => {
    const now = new Date();
    const thisY = now.getFullYear(), thisM = now.getMonth();
    const nextM = thisM === 11 ? 0 : thisM + 1;
    const nextY = thisM === 11 ? thisY + 1 : thisY;
    let thisCount = 0, nextCount = 0;
    for (const c of containers) {
      if (!c.eta) continue;
      const d = new Date(c.eta);
      if (d.getFullYear() === thisY && d.getMonth() === thisM) thisCount++;
      else if (d.getFullYear() === nextY && d.getMonth() === nextM) nextCount++;
    }
    return { thisMonthInbound: thisCount, nextMonthInbound: nextCount };
  }, [containers]);
  const timelineHref = useMemo(() => {
    const params = new URLSearchParams();
    if (query) params.set("q", query);
    if (productFilter) params.set("product", productFilter);
    const statusStr = [...statusFilter].join(",");
    if (statusStr) params.set("status", statusStr);
    const qs = params.toString();
    return `/planning/container-timeline${qs ? `?${qs}` : ""}`;
  }, [query, productFilter, statusFilter]);

  const filteredContainers = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    const filtered = containers.filter((container) => {
      if (normalizedQuery) {
        if (/^\d+$/.test(normalizedQuery)) {
          return container.number.toLowerCase().includes(normalizedQuery);
        }

        const matchesContainerDetails = [
          container.number,
          container.destination,
          container.factory,
          container.note,
          container.eta,
        ]
          .join(" ")
          .toLowerCase()
          .includes(normalizedQuery);
        const matchesExactSku = container.items.some(
          (item) => item.sku.trim().toLowerCase() === normalizedQuery,
        );
        return matchesContainerDetails || matchesExactSku;
      }

      if (containerListTab === "active" && container.status === "complete") return false;
      if (containerListTab === "completed" && container.status !== "complete") return false;
      if (statusFilter.size > 0 && !statusFilter.has(container.status)) return false;
      if (productFilter === "empty") return container.items.length === 0;
      if (productFilter && !containerMatchesProduct(container, productFilter)) return false;
      return true;
    });
    return filtered.sort((left, right) => {
      let result = 0;
      if (containerListSort.key === "name") {
        result = left.number.localeCompare(right.number, undefined, { numeric: true, sensitivity: "base" });
      } else {
        if (!left.eta && !right.eta) result = left.number.localeCompare(right.number, undefined, { numeric: true });
        else if (!left.eta) return 1;
        else if (!right.eta) return -1;
        else result = left.eta.localeCompare(right.eta);
      }
      return containerListSort.direction === "asc" ? result : -result;
    });
  }, [containerListSort, containerListTab, containers, query, statusFilter, productFilter]);
  const selectedContainer = containers.find((container) => container.id === expandedId) ?? null;
  const selectedExportContainers = useMemo(
    () => exportContainerIds
      .map((id) => containers.find((container) => container.id === id))
      .filter((container): container is MockContainer => Boolean(container))
      .sort(compareContainersForExport),
    [containers, exportContainerIds]
  );
  const warehouseNameByCode = useMemo(
    () => new Map(warehouses.map((warehouse) => [warehouse.warehouseCode, warehouse.warehouseName])),
    [warehouses]
  );
  const draftCbm = draftItems.reduce((sum, item) => sum + item.qty * item.cbm, 0);
  const draftQty = draftItems.reduce((sum, item) => sum + item.qty, 0);
  const cbmCapacity = Number.parseFloat(form.cbmCapacity) || 80;

  function toggleExportContainer(containerId: string, checked: boolean) {
    setExportContainerIds((current) => {
      const next = new Set(current);
      if (checked) next.add(containerId);
      else next.delete(containerId);
      return [...next];
    });
  }

  function toggleVisibleExportContainers(checked: boolean) {
    const visibleIds = filteredContainers.map((container) => container.id);
    setExportContainerIds((current) => {
      const next = new Set(current);
      for (const id of visibleIds) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return [...next];
    });
  }

  function selectContainer(container: MockContainer) {
    setExpandedId(container.id);
    setIsFormOpen(false);
  }

  async function fetchContainers() {
    setLoadingContainers(true);
    setContainersError(null);
    try {
      const params = new URLSearchParams({
        includeReceived: "true",
        includeDetails: "true",
      });
      const response = await fetch(apiPath(`/api/containers?${params.toString()}`), {
        cache: "no-store",
      });
      const json = await response.json();

      if (!json.success) {
        throw new Error(json.error ?? "Failed to fetch containers");
      }

      const nextContainers = (json.data as ApiContainer[]).map(mapApiContainer);
      setContainers(nextContainers);
      setExpandedId((current) => {
        const currentContainer = current
          ? nextContainers.find((container) => container.id === current)
          : null;
        if (
          currentContainer
          && (containerListTab === "active"
            ? currentContainer.status !== "complete"
            : currentContainer.status === "complete")
        ) {
          return currentContainer.id;
        }
        const targetContainer = targetContainerId
          ? nextContainers.find((container) => container.id === targetContainerId)
          : null;
        if (targetContainer) {
          setContainerListTab(targetContainer.status === "complete" ? "completed" : "active");
          return targetContainer.id;
        }
        return nextContainers.find((container) => container.status !== "complete")?.id ?? nextContainers[0]?.id ?? null;
      });
    } catch (error) {
      setContainersError(error instanceof Error ? error.message : "Failed to fetch containers");
      setContainers([]);
      setExpandedId(null);
    } finally {
      setLoadingContainers(false);
    }
  }

  async function fetchWarehouses() {
    setLoadingWarehouses(true);
    try {
      const response = await fetch(apiPath("/api/warehouses?active=true"), { cache: "no-store" });
      const json = await response.json();

      if (json.success) {
        setWarehouses((json.data as WarehouseOption[]).filter((warehouse) => warehouse.isActive));
      } else {
        setWarehouses([]);
      }
    } catch {
      setWarehouses([]);
    } finally {
      setLoadingWarehouses(false);
    }
  }

  async function fetchFactories() {
    try {
      const response = await fetch(apiPath("/api/factories?active=true"), { cache: "no-store" });
      const json = await response.json();
      if (json.success) setFactories(json.data as FactoryOption[]);
    } catch {
      setFactories([]);
    }
  }

  async function upsertFactoryIfNew(name: string) {
    const trimmed = name.trim();
    if (!trimmed) return;
    if (factories.some((f) => f.factoryName.toLowerCase() === trimmed.toLowerCase())) return;
    try {
      const response = await fetch(apiPath("/api/factories"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ factoryName: trimmed }),
      });
      const json = await response.json();
      if (json.success) await fetchFactories();
    } catch {
      // silently ignore â€" factory field still holds the typed value
    }
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void fetchContainers();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Product changes intentionally reload the container list from the API.
  }, [productFilter]);

  useEffect(() => {
    queueMicrotask(() => {
      void fetchWarehouses();
      void fetchFactories();
    });
  }, []);

  // The Demand Planning tabs an Import can be aimed at. A failure here is not
  // worth a toast: the Import menu simply offers Live on its own, which is what
  // this page did before tabs existed.
  useEffect(() => {
    if (!canEditDemandPlanning) return;
    let cancelled = false;
    queueMicrotask(() => {
      void ScenarioApi.list()
        .then((tabs) => { if (!cancelled) setScenarioTabs(tabs); })
        .catch(() => {});
    });
    return () => { cancelled = true; };
  }, [canEditDemandPlanning]);

  /** Live first, then every tab the caller may actually write to. */
  const importTargets = useMemo<ImportTarget[]>(() => [
    { id: null, name: pick("Live (실제 계획)", "Live (real plan)") },
    ...(canEditDemandPlanning
      ? scenarioTabs.filter((tab) => tab.can_edit).map((tab) => ({ id: tab.id, name: tab.name }))
      : []),
  ], [canEditDemandPlanning, pick, scenarioTabs]);

  /** One entry point for the Import menu: Live keeps the original path, a tab
   *  goes to that tab's overlay. */
  async function importItemsIntoTarget(containerId: string, file: File, target: ImportTarget) {
    if (target.id === null) {
      await importContainerItems(containerId, file);
      return;
    }
    await importContainerItemsIntoScenario(containerId, file, { ...target, id: target.id });
  }

  function getDefaultWarehouseCode(list: WarehouseOption[]): string {
    const primary = list.find(
      (w) => w.warehouseCode === "Fullerton Primary" || w.warehouseName === "Fullerton Primary"
    );
    if (primary) return primary.warehouseCode;
    const fullerton = list.find(
      (w) => w.warehouseCode.toLowerCase().includes("fullerton") || w.warehouseName.toLowerCase().includes("fullerton")
    );
    return fullerton?.warehouseCode ?? list[0]?.warehouseCode ?? "";
  }

  useEffect(() => {
    if (!isFormOpen || form.destination || !warehouses[0]) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setForm((current) => ({ ...current, destination: getDefaultWarehouseCode(warehouses) }));
  }, [form.destination, isFormOpen, warehouses]);

  function openForm() {
    setEditingContainerId(null);
    setForm({
      ...defaultFormState,
      destination: getDefaultWarehouseCode(warehouses),
      // Opened from a product's chip, the new container starts on that product.
      productTypes: productFilter && productFilter !== "empty"
        ? normalizeContainerProductTypes([productFilter])
        : [],
    });
    setDraftItems([]);
    setSkuInput("");
    setQtyInput("");
    setCbmInput("");
    setFormError(null);
    setIsFormOpen(true);
  }

  function closeForm() {
    setIsFormOpen(false);
    setEditingContainerId(null);
    setFormError(null);
  }

  function openEditForm(container: MockContainer) {
    if (container.status === "complete") return;
    setExpandedId(container.id);
    setEditingContainerId(container.id);
    setForm({
      number: container.number,
      eta: container.eta || offsetContainerDate(container.etaLaxLgbDate ?? "", 7),
      estLoading: container.estLoadingDate || offsetContainerDate(container.etdNgbDate ?? "", -7),
      etdNgb: container.etdNgbDate ?? "",
      etaLaxLgb: container.etaLaxLgbDate ?? "",
      status: container.status,
      cbmCapacity: String(container.cbmCapacity || 80),
      factory: container.factory,
      destination: container.destination,
      note: container.note ?? "",
      productTypes: normalizeContainerProductTypes(container.productTypes),
    });
    setDraftItems(container.items.map((item) => ({ ...item })));
    setSkuInput("");
    setQtyInput("");
    setCbmInput("");
    setFormError(null);
    setIsFormOpen(true);
  }

  function updateForm<K extends keyof ContainerFormState>(key: K, value: ContainerFormState[K]) {
    setForm((current) => {
      const next = { ...current, [key]: value };
      if (key === "etdNgb") {
        next.estLoading = offsetContainerDate(String(value), -7);
      } else if (key === "etaLaxLgb") {
        next.eta = offsetContainerDate(String(value), 7);
      }
      return next;
    });
  }

  function toggleContainerListSort(key: ContainerListSortKey) {
    setContainerListSort((current) => ({
      key,
      direction: current.key === key && current.direction === "asc" ? "desc" : "asc",
    }));
  }

  async function lookupSkuMaster(masterSku: string): Promise<SkuMasterLookup | null> {
    const sku = masterSku.trim().toUpperCase();
    if (!sku) return null;

    try {
      const response = await fetch(apiPath(`/api/planning/sku-master?masterSku=${encodeURIComponent(sku)}`), {
        cache: "no-store",
      });
      const json = await response.json();
      const found = response.ok && json.success ? (json.data as SkuMasterLookup) : null;
      if (found) {
        rememberProductKey(sku, found.categoryCode);
        rememberStoredSku(found.masterSku);
      }
      return found;
    } catch {
      return null;
    }
  }

  // An Inactive SKU can still be put in a container, but it is not on the
  // Demand Planning grid, so its quantity and CBM count nowhere there. Say so
  // when one is added (planning team, 2026-12-04). A warning, not a block. The
  // toast id keeps the lookup on leaving the SKU field and the one on Save
  // from stacking two for the same SKU.
  function warnIfInactive(found: SkuMasterLookup[]) {
    const inactive = [...new Set(found.filter((item) => item.status === "inactive").map((item) => item.masterSku))];
    if (inactive.length === 0) return;
    const list = inactive.length > 10 ? `${inactive.slice(0, 10).join(", ")} +${inactive.length - 10}` : inactive.join(", ");
    toast.warning(
      pick(
        `SKU Master에서 Inactive 상태인 SKU입니다: ${list}. 컨테이너에 추가되지만 Demand Planning에는 표시되지 않습니다.`,
        `Inactive in SKU Master: ${list}. It is added to the container, but it does not show on Demand Planning.`,
      ),
      { id: `inactive-sku:${inactive.join(",")}`, duration: 10000 },
    );
  }

  async function updateSkuMasterCbm(masterSku: string, cbm: number): Promise<string | null> {
    if (!can("sku-master", "edit")) {
      return pick("이 작업을 수행할 권한이 없습니다.", "You don't have permission to perform this action.");
    }
    const sku = storedSku(masterSku);
    if (!sku) return "Master SKU is required.";
    if (!Number.isFinite(cbm) || cbm <= 0) return "CBM must be greater than 0.";

    try {
      const response = await fetch(apiPath("/api/planning/sku-master"), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          masterSku: sku,
          cbmPerUnit: cbm,
        }),
      });
      const json = await response.json();

      if (!response.ok || !json.success) {
        return json.error ?? `Failed to update SKU master CBM for ${sku}`;
      }

      return null;
    } catch {
      return `Failed to update SKU master CBM for ${sku}`;
    }
  }

  async function validateContainerSkus(items: Array<{ sku: string }>) {
    const distinctSkus = [...new Set(items.map((item) => item.sku.trim().toUpperCase()).filter(Boolean))];
    const results = await Promise.all(
      distinctSkus.map(async (sku) => ((await lookupSkuMaster(sku)) ? null : sku))
    );
    return results.filter((sku): sku is string => Boolean(sku));
  }

  async function fillCreateSkuCbm() {
    const sku = skuInput.trim().toUpperCase();
    if (!sku) return;

    const found = await lookupSkuMaster(sku);
    if (!found) {
      setSkuInput(sku);
      setCbmInput("");
      setFormError(`SKU not found in SKU Master: ${sku}`);
      return;
    }

    setSkuInput(found.masterSku);
    setCbmInput(found.cbmPerUnit ? String(found.cbmPerUnit) : "");
    setFormError(null);
    warnIfInactive([found]);
  }

  async function updateCreateSkuCbm() {
    const sku = skuInput.trim().toUpperCase();
    const cbm = Number.parseFloat(cbmInput);
    if (!sku || !cbmInput) return;

    const error = await updateSkuMasterCbm(sku, cbm);
    setFormError(error);
  }

  async function addSkuToDraft() {
    if (editingContainerId && form.status !== "draft" && form.status !== "final-list-sent") {
      setFormError("SKU add/delete is available only while the container is Draft or Packing List.");
      return;
    }

    const sku = skuInput.trim().toUpperCase();
    const qty = Number.parseInt(qtyInput, 10);

    if (!sku) {
      setFormError("Please enter a Master SKU.");
      return;
    }

    const found = await lookupSkuMaster(sku);
    if (!found) {
      setFormError(`SKU not found in SKU Master: ${sku}`);
      return;
    }

    const cbm = cbmInput ? Number.parseFloat(cbmInput) : found.cbmPerUnit;

    if (!Number.isFinite(qty) || qty <= 0) {
      setFormError("Quantity must be at least 1.");
      return;
    }

    if (!Number.isFinite(cbm) || cbm <= 0) {
      setFormError("CBM must be greater than 0.");
      return;
    }

    const cbmUpdateError = await updateSkuMasterCbm(found.masterSku, cbm);
    if (cbmUpdateError) {
      setFormError(cbmUpdateError);
      return;
    }

    warnIfInactive([found]);
    const memo = memoInput.trim();
    setDraftItems((items) => {
      const existing = items.find((item) => item.sku === found.masterSku);
      if (existing) {
        return items.map((item) =>
          item.sku === found.masterSku ? { ...item, qty: item.qty + qty, cbm, skuMemo: memo || item.skuMemo } : item
        );
      }
      return [...items, { sku: found.masterSku, qty, cbm, skuMemo: memo || undefined }];
    });
    setSkuInput("");
    setQtyInput("");
    setCbmInput("");
    setMemoInput("");
    setFormError(null);
  }

  async function removeDraftItem(sku: string) {
    if (!can("container-planning", "delete")) {
      toast.error(pick("이 작업을 수행할 권한이 없습니다.", "You don't have permission to perform this action."));
      return;
    }
    if (editingContainerId && form.status !== "draft" && form.status !== "final-list-sent") return;
    const itemToDelete = draftItems.find((item) => item.sku === sku);
    const allocationCount = itemToDelete?.allocations?.length ?? 0;
    const deletePrompt = allocationCount > 0
      ? pick(`${sku}에 배정된 Remain Stock ${allocationCount}건이 있습니다.\n\nSKU를 삭제하고 배정된 Remain Stock을 해제하시겠습니까?`, `${sku} has ${allocationCount} allocated Remain Stock record(s).\n\nDelete the SKU and release its allocated Remain Stock?`)
      : pick(`이 컨테이너에서 ${sku}를 삭제하시겠습니까?`, `Delete ${sku} from this container?`);
    if (editingContainerId && !window.confirm(deletePrompt)) return;

    if (editingContainerId && itemToDelete?.id && /^\d+$/.test(itemToDelete.id)) {
      try {
        const response = await fetch(apiPath(`/api/planning/containers/items/${encodeURIComponent(itemToDelete.id)}`), {
          method: "DELETE",
        });
        const json = await response.json();

        if (!response.ok || !json.success) {
          if (response.status === 403) {
            toast.error(pick("이 작업을 수행할 권한이 없습니다.", "You don't have permission to perform this action."));
            return;
          }
          throw new Error(json.error ?? pick(`${sku} 삭제에 실패했습니다.`, `Failed to delete ${sku}.`));
        }

        await fetchContainers();
        setExpandedId(editingContainerId);
      } catch (error) {
        setFormError(error instanceof Error ? error.message : pick("SKU 삭제에 실패했습니다.", "Failed to delete SKU."));
        return;
      }
    }

    setDraftItems((items) => items.filter((item) => item.sku !== sku));
    setFormError(null);
  }

  async function removeDraftItems(skus: string[]) {
    if (!can("container-planning", "delete")) {
      toast.error(pick("이 작업을 수행할 권한이 없습니다.", "You don't have permission to perform this action."));
      return false;
    }
    const skuSet = new Set(skus);
    if (skuSet.size === 0) return false;
    if (editingContainerId && form.status !== "draft" && form.status !== "final-list-sent") return false;

    const allocatedSkus = draftItems
      .filter((item) => skuSet.has(item.sku) && item.allocations?.length)
      .map((item) => item.sku);

    if (editingContainerId) {
      const deletePrompt = allocatedSkus.length > 0
        ? pick(`선택한 SKU ${skuSet.size}개를 이 컨테이너에서 삭제하시겠습니까?\n\n다음 SKU의 배정된 Remain Stock도 해제됩니다: ${allocatedSkus.join(", ")}`, `Delete ${skuSet.size} selected SKU(s) from this container?\n\nAllocated Remain Stock will also be released for: ${allocatedSkus.join(", ")}`)
        : pick(`선택한 SKU ${skuSet.size}개를 이 컨테이너에서 삭제하시겠습니까?`, `Delete ${skuSet.size} selected SKU(s) from this container now?`);
      if (!window.confirm(deletePrompt)) {
        return false;
      }

      const selectedItems = draftItems.filter((item) => skuSet.has(item.sku));
      const savedItems = selectedItems.filter((item) => item.id && /^\d+$/.test(item.id));

      try {
        // One request for the whole selection. Workbench refuses a container
        // while any SKU it does not have is still in it, so such SKUs can
        // only be taken out together: one request per SKU, each was refused.
        if (savedItems.length > 0) {
          const ids = savedItems.map((item) => item.id!).join(",");
          const response = await fetch(apiPath(`/api/planning/containers/items?ids=${encodeURIComponent(ids)}`), {
            method: "DELETE",
          });
          const json = await response.json();

          if (!response.ok || !json.success) {
            if (response.status === 403) {
              toast.error(pick("이 작업을 수행할 권한이 없습니다.", "You don't have permission to perform this action."));
              return false;
            }
            throw new Error(json.error ?? pick("선택한 SKU 삭제에 실패했습니다.", "Failed to delete selected SKUs."));
          }
        }

        await fetchContainers();
        setExpandedId(editingContainerId);
      } catch (error) {
        setFormError(error instanceof Error ? error.message : pick("선택한 SKU 삭제에 실패했습니다.", "Failed to delete selected SKUs."));
        return false;
      }
    } else {
      if (!window.confirm(pick(`선택한 SKU ${skuSet.size}개를 삭제하시겠습니까?`, `Delete ${skuSet.size} selected SKU(s)?`))) {
        return false;
      }
    }

    setDraftItems((items) => items.filter((item) => !skuSet.has(item.sku)));
    setFormError(null);
    return true;
  }

  async function saveContainer() {
    const requiredAction = editingContainerId ? "edit" : "create";
    if (!can("container-planning", requiredAction)) {
      toast.error(pick("이 작업을 수행할 권한이 없습니다.", "You don't have permission to perform this action."));
      return;
    }
    const number = form.number.trim();
    const eta = form.eta.trim();

    if (!number) {
      setFormError(pick("컨테이너 번호를 입력하세요.", "Please enter a container number."));
      return;
    }

    if (!eta) {
      setFormError(pick("ETA를 선택하세요.", "Please select an ETA."));
      return;
    }

    // Required on a new container only. One made before the setting existed
    // can still be edited without it, and keeps showing on every product
    // until someone sets it.
    if (!editingContainerId && form.productTypes.length === 0) {
      setFormError(pick("제품군을 하나 이상 선택하세요.", "Please select at least one product type."));
      return;
    }

    setSavingContainer(true);
    try {
      const missingSkus = await validateContainerSkus(draftItems);
      if (missingSkus.length > 0) {
        setFormError(pick(`컨테이너를 저장할 수 없습니다. SKU 마스터에서 찾을 수 없는 SKU: ${missingSkus.join(", ")}`, `Cannot save container. SKU not found in SKU Master: ${missingSkus.join(", ")}`));
        return;
      }

      const newContainer: MockContainer = {
        id: editingContainerId ?? "",
        number,
        poNumbers: [],
        eta,
        estLoadingDate: form.estLoading || undefined,
        etdNgbDate: form.etdNgb || undefined,
        etaLaxLgbDate: form.etaLaxLgb || undefined,
        status: form.status,
        cbmCapacity,
        factory: form.factory.trim() || "Unassigned Factory",
        destination: form.destination,
        note: form.note.trim(),
        items: draftItems,
      };

      if (editingContainerId) {
        if (!window.confirm(pick("컨테이너 상세 정보와 모든 SKU 정보를 저장하시겠습니까? 모든 SKU를 업데이트하므로 시간이 조금 더 걸릴 수 있습니다.", "Save Container Details and all SKU information? Updating every SKU may take a little longer."))) {
          return;
        }

        const response = await fetch(apiPath(`/api/containers?id=${encodeURIComponent(editingContainerId)}`), {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            number: newContainer.number,
            eta: newContainer.eta,
            estLoading: newContainer.estLoadingDate ?? "",
            etdNgb: newContainer.etdNgbDate ?? "",
            etaLaxLgb: newContainer.etaLaxLgbDate ?? "",
            cbmCapacity: newContainer.cbmCapacity,
            factory: newContainer.factory,
            destination: newContainer.destination,
            note: newContainer.note,
            productTypes: form.productTypes,
            items: newContainer.items,
          }),
        });
        const json = await response.json();
        if (response.ok && json.success) warnIfNotInWorkbench(json.data, pick);

        if (!response.ok || !json.success) {
          if (response.status === 403) {
            toast.error(pick("이 작업을 수행할 권한이 없습니다.", "You don't have permission to perform this action."));
          } else {
            setFormError(json.error ?? pick("컨테이너 저장에 실패했습니다.", "Failed to save container."));
          }
          return;
        }

        await fetchContainers();
        setExpandedId(editingContainerId);
        closeForm();
        return;
      }

      const response = await fetch(apiPath("/api/containers"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          number: newContainer.number,
          eta: newContainer.eta,
          estLoading: newContainer.estLoadingDate ?? "",
          etdNgb: newContainer.etdNgbDate ?? "",
          etaLaxLgb: newContainer.etaLaxLgbDate ?? "",
          cbmCapacity: newContainer.cbmCapacity,
          factory: newContainer.factory,
          destination: newContainer.destination,
          note: newContainer.note,
          productTypes: form.productTypes,
          items: newContainer.items,
        }),
      });
      const json = await response.json();
      if (response.ok && json.success) warnIfNotInWorkbench(json.data, pick);

      if (!response.ok || !json.success) {
        if (response.status === 403) {
          toast.error(pick("이 작업을 수행할 권한이 없습니다.", "You don't have permission to perform this action."));
        } else {
          setFormError(json.error ?? pick("컨테이너 생성에 실패했습니다.", "Failed to create container."));
        }
        return;
      }

      await fetchContainers();
      setExpandedId(String(json.data.id));
      closeForm();
    } catch {
      setFormError(pick("컨테이너 저장에 실패했습니다.", "Failed to save container."));
    } finally {
      setSavingContainer(false);
    }
  }

  async function saveContainerDetails() {
    if (!editingContainerId) return;
    if (!can("container-planning", "edit")) {
      toast.error(pick("이 작업을 수행할 권한이 없습니다.", "You don't have permission to perform this action."));
      return;
    }
    const number = form.number.trim();
    const eta = form.eta.trim();
    if (!number) {
      setFormError(pick("컨테이너 번호를 입력하세요.", "Please enter a container number."));
      return;
    }
    if (!eta) {
      setFormError(pick("ETA를 선택하세요.", "Please select an ETA."));
      return;
    }
    if (!window.confirm(pick("컨테이너 상세 정보만 저장하시겠습니까? SKU 정보는 업데이트되지 않습니다.", "Save Container Details only? SKU information will not be updated."))) {
      return;
    }

    setSavingContainer(true);
    setFormError(null);
    try {
      const response = await fetch(
        apiPath(`/api/containers?id=${encodeURIComponent(editingContainerId)}&detailsOnly=true`),
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            number,
            eta,
            estLoading: form.estLoading,
            etdNgb: form.etdNgb,
            etaLaxLgb: form.etaLaxLgb,
            cbmCapacity,
            factory: form.factory.trim(),
            destination: form.destination,
            note: form.note.trim(),
            productTypes: form.productTypes,
          }),
        }
      );
      const json = await response.json();
      if (response.ok && json.success) warnIfNotInWorkbench(json.data, pick);

      if (!response.ok || !json.success) {
        if (response.status === 403) {
          toast.error(pick("이 작업을 수행할 권한이 없습니다.", "You don't have permission to perform this action."));
        } else {
          setFormError(json.error ?? pick("컨테이너 상세 정보 저장에 실패했습니다.", "Failed to save container details."));
        }
        return;
      }

      await fetchContainers();
      setExpandedId(editingContainerId);
      closeForm();
    } catch {
      setFormError(pick("컨테이너 상세 정보 저장에 실패했습니다.", "Failed to save container details."));
    } finally {
      setSavingContainer(false);
    }
  }

  async function deleteContainerItem(containerId: string, sku: string) {
    if (!can("container-planning", "delete")) {
      toast.error(pick("이 작업을 수행할 권한이 없습니다.", "You don't have permission to perform this action."));
      return;
    }
    const container = containers.find((item) => item.id === containerId);
    if (container?.status !== "draft" && container?.status !== "final-list-sent") return;
    const itemToDelete = container?.items.find((item) => item.sku === sku);
    const allocationCount = itemToDelete?.allocations?.length ?? 0;
    const deletePrompt = allocationCount > 0
      ? pick(`${sku}에 배정된 Remain Stock ${allocationCount}건이 있습니다.\n\nSKU를 삭제하고 배정된 Remain Stock을 해제하시겠습니까?`, `${sku} has ${allocationCount} allocated Remain Stock record(s).\n\nDelete the SKU and release its allocated Remain Stock?`)
      : pick(`${sku}를 삭제하시겠습니까?`, `Delete ${sku}?`);
    if (!window.confirm(deletePrompt)) return;

    if (itemToDelete?.id && /^\d+$/.test(itemToDelete.id)) {
      try {
        const response = await fetch(apiPath(`/api/planning/containers/items/${encodeURIComponent(itemToDelete.id)}`), {
          method: "DELETE",
        });
        const json = await response.json();

        if (!response.ok || !json.success) {
          toast.error(response.status === 403
            ? pick("이 작업을 수행할 권한이 없습니다.", "You don't have permission to perform this action.")
            : (json.error ?? pick(`${sku} 삭제에 실패했습니다.`, `Failed to delete ${sku}.`)));
          return;
        }

        await fetchContainers();
        setExpandedId(containerId);
      } catch {
        toast.error(pick(`${sku} 삭제에 실패했습니다.`, `Failed to delete ${sku}.`));
        return;
      }
    }

    setContainers((current) =>
      current.map((item) =>
        item.id === containerId
          ? { ...item, items: item.items.filter((line) => line.sku !== sku) }
          : item
      )
    );
  }

  async function changeContainerStatus(containerId: string, newStatus: ContainerStatus, packingListFile?: File): Promise<boolean> {
    if (!canEditContainers) {
      toast.error(pick("이 작업을 수행할 권한이 없습니다.", "You don't have permission to perform this action."));
      setStatusModalContainerId(null);
      return false;
    }
    const container = containers.find((entry) => entry.id === containerId);

    if (!container || container.status === newStatus) return false;

    if (newStatus === "packing-list-received" && !container.packingListFileId && !packingListFile) {
      toast.error(pick("Shipped 상태로 변경하려면 Packing List 파일을 첨부하세요.", "Attach a Packing List file before changing the status to Shipped."));
      return false;
    }

    if (!/^\d+$/.test(containerId)) {
      setContainers((current) =>
        current.map((entry) => entry.id === containerId ? { ...entry, status: newStatus } : entry)
      );
      setStatusModalContainerId(null);
      return true;
    }

    try {
      if (packingListFile) {
        const formData = new FormData();
        formData.append("file", packingListFile);
        const uploadResponse = await fetch(apiPath(`/api/containers/${encodeURIComponent(containerId)}/packing-list`), {
          method: "POST",
          body: formData,
        });
        const uploadJson = await uploadResponse.json().catch(() => null) as { success?: boolean; error?: string } | null;
        if (!uploadResponse.ok || !uploadJson?.success) {
          toast.error(uploadJson?.error ?? pick("Packing List 업로드에 실패했습니다.", "Failed to upload the Packing List."));
          return false;
        }
      }

      const response = await fetch(apiPath(`/api/containers?id=${encodeURIComponent(containerId)}`), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: newStatus }),
      });
      const json = await response.json();
      if (response.ok && json.success) warnIfNotInWorkbench(json.data, pick);

      if (!response.ok || !json.success) {
        toast.error(response.status === 403
          ? pick("이 작업을 수행할 권한이 없습니다.", "You don't have permission to perform this action.")
          : (json.error ?? pick("컨테이너 상태 변경에 실패했습니다.", "Failed to update container status.")));
        return false;
      }

      await fetchContainers();
      setExpandedId(containerId);
      setStatusModalContainerId(null);
      return true;
    } catch {
      toast.error(pick("컨테이너 상태 변경에 실패했습니다.", "Failed to update container status."));
      return false;
    }
  }

  async function deletePackingList(containerId: string): Promise<boolean> {
    if (!canEditContainers) {
      toast.error(pick("컨테이너 수정 권한이 필요합니다.", "Container edit access is required."));
      return false;
    }
    const container = containers.find((entry) => entry.id === containerId);
    if (!container?.packingListFileId) return false;
    if (container.status === "packing-list-received" || container.status === "complete") {
      toast.error(pick("Shipped 또는 입고 완료 상태에서는 Packing List를 삭제할 수 없습니다.", "The Packing List cannot be deleted after shipment."));
      return false;
    }
    if (!window.confirm(pick(`'${container.packingListFileName ?? "Packing List"}' 파일을 삭제할까요?`, `Delete '${container.packingListFileName ?? "Packing List"}'?`))) {
      return false;
    }

    try {
      const response = await fetch(apiPath(`/api/containers/${encodeURIComponent(containerId)}/packing-list`), {
        method: "DELETE",
      });
      const json = await response.json().catch(() => null) as { success?: boolean; error?: string } | null;
      if (!response.ok || !json?.success) {
        toast.error(json?.error ?? pick("Packing List 삭제에 실패했습니다.", "Failed to delete the Packing List."));
        return false;
      }
      await fetchContainers();
      setExpandedId(containerId);
      toast.success(pick("Packing List 파일을 삭제했습니다.", "Packing List deleted."));
      return true;
    } catch {
      toast.error(pick("Packing List 삭제에 실패했습니다.", "Failed to delete the Packing List."));
      return false;
    }
  }

  async function changeContainerColor(containerId: string, calendarColor: string | null) {
    if (!canEditContainers) {
      toast.error(pick("컨테이너 수정 권한이 없습니다.", "Container edit access is required."));
      return;
    }

    const previous = containers;
    setContainers((current) => current.map((container) =>
      container.id === containerId ? { ...container, calendarColor } : container
    ));

    try {
      const response = await fetch(apiPath(`/api/containers?id=${encodeURIComponent(containerId)}&colorOnly=true`), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ calendarColor }),
      });
      const json = await response.json();
      if (!response.ok || !json.success) throw new Error(json.error ?? "Failed to update container color");
      updateTimelineColorCache(containerId, calendarColor);
      toast.success(pick("컨테이너 색상이 변경되었습니다.", "Container color updated."));
    } catch (error) {
      setContainers(previous);
      toast.error(error instanceof Error ? error.message : pick("색상 변경에 실패했습니다.", "Failed to update the color."));
      throw error;
    }
  }

  async function changeSelectedContainerStatus(newStatus: ContainerStatus) {
    if (!canEditContainers) {
      toast.error(pick("이 작업을 수행할 권한이 없습니다.", "You don't have permission to perform this action."));
      setBulkStatusModalOpen(false);
      return;
    }

    // A move Workbench refuses is left out, as the dialog said it would be.
    const targetContainers = selectedExportContainers.filter((container) =>
      container.status !== newStatus && !workbenchStepBlock(container.workbenchStatus, container.status, newStatus));

    if (targetContainers.length === 0) {
      toast.info(pick("선택한 컨테이너가 이미 해당 상태입니다.", "Selected containers already have that status."));
      return;
    }

    if (newStatus === "packing-list-received") {
      const missingPackingLists = targetContainers.filter((container) => !container.packingListFileId);
      if (missingPackingLists.length > 0) {
        toast.error(pick(
          `${missingPackingLists.length}개 컨테이너에 Packing List 파일이 없습니다. 각 컨테이너에서 먼저 첨부하세요.`,
          `${missingPackingLists.length} container(s) have no Packing List. Attach each file first.`
        ));
        return;
      }
    }

    setBulkStatusModalOpen(false);

    setSavingContainer(true);
    try {
      const results: Array<{ ok: boolean; id: string; error?: string }> = [];

      for (const container of targetContainers) {
        if (!/^\d+$/.test(container.id)) {
          results.push({ ok: true, id: container.id });
          continue;
        }

        const controller = new AbortController();
        const timeoutId = window.setTimeout(() => controller.abort(), 30000);

        try {
          const response = await fetch(apiPath(`/api/containers?id=${encodeURIComponent(container.id)}`), {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ status: newStatus }),
            signal: controller.signal,
          });
          const json = await response.json().catch(() => null) as { success?: boolean; error?: string } | null;
          results.push({ ok: response.ok && Boolean(json?.success), id: container.id, error: json?.error });
        } catch (error) {
          results.push({
            ok: false,
            id: container.id,
            error: error instanceof DOMException && error.name === "AbortError" ? "Request timed out" : undefined,
          });
        } finally {
          window.clearTimeout(timeoutId);
        }
      }

      const successCount = results.filter((result) => result.ok).length;
      const failedCount = results.length - successCount;

      await fetchContainers();
      if (successCount > 0) {
        setExportContainerIds([]);
      }
      setExpandedId((current) =>
        current && targetContainers.some((container) => container.id === current)
          ? current
          : targetContainers[0]?.id ?? current
      );

      if (failedCount === 0) {
        toast.success(pick(
          `${successCount}개 컨테이너 상태를 변경했습니다.`,
          `Updated ${successCount} container status${successCount === 1 ? "" : "es"}.`
        ));
      } else {
        toast.error(pick(
          `${successCount}개 변경 완료, ${failedCount}개 실패했습니다.`,
          `Updated ${successCount}, failed ${failedCount}.`
        ));
      }
    } finally {
      setSavingContainer(false);
    }
  }

  async function saveConfirmedDelivery(containerId: string, confirmedDate: string | null, confirmedTime: string | null) {
    if (!can("container-planning", "edit")) {
      toast.error(pick("이 작업을 수행할 권한이 없습니다.", "You don't have permission to perform this action."));
      return;
    }

    if (!/^\d+$/.test(containerId)) {
      setContainers((current) =>
        current.map((entry) => entry.id === containerId ? { ...entry, confirmedDate, confirmedTime } : entry)
      );
      setStatusModalContainerId(null);
      return;
    }

    try {
      const response = await fetch(apiPath(`/api/containers?id=${encodeURIComponent(containerId)}&confirmedOnly=true`), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmedDate, confirmedTime }),
      });
      const json = await response.json();

      if (!response.ok || !json.success) {
        toast.error(response.status === 403
          ? pick("이 작업을 수행할 권한이 없습니다.", "You don't have permission to perform this action.")
          : (json.error ?? pick("입고 확정일 저장에 실패했습니다.", "Failed to save confirmed delivery.")));
        return;
      }

      await fetchContainers();
      setExpandedId(containerId);
      setStatusModalContainerId(null);
    } catch {
      toast.error(pick("입고 확정일 저장에 실패했습니다.", "Failed to save confirmed delivery."));
    }
  }

  async function addAvailableStockToContainer(
    containerId: string,
    allocations: Array<{ stockId: string; qty: number }>
  ): Promise<boolean> {
    if (!can("container-planning", "edit")) {
      toast.error(pick("이 작업을 수행할 권한이 없습니다.", "You don't have permission to perform this action."));
      return false;
    }
    try {
      const response = await fetch(apiPath("/api/container-available-stock"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "allocate", containerId, allocations }),
      });
      const json = await response.json();
      if (!response.ok || !json.success) {
        toast.error(response.status === 403
          ? pick("이 작업을 수행할 권한이 없습니다.", "You don't have permission to perform this action.")
          : (json.error ?? pick("사용 가능 재고 배정에 실패했습니다.", "Failed to allocate available stock.")));
        return false;
      }

      await fetchContainers();
      setExpandedId(containerId);
      setAvailableStockContainerId(null);
      return true;
    } catch {
      toast.error(pick("사용 가능 재고 배정에 실패했습니다.", "Failed to allocate available stock."));
      return false;
    }
  }

  async function removeAvailableStockAllocations(allocationIds: string[], containerId: string) {
    if (!can("container-planning", "edit")) {
      toast.error(pick("이 작업을 수행할 권한이 없습니다.", "You don't have permission to perform this action."));
      return false;
    }
    if (allocationIds.length === 0) return false;
    const prompt = allocationIds.length === 1
      ? pick("이 컨테이너에서 배정된 사용 가능 재고를 제거하시겠습니까?", "Remove this allocated available stock from the container?")
      : pick(`이 컨테이너에서 선택한 사용 가능 재고 ${allocationIds.length}개를 제거하시겠습니까?`, `Remove ${allocationIds.length} selected available stock items from the container?`);
    if (!window.confirm(prompt)) return false;
    try {
      const response = await fetch(
        apiPath(`/api/container-available-stock?allocationIds=${encodeURIComponent(allocationIds.join(","))}`),
        { method: "DELETE" }
      );
      const json = await response.json();
      if (!response.ok || !json.success) {
        toast.error(response.status === 403
          ? pick("이 작업을 수행할 권한이 없습니다.", "You don't have permission to perform this action.")
          : (json.error ?? pick("배정 재고 제거에 실패했습니다.", "Failed to remove allocated stock.")));
        return false;
      }
      await fetchContainers();
      setExpandedId(containerId);
      return true;
    } catch {
      toast.error(pick("배정 재고 제거에 실패했습니다.", "Failed to remove allocated stock."));
      return false;
    }
  }

  async function removeAvailableStockAllocation(allocationId: string, containerId: string) {
    return removeAvailableStockAllocations([allocationId], containerId);
  }

  async function deleteContainer(containerId: string) {
    if (!can("container-planning", "delete")) {
      toast.error(pick("이 작업을 수행할 권한이 없습니다.", "You don't have permission to perform this action."));
      return;
    }
    const container = containers.find((item) => item.id === containerId);
    if (container?.status === "complete" && !canDeleteContainers) {
      toast.error(pick("입고 완료된 컨테이너는 Planner 또는 Admin만 삭제할 수 있습니다.", "Only Planner or Admin can delete Stock-in completed containers."));
      return;
    }

    try {
      const response = await fetch(apiPath(`/api/containers?id=${encodeURIComponent(containerId)}`), {
        method: "DELETE",
      });
      const json = await response.json();
      if (response.ok && json.success) warnIfNotInWorkbench(json.data, pick);

      if (!response.ok || !json.success) {
        toast.error(response.status === 403
          ? pick("이 작업을 수행할 권한이 없습니다.", "You don't have permission to perform this action.")
          : (json.error ?? pick("컨테이너 삭제에 실패했습니다.", "Failed to delete container.")));
        return;
      }

      await fetchContainers();
      if (expandedId === containerId) setExpandedId(null);
    } catch {
      toast.error(pick("컨테이너 삭제에 실패했습니다.", "Failed to delete container."));
    }
  }

  function editDraftKey(containerId: string, sku: string) {
    return `${containerId}::${sku}`;
  }

  function startInlineEdit(containerId: string, item: ContainerItem) {
    const container = containers.find((entry) => entry.id === containerId);
    if (container?.status === "packing-list-received") return;

    setInlineEditDrafts((current) => ({
      ...current,
      [editDraftKey(containerId, item.sku)]: {
        sku: item.sku,
        qty: String(item.qty),
        cbm: String(item.cbm),
        skuMemo: item.skuMemo ?? "",
      },
    }));
  }

  function updateInlineEditDraft(containerId: string, sku: string, patch: Partial<InlineEditDraft>) {
    const key = editDraftKey(containerId, sku);
    setInlineEditDrafts((current) => ({
      ...current,
      [key]: { sku, qty: "", cbm: "", skuMemo: "", ...current[key], ...patch },
    }));
  }

  function cancelInlineEdit(containerId: string, sku: string) {
    const key = editDraftKey(containerId, sku);
    setInlineEditDrafts((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
  }

  async function saveInlineEdit(containerId: string, originalSku: string) {
    if (!can("container-planning", "edit")) {
      toast.error(pick("이 작업을 수행할 권한이 없습니다.", "You don't have permission to perform this action."));
      return;
    }
    const key = editDraftKey(containerId, originalSku);
    const draft = inlineEditDrafts[key];
    if (!draft) return;

    const container = containers.find((item) => item.id === containerId);
    const isLocked = container?.status === "packing-list-received";
    if (isLocked) return;

    const nextSku = draft.sku.trim().toUpperCase();
    const qty = Number.parseInt(draft.qty, 10);

    if (!nextSku) {
      window.alert(pick("Master SKU를 입력하세요.", "Please enter a Master SKU."));
      return;
    }

    if (!Number.isFinite(qty) || qty <= 0) {
      window.alert(pick("수량은 1 이상이어야 합니다.", "Quantity must be at least 1."));
      return;
    }

    setSavingContainer(true);
    try {
      const found = await lookupSkuMaster(nextSku);
      if (!found) {
        window.alert(pick(`SKU 마스터에서 SKU를 찾을 수 없습니다: ${nextSku}`, `SKU not found in SKU Master: ${nextSku}`));
        return;
      }

      const cbm = draft.cbm ? Number.parseFloat(draft.cbm) : found.cbmPerUnit;

      if (!Number.isFinite(cbm) || cbm <= 0) {
        window.alert(pick("CBM은 0보다 커야 합니다.", "CBM must be greater than 0."));
        return;
      }

      const cbmUpdateError = await updateSkuMasterCbm(found.masterSku, cbm);
      if (cbmUpdateError) {
        window.alert(cbmUpdateError);
        return;
      }

      if (found.masterSku !== originalSku) warnIfInactive([found]);

      const updatedContainer = container
        ? {
            ...container,
            items: container.items.map((item) =>
              item.sku === originalSku ? { ...item, sku: found.masterSku, qty, cbm, skuMemo: draft.skuMemo || undefined } : item
            ),
          }
        : null;

      if (updatedContainer && !(await persistContainer(updatedContainer))) return;
      cancelInlineEdit(containerId, originalSku);
    } finally {
      setSavingContainer(false);
    }
  }

  function getMergedContainer(container: MockContainer, itemsToMerge: ContainerItem[], mode: "add" | "replace" | "overwrite" = "add"): MockContainer {
    if (mode === "overwrite") {
      const existingBySku = new Map(container.items.map((item) => [item.sku, item]));
      const newItems = itemsToMerge.map((item) => {
        const existing = existingBySku.get(item.sku);
        return existing
          ? { ...existing, qty: item.qty, cbm: item.cbm, skuMemo: item.skuMemo ?? existing.skuMemo }
          : item;
      });
      return { ...container, items: newItems };
    }
    const mergedItems = [...container.items];
    for (const nextItem of itemsToMerge) {
      const existingIndex = mergedItems.findIndex((item) => item.sku === nextItem.sku);
      if (existingIndex >= 0) {
        mergedItems[existingIndex] = {
          ...mergedItems[existingIndex],
          qty: mode === "add" ? mergedItems[existingIndex].qty + nextItem.qty : nextItem.qty,
          cbm: nextItem.cbm,
          skuMemo: nextItem.skuMemo ?? mergedItems[existingIndex].skuMemo,
        };
      } else {
        mergedItems.push(nextItem);
      }
    }
    return { ...container, items: mergedItems };
  }

  async function persistContainer(container: MockContainer): Promise<boolean> {
    if (!can("container-planning", "edit")) {
      toast.error(pick("이 작업을 수행할 권한이 없습니다.", "You don't have permission to perform this action."));
      return false;
    }
    if (!/^\d+$/.test(container.id)) {
      setContainers((current) => current.map((item) => (item.id === container.id ? container : item)));
      return true;
    }

    const response = await fetch(apiPath(`/api/containers?id=${encodeURIComponent(container.id)}`), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        number: container.number,
        eta: container.eta,
        estLoading: container.estLoadingDate ?? "",
        etdNgb: container.etdNgbDate ?? "",
        etaLaxLgb: container.etaLaxLgbDate ?? "",
        status: container.status,
        cbmCapacity: container.cbmCapacity,
        factory: container.factory,
        destination: container.destination,
        note: container.note ?? "",
        items: container.items,
      }),
    });
    const json = await response.json();
    if (response.ok && json.success) warnIfNotInWorkbench(json.data, pick);

    if (!response.ok || !json.success) {
      toast.error(response.status === 403
        ? pick("이 작업을 수행할 권한이 없습니다.", "You don't have permission to perform this action.")
        : (json.error ?? pick("컨테이너 저장에 실패했습니다.", "Failed to save container.")));
      return false;
    }

    await fetchContainers();
    setExpandedId(container.id);
    return true;
  }

  function startInlineSkuAdd(containerId: string) {
    const container = containers.find((item) => item.id === containerId);
    if (container?.status !== "draft" && container?.status !== "final-list-sent") return;

    setInlineSkuDrafts((current) => ({
      ...current,
      [containerId]: current[containerId] ?? { sku: "", qty: "", cbm: "", skuMemo: "" },
    }));
  }

  function updateInlineSkuDraft(containerId: string, patch: Partial<InlineSkuDraft>) {
    setInlineSkuDrafts((current) => ({
      ...current,
      [containerId]: { sku: "", qty: "", cbm: "", skuMemo: "", ...current[containerId], ...patch },
    }));
  }

  async function fillInlineSkuCbm(containerId: string) {
    const draft = inlineSkuDrafts[containerId];
    const sku = draft?.sku.trim().toUpperCase();
    if (!sku) return;

    const found = await lookupSkuMaster(sku);
    if (!found) {
      window.alert(pick(`SKU 마스터에서 SKU를 찾을 수 없습니다: ${sku}`, `SKU not found in SKU Master: ${sku}`));
      updateInlineSkuDraft(containerId, { sku, cbm: "" });
      return;
    }

    updateInlineSkuDraft(containerId, {
      sku: found.masterSku,
      cbm: found.cbmPerUnit ? String(found.cbmPerUnit) : "",
    });
    warnIfInactive([found]);
  }

  async function updateInlineSkuCbm(containerId: string) {
    const draft = inlineSkuDrafts[containerId];
    const sku = draft?.sku.trim().toUpperCase();
    const cbm = Number.parseFloat(draft?.cbm ?? "");
    if (!sku || !draft?.cbm) return;

    const error = await updateSkuMasterCbm(sku, cbm);
    if (error) window.alert(error);
  }

  async function fillInlineEditCbm(containerId: string, originalSku: string) {
    const key = editDraftKey(containerId, originalSku);
    const draft = inlineEditDrafts[key];
    const sku = draft?.sku.trim().toUpperCase();
    if (!sku) return;

    const found = await lookupSkuMaster(sku);
    if (!found) {
      window.alert(pick(`SKU 마스터에서 SKU를 찾을 수 없습니다: ${sku}`, `SKU not found in SKU Master: ${sku}`));
      updateInlineEditDraft(containerId, originalSku, { sku, cbm: "" });
      return;
    }

    updateInlineEditDraft(containerId, originalSku, {
      sku: found.masterSku,
      cbm: found.cbmPerUnit ? String(found.cbmPerUnit) : "",
    });
    if (found.masterSku !== originalSku) warnIfInactive([found]);
  }

  async function updateInlineEditCbm(containerId: string, originalSku: string) {
    const key = editDraftKey(containerId, originalSku);
    const draft = inlineEditDrafts[key];
    const sku = draft?.sku.trim().toUpperCase();
    const cbm = Number.parseFloat(draft?.cbm ?? "");
    if (!sku || !draft?.cbm) return;

    const error = await updateSkuMasterCbm(sku, cbm);
    if (error) window.alert(error);
  }

  function cancelInlineSkuAdd(containerId: string) {
    setInlineSkuDrafts((current) => {
      const next = { ...current };
      delete next[containerId];
      return next;
    });
  }

  async function saveInlineSkuAdd(containerId: string) {
    const draft = inlineSkuDrafts[containerId];
    if (!draft) return;

    const sku = draft.sku.trim().toUpperCase();
    const qty = Number.parseInt(draft.qty, 10);

    if (!sku) {
      window.alert(pick("Master SKU를 입력하세요.", "Please enter a Master SKU."));
      return;
    }

    const found = await lookupSkuMaster(sku);
    if (!found) {
      window.alert(pick(`SKU 마스터에서 SKU를 찾을 수 없습니다: ${sku}`, `SKU not found in SKU Master: ${sku}`));
      return;
    }

    const cbm = draft.cbm ? Number.parseFloat(draft.cbm) : found.cbmPerUnit;

    if (!Number.isFinite(qty) || qty <= 0) {
      window.alert(pick("수량은 1 이상이어야 합니다.", "Quantity must be at least 1."));
      return;
    }

    if (!Number.isFinite(cbm) || cbm <= 0) {
      window.alert(pick("CBM은 0보다 커야 합니다.", "CBM must be greater than 0."));
      return;
    }

    const cbmUpdateError = await updateSkuMasterCbm(found.masterSku, cbm);
    if (cbmUpdateError) {
      window.alert(cbmUpdateError);
      return;
    }

    const container = containers.find((item) => item.id === containerId);
    if (!container) return;

    const updatedContainer = getMergedContainer(container, [{ sku: found.masterSku, qty, cbm, skuMemo: draft.skuMemo || undefined }]);
    if (!(await persistContainer(updatedContainer))) return;
    warnIfInactive([found]);

    cancelInlineSkuAdd(containerId);
  }

  /**
   * Reads a packing-list / final-order / template sheet into container items.
   *
   * Returns null when the file cannot be used; the reason has already been
   * shown on `toastId` by then, so callers just bail out.
   */
  async function parseContainerItemsFile(file: File, toastId: string | number): Promise<ContainerItem[] | null> {
    const extension = file.name.split(".").pop()?.toLowerCase();
    let rows: unknown[][] = [];

    if (extension === "csv") {
      const text = await file.text();
      rows = text
        .split(/\r?\n/)
        .map((line) => line.split(",").map((cell) => cell.trim()))
        .filter((row) => row.some(Boolean));
    } else {
      const XLSX = await import("xlsx");
      const workbook = XLSX.read(await file.arrayBuffer(), { type: "array" });
      const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
      rows = XLSX.utils.sheet_to_json(firstSheet, { header: 1 }) as unknown[][];
    }

    const format = detectImportFormat(rows);
    let dataStartIdx = 1;
    if (format === "packing-list") {
      const headerIdx = rows.findIndex((r) => String(r[0] ?? "").trim() === "Master SKU");
      if (headerIdx < 0) {
        toast.error(pick("헤더를 찾을 수 없습니다.", "Header row not found."), { id: toastId });
        return null;
      }
      dataStartIdx = headerIdx + 1;
    }

    const parsedItems = rows
      .slice(dataStartIdx)
      .map((row) => {
        const sku = String(row[0] ?? "").trim().toUpperCase();
        const qty = Math.trunc(parseNumberCell(row[1]));
        const cbm = parseNumberCell(row[2]);
        // row[3] = Total CBM (computed, skip)
        const memo = String(row[4] ?? "").trim();
        return { sku, qty, cbm, memo };
      })
      .filter((item) => Boolean(item.sku) && item.sku !== "TOTAL" && item.qty > 0);

    const inactiveFound: SkuMasterLookup[] = [];
    const importedItems = await Promise.all(
      parsedItems.map(async (item) => {
        const found = await lookupSkuMaster(item.sku);
        if (!found) return null;
        const cbm = item.cbm > 0 ? item.cbm : found.cbmPerUnit;
        if (cbm <= 0) return null;
        if (found.status === "inactive") inactiveFound.push(found);
        const result: ContainerItem = { sku: found.masterSku, qty: item.qty, cbm };
        if (item.memo) result.skuMemo = item.memo;
        return result;
      })
    );
    const validImportedItems = importedItems.filter((item): item is ContainerItem => item !== null);
    const missingSkus = parsedItems
      .filter((item) => !validImportedItems.some((validItem) => validItem.sku.toUpperCase() === item.sku))
      .map((item) => item.sku);

    if (missingSkus.length > 0) {
      toast.error(`SKU Master에 없는 SKU: ${[...new Set(missingSkus)].join(", ")}`, { id: toastId });
      return null;
    }

    if (validImportedItems.length === 0) {
      toast.error(pick("가져올 SKU가 없습니다.", "No SKUs to import."), { id: toastId });
      return null;
    }

    warnIfInactive(inactiveFound);
    return validImportedItems;
  }

  async function importContainerItems(containerId: string, file: File) {
    const container = containers.find((item) => item.id === containerId);
    if (!container || container.status === "complete") return;

    const toastId = toast.loading(pick("파일 처리 중...", "Processing file..."));

    const validImportedItems = await parseContainerItemsFile(file, toastId);
    if (!validImportedItems) return;

    const updatedContainer = getMergedContainer(container, validImportedItems, "overwrite");
    if (!(await persistContainer(updatedContainer))) {
      toast.error(pick("저장 실패", "Save failed"), { id: toastId });
      return;
    }
    toast.success(pick(`${validImportedItems.length}개 SKU 가져오기 완료`, `Imported ${validImportedItems.length} SKU(s).`), { id: toastId });
  }

  /**
   * Imports into a Demand Planning tab instead of Live.
   *
   * The tab's overlay is the whole truth for that tab, so "overwrite" has to
   * mean the same thing it means on Live: the SKUs in the file are what this
   * container holds there. SKUs the tab currently has in this container but
   * the file does not are written as qty 0 — an explicit "ships none of this
   * here" — rather than deleted, which would leave the cell with no opinion.
   *
   * Only quantities carry over. fc_planning_scenario_items has no CBM or memo
   * column, so those sheet columns are ignored and the grid computes CBM from
   * the SKU Master unit figure.
   */
  async function importContainerItemsIntoScenario(
    containerId: string,
    file: File,
    target: ImportTarget & { id: string },
  ) {
    const container = containers.find((item) => item.id === containerId);
    if (!container || container.status === "complete") return;
    if (!/^\d+$/.test(containerId)) return;

    const toastId = toast.loading(pick("파일 처리 중...", "Processing file..."));

    const validImportedItems = await parseContainerItemsFile(file, toastId);
    if (!validImportedItems) return;

    const numericContainerId = Number(containerId);

    // A sheet may list the same SKU on more than one line. Live tolerates that
    // — fc_container_items has no unique key and the dashboard sums duplicate
    // rows — but the overlay is keyed on (scenario, container, SKU), and
    // sending the same key twice in one upsert is an error Postgres raises
    // rather than a last-one-wins. Sum them here so the tab agrees with Live.
    const qtyBySku = new Map<string, number>();
    for (const item of validImportedItems) {
      qtyBySku.set(item.sku, (qtyBySku.get(item.sku) ?? 0) + item.qty);
    }

    try {
      const overlay = await ScenarioApi.overlay(target.id);
      const cleared = overlay.items
        .filter((item) => Number(item.container_id) === numericContainerId
          && item.qty > 0
          && !qtyBySku.has(item.master_sku))
        .map((item) => ({ container_id: numericContainerId, master_sku: item.master_sku, qty: 0 }));

      await ScenarioApi.saveItems(target.id, [
        ...[...qtyBySku].map(([master_sku, qty]) => ({
          container_id: numericContainerId,
          master_sku,
          qty,
        })),
        ...cleared,
      ]);
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : pick("탭에 반영하지 못했습니다.", "Could not apply to that tab."),
        { id: toastId },
      );
      return;
    }

    // Live is untouched, so nothing on this page changes — say where it went.
    toast.success(pick(
      `"${target.name}" 탭에 ${qtyBySku.size}개 SKU를 반영했습니다. Demand Planning의 해당 탭에서 확인하세요.`,
      `Applied ${qtyBySku.size} SKU(s) to the "${target.name}" tab. Open that tab in Demand Planning to see it.`,
    ), { id: toastId, duration: 6000 });
  }

  async function exportContainerItems(containerId: string) {
    const container = containers.find((item) => item.id === containerId);
    if (!container) return;

    const destinationLabel = warehouseNameByCode.get(container.destination) ?? container.destination;
    const totalQty = container.items.reduce((sum, item) => sum + item.qty, 0);
    const totalCbm = container.items.reduce((sum, item) => sum + item.qty * item.cbm, 0);
    const rows: Array<Array<string | number | null>> = [
      ["Container", container.number],
      ["ETA", container.eta || null],
      ["Factory", container.factory || null],
      ["Destination", destinationLabel || null],
      ["Notes", container.note || null],
      ["Status", (workbenchStatusWord(container.workbenchStatus) ?? containerStatusLabels[container.status])],
      [],
      ["Master SKU", "Qty", "CBM / Unit", "Total CBM", "Memo"],
      ...container.items.map((item) => [
        item.sku,
        item.qty,
        item.cbm,
        Number((item.qty * item.cbm).toFixed(6)),
        item.skuMemo ?? "",
      ]),
      [],
      ["Total", totalQty, null, Number(totalCbm.toFixed(6)), null],
    ];

    const XLSX = await import("xlsx");
    const worksheet = XLSX.utils.aoa_to_sheet(rows);
    worksheet["!cols"] = [{ wch: 28 }, { wch: 10 }, { wch: 12 }, { wch: 12 }, { wch: 28 }];

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Packing List");
    XLSX.writeFile(workbook, `container-${safeFilePart(container.number)}-${todayLabel()}.xlsx`);
  }

  async function exportSelectedContainers() {
    if (selectedExportContainers.length === 0) {
      window.alert(pick("내보낼 컨테이너를 하나 이상 선택하세요.", "Select at least one container to export."));
      return;
    }

    const sortedContainers = [...selectedExportContainers].sort(compareContainersForExport);
    const productKeys = new Set<ContainerProductKey>();
    for (const container of sortedContainers) {
      for (const key of getContainerProducts(container)) productKeys.add(key);
    }
    const productLabel = productKeys.size === 1
      ? productLabels[[...productKeys][0]]
      : productFilter && productFilter !== "empty"
        ? productLabels[productFilter]
        : "Mixed Product";
    const etaForFile = sortedContainers
      .map((container) => container.eta)
      .filter(Boolean)
      .sort()[0] ?? todayLabel();
    const firstContainer = sortedContainers[0];
    const lastContainer = sortedContainers[sortedContainers.length - 1];

    const remainingBySku = new Map<string, number>();
    try {
      const response = await fetch(apiPath("/api/container-available-stock"), { cache: "no-store" });
      const json = await response.json();
      if (response.ok && json.success) {
        for (const row of json.data as AvailableStockRow[]) {
          if (row.sourceType !== "remaining") continue;
          remainingBySku.set(row.masterSku, (remainingBySku.get(row.masterSku) ?? 0) + row.availableQty);
        }
      }
    } catch {
      // Export can continue without remaining-stock data.
    }

    const skuRows = new Map<string, {
      sku: string;
      cbm: number;
      quantities: Map<string, number>;
    }>();
    for (const container of sortedContainers) {
      for (const item of container.items) {
        const exportItem = item as ContainerItem;
        const current = skuRows.get(exportItem.sku) ?? {
          sku: exportItem.sku,
          cbm: exportItem.cbm,
          quantities: new Map<string, number>(),
        };
        current.cbm = current.cbm || exportItem.cbm;
        current.quantities.set(container.id, (current.quantities.get(container.id) ?? 0) + exportItem.qty);
        skuRows.set(exportItem.sku, current);
      }
    }

    if (skuRows.size === 0) {
      window.alert(pick("선택한 컨테이너에서 SKU를 찾을 수 없습니다.", "No SKUs found in the selected containers."));
      return;
    }

    const orderHeader = [
      "Master SKU",
      ...sortedContainers.map((container) => container.number),
      "Remaining Stock",
    ];
    const orderRows = [...skuRows.values()]
      .sort((a, b) => a.sku.localeCompare(b.sku))
      .map((row) => {
        const containerQtys = sortedContainers.map((container) => row.quantities.get(container.id) ?? 0);
        return [
          row.sku,
          ...containerQtys,
          remainingBySku.get(row.sku) ?? 0,
        ];
      });
    const totalQtyByContainer = sortedContainers.map((container) =>
      container.items.reduce((sum, item) => sum + item.qty, 0)
    );

    const rows: Array<Array<string | number | null>> = [
      orderHeader,
      ...orderRows,
      [
        "Total",
        null,
        ...totalQtyByContainer,
        null,
      ],
    ];

    const XLSX = await import("xlsx");
    const worksheet = XLSX.utils.aoa_to_sheet(rows);
    worksheet["!cols"] = [
      { wch: 28 },
      ...sortedContainers.map(() => ({ wch: 14 })),
      { wch: 16 },
    ];

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Final Order");
    const filename = `${productLabel} ETA ${formatExportDate(etaForFile)} (${firstContainer.number} - ${lastContainer.number} FINAL).xlsx`;
    XLSX.writeFile(workbook, safeExcelFilename(filename));
  }

  async function importCreateFormItems(file: File) {
    const toastId = toast.loading(pick("파일 처리 중...", "Processing file..."));

    const validImportedItems = await parseContainerItemsFile(file, toastId);
    if (!validImportedItems) return;

    setDraftItems(validImportedItems);
    toast.success(pick(`${validImportedItems.length}개 SKU 가져오기 완료`, `Imported ${validImportedItems.length} SKU(s).`), { id: toastId });
  }

  function downloadContainerTemplate() {
    const csv = "Master SKU,Qty,CBM/Unit,Total CBM,Memo\n";
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "container-import-template.csv";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }



  return (
    <section className="container-planning-fullbleed flex min-h-[calc(100vh-7rem)] flex-col overflow-hidden rounded-2xl border border-[#e2dfd8] bg-[#f5f4f0] text-foreground shadow-sm dark:border-slate-700 dark:bg-slate-950">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-[#e2dfd8] bg-white px-6 py-4 dark:border-slate-700 dark:bg-slate-900">
        <div className="flex items-start gap-2">
          <Ship className="mt-1 h-5 w-5" />
          <div>
            <h1 className="text-lg font-semibold">{pick("컨테이너 계획", "Container Planning")}</h1>
            <p className="mt-1 text-xs text-muted-foreground">
              {pick("입고 컨테이너를 등록하고 SKU 수량을 배정하며 패킹리스트 상태를 관리합니다.", "Register inbound containers, assign SKU quantities, and monitor packing-list status.")}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* List / Timeline view toggle */}
          <div className="flex overflow-hidden rounded-md border border-[#d8d6ce]">
            <span className="flex items-center gap-1.5 bg-[#1a5cdb] px-3 py-2 text-sm font-medium text-white">
              <List className="h-4 w-4" />
              {pick("목록", "List")}
            </span>
            <Link
              href={timelineHref}
              className="flex items-center gap-1.5 border-l border-[#d8d6ce] bg-white px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-[#f0eee9]"
            >
              <CalendarRange className="h-4 w-4" />
              {pick("일정", "Timeline")}
            </Link>
          </div>

          <div className="relative w-72">
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="form-input h-9 w-full bg-white pr-9 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-50 dark:placeholder:text-slate-500"
              placeholder={pick("컨테이너 또는 SKU 검색", "Search container or SKU")}
            />
            {query ? (
              <button
                type="button"
                aria-label={pick("검색어 초기화", "Clear search")}
                title={pick("검색어 초기화", "Clear search")}
                onClick={() => setQuery("")}
                className="absolute right-2 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-slate-100 hover:text-foreground dark:hover:bg-slate-800"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>
          <button
            type="button"
            onClick={openForm}
            className="flex items-center gap-1.5 rounded-md bg-[#1a5cdb] px-3 py-2 text-sm font-medium text-white transition-colors hover:bg-[#1650c4]"
          >
            <Plus className="h-4 w-4" />
            {pick("컨테이너 추가", "Add Container")}
          </button>
          <button
            type="button"
            onClick={() => void exportSelectedContainers()}
            disabled={selectedExportContainers.length === 0}
            className="rounded-md border border-[#1a5cdb] bg-white px-3 py-2 text-sm font-medium text-[#1a5cdb] hover:bg-[#ebf0fd] disabled:cursor-not-allowed disabled:border-[#cccac4] disabled:text-muted-foreground disabled:opacity-60 dark:bg-slate-950"
          >
            {pick("Excel 내보내기", "Excel Export")}{selectedExportContainers.length > 0 ? ` (${selectedExportContainers.length})` : ""}
          </button>
          <button
            type="button"
            onClick={() => setBulkStatusModalOpen(true)}
            disabled={selectedExportContainers.length === 0 || !canEditContainers || savingContainer}
            title={!canEditContainers ? pick("컨테이너 수정 권한이 필요합니다.", "Container edit permission is required.") : undefined}
            className="rounded-md border border-[#cccac4] bg-white px-3 py-2 text-sm font-medium text-foreground hover:bg-[#f0eee9] disabled:cursor-not-allowed disabled:text-muted-foreground disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:hover:bg-slate-900"
          >
            {pick("상태 일괄 변경", "Bulk Status")}{selectedExportContainers.length > 0 ? ` (${selectedExportContainers.length})` : ""}
          </button>
        </div>
      </header>

      <div className="border-b border-[#e2dfd8] bg-[#f0eee9] dark:border-slate-700 dark:bg-slate-900">
        <button
          type="button"
          onClick={() => setSummaryCollapsed((current) => !current)}
          className="flex w-full flex-wrap items-center justify-between gap-3 px-6 py-2 text-left transition-colors hover:bg-[#ebe8df] dark:hover:bg-slate-800"
          aria-expanded={!summaryCollapsed}
        >
          <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
            <span className="font-semibold text-[#1a1917] dark:text-slate-50">{pick("요약", "Summary")}</span>
            <span className="text-muted-foreground">
              {pick("전체", "Total")} <span className="font-mono font-semibold text-foreground">{containers.length}</span>
            </span>
            <span className="text-muted-foreground">
              {pick("진행 중", "Active")} <span className="font-mono font-semibold text-foreground">{activeContainers}</span>
            </span>
            <span className="text-muted-foreground">
              {pick("완료", "Completed")} <span className="font-mono font-semibold text-foreground">{completedContainers}</span>
            </span>
            <span className="text-muted-foreground">
              {pick("이번달", "This Month")} <span className="font-mono font-semibold text-foreground">{thisMonthInbound}</span>
            </span>
            <span className="text-muted-foreground">
              {pick("다음달", "Next Month")} <span className="font-mono font-semibold text-foreground">{nextMonthInbound}</span>
            </span>
            <span className="text-muted-foreground">
              {pick("수량", "Units")} <span className="font-mono font-semibold text-foreground">{formatNumber(totalUnits)}</span>
            </span>
            <span className="text-muted-foreground">
              CBM <span className="font-mono font-semibold text-foreground">{totalCbm.toFixed(2)}</span>
            </span>
          </span>
          {summaryCollapsed ? (
            <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronUp className="h-4 w-4 shrink-0 text-muted-foreground" />
          )}
        </button>
        {!summaryCollapsed ? (
          <div className="grid grid-cols-3 border-t border-[#e2dfd8] dark:border-slate-700 lg:grid-cols-6">
            <ContainerStat label={pick("전체 컨테이너", "Total Containers")} value={containers.length} sub={pick("등록된 계획", "Registered plans")} />
            <ContainerStat label={pick("진행 중 컨테이너", "Active Containers")} value={activeContainers} sub={pick("완료 제외", "Excl. completed")} />
            <ContainerStat label={pick("이번달 입고 예정", "Arriving This Month")} value={thisMonthInbound} sub={pick("ETA 기준", "By ETA")} />
            <ContainerStat label={pick("다음달 입고 예정", "Arriving Next Month")} value={nextMonthInbound} sub={pick("ETA 기준", "By ETA")} />
            <ContainerStat label={pick("입고 수량", "Inbound Units")} value={formatNumber(totalUnits)} sub={pick("전체 SKU 합계", "Across all SKUs")} />
            <ContainerStat label={pick("전체 CBM", "Total CBM")} value={formatNumber(Math.round(totalCbm * 100) / 100)} sub={pick("m³ 합계", "m³ total")} />
          </div>
        ) : null}
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 bg-white dark:bg-slate-950 lg:grid-cols-[420px_1fr]">
        <aside className="border-r border-[#e2dfd8] bg-white dark:border-slate-700 dark:bg-slate-950">
          <div className="flex flex-col gap-2 border-b border-[#e2dfd8] px-4 py-3 dark:border-slate-700">
            <div className="grid grid-cols-2 rounded-md border border-[#d8d6ce] bg-[#f5f4f0] p-1 dark:border-slate-700 dark:bg-slate-900">
              {([
                { id: "active", label: pick("진행 중", "Active"), count: activeContainers },
                { id: "completed", label: pick("완료", "Completed"), count: completedContainers },
              ] as Array<{ id: ContainerListTab; label: string; count: number }>).map((tab) => {
                const isActive = containerListTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setContainerListTab(tab.id);
                      setExpandedId(
                        containers.find((container) =>
                          tab.id === "active" ? container.status !== "complete" : container.status === "complete"
                        )?.id ?? null
                      );
                      setIsFormOpen(false);
                      setStatusFilter((current) => {
                        if (tab.id === "active") {
                          const next = new Set(current);
                          next.delete("complete");
                          return next;
                        }
                        if (tab.id === "completed") return new Set(["complete"] as ContainerStatus[]);
                        return current;
                      });
                    }}
                    className={`rounded px-3 py-1.5 text-xs font-semibold transition-colors ${
                      isActive
                        ? "bg-white text-[#1a1917] shadow-sm ring-1 ring-inset ring-[#1a5cdb] dark:bg-blue-950/50 dark:text-blue-100 dark:ring-blue-500"
                        : "text-muted-foreground hover:text-foreground dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                    }`}
                  >
                    {tab.label}
                    <span className="ml-1 font-mono text-[11px] text-muted-foreground">{tab.count}</span>
                  </button>
                );
              })}
            </div>
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold text-muted-foreground">
                {filteredContainers.length}
                {(statusFilter.size > 0 || productFilter) ? (
                  <span className="ml-1 text-[11px] font-normal text-[#1a5cdb] dark:text-blue-300">
                    {pick("(필터 적용)", "(filtered)")}
                  </span>
                ) : null}
              </span>
              {containerListTab === "active" ? (
                <div className="hidden items-center gap-3 text-[11px] text-muted-foreground sm:flex">
                {statusOptions.filter((status) => status.value !== "complete").map((status) => {
                  const isActive = statusFilter.has(status.value);
                  return (
                    <button
                      key={status.value}
                      type="button"
                      onClick={() => setStatusFilter(prev => {
                        const next = new Set(prev);
                        if (next.has(status.value)) next.delete(status.value);
                        else next.add(status.value);
                        return next;
                      })}
                      className={`flex items-center gap-1.5 rounded-full px-2 py-0.5 transition-colors ${
                        isActive
                          ? "bg-[#f0eee9] font-semibold text-foreground ring-1 ring-inset ring-[#cccac4] dark:bg-slate-900 dark:text-slate-50 dark:ring-slate-600"
                          : "hover:text-foreground dark:hover:text-slate-50"
                      }`}
                    >
                      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: statusColors[status.value] }} />
                      {status.shortLabel}
                    </button>
                  );
                })}
                </div>
              ) : null}
            </div>
            <div className="hidden flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground sm:flex">
              {/* 전체 */}
              <button
                type="button"
                onClick={() => setProductFilter(null)}
                className={`rounded-full px-2 py-0.5 transition-colors ${
                  productFilter === null
                    ? "bg-[#f0eee9] font-semibold text-foreground ring-1 ring-inset ring-[#cccac4] dark:bg-slate-900 dark:text-slate-50 dark:ring-slate-600"
                    : "hover:text-foreground dark:hover:text-slate-50"
                }`}
              >
                {pick("전체", "All")}
              </button>
              {/* FM / CC / SC */}
              {productFilterOrder.map((key) => {
                const isActive = productFilter === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setProductFilter(isActive ? null : key)}
                    className={`flex items-center gap-1.5 rounded-full px-2 py-0.5 transition-colors ${
                      isActive
                        ? "bg-[#f0eee9] font-semibold text-foreground ring-1 ring-inset ring-[#cccac4] dark:bg-slate-900 dark:text-slate-50 dark:ring-slate-600"
                        : "hover:text-foreground dark:hover:text-slate-50"
                    }`}
                  >
                    <span
                      className="flex h-5 w-5 items-center justify-center rounded-full text-[11px]"
                      style={{
                        backgroundColor: `${productFilterColors[key]}18`,
                        color: productFilterColors[key],
                      }}
                      aria-hidden="true"
                    >
                      {productFilterIcons[key]}
                    </span>
                    {productShortLabels[key]}
                  </button>
                );
              })}
              {/* SKU없음 */}
              <button
                type="button"
                onClick={() => setProductFilter(productFilter === "empty" ? null : "empty")}
                className={`rounded-full px-2 py-0.5 transition-colors ${
                  productFilter === "empty"
                    ? "bg-[#f0eee9] font-semibold text-foreground ring-1 ring-inset ring-[#cccac4] dark:bg-slate-900 dark:text-slate-50 dark:ring-slate-600"
                    : "hover:text-foreground dark:hover:text-slate-50"
                }`}
              >
                {pick("SKU없음", "No SKU")}
              </button>
            </div>
            <div className="flex items-center gap-1 border-t border-[#e2dfd8] pt-2 text-[11px] text-muted-foreground dark:border-slate-700">
              <label className="flex items-center gap-1.5 whitespace-nowrap">
                <input
                  type="checkbox"
                  disabled={filteredContainers.length === 0}
                  checked={filteredContainers.length > 0 && filteredContainers.every((container) => exportContainerIds.includes(container.id))}
                  onChange={(event) => toggleVisibleExportContainers(event.target.checked)}
                />
                <span>{pick("전체 선택", "Select all")}</span>
              </label>
              <span className="whitespace-nowrap">
                {pick(`${selectedExportContainers.length}개 선택됨`, `${selectedExportContainers.length} selected`)}
              </span>
              <div className="ml-auto flex shrink-0 items-center gap-1">
                {(["date", "name"] as const).map((key) => {
                  const active = containerListSort.key === key;
                  const arrow = active ? (containerListSort.direction === "asc" ? "↑" : "↓") : "↕";
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => toggleContainerListSort(key)}
                      aria-pressed={active}
                      className={`h-7 rounded-md border px-2 text-[10px] font-semibold transition-colors ${active ? "border-[#9db7f5] bg-[#ebf0fd] text-[#1a5cdb]" : "border-[#d8d6ce] bg-white text-muted-foreground hover:bg-[#f5f4f0] hover:text-foreground"}`}
                    >
                      {key === "date" ? pick("날짜순", "Date") : pick("이름순", "Name")} {arrow}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="h-full overflow-y-auto">
            {loadingContainers ? (
              <div className="p-5 text-center text-xs text-muted-foreground">{pick("데이터베이스에서 컨테이너 불러오는 중...", "Loading containers from database...")}</div>
            ) : containersError ? (
              <div className="m-4 rounded-lg border border-red-200 bg-red-50 p-4 text-xs text-red-700">
                {containersError}
              </div>
            ) : filteredContainers.length > 0 ? (
              filteredContainers.map((container) => {
                const totalQtyForContainer = container.items.reduce((sum, item) => sum + item.qty, 0);
                const usedCbmForContainer = container.items.reduce((sum, item) => sum + item.qty * item.cbm, 0);
                const destinationLabel = warehouseNameByCode.get(container.destination) ?? container.destination;
                const exportSelected = exportContainerIds.includes(container.id);
                return (
                  <div
                    key={container.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => selectContainer(container)}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter" && event.key !== " ") return;
                      event.preventDefault();
                      selectContainer(container);
                    }}
                    className={`flex w-full items-start gap-3 border-b border-[#e2dfd8] px-4 py-3 text-left transition-colors hover:bg-[#f0eee9] dark:border-slate-700 dark:hover:bg-slate-900 ${
                      selectedContainer?.id === container.id && !isFormOpen ? "border-l-4 border-l-[#1a5cdb] bg-[#ebf0fd] dark:bg-blue-950/40" : ""
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={exportSelected}
                      onClick={(event) => event.stopPropagation()}
                      onChange={(event) => toggleExportContainer(container.id, event.target.checked)}
                      className="mt-1"
                      aria-label={`Select ${container.number} for Excel export`}
                    />
                    <span
                      className="mt-1 h-3.5 w-3.5 shrink-0 rounded-full border-2 border-black/10"
                      style={{
                        backgroundColor: container.calendarColor ?? statusColors[container.status],
                        boxShadow: `0 0 0 3px ${container.calendarColor ?? statusColors[container.status]}30`,
                      }}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-bold">{container.number}</span>
                        <span className={`rounded-md px-2 py-0.5 text-[10px] font-semibold ${statusPillClasses[container.status]}`}>
                          {(workbenchStatusWord(container.workbenchStatus) ?? containerStatusLabels[container.status])}
                        </span>
                      </span>
                      <span className="mt-1 block truncate text-xs text-muted-foreground">
                        {destinationLabel}
                      </span>
                      <span className="mt-1 flex flex-wrap items-center gap-1">
                        {(container.productTypes ?? []).length > 0 ? (
                          normalizeContainerProductTypes(container.productTypes).map((type) => (
                            <ProductBadge key={type} product={type.toLowerCase() as ContainerProductKey} />
                          ))
                        ) : (
                          <span
                            className="rounded bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                            title={pick("제품군이 지정되지 않아 모든 제품군 페이지에 표시됩니다.", "No product type is set, so this container shows on every product type's page.")}
                          >
                            {pick("제품군 미지정", "No product type")}
                          </span>
                        )}
                      </span>
                      <span className="mt-1 block text-[10px] text-muted-foreground">
                        Whse {container.eta || "—"} / {container.items.length} SKUs / {formatNumber(totalQtyForContainer)} units / {usedCbmForContainer.toFixed(1)} CBM
                      </span>
                    </span>
                  </div>
                );
              })
            ) : (
              <div className="p-5">
                <button
                  type="button"
                  onClick={openForm}
                  className="flex w-full flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-[#cccac4] bg-[#f0eee9] p-10 text-center text-muted-foreground transition-colors hover:border-[#1a5cdb] hover:bg-[#ebf0fd] hover:text-[#1a4db0] dark:border-slate-700 dark:bg-slate-900 dark:hover:border-blue-500 dark:hover:bg-blue-950/40 dark:hover:text-blue-200"
                >
                  <span className="text-3xl">+</span>
                  <span className="text-sm font-semibold">
                    {containerListTab === "active" ? pick("진행 중 컨테이너가 없습니다", "No active containers found") : pick("완료된 컨테이너가 없습니다", "No completed containers found")}
                  </span>
                  <span className="text-xs">
                    {containerListTab === "active"
                      ? pick("+ 컨테이너 추가를 클릭하거나 필터를 조정하세요", "Click + Add Container, or adjust the filters")
                      : pick("입고 완료 후 완료된 컨테이너가 여기에 표시됩니다", "Completed containers will appear here after stock-in is complete")}
                  </span>
                </button>
              </div>
            )}
          </div>
        </aside>

        <main className="min-w-0 bg-white dark:bg-slate-950">
          {isFormOpen ? (
            <div className="h-full overflow-y-auto px-7 py-6">
              <ContainerCreateForm
                form={form}
                formError={formError}
                isEditing={Boolean(editingContainerId)}
                saving={savingContainer}
                draftItems={draftItems}
                skuInput={skuInput}
                qtyInput={qtyInput}
                cbmInput={cbmInput}
                memoInput={memoInput}
                draftQty={draftQty}
                draftCbm={draftCbm}
                cbmCapacity={cbmCapacity}
                warehouses={warehouses}
                loadingWarehouses={loadingWarehouses}
                factories={factories}
                heldProductTypes={normalizeContainerProductTypes(
                  containers.find((container) => container.id === editingContainerId)?.heldProductTypes,
                )}
                onFactoryBlur={() => void upsertFactoryIfNew(form.factory)}
                onClose={closeForm}
                onSave={saveContainer}
                onSaveDetails={saveContainerDetails}
                onUpdateForm={updateForm}
                onRemoveDraftItem={removeDraftItem}
                onRemoveDraftItems={removeDraftItems}
                onSkuInputChange={setSkuInput}
                onSkuInputBlur={fillCreateSkuCbm}
                onQtyInputChange={setQtyInput}
                onCbmInputChange={setCbmInput}
                onMemoInputChange={setMemoInput}
                onCbmInputBlur={updateCreateSkuCbm}
                onAddSkuToDraft={addSkuToDraft}
                onImportItems={importCreateFormItems}
                onDownloadTemplate={downloadContainerTemplate}
                onAddAvailableStock={
                  editingContainerId
                    ? () => setAvailableStockContainerId(editingContainerId)
                    : () => window.alert(pick("사용 가능 재고를 추가하기 전에 컨테이너를 먼저 저장하세요.", "Please save the container first before adding available stock."))
                }
              />
            </div>
          ) : loadingContainers ? (
            <div className="flex h-full min-h-[520px] flex-col items-center justify-center gap-3 text-muted-foreground">
              <div className="text-sm font-medium">{pick("컨테이너 상세 정보 불러오는 중...", "Loading container details...")}</div>
              <div className="text-xs">{pick("fc_containers 및 fc_container_items 읽는 중", "Reading fc_containers and fc_container_items")}</div>
            </div>
          ) : selectedContainer ? (
            <div className="h-full overflow-y-auto px-7 py-6">
              <ContainerCard
                container={selectedContainer}
                expanded
                onToggle={() => undefined}
                inlineEditDrafts={inlineEditDrafts}
                onStartEditItem={startInlineEdit}
                onUpdateInlineEditDraft={updateInlineEditDraft}
                onSaveInlineEditDraft={saveInlineEdit}
                onFillInlineEditCbm={fillInlineEditCbm}
                onUpdateInlineEditCbm={updateInlineEditCbm}
                onCancelInlineEditDraft={cancelInlineEdit}
                onDeleteItem={deleteContainerItem}
                inlineSkuDraft={inlineSkuDrafts[selectedContainer.id]}
                onStartAddItem={startInlineSkuAdd}
                onUpdateInlineSkuDraft={updateInlineSkuDraft}
                onSaveInlineSkuDraft={saveInlineSkuAdd}
                onFillInlineSkuCbm={fillInlineSkuCbm}
                onUpdateInlineSkuCbm={updateInlineSkuCbm}
                onCancelInlineSkuDraft={cancelInlineSkuAdd}
                onImportItems={importItemsIntoTarget}
                importTargets={importTargets}
                onExportItems={exportContainerItems}
                onEditContainer={openEditForm}
                onAddAvailableStock={(id) => setAvailableStockContainerId(id)}
                onRemoveAvailableAllocation={removeAvailableStockAllocation}
                onRemoveAvailableAllocations={removeAvailableStockAllocations}
                canDeleteContainers={canDeleteContainers}
                canRevertStatus={canEditContainers}
                canEditColor={canEditContainers}
                onChangeColor={changeContainerColor}
                onDeletePackingList={deletePackingList}
                onChangeStatus={(id) => setStatusModalContainerId(id)}
                onDeleteContainer={deleteContainer}
                warehouseNameByCode={warehouseNameByCode}
                skuListCollapsed={skuListCollapsed ?? false}
                onToggleSkuList={() => setSkuListCollapsed((current) => !(current ?? false))}
                initialSkuSearch={targetSku}
                detailMode
              />
            </div>
          ) : (
            <div className="flex h-full min-h-[520px] flex-col items-center justify-center gap-3 text-muted-foreground">
              <PackageOpen className="h-12 w-12 opacity-40" aria-hidden="true" />
              <div className="text-sm font-medium">{pick("컨테이너를 선택하거나 새로 추가하세요", "Select a container or add a new one")}</div>
              <div className="text-xs">{pick("왼쪽 목록에서 컨테이너를 클릭하면 SKU 상세 정보를 볼 수 있습니다", "Click a container in the left list to view SKU details")}</div>
              <button
                type="button"
                onClick={openForm}
                className="mt-2 rounded-md bg-[#1a5cdb] px-3 py-2 text-sm font-medium text-white hover:bg-[#1650c4]"
              >
                {pick("+ 컨테이너 추가", "+ Add Container")}
              </button>
            </div>
          )}
        </main>
      </div>
      {statusModalContainerId ? (
        <StatusChangeModal
          currentStatus={containers.find((c) => c.id === statusModalContainerId)?.status ?? "draft"}
          packingListFileId={containers.find((c) => c.id === statusModalContainerId)?.packingListFileId ?? null}
          packingListFileName={containers.find((c) => c.id === statusModalContainerId)?.packingListFileName ?? null}
          packingListDownloadUrl={apiPath(`/api/containers/${encodeURIComponent(statusModalContainerId)}/packing-list`)}
          onDeletePackingList={() => deletePackingList(statusModalContainerId)}
          onConfirm={(newStatus, file) => changeContainerStatus(statusModalContainerId, newStatus, file)}
          onClose={() => setStatusModalContainerId(null)}
          canRevert={session?.user?.role === "admin" || session?.user?.role === "planner"}
          workbenchStatus={containers.find((c) => c.id === statusModalContainerId)?.workbenchStatus ?? null}
          confirmedDate={containers.find((c) => c.id === statusModalContainerId)?.confirmedDate ?? null}
          confirmedTime={containers.find((c) => c.id === statusModalContainerId)?.confirmedTime ?? null}
          destWarehouseName={containers.find((c) => c.id === statusModalContainerId)?.destination ?? null}
          onSaveConfirmed={(date, time) => saveConfirmedDelivery(statusModalContainerId, date, time)}
        />
      ) : null}
      {bulkStatusModalOpen ? (
        <BulkStatusChangeModal
          containers={selectedExportContainers}
          saving={savingContainer}
          onConfirm={(newStatus) => void changeSelectedContainerStatus(newStatus)}
          onClose={() => setBulkStatusModalOpen(false)}
        />
      ) : null}
      {availableStockContainerId ? (
        <AvailableStockModal
          containerId={availableStockContainerId}
          onAdd={(allocations) => addAvailableStockToContainer(availableStockContainerId, allocations)}
          onClose={() => setAvailableStockContainerId(null)}
        />
      ) : null}
      {savingContainer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30">
          <div className="flex flex-col items-center gap-3 rounded-xl bg-white px-10 py-8 shadow-xl">
            <svg className="animate-spin h-8 w-8 text-[#1a5cdb]" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
            </svg>
            <span className="text-sm font-medium text-gray-700">저장 중...</span>
          </div>
        </div>
      )}
    </section>
  );
}


function ContainerStat({ label, value, sub }: { label: string; value: string | number; sub: string }) {
  return (
    <div className="border-r border-[#e2dfd8] px-5 py-3 last:border-r-0 dark:border-slate-700">
      <div className="text-[10px] uppercase tracking-[0.04em] text-muted-foreground">{label}</div>
      <div className="mt-1 text-xl font-semibold">{value}</div>
      <div className="mt-0.5 text-[11px] text-muted-foreground">{sub}</div>
    </div>
  );
}

function ContainerCreateForm({
  form,
  formError,
  isEditing,
  saving,
  draftItems,
  skuInput,
  qtyInput,
  cbmInput,
  memoInput,
  draftQty,
  draftCbm,
  cbmCapacity,
  warehouses,
  loadingWarehouses,
  factories,
  heldProductTypes,
  onFactoryBlur,
  onClose,
  onSave,
  onSaveDetails,
  onUpdateForm,
  onRemoveDraftItem,
  onRemoveDraftItems,
  onSkuInputChange,
  onSkuInputBlur,
  onQtyInputChange,
  onCbmInputChange,
  onCbmInputBlur,
  onMemoInputChange,
  onAddSkuToDraft,
  onImportItems,
  onDownloadTemplate,
  onAddAvailableStock,
}: {
  form: ContainerFormState;
  formError: string | null;
  isEditing: boolean;
  saving: boolean;
  draftItems: ContainerItem[];
  skuInput: string;
  qtyInput: string;
  cbmInput: string;
  memoInput: string;
  draftQty: number;
  draftCbm: number;
  cbmCapacity: number;
  warehouses: WarehouseOption[];
  loadingWarehouses: boolean;
  factories: FactoryOption[];
  /** The product types of the SKUs the container already holds. They stay
   *  ticked: the server keeps them whatever is sent. */
  heldProductTypes: ContainerProductType[];
  onFactoryBlur: () => void;
  onClose: () => void;
  onSave: () => void | Promise<void>;
  onSaveDetails: () => void | Promise<void>;
  onUpdateForm: <K extends keyof ContainerFormState>(key: K, value: ContainerFormState[K]) => void;
  onRemoveDraftItem: (sku: string) => void | Promise<void>;
  onRemoveDraftItems: (skus: string[]) => boolean | Promise<boolean>;
  onSkuInputChange: (value: string) => void;
  onSkuInputBlur: () => void | Promise<void>;
  onQtyInputChange: (value: string) => void;
  onCbmInputChange: (value: string) => void;
  onCbmInputBlur: () => void | Promise<void>;
  onMemoInputChange: (value: string) => void;
  onAddSkuToDraft: () => void | Promise<void>;
  onImportItems: (file: File) => void | Promise<void>;
  onDownloadTemplate: () => void;
  onAddAvailableStock?: () => void;
}) {
  const { pick } = useI18n();
  const importRef = useRef<HTMLInputElement | null>(null);
  const draftSkuDragRef = useRef<{ active: boolean; checked: boolean; lastSku: string | null }>({
    active: false,
    checked: false,
    lastSku: null,
  });
  const [skuSearch, setSkuSearch] = useState("");
  const [selectedDraftSkus, setSelectedDraftSkus] = useState<string[]>([]);
  const [deletingSelectedDraftSkus, setDeletingSelectedDraftSkus] = useState(false);
  const statusLabel = statusOptions.find((opt) => opt.value === form.status)?.shortLabel ?? form.status;
  const canChangeStructure = form.status === "draft" || form.status === "final-list-sent";
  const loadRate = cbmCapacity > 0 ? (draftCbm / cbmCapacity) * 100 : 0;
  const containersNeeded = draftCbm > 0 ? Math.ceil(draftCbm / cbmCapacity) : 0;
  const normalizedSkuSearch = skuSearch.trim().toLowerCase();
  const visibleDraftItems = normalizedSkuSearch
    ? draftItems.filter((item) => item.sku.toLowerCase().includes(normalizedSkuSearch))
    : draftItems;
  const activeSelectedDraftSkus = selectedDraftSkus.filter((sku) =>
    draftItems.some((item) => item.sku === sku)
  );
  const visibleDraftSkus = visibleDraftItems.map((item) => item.sku);
  const allVisibleDraftSkusSelected = visibleDraftSkus.length > 0
    && visibleDraftSkus.every((sku) => activeSelectedDraftSkus.includes(sku));

  function toggleDraftSku(sku: string, checked: boolean) {
    setSelectedDraftSkus((current) => {
      const next = new Set(current);
      if (checked) next.add(sku);
      else next.delete(sku);
      return [...next];
    });
  }

  function toggleVisibleDraftSkus(checked: boolean) {
    setSelectedDraftSkus((current) => {
      const next = new Set(current);
      visibleDraftSkus.forEach((sku) => {
        if (checked) next.add(sku);
        else next.delete(sku);
      });
      return [...next];
    });
  }

  function endDraftSkuDrag() {
    draftSkuDragRef.current = { active: false, checked: false, lastSku: null };
  }

  function beginDraftSkuDrag(event: PointerEvent<HTMLDivElement>, sku: string, selected: boolean) {
    if (!canChangeStructure || event.button !== 0) return;

    event.preventDefault();
    const checked = !selected;
    draftSkuDragRef.current = { active: true, checked, lastSku: sku };
    toggleDraftSku(sku, checked);
    window.addEventListener("pointerup", endDraftSkuDrag, { once: true });
  }

  function applyDraftSkuDrag(sku: string) {
    const drag = draftSkuDragRef.current;
    if (!drag.active || drag.lastSku === sku) return;

    drag.lastSku = sku;
    toggleDraftSku(sku, drag.checked);
  }

  async function deleteSelectedDraftItems() {
    if (activeSelectedDraftSkus.length === 0 || deletingSelectedDraftSkus) return;

    setDeletingSelectedDraftSkus(true);
    try {
      const deleted = await onRemoveDraftItems(activeSelectedDraftSkus);
      if (deleted) {
        setSelectedDraftSkus((current) => current.filter((sku) => !activeSelectedDraftSkus.includes(sku)));
      }
    } finally {
      setDeletingSelectedDraftSkus(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Title row */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-base font-semibold">{isEditing ? pick("컨테이너 수정", "Edit Container") : pick("신규 컨테이너 등록", "New Container Registration")}</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">{pick("컨테이너의 기본 정보와 일정을 입력하세요.", "Enter the basic information and schedule for this container.")}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close container form"
          className="flex h-8 w-8 items-center justify-center rounded-full border border-[#cccac4] bg-white text-lg leading-none text-muted-foreground transition-colors hover:bg-[#f0eee9] hover:text-foreground"
        >
          X
        </button>
      </div>

      {/* Card 1: Container Details */}
      <FormCard
        title={pick("컨테이너 정보", "Container Details")}
        right={
          <span className="rounded-full bg-[#f0eee9] px-2 py-1 text-[11px] font-semibold text-muted-foreground">
            {statusLabel}
          </span>
        }
      >
        <div className="grid gap-3 md:grid-cols-3">
          <Field label={pick("컨테이너 번호", "Container No.")}>
            <input className="form-input bg-white" value={form.number} onChange={(event) => onUpdateForm("number", event.target.value)} placeholder="#165" />
          </Field>
          <Field label={pick("상태", "Status")}>
            <div
              aria-readonly="true"
              className="form-input flex items-center bg-[#f8f7f4] text-foreground"
            >
              {statusOptions.find((option) => option.value === form.status)?.label ?? form.status}
            </div>
          </Field>
          <Field label={pick("CBM 용량", "CBM Capacity")}>
            <input className="form-input bg-white" type="number" step="0.1" value={form.cbmCapacity} onChange={(event) => onUpdateForm("cbmCapacity", event.target.value)} placeholder="80" />
          </Field>
          <Field label={pick("공장", "Factory")}>
            <input
              className="form-input bg-white"
              value={form.factory}
              onChange={(event) => onUpdateForm("factory", event.target.value)}
              onBlur={onFactoryBlur}
              placeholder="Guangzhou A Factory"
              list="factory-datalist"
              autoComplete="off"
            />
            <datalist id="factory-datalist">
              {factories.map((f) => (
                <option key={f.id} value={f.factoryName} />
              ))}
            </datalist>
          </Field>
          <Field label={pick("목적지 창고", "Destination Warehouse")}>
            <select className="form-input bg-white" value={form.destination} onChange={(event) => onUpdateForm("destination", event.target.value)}>
              {loadingWarehouses ? (
                <option value="">{pick("창고 불러오는 중...", "Loading warehouses...")}</option>
              ) : warehouses.length > 0 ? (
                warehouses.map((warehouse) => (
                  <option key={warehouse.id} value={warehouse.warehouseCode}>
                    {warehouse.warehouseName}
                  </option>
                ))
              ) : (
                <option value="">{pick("활성 창고 없음", "No active warehouses")}</option>
              )}
            </select>
          </Field>
          <div />
        </div>

        {/* Product types: which product pages this container shows on */}
        <div className="mt-3">
          <Field label={pick("제품군 (하나 이상)", "Product types (one or more)")}>
            <div className="flex flex-wrap gap-2" role="group" aria-label={pick("제품군", "Product types")}>
              {CONTAINER_PRODUCT_TYPES.map((type) => {
                const held = heldProductTypes.includes(type);
                const checked = held || form.productTypes.includes(type);
                return (
                  <label
                    key={type}
                    title={held ? pick("이 제품군의 SKU가 담겨 있어 해제할 수 없습니다.", "This container holds SKUs of this product type, so it cannot be unticked.") : undefined}
                    className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs transition-colors ${
                      checked
                        ? "border-[#9db7f5] bg-[#ebf0fd] font-semibold text-[#1a4db0] dark:border-blue-700 dark:bg-blue-950/40 dark:text-blue-200"
                        : "border-[#cccac4] bg-white text-foreground dark:border-slate-700 dark:bg-slate-900"
                    } ${held ? "cursor-not-allowed opacity-80" : "cursor-pointer"}`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={held}
                      onChange={(event) => onUpdateForm(
                        "productTypes",
                        event.target.checked
                          ? normalizeContainerProductTypes([...form.productTypes, type])
                          : form.productTypes.filter((value) => value !== type),
                      )}
                    />
                    {CONTAINER_PRODUCT_TYPE_LABELS[type]}
                  </label>
                );
              })}
            </div>
            <p className="mt-1.5 text-[11px] text-muted-foreground">
              {pick(
                "컨테이너는 선택한 제품군 페이지에만 표시됩니다. SKU를 추가하면 그 SKU의 제품군이 자동으로 선택됩니다.",
                "The container shows only on the pages of the product types selected. Adding a SKU selects that SKU's product type automatically.",
              )}
            </p>
          </Field>
        </div>

        {/* Date section */}
        <div className="mt-3 grid gap-3 md:grid-cols-4">
          <Field label={pick("예상 선적일", "Est. Loading")}>
            <input className="form-input bg-white" type="date" value={form.estLoading} onChange={(event) => onUpdateForm("estLoading", event.target.value)} />
          </Field>
          <Field label="ETD NGB">
            <input className="form-input bg-white" type="date" value={form.etdNgb} onChange={(event) => onUpdateForm("etdNgb", event.target.value)} />
          </Field>
          <Field label="ETA LAX/LGB">
            <input className="form-input bg-white" type="date" value={form.etaLaxLgb} onChange={(event) => onUpdateForm("etaLaxLgb", event.target.value)} />
          </Field>
          <Field label={pick("창고 입고일 (ETA)", "Warehouse (ETA)")}>
            <input className="form-input bg-white" type="date" value={form.eta} onChange={(event) => onUpdateForm("eta", event.target.value)} />
          </Field>
        </div>

        <div className="mt-3">
          <Field label={pick("메모", "Notes")}>
            <textarea
              className="form-input min-h-[88px] resize-y bg-white"
              value={form.note}
              onChange={(event) => onUpdateForm("note", event.target.value)}
              placeholder={pick("공장 지시사항, 패킹 메모, 특별 취급...", "Factory instructions, packing notes, special handling...")}
            />
          </Field>
        </div>
        {isEditing ? (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[#e2dfd8] pt-4">
            <p className="text-xs text-muted-foreground">
              {pick("이 저장은 메모를 포함한 컨테이너 정보를 업데이트합니다. SKU 정보는 업데이트되지 않습니다.", "This Save updates Container Details, including Notes. SKU information is not updated.")}
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={onClose}
                disabled={saving}
                className="rounded-md border border-[#cccac4] bg-white px-4 py-2 text-sm font-medium hover:bg-[#f0eee9] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {pick("취소", "Cancel")}
              </button>
              <button
                type="button"
                onClick={() => void onSaveDetails()}
                disabled={saving}
                className="rounded-md bg-[#1a5cdb] px-4 py-2 text-sm font-medium text-white hover:bg-[#1650c4] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {saving ? pick("저장 중...", "Saving...") : pick("저장", "Save")}
              </button>
            </div>
          </div>
        ) : null}
      </FormCard>

      {/* Card 2: SKU Quantities */}
      <FormCard
        title={pick("SKU 주문 수량", "SKU Order Quantities")}
        right={
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted-foreground">{draftItems.length}</span>
            {canChangeStructure ? (
              <>
                <button
                  type="button"
                  onClick={() => void deleteSelectedDraftItems()}
                  disabled={activeSelectedDraftSkus.length === 0 || deletingSelectedDraftSkus}
                  className="rounded-md border border-[#f2b8b5] bg-[#fff5f5] px-3 py-1.5 text-xs font-semibold text-[#c42b2b] hover:bg-[#fee2e2] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {deletingSelectedDraftSkus ? pick("삭제 중...", "Deleting...") : pick(`선택 삭제 (${activeSelectedDraftSkus.length})`, `Delete Selected (${activeSelectedDraftSkus.length})`)}
                </button>
                <input
                  ref={importRef}
                  type="file"
                  accept=".csv,.xlsx,.xls"
                  className="hidden"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) void onImportItems(file);
                    if (importRef.current) importRef.current.value = "";
                  }}
                />
                <button
                  type="button"
                  onClick={() => importRef.current?.click()}
                  className="rounded-md border border-[#9ed8c8] bg-[#e6f5f0] px-3 py-1.5 text-xs font-semibold text-[#0a5e45] hover:bg-[#d4ede6]"
                >
                  {pick("CSV/Excel 가져오기", "CSV/Excel Import")}
                </button>
                <button
                  type="button"
                  onClick={onDownloadTemplate}
                  className="rounded-md border border-[#cccac4] bg-white px-3 py-1.5 text-xs text-muted-foreground hover:bg-[#f0eee9]"
                >
                  {pick("템플릿 다운로드", "Download Template")}
                </button>
              </>
            ) : null}
          </div>
        }
      >
        {isEditing ? (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-muted-foreground">
              {pick(`${visibleDraftItems.length} / ${draftItems.length} SKU 표시 중`, `Showing ${visibleDraftItems.length} of ${draftItems.length} SKUs`)}
            </div>
            <div className="flex items-center gap-2">
              <input
                aria-label="Search SKU in edit container"
                className="form-input w-64 bg-white font-mono text-xs"
                placeholder={pick("SKU 검색...", "Search SKU...")}
                value={skuSearch}
                onChange={(event) => setSkuSearch(event.target.value)}
              />
              {skuSearch ? (
                <button
                  type="button"
                  onClick={() => setSkuSearch("")}
                  className="rounded-md border border-[#cccac4] bg-white px-3 py-2 text-xs font-medium text-muted-foreground hover:bg-[#f0eee9]"
                >
                  {pick("지우기", "Clear")}
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
        <div className="overflow-hidden rounded-lg border border-[#e2dfd8]">
          <div className={`grid bg-[#f0eee9] px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.04em] text-muted-foreground ${canChangeStructure ? "grid-cols-[32px_2fr_1.4fr_0.8fr_0.9fr_0.9fr_64px]" : "grid-cols-[2fr_1.4fr_0.8fr_0.9fr_0.9fr]"}`}>
            {canChangeStructure ? (
              <div>
                <input
                  type="checkbox"
                  aria-label="Select visible SKUs"
                  checked={allVisibleDraftSkusSelected}
                  disabled={visibleDraftSkus.length === 0}
                  onChange={(event) => toggleVisibleDraftSkus(event.target.checked)}
                />
              </div>
            ) : null}
            <div>Master SKU</div>
            <div className="text-right">{pick("수량", "Qty")}</div>
            <div className="text-right">CBM / Unit</div>
            <div className="text-right">{pick("총 CBM", "Total CBM")}</div>
            <div>Memo</div>
            {canChangeStructure ? <div className="text-right">{pick("삭제", "Delete")}</div> : null}
          </div>

          {visibleDraftItems.map((item) => {
            const selected = activeSelectedDraftSkus.includes(item.sku);
            const toggleRow = () => {
              if (!canChangeStructure) return;
              toggleDraftSku(item.sku, !selected);
            };

            return (
              <div
                key={item.sku}
                role={canChangeStructure ? "button" : undefined}
                tabIndex={canChangeStructure ? 0 : undefined}
                aria-label={canChangeStructure ? `Toggle ${item.sku} for deletion` : undefined}
                onPointerDown={canChangeStructure ? (event) => beginDraftSkuDrag(event, item.sku, selected) : undefined}
                onPointerEnter={canChangeStructure ? () => applyDraftSkuDrag(item.sku) : undefined}
                onKeyDown={canChangeStructure ? (event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  toggleRow();
                } : undefined}
                className={`grid items-center border-t border-[#e2dfd8] px-3 py-2 text-sm last:rounded-b-lg ${
                  canChangeStructure
                    ? "grid-cols-[32px_2fr_1.4fr_0.8fr_0.9fr_0.9fr_64px] cursor-pointer hover:bg-[#f8f7f4]"
                    : "grid-cols-[2fr_1.4fr_0.8fr_0.9fr_0.9fr]"
                } ${selected ? "bg-[#ebf0fd]" : ""}`}
              >
                {canChangeStructure ? (
                  <div>
                    <input
                      type="checkbox"
                      aria-label={`Select ${item.sku}`}
                      checked={selected}
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => event.stopPropagation()}
                      onChange={(event) => toggleDraftSku(item.sku, event.target.checked)}
                    />
                  </div>
                ) : null}
                <span className="font-mono text-xs font-medium">{item.sku}</span>
                <span className="text-right tabular-nums">{formatNumber(item.qty)}</span>
                <span className="text-right font-mono text-xs tabular-nums">{item.cbm.toFixed(6)}</span>
                <span className="text-right font-mono text-xs tabular-nums">{(item.qty * item.cbm).toFixed(6)}</span>
                <span className="truncate text-xs text-muted-foreground">{item.skuMemo ?? ""}</span>
                {canChangeStructure ? (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => {
                        event.stopPropagation();
                        toggleDraftSku(item.sku, false);
                        void onRemoveDraftItem(item.sku);
                      }}
                      className="text-xs font-semibold text-[#c42b2b] hover:underline"
                    >
                      {pick("삭제", "Delete")}
                    </button>
                  </div>
                ) : null}
              </div>
            );
          })}
          {normalizedSkuSearch && visibleDraftItems.length === 0 ? (
            <div className="border-t border-[#e2dfd8] px-3 py-8 text-center text-sm text-muted-foreground">
              {pick(`"${skuSearch.trim()}"에 해당하는 SKU가 없습니다.`, `No SKUs match "${skuSearch.trim()}".`)}
            </div>
          ) : null}

          {/* Inline add row */}
          {canChangeStructure ? (
          <div className="grid grid-cols-[32px_2fr_1.4fr_0.8fr_0.9fr_0.9fr_64px] items-end gap-2 border-t border-[#e2dfd8] bg-[#fbfaf8] px-3 py-2">
            <div />
            <input
              className="form-input font-mono text-xs"
              value={skuInput}
              onChange={(event) => onSkuInputChange(event.target.value)}
              onBlur={() => void onSkuInputBlur()}
              placeholder="Master SKU..."
            />
            <input
              className="form-input"
              type="number"
              value={qtyInput}
              onChange={(event) => onQtyInputChange(event.target.value)}
              placeholder="Qty"
            />
            <input
              className="form-input font-mono text-xs"
              type="number"
              step="0.000001"
              value={cbmInput}
              onChange={(event) => onCbmInputChange(event.target.value)}
              onBlur={() => void onCbmInputBlur()}
              placeholder="0.048852"
            />
            <div className="font-mono text-xs text-muted-foreground">
              {skuInput && cbmInput && qtyInput
                ? (parseFloat(cbmInput) * parseInt(qtyInput, 10) || 0).toFixed(6)
                : "-"}
            </div>
            <input
              className="form-input text-xs"
              value={memoInput}
              onChange={(event) => onMemoInputChange(event.target.value)}
              placeholder="Memo..."
            />
            <div />
          </div>
          ) : null}
        </div>

        <div className="mt-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            {canChangeStructure ? (
              <button
                type="button"
                onClick={() => void onAddSkuToDraft()}
                className="rounded-md bg-[#1a5cdb] px-4 py-2 text-sm font-medium text-white hover:bg-[#1650c4]"
              >
                {pick("+ 추가", "+ Add")}
              </button>
            ) : null}
            {canChangeStructure && onAddAvailableStock ? (
              <button
                type="button"
                onClick={onAddAvailableStock}
                className="rounded-lg border border-[#9ed8c8] bg-[#e6f5f0] px-4 py-2 text-sm font-medium text-[#0a5e45] hover:bg-[#d9f0e8]"
              >
                {pick("+ 가용 재고 추가", "+ Add Available Stock")}
              </button>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
            <span>{pick("총 SKU:", "Total SKUs:")} <strong className="text-foreground">{draftItems.length}</strong></span>
            <span>{pick("총 수량:", "Total Qty:")} <strong className="text-foreground">{formatNumber(draftQty)}</strong></span>
            <span>{pick("총 CBM:", "Total CBM:")} <strong className="text-foreground">{draftCbm.toFixed(2)} m3</strong></span>
          </div>
        </div>

        {formError ? (
          <div className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{formError}</div>
        ) : null}
      </FormCard>

      {/* Card 3: CBM Simulation */}
      <FormCard title={pick("CBM 시뮬레이션", "CBM Simulation")}>
        <div className="grid gap-3 md:grid-cols-3">
          <MetricBox label={pick("총 CBM", "Total CBM")} value={`${draftCbm.toFixed(1)} m3`} />
          <MetricBox label={pick("적재율", "Load Rate")} value={`${loadRate.toFixed(0)}%`} />
          <MetricBox label={pick("필요 컨테이너 수", "Containers Needed")} value={String(containersNeeded)} />
        </div>
        <div className="mt-3 text-xs text-muted-foreground">
          {pick(`컨테이너당 ${cbmCapacity} m3 기준 / 권장 적재율 80-95%`, `Based on ${cbmCapacity} m3 per container / recommended load rate 80-95%`)}
        </div>
      </FormCard>

      {/* Footer */}
      <div className="flex gap-2 pb-2">
        <button type="button" onClick={onClose} className="rounded-md border border-[#cccac4] bg-white px-4 py-2 text-sm font-medium hover:bg-[#f0eee9]">
          {pick("취소", "Cancel")}
        </button>
        <button
          type="button"
          onClick={() => void onSave()}
          disabled={saving}
          className="rounded-md bg-[#1a5cdb] px-4 py-2 text-sm font-medium text-white hover:bg-[#1650c4] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {saving ? pick("저장 중...", "Saving...") : pick("저장", "Save")}
        </button>
      </div>
    </div>
  );
}

function Field({ label, children, className = "" }: { label: string; children: ReactNode; className?: string }) {
  return (
    <label className={`flex flex-col gap-1 ${className}`}>
      <span className="text-[11px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

function FormCard({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-[#e2dfd8] bg-white p-4 shadow-sm">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3 border-b border-[#e2dfd8] pb-3">
        <h2 className="text-sm font-semibold">{title}</h2>
        {right}
      </div>
      {children}
    </section>
  );
}

function MetricBox({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-[#e2dfd8] p-3">
      <div className="text-[11px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">{label}</div>
      <div className="mt-1 text-xl font-semibold text-[#1a5cdb]">{value}</div>
    </div>
  );
}

function ContainerCard({
  container,
  expanded,
  onToggle,
  inlineEditDrafts,
  onStartEditItem,
  onUpdateInlineEditDraft,
  onSaveInlineEditDraft,
  onFillInlineEditCbm,
  onUpdateInlineEditCbm,
  onCancelInlineEditDraft,
  onDeleteItem,
  inlineSkuDraft,
  onStartAddItem,
  onUpdateInlineSkuDraft,
  onSaveInlineSkuDraft,
  onFillInlineSkuCbm,
  onUpdateInlineSkuCbm,
  onCancelInlineSkuDraft,
  onImportItems,
  importTargets,
  onExportItems,
  onEditContainer,
  onAddAvailableStock,
  onRemoveAvailableAllocation,
  onRemoveAvailableAllocations,
  canDeleteContainers = false,
  canRevertStatus = false,
  canEditColor = false,
  onChangeColor,
  onDeletePackingList,
  onChangeStatus,
  onDeleteContainer,
  warehouseNameByCode,
  skuListCollapsed = false,
  onToggleSkuList,
  initialSkuSearch = "",
  detailMode = false,
}: {
  container: MockContainer;
  expanded: boolean;
  onToggle: () => void;
  inlineEditDrafts: Record<string, InlineEditDraft | undefined>;
  onStartEditItem: (containerId: string, item: ContainerItem) => void;
  onUpdateInlineEditDraft: (containerId: string, sku: string, patch: Partial<InlineEditDraft>) => void;
  onSaveInlineEditDraft: (containerId: string, sku: string) => void | Promise<void>;
  onFillInlineEditCbm: (containerId: string, sku: string) => void | Promise<void>;
  onUpdateInlineEditCbm: (containerId: string, sku: string) => void | Promise<void>;
  onCancelInlineEditDraft: (containerId: string, sku: string) => void;
  onDeleteItem: (containerId: string, sku: string) => void | Promise<void>;
  inlineSkuDraft?: InlineSkuDraft;
  onStartAddItem: (containerId: string) => void;
  onUpdateInlineSkuDraft: (containerId: string, patch: Partial<InlineSkuDraft>) => void;
  onSaveInlineSkuDraft: (containerId: string) => void | Promise<void>;
  onFillInlineSkuCbm: (containerId: string) => void | Promise<void>;
  onUpdateInlineSkuCbm: (containerId: string) => void | Promise<void>;
  onCancelInlineSkuDraft: (containerId: string) => void;
  onImportItems: (containerId: string, file: File, target: ImportTarget) => void | Promise<void>;
  importTargets: ImportTarget[];
  onExportItems: (containerId: string) => void | Promise<void>;
  onEditContainer: (container: MockContainer) => void;
  onAddAvailableStock: (containerId: string) => void;
  onRemoveAvailableAllocation: (allocationId: string, containerId: string) => void | Promise<boolean>;
  onRemoveAvailableAllocations: (allocationIds: string[], containerId: string) => void | Promise<boolean>;
  canDeleteContainers?: boolean;
  canRevertStatus?: boolean;
  canEditColor?: boolean;
  onChangeColor: (containerId: string, color: string | null) => void | Promise<void>;
  onDeletePackingList: (containerId: string) => boolean | Promise<boolean>;
  onChangeStatus: (containerId: string) => void;
  onDeleteContainer: (containerId: string) => void;
  warehouseNameByCode?: Map<string, string>;
  skuListCollapsed?: boolean;
  onToggleSkuList?: () => void;
  initialSkuSearch?: string;
  detailMode?: boolean;
}) {
  const { pick } = useI18n();
  const totalQty = container.items.reduce((sum, item) => sum + item.qty, 0);
  const usedCbm = container.items.reduce((sum, item) => sum + item.qty * item.cbm, 0);
  const cbmUsage = container.cbmCapacity
    ? Math.min((usedCbm / container.cbmCapacity) * 100, 100)
    : 0;
  const cbmColor = cbmUsage > 95 ? "#c42b2b" : cbmUsage > 80 ? "#ef9f27" : "#1a5cdb";
  const isStructureLocked = false;
  const isStockInCompleted = container.status === "complete";
  // Cancelled in Workbench: kept here, locked, and counted nowhere.
  const isCancelled = container.workbenchStatus === "CANCELLED";
  // Workbench keeps every container it has past Draft; deleting DP's copy
  // would only have it read back. The server refuses it too.
  const keptByWorkbench = Boolean(container.workbenchStatus);
  const isFullyLocked = container.status === "packing-list-received" || isStockInCompleted;
  const canEditContainer = !isStockInCompleted;
  const canEditQuantity = !isFullyLocked;
  const canChangeStructure = !isStructureLocked && !isFullyLocked;
  const canExportItems = !isFullyLocked;
  const canDeleteThisContainer = canDeleteContainers && (!isFullyLocked || isStockInCompleted);
  const removableAllocationIds = container.items.flatMap((item) => (item.allocations ?? []).map((allocation) => allocation.id));
  const [selectedAllocationIds, setSelectedAllocationIds] = useState<string[]>([]);
  const [deletingSelectedAllocations, setDeletingSelectedAllocations] = useState(false);
  const [skuSearch, setSkuSearch] = useState(initialSkuSearch);
  const [detailPanel, setDetailPanel] = useState<"sku" | "history">("sku");
  const inlineSkuRowRef = useRef<HTMLDivElement | null>(null);
  const inlineSkuInputRef = useRef<HTMLInputElement | null>(null);
  // The Import menu picks a target, then opens the file dialog; the choice has
  // to survive that round trip without re-rendering the menu away.
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const importTargetRef = useRef<ImportTarget | null>(null);
  const hasInlineSkuDraft = Boolean(inlineSkuDraft);
  const normalizedSkuSearch = skuSearch.trim().toLowerCase();
  const visibleItems = normalizedSkuSearch
    ? container.items.filter((item) => item.sku.toLowerCase().includes(normalizedSkuSearch))
    : container.items;
  const activeSelectedAllocationIds = selectedAllocationIds.filter((id) => removableAllocationIds.includes(id));
  const getEditDraft = (sku: string) => inlineEditDrafts[`${container.id}::${sku}`];
  const destinationLabel = warehouseNameByCode?.get(container.destination) ?? container.destination;

  useEffect(() => {
    setDetailPanel("sku");
  }, [container.id]);

  useEffect(() => {
    if (!hasInlineSkuDraft || !canChangeStructure || detailPanel !== "sku" || skuListCollapsed) return;

    const frameId = window.requestAnimationFrame(() => {
      inlineSkuRowRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
      const input = inlineSkuInputRef.current;
      if (!input) return;
      input.focus({ preventScroll: true });
      const cursorPosition = input.value.length;
      input.setSelectionRange(cursorPosition, cursorPosition);
    });

    return () => window.cancelAnimationFrame(frameId);
  }, [hasInlineSkuDraft, canChangeStructure, detailPanel, skuListCollapsed]);

  function toggleAllocationSelection(allocationIds: string[], checked: boolean) {
    setSelectedAllocationIds((current) => {
      const next = new Set(current);
      allocationIds.forEach((id) => {
        if (checked) next.add(id);
        else next.delete(id);
      });
      return [...next];
    });
  }

  async function removeSelectedAllocations() {
    if (activeSelectedAllocationIds.length === 0 || deletingSelectedAllocations) return;
    setDeletingSelectedAllocations(true);
    try {
      const deleted = await onRemoveAvailableAllocations(activeSelectedAllocationIds, container.id);
      if (deleted) setSelectedAllocationIds([]);
    } finally {
      setDeletingSelectedAllocations(false);
    }
  }

  return (
    <article className="relative overflow-hidden rounded-xl border border-[#e2dfd8] bg-white shadow-sm">
      {deletingSelectedAllocations ? (
        <div className="fixed inset-0 z-50 flex cursor-wait items-center justify-center bg-black/20">
          <div className="rounded-lg border border-[#e2dfd8] bg-white px-5 py-4 text-center shadow-xl">
            <div className="mx-auto mb-3 h-6 w-6 animate-spin rounded-full border-2 border-[#1a5cdb] border-t-transparent" />
            <div className="text-sm font-semibold">{pick("선택 항목 삭제 중...", "Deleting selected items...")}</div>
            <div className="mt-1 text-xs text-muted-foreground">{pick("작업이 완료될 때까지 잠시 기다려 주세요.", "Please wait until the operation is complete.")}</div>
          </div>
        </div>
      ) : null}
      <div
        role={detailMode ? undefined : "button"}
        tabIndex={detailMode ? undefined : 0}
        onClick={onToggle}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") onToggle();
        }}
        className={`flex w-full items-center gap-4 px-5 py-4 text-left transition-colors ${
          detailMode ? "cursor-default bg-white" : "hover:bg-[#f8f7f4]"
        }`}
      >
        {detailMode ? (
          <div onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
            <ContainerColorPicker
              value={container.calendarColor}
              defaultColor={statusColors[container.status]}
              disabled={!canEditColor}
              compact
              onChange={(color) => onChangeColor(container.id, color)}
            />
          </div>
        ) : (
          <span
            className="h-3.5 w-3.5 flex-shrink-0 rounded-full border-2 border-black/10"
            style={{
              backgroundColor: container.calendarColor ?? statusColors[container.status],
              boxShadow: `0 0 0 3px ${container.calendarColor ?? statusColors[container.status]}30`,
            }}
          />
        )}

        <div className="min-w-[60px] font-mono text-sm font-semibold">{container.number}</div>

        <div className="grid min-w-0 flex-1 grid-cols-2 gap-3 md:grid-cols-4">
          <ContainerMeta label={pick("공장", "Factory")}>{container.factory || pick("미배정", "Unassigned")}</ContainerMeta>
          <ContainerMeta label={pick("목적지", "Destination")}>{destinationLabel}</ContainerMeta>
          <ContainerMeta label="SKU">
            {container.items.length} {pick("종류", "kinds")} / {formatNumber(totalQty)} units
          </ContainerMeta>
          <ContainerMeta label="CBM">
            {usedCbm.toFixed(1)} / {container.cbmCapacity} m3
          </ContainerMeta>
        </div>

        <div className="hidden font-mono text-sm font-semibold text-[#1a5cdb] lg:block">
          Whse {container.eta || "—"}
        </div>

        <span className={`hidden rounded-full px-3 py-1 text-xs font-semibold xl:inline-flex ${statusPillClasses[container.status]}`}>
          {(workbenchStatusWord(container.workbenchStatus) ?? containerStatusLabels[container.status])}
        </span>

        {detailMode ? null : (
          <span
            aria-hidden="true"
            className={`h-0 w-0 flex-shrink-0 border-x-[6px] border-x-transparent ${
              expanded
                ? "border-b-[7px] border-b-muted-foreground"
                : "border-t-[7px] border-t-muted-foreground"
            }`}
          />
        )}
      </div>

      {expanded ? (
        <div className="border-t">
          {isStructureLocked ? (
            <div className="flex items-center gap-2 border-b border-[#fde68a] bg-[#fffbeb] px-5 py-2 text-xs text-[#92400e]">
              <span>{pick("패킹 리스트 발송: SKU 추가/삭제가 잠겼습니다. 선적 전까지 수량은 수정 가능합니다.", "Packing List Sent: SKU add/delete is locked. Qty can still be edited before shipment.")}</span>
            </div>
          ) : null}
          {isFullyLocked ? (
            <div className="flex items-center gap-2 border-b border-[#bfdbfe] bg-[#eff6ff] px-5 py-2 text-xs text-[#1d4ed8]">
              <span>
                {isCancelled
                  ? pick("Workbench에서 취소됨: 모든 계산에서 제외되며 수정할 수 없습니다.", "Cancelled in Workbench: left out of every calculation, and cannot be changed.")
                  : isStockInCompleted
                  ? pick("입고 완료: 수정 및 첨부 작업이 잠겼습니다.", "Stock-in completed: edits and attachment actions are locked.")
                  : pick("선적 완료: 실물 수량이 확정되어 모든 SKU 수정이 잠겼습니다.", "Shipped: all SKU edits are locked because physical quantities are confirmed.")}
              </span>
            </div>
          ) : null}
          <div className="border-b border-[#e2dfd8] bg-[#fafaf7] px-5 py-3">
            <div className="grid grid-cols-2 gap-x-6 gap-y-2 md:grid-cols-4">
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">{pick("예상 선적일", "Est. Loading")}</div>
                <div className="mt-0.5 font-mono text-xs font-semibold text-foreground">{container.estLoadingDate || "—"}</div>
              </div>
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">ETD NGB</div>
                <div className="mt-0.5 font-mono text-xs font-semibold text-foreground">{container.etdNgbDate || "—"}</div>
              </div>
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">ETA LAX/LGB</div>
                <div className="mt-0.5 font-mono text-xs font-semibold text-foreground">{container.etaLaxLgbDate || "—"}</div>
              </div>
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">{pick("창고 입고일", "Warehouse")}</div>
                <div className="mt-0.5 font-mono text-xs font-semibold text-[#1a5cdb]">{container.eta || "—"}</div>
              </div>
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">{pick("입고 확정", "Confirmed Delivery")}</div>
                {container.confirmedDate ? (
                  <div className="mt-0.5 font-mono text-xs font-semibold text-teal-600">
                    {container.confirmedDate}{container.confirmedTime ? ` ${container.confirmedTime}` : ""}
                    {container.destination ? <span className="ml-1 font-sans font-normal text-muted-foreground">· {container.destination}</span> : null}
                  </div>
                ) : (
                  <div className="mt-0.5 font-mono text-xs text-muted-foreground">{pick("확정 안됨", "Not confirmed")}</div>
                )}
              </div>
            </div>
            {container.packingListFileId && container.packingListFileName ? (
              <div className="mt-3 flex min-w-0 items-center gap-2">
                <a
                  href={apiPath(`/api/containers/${encodeURIComponent(container.id)}/packing-list`)}
                  onClick={(event) => event.stopPropagation()}
                  className="inline-flex min-w-0 items-center gap-1.5 text-xs font-semibold text-[#1a5cdb] hover:underline"
                  title={container.packingListFileName}
                >
                  <Download className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{container.packingListFileName}</span>
                </a>
                {canEditColor && container.status !== "packing-list-received" && container.status !== "complete" ? (
                  <button
                    type="button"
                    onClick={(event) => { event.stopPropagation(); void onDeletePackingList(container.id); }}
                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[#c42b2b] hover:bg-red-50"
                    title={pick("Packing List 삭제", "Delete Packing List")}
                    aria-label={pick("Packing List 삭제", "Delete Packing List")}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
          {container.note ? (
            <div className="border-b border-[#e2dfd8] bg-[#fffdf8] px-5 py-3">
              <div className="text-[10px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">{pick("메모", "Notes")}</div>
              <div className="mt-1 whitespace-pre-wrap text-sm text-foreground">{container.note}</div>
            </div>
          ) : null}
          {detailMode ? (
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#e2dfd8] bg-[#fbfaf8] px-5 py-3">
              <button
                type="button"
                onClick={() => setDetailPanel("sku")}
                className="flex-1 text-left"
              >
                <div className={`text-sm font-semibold ${detailPanel === "sku" ? "text-[#1a5cdb]" : "text-foreground"}`}>
                  {pick("SKU 목록", "SKU List")}
                </div>
                <div className="mt-0.5 text-xs text-muted-foreground">
                  {pick(`${visibleItems.length} / ${container.items.length} SKU 표시 중`, `Showing ${visibleItems.length} of ${container.items.length} SKUs`)}
                </div>
              </button>
              <div className="flex items-center gap-2">
                {detailPanel === "sku" && !skuListCollapsed ? (
                  <input
                    aria-label="Search SKU"
                    className="form-input w-64 bg-white font-mono text-xs"
                    placeholder={pick("SKU 검색...", "Search SKU...")}
                    value={skuSearch}
                    onChange={(event) => setSkuSearch(event.target.value)}
                  />
                ) : null}
                {detailPanel === "sku" && !skuListCollapsed && skuSearch ? (
                  <button
                    type="button"
                    onClick={() => setSkuSearch("")}
                    className="rounded-md border border-[#cccac4] bg-white px-3 py-2 text-xs font-medium text-muted-foreground hover:bg-[#f0eee9]"
                  >
                    {pick("지우기", "Clear")}
                  </button>
                ) : null}
                {detailPanel === "sku" ? (
                  <button
                    type="button"
                    aria-label={skuListCollapsed ? "Expand SKU List" : "Collapse SKU List"}
                    title={skuListCollapsed ? "Expand SKU List" : "Collapse SKU List"}
                    onClick={onToggleSkuList}
                    className="flex h-9 w-9 items-center justify-center rounded-md border border-[#cccac4] bg-white text-muted-foreground hover:bg-[#f0eee9]"
                  >
                    {skuListCollapsed ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
          <div className="flex flex-nowrap items-center gap-2 overflow-x-auto border-b border-[#e2dfd8] px-5 py-2">
            <button
              type="button"
              onClick={() => onEditContainer(container)}
              disabled={!canEditContainer}
              className="shrink-0 whitespace-nowrap rounded-lg border border-[#8fb8ff] bg-[#ebf0fd] px-4 py-2 text-sm font-medium text-[#1a5cdb] hover:bg-[#dfe9ff] disabled:cursor-not-allowed disabled:border-[#d8d6ce] disabled:bg-[#f0eee9] disabled:text-muted-foreground disabled:opacity-60"
            >
              {pick("수정", "Edit")}
            </button>
            {canChangeStructure ? (
              <button
                type="button"
                onClick={() => {
                  setDetailPanel("sku");
                  if (detailMode && skuListCollapsed) onToggleSkuList?.();
                  onStartAddItem(container.id);
                }}
                disabled={Boolean(inlineSkuDraft)}
                className="shrink-0 whitespace-nowrap rounded-lg border border-[#cccac4] bg-white px-4 py-2 text-sm font-medium text-muted-foreground hover:bg-[#f8f7f4] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {pick("+ SKU 추가", "+ Add SKU")}
              </button>
            ) : null}
            {canChangeStructure ? (
              <button
                type="button"
                onClick={() => onAddAvailableStock(container.id)}
                className="shrink-0 whitespace-nowrap rounded-lg border border-[#cccac4] bg-white px-4 py-2 text-sm font-medium text-muted-foreground hover:bg-[#f8f7f4]"
              >
                {pick("+ 가용 재고 추가", "+ Add Available Stock")}
              </button>
            ) : null}
            {container.status !== "complete" && (
              importTargets.length > 1 ? (
                <>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#cccac4] bg-white px-4 py-2 text-sm font-medium text-muted-foreground hover:bg-[#f8f7f4]"
                      >
                        {pick("가져오기", "Import")}
                        <ChevronDown className="h-4 w-4" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="w-64">
                      <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
                        {pick("어디에 반영할까요?", "Where should this land?")}
                      </DropdownMenuLabel>
                      {importTargets.map((target, index) => (
                        <div key={target.id ?? "live"}>
                          {index === 1 ? <DropdownMenuSeparator /> : null}
                          <DropdownMenuItem
                            onClick={() => {
                              importTargetRef.current = target;
                              importInputRef.current?.click();
                            }}
                          >
                            <span className="truncate">{target.name}</span>
                          </DropdownMenuItem>
                        </div>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <input
                    ref={importInputRef}
                    type="file"
                    accept=".csv,.xlsx,.xls"
                    className="hidden"
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      event.target.value = "";
                      const target = importTargetRef.current;
                      if (file && target) void onImportItems(container.id, file, target);
                    }}
                  />
                </>
              ) : (
                <label className="shrink-0 cursor-pointer whitespace-nowrap rounded-lg border border-[#cccac4] bg-white px-4 py-2 text-sm font-medium text-muted-foreground hover:bg-[#f8f7f4]">
                  <span>{pick("가져오기", "Import")}</span>
                  <input
                    type="file"
                    accept=".csv,.xlsx,.xls"
                    className="hidden"
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      event.target.value = "";
                      if (file) void onImportItems(container.id, file, LIVE_IMPORT_TARGET);
                    }}
                  />
                </label>
              )
            )}
            <button
              type="button"
              onClick={() => void onExportItems(container.id)}
              className="shrink-0 whitespace-nowrap rounded-lg border border-[#cccac4] bg-white px-4 py-2 text-sm font-medium text-muted-foreground hover:bg-[#f8f7f4]"
            >
              {pick("내보내기", "Export")}
            </button>
            {detailMode ? (
              <button
                type="button"
                onClick={() => setDetailPanel((current) => current === "history" ? "sku" : "history")}
                className={`inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border px-4 py-2 text-sm font-medium ${
                  detailPanel === "history"
                    ? "border-[#8fb8ff] bg-[#ebf0fd] text-[#1a5cdb]"
                    : "border-[#cccac4] bg-white text-muted-foreground hover:bg-[#f8f7f4]"
                }`}
              >
                <History className="h-4 w-4" />
                {pick("변경 이력", "Change History")}
              </button>
            ) : null}
            <div className="ml-auto flex items-center gap-2">
              {isCancelled ? null : (
                <button
                  type="button"
                  onClick={() => onChangeStatus(container.id)}
                  className="shrink-0 whitespace-nowrap rounded-lg border border-[#e2dfd8] bg-white px-4 py-2 text-sm font-medium text-muted-foreground hover:bg-[#f8f7f4]"
                >
                  {container.status === "complete" && !canRevertStatus
                    ? pick("입고 확정", "Confirm Delivery")
                    : pick("상태 변경", "Change Status")}
                </button>
              )}
              {canDeleteThisContainer && keptByWorkbench ? (
                <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground">
                  {isCancelled
                    ? pick("Workbench에서 취소된 컨테이너는 삭제할 수 없습니다.", "A container cancelled in Workbench cannot be deleted.")
                    : pick("삭제 대신 Workbench에서 취소하세요.", "To remove it, cancel it in Workbench.")}
                </span>
              ) : canDeleteThisContainer ? (
                <button
                  type="button"
                  onClick={() => {
                    if (window.confirm(`Delete container '${container.number}'?`)) {
                      onDeleteContainer(container.id);
                    }
                  }}
                  className="shrink-0 whitespace-nowrap rounded-lg border border-[#fecaca] bg-[#fff5f5] px-4 py-2 text-sm font-medium text-[#c42b2b] hover:bg-[#fee2e2]"
                >
                  {pick("삭제", "Delete")}
                </button>
              ) : null}
            </div>
          </div>
          <div className="flex items-center justify-between border-b border-[#e2dfd8] bg-[#f8f7f4] px-5 py-2 text-sm text-muted-foreground">
            <div className="flex gap-5">
              <span>
                {pick("총 수량:", "Total Qty:")} <strong className="text-foreground">{formatNumber(totalQty)} units</strong>
              </span>
              <span>
                CBM: <strong className="text-foreground">{usedCbm.toFixed(2)} m3</strong>
              </span>
            </div>
            <div className="flex w-72 flex-col gap-1">
              <div className="flex justify-between text-xs">
                <span>{pick("CBM 사용량", "CBM usage")}</span>
                <span>{cbmUsage.toFixed(0)}% ({usedCbm.toFixed(2)} / {container.cbmCapacity} m3)</span>
              </div>
              <div className="h-2 overflow-hidden rounded border border-[#e2dfd8] bg-[#f0eee9]">
                <div className="h-full rounded" style={{ width: `${cbmUsage}%`, backgroundColor: cbmColor }} />
              </div>
            </div>
          </div>
          {detailPanel === "history" ? (
            <div className="h-[calc(100vh-330px)] min-h-[560px]">
              <ContainerHistoryTab containerId={String(container.id)} />
            </div>
          ) : skuListCollapsed ? null : <>
          <div className={`grid bg-[#f0eee9] px-5 py-2 text-[11px] font-semibold uppercase tracking-[0.04em] text-muted-foreground ${canEditQuantity ? "grid-cols-[1.8fr_0.7fr_0.6fr_0.7fr_0.8fr_1.2fr_110px]" : "grid-cols-[1.8fr_0.7fr_0.6fr_0.7fr_0.8fr_1.2fr]"}`}>
            <div>Master SKU</div>
            <div>{pick("수량", "Qty")}</div>
            <div>Rem. Qty</div>
            <div>CBM / Unit</div>
            <div>{pick("총 CBM", "Total CBM")}</div>
            <div>Memo</div>
            {canEditQuantity ? <div className="text-right">{pick("작업", "Actions")}</div> : null}
          </div>
          {canChangeStructure && removableAllocationIds.length > 0 ? (
            <div className="flex items-center justify-between border-t bg-[#fbfaf8] px-5 py-2">
              <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={activeSelectedAllocationIds.length === removableAllocationIds.length}
                  disabled={deletingSelectedAllocations}
                  onChange={(event) => setSelectedAllocationIds(event.target.checked ? removableAllocationIds : [])}
                />
                {pick("전체 Remain 항목 선택", "Select all Remain items")}
              </label>
              <button
                type="button"
                onClick={() => void removeSelectedAllocations()}
                disabled={activeSelectedAllocationIds.length === 0 || deletingSelectedAllocations}
                className="rounded-md border border-[#f2b8b5] bg-[#fff5f5] px-3 py-1 text-xs font-medium text-[#c42b2b] hover:bg-[#fee2e2] disabled:cursor-not-allowed disabled:opacity-40"
              >
                {deletingSelectedAllocations
                  ? pick("삭제 중...", "Deleting...")
                  : pick(`선택 삭제 (${activeSelectedAllocationIds.length})`, `Delete Selected (${activeSelectedAllocationIds.length})`)}
              </button>
            </div>
          ) : null}

          <div>
            {visibleItems.map((item) => {
              return (
                <div key={item.sku}>
                  <SkuRow
                    containerId={container.id}
                    item={item}
                    editDraft={getEditDraft(item.sku)}
                    readonly={!canEditQuantity}
                    quantityOnly={isStructureLocked}
                    onStartEdit={onStartEditItem}
                    onUpdateDraft={onUpdateInlineEditDraft}
                    onSaveDraft={onSaveInlineEditDraft}
                    onFillCbm={onFillInlineEditCbm}
                    onUpdateCbm={onUpdateInlineEditCbm}
                    onCancelDraft={onCancelInlineEditDraft}
                    onDelete={onDeleteItem}
                    onRemoveAvailableAllocation={onRemoveAvailableAllocation}
                    selectedAllocationIds={activeSelectedAllocationIds}
                    onToggleAllocationSelection={toggleAllocationSelection}
                  />
                </div>
              );
            })}
            {visibleItems.length === 0 ? (
              <div className="border-t px-5 py-8 text-center text-sm text-muted-foreground">
                {normalizedSkuSearch
                  ? <>{pick(`"${skuSearch.trim()}"에 해당하는 SKU가 없습니다.`, `No SKUs match "${skuSearch.trim()}"`)}</>
                  : pick("아직 추가된 SKU가 없습니다.", "No SKUs have been added yet.")}
              </div>
            ) : null}
            {inlineSkuDraft && canChangeStructure ? (
              <div ref={inlineSkuRowRef} className="grid grid-cols-[1.8fr_0.7fr_0.6fr_0.7fr_0.8fr_1.2fr_110px] items-end border-t bg-[#fbfaf8] px-5 py-3 text-sm">
                <div className="pr-3">
                  <input
                    ref={inlineSkuInputRef}
                    className="form-input font-mono text-xs"
                    value={inlineSkuDraft.sku}
                    onChange={(event) => {
                      const sku = event.target.value;
                      onUpdateInlineSkuDraft(container.id, {
                        sku,
                      });
                    }}
                    onBlur={() => void onFillInlineSkuCbm(container.id)}
                    placeholder="Master SKU"
                  />
                  {inlineSkuDraft.sku ? (
                    <div className="mt-1 flex items-center gap-2">
                      <ProductBadge product={inferProductKey(inlineSkuDraft.sku)} />
                      <span className="truncate font-mono text-[11px] text-muted-foreground">
                        {inlineSkuDraft.sku}
                      </span>
                    </div>
                  ) : null}
                </div>
                <div className="pr-3">
                  <input
                    className="form-input"
                    type="number"
                    value={inlineSkuDraft.qty}
                    onChange={(event) => onUpdateInlineSkuDraft(container.id, { qty: event.target.value })}
                    placeholder="Qty"
                  />
                </div>
                <div className="pb-2 text-xs text-muted-foreground">—</div>
                <div className="pr-3">
                  <input
                    className="form-input"
                    type="number"
                    step="0.000001"
                    value={inlineSkuDraft.cbm}
                    onChange={(event) => onUpdateInlineSkuDraft(container.id, { cbm: event.target.value })}
                    onBlur={() => void onUpdateInlineSkuCbm(container.id)}
                    placeholder="CBM / Unit"
                  />
                </div>
                <div className="pb-2 font-mono text-xs text-muted-foreground">
                  {inlineSkuDraft.qty && inlineSkuDraft.cbm
                    ? `${((Number.parseInt(inlineSkuDraft.qty, 10) || 0) * (Number.parseFloat(inlineSkuDraft.cbm) || 0)).toFixed(6)} m3`
                    : "-"}
                </div>
                <div className="pr-3">
                  <input
                    className="form-input text-xs"
                    value={inlineSkuDraft.skuMemo ?? ""}
                    onChange={(event) => onUpdateInlineSkuDraft(container.id, { skuMemo: event.target.value })}
                    placeholder="Memo..."
                  />
                </div>
                <div className="flex justify-end gap-1">
                  <button
                    type="button"
                    onClick={() => void onSaveInlineSkuDraft(container.id)}
                    className="rounded-md border border-[#1a5cdb] px-2.5 py-1 text-xs font-medium text-[#1a5cdb] hover:bg-[#ebf0fd]"
                  >
                    {pick("저장", "Save")}
                  </button>
                  <button
                    type="button"
                    onClick={() => onCancelInlineSkuDraft(container.id)}
                    className="rounded-md border border-[#cccac4] px-2.5 py-1 text-xs text-muted-foreground hover:bg-[#f0eee9]"
                  >
                    {pick("취소", "Cancel")}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
          </>}

        </div>
      ) : null}
    </article>
  );
}

function ProductBadge({ product }: { product: ContainerProductKey }) {
  return (
    <span className={`inline-flex shrink-0 rounded px-2 py-0.5 text-[10px] font-semibold ${productBadgeClasses[product]}`}>
      {product.toUpperCase()}
    </span>
  );
}

function SkuRow({
  containerId,
  item,
  editDraft,
  readonly = false,
  quantityOnly = false,
  onStartEdit,
  onUpdateDraft,
  onSaveDraft,
  onFillCbm,
  onUpdateCbm,
  onCancelDraft,
  onDelete,
  onRemoveAvailableAllocation,
  selectedAllocationIds,
  onToggleAllocationSelection,
}: {
  containerId: string;
  item: ContainerItem;
  editDraft?: InlineEditDraft;
  readonly?: boolean;
  quantityOnly?: boolean;
  onStartEdit: (containerId: string, item: ContainerItem) => void;
  onUpdateDraft: (containerId: string, sku: string, patch: Partial<InlineEditDraft>) => void;
  onSaveDraft: (containerId: string, sku: string) => void | Promise<void>;
  onFillCbm: (containerId: string, sku: string) => void | Promise<void>;
  onUpdateCbm: (containerId: string, sku: string) => void | Promise<void>;
  onCancelDraft: (containerId: string, sku: string) => void;
  onDelete: (containerId: string, sku: string) => void | Promise<void>;
  onRemoveAvailableAllocation: (allocationId: string, containerId: string) => void | Promise<boolean>;
  selectedAllocationIds: string[];
  onToggleAllocationSelection: (allocationIds: string[], checked: boolean) => void;
}) {
  const { pick } = useI18n();
  const allocations = item.allocations ?? [];
  const hasAllocatedStock = allocations.length > 0;
  const allocationIds = allocations.map((allocation) => allocation.id);
  const canSelectAllocations = hasAllocatedStock && !readonly && !quantityOnly;
  const allAllocationsSelected = canSelectAllocations
    && allocations.every((allocation) => selectedAllocationIds.includes(allocation.id));

  function toggleAllocationRow() {
    if (!canSelectAllocations) return;
    onToggleAllocationSelection(allocationIds, !allAllocationsSelected);
  }

  if (editDraft) {
    return (
      <div className="grid grid-cols-[1.8fr_0.7fr_0.6fr_0.7fr_0.8fr_1.2fr_110px] items-end border-t bg-[#fbfaf8] px-5 py-3 text-sm">
        <div className="pr-3">
          <input
            className="form-input font-mono text-xs"
            value={editDraft.sku}
            onChange={(event) => onUpdateDraft(containerId, item.sku, { sku: event.target.value })}
            onBlur={() => void onFillCbm(containerId, item.sku)}
            disabled={quantityOnly}
            placeholder="Master SKU"
          />
          <div className="mt-1 flex items-center gap-2">
            <ProductBadge product={inferProductKey(editDraft.sku)} />
            <span className="truncate font-mono text-[11px] text-muted-foreground">{editDraft.sku}</span>
          </div>
        </div>
        <div className="pr-3">
          <input
            className="form-input"
            type="number"
            value={editDraft.qty}
            onChange={(event) => onUpdateDraft(containerId, item.sku, { qty: event.target.value })}
            placeholder="Qty"
          />
        </div>
        <div className="pb-2 font-mono text-xs font-medium text-[#0a5e45]">
          {(item.remainingStockQty ?? 0) > 0 ? formatNumber(item.remainingStockQty!) : "—"}
        </div>
        <div className="pr-3">
          <input
            className="form-input"
            type="number"
            step="0.000001"
            value={editDraft.cbm}
            onChange={(event) => onUpdateDraft(containerId, item.sku, { cbm: event.target.value })}
            onBlur={() => void onUpdateCbm(containerId, item.sku)}
            disabled={quantityOnly}
            placeholder="CBM / Unit"
          />
        </div>
        <div className="pb-2 font-mono text-xs text-muted-foreground">
          {editDraft.qty && editDraft.cbm
            ? `${((Number.parseInt(editDraft.qty, 10) || 0) * (Number.parseFloat(editDraft.cbm) || 0)).toFixed(6)} m3`
            : "-"}
        </div>
        <div className="pr-3">
          <input
            className="form-input text-xs"
            value={editDraft.skuMemo ?? ""}
            onChange={(event) => onUpdateDraft(containerId, item.sku, { skuMemo: event.target.value })}
            placeholder="Memo..."
          />
        </div>
        <div className="flex justify-end gap-1">
          <button
            type="button"
            onClick={() => void onSaveDraft(containerId, item.sku)}
            className="rounded-md border border-[#1a5cdb] px-2.5 py-1 text-xs font-medium text-[#1a5cdb] hover:bg-[#ebf0fd]"
          >
            {pick("저장", "Save")}
          </button>
          <button
            type="button"
            onClick={() => onCancelDraft(containerId, item.sku)}
            className="rounded-md border border-[#cccac4] px-2.5 py-1 text-xs text-muted-foreground hover:bg-[#f0eee9]"
          >
            {pick("취소", "Cancel")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      role={canSelectAllocations ? "button" : undefined}
      tabIndex={canSelectAllocations ? 0 : undefined}
      aria-label={canSelectAllocations ? `Toggle ${item.sku} available stock for removal` : undefined}
      onClick={canSelectAllocations ? toggleAllocationRow : undefined}
      onKeyDown={canSelectAllocations ? (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        toggleAllocationRow();
      } : undefined}
      className={`grid items-center border-t px-5 py-2 text-sm hover:bg-[#f8f7f4] ${
        canSelectAllocations ? "cursor-pointer" : ""
      } ${readonly ? "grid-cols-[1.8fr_0.7fr_0.6fr_0.7fr_0.8fr_1.2fr]" : "grid-cols-[1.8fr_0.7fr_0.6fr_0.7fr_0.8fr_1.2fr_110px]"}`}
    >
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          {hasAllocatedStock && !readonly && !quantityOnly ? (
            <input
              type="checkbox"
              aria-label={`Select ${item.sku} available stock for removal`}
              checked={allAllocationsSelected}
              onClick={(event) => event.stopPropagation()}
              onChange={(event) => onToggleAllocationSelection(allocations.map((allocation) => allocation.id), event.target.checked)}
            />
          ) : null}
          <ProductBadge product={inferProductKey(item.sku)} />
          <span className="truncate font-mono text-xs font-medium">{item.sku}</span>
        </div>
      </div>
      <div className="font-semibold">{formatNumber(item.qty)} units</div>
      <div className="font-mono text-xs font-medium text-[#0a5e45]">
        {(item.remainingStockQty ?? 0) > 0 ? formatNumber(item.remainingStockQty!) : "—"}
      </div>
      <div className="font-mono text-xs text-muted-foreground">{item.cbm.toFixed(6)} m3</div>
      <div className="font-mono text-xs font-semibold">{(item.qty * item.cbm).toFixed(6)} m3</div>
      <div className="min-w-0 truncate text-xs text-muted-foreground">{item.skuMemo ?? ""}</div>
      {readonly ? null : (
        <div className="flex flex-col items-end gap-1">
          <div className="flex justify-end gap-1">
            <button
              type="button"
              onClick={(event) => { event.stopPropagation(); onStartEdit(containerId, item); }}
              className="rounded-md border border-[#cccac4] px-2.5 py-1 text-xs text-muted-foreground hover:border-[#1a5cdb] hover:text-[#1a5cdb]"
            >
              {quantityOnly ? pick("수량", "Qty") : pick("수정", "Edit")}
            </button>
            {!quantityOnly && !hasAllocatedStock ? (
              <button
                type="button"
                onClick={(event) => { event.stopPropagation(); void onDelete(containerId, item.sku); }}
                className="rounded-md border border-[#cccac4] px-2.5 py-1 text-xs text-muted-foreground hover:border-[#c42b2b] hover:text-[#c42b2b]"
              >
                {pick("삭제", "Delete")}
              </button>
            ) : null}
          </div>
          {hasAllocatedStock ? (
            <div className="flex flex-col items-end gap-1">
              {allocations.map((allocation) => (
                <button
                  key={allocation.id}
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    void onRemoveAvailableAllocation(allocation.id, containerId);
                  }}
                  title={pick(`Remain ${allocation.referenceNo} 삭제`, `Delete Remain ${allocation.referenceNo}`)}
                  className="rounded-md border border-[#f2b8b5] bg-[#fff5f5] px-2.5 py-1 text-xs font-medium text-[#c42b2b] hover:bg-[#fee2e2]"
                >
                  {pick("삭제", "Delete")}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

function ContainerMeta({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 text-xs">
      <div className="text-[10px] uppercase tracking-[0.04em] text-muted-foreground">{label}</div>
      <div className="truncate font-medium text-foreground">{children}</div>
    </div>
  );
}

const statusWorkflowLabels: Record<ContainerStatus, string> = {
  draft: "Container Draft (Pre-plan)",
  "final-list-sent": "Final List Sent to Factory",
  "packing-list-received": "Shipped",
  complete: "Stock-in completed",
};

// Checkbox, Reference, Master SKU, Available, Load Qty, CBM, Total CBM, actions.
const STOCK_MODAL_GRID = "grid-cols-[42px_120px_1fr_90px_100px_90px_100px_110px]";

function AvailableStockModal({
  containerId,
  onAdd,
  onClose,
}: {
  containerId: string;
  onAdd: (allocations: Array<{ stockId: string; qty: number }>) => Promise<boolean>;
  onClose: () => void;
}) {
  const { pick } = useI18n();
  const [rows, setRows] = useState<AvailableStockRow[]>([]);
  const [sourceType, setSourceType] = useState<StockSourceType>("remaining");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState("");
  const [selectedQty, setSelectedQty] = useState<Record<string, string>>({});
  const [bulkQty, setBulkQty] = useState("1");
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({
    referenceNo: "",
    masterSku: "",
    totalQty: "",
    cbm: "",
    note: "",
  });
  // Edit / Delete on a list entry, the same actions as the Available Stock
  // Management page, so an entry can be corrected or removed without leaving
  // the container. The server applies the same rules either way: an entry in
  // use cannot be deleted, nor have its SKU or CBM changed.
  const { can } = usePermissions();
  const canEditStock = can("available-stock", "edit");
  const canDeleteStock = can("available-stock", "delete");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState({ referenceNo: "", masterSku: "", totalQty: "", cbm: "" });
  const [savingRow, setSavingRow] = useState(false);

  function beginEdit(row: AvailableStockRow) {
    setEditingId(row.id);
    setEditForm({
      referenceNo: row.referenceNo,
      masterSku: row.masterSku,
      totalQty: String(row.totalQty),
      cbm: String(row.cbm),
    });
    setMessage("");
  }

  async function updateStock(row: AvailableStockRow) {
    const totalQty = Number.parseInt(editForm.totalQty, 10);
    const cbm = Number.parseFloat(editForm.cbm);
    if (!editForm.referenceNo.trim() || !editForm.masterSku.trim() || !(totalQty > 0) || !(cbm > 0)) {
      setMessage(pick("Reference, Master SKU, 1 이상의 수량, CBM은 필수입니다.", "Reference, Master SKU, positive quantity, and CBM are required."));
      return;
    }
    setSavingRow(true);
    setMessage("");
    try {
      const response = await fetch(apiPath("/api/container-available-stock"), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: row.id,
          sourceType: row.sourceType,
          referenceNo: editForm.referenceNo.trim(),
          // Not shown in this dialog: sent back unchanged so the edit keeps them.
          plNo: row.plNo ?? "",
          masterSku: editForm.masterSku.trim().toUpperCase(),
          totalQty,
          cbm,
          note: row.note ?? "",
        }),
      });
      const json = await response.json();
      if (!response.ok || !json.success) throw new Error(json.error ?? pick("재고 수정에 실패했습니다.", "Failed to update stock."));
      setEditingId(null);
      setSelectedQty((current) => ({ ...current, [row.id]: "" }));
      setMessage(pick("사용 가능 재고가 수정되었습니다.", "Available stock updated."));
      await loadRows();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : pick("재고 수정에 실패했습니다.", "Failed to update stock."));
    } finally {
      setSavingRow(false);
    }
  }

  async function deleteStock(row: AvailableStockRow) {
    if (!window.confirm(pick(`${row.referenceNo} / ${row.masterSku} 재고를 삭제하시겠습니까?`, `Delete ${row.referenceNo} / ${row.masterSku}?`))) return;
    setSavingRow(true);
    setMessage("");
    try {
      const response = await fetch(apiPath(`/api/container-available-stock?stockId=${encodeURIComponent(row.id)}`), {
        method: "DELETE",
      });
      const json = await response.json();
      if (!response.ok || !json.success) throw new Error(json.error ?? pick("재고 삭제에 실패했습니다.", "Failed to delete stock."));
      if (editingId === row.id) setEditingId(null);
      setSelectedQty((current) => ({ ...current, [row.id]: "" }));
      setMessage(pick("사용 가능 재고가 삭제되었습니다.", "Available stock deleted."));
      await loadRows();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : pick("재고 삭제에 실패했습니다.", "Failed to delete stock."));
    } finally {
      setSavingRow(false);
    }
  }

  async function loadRows() {
    setLoading(true);
    try {
      const response = await fetch(
        apiPath(`/api/container-available-stock?containerId=${encodeURIComponent(containerId)}`),
        { cache: "no-store" }
      );
      const json = await response.json();
      if (!response.ok || !json.success) throw new Error(json.error ?? pick("사용 가능 재고를 불러오지 못했습니다.", "Failed to load available stock."));
      setRows(json.data as AvailableStockRow[]);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : pick("사용 가능 재고를 불러오지 못했습니다.", "Failed to load available stock."));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadRows();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [containerId]);

  const visibleRows = rows.filter((row) => {
    if (row.sourceType !== sourceType) return false;
    if (!query.trim()) return true;
    const normalized = query.trim().toLowerCase();
    return `${row.referenceNo} ${row.masterSku} ${row.note ?? ""}`.toLowerCase().includes(normalized);
  });

  const selected = rows
    .map((row) => ({ stockId: row.id, qty: Number.parseInt(selectedQty[row.id] ?? "", 10), row }))
    .filter((entry) => Number.isFinite(entry.qty) && entry.qty > 0);
  const selectableVisibleRows = visibleRows.filter((row) => row.availableQty > 0);
  const allVisibleSelected = selectableVisibleRows.length > 0
    && selectableVisibleRows.every((row) => Boolean(selectedQty[row.id]));
  const selectedUnits = selected.reduce((sum, entry) => sum + entry.qty, 0);
  const selectedCbm = selected.reduce((sum, entry) => sum + entry.qty * entry.row.cbm, 0);

  function getBulkQty() {
    const parsed = Number.parseInt(bulkQty, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
  }

  function selectAllVisible() {
    const qty = getBulkQty();
    setSelectedQty((current) => {
      const next = { ...current };
      selectableVisibleRows.forEach((row) => {
        next[row.id] = String(Math.min(row.availableQty, qty));
      });
      return next;
    });
  }

  function applyBulkQtyToSelectedVisible() {
    const qty = getBulkQty();
    setSelectedQty((current) => {
      const next = { ...current };
      selectableVisibleRows.forEach((row) => {
        if (current[row.id]) next[row.id] = String(Math.min(row.availableQty, qty));
      });
      return next;
    });
  }

  function clearVisibleSelection() {
    setSelectedQty((current) => {
      const next = { ...current };
      visibleRows.forEach((row) => {
        next[row.id] = "";
      });
      return next;
    });
  }

  function toggleRowSelection(row: AvailableStockRow) {
    if (submitting || row.availableQty <= 0) return;
    setSelectedQty((current) => ({
      ...current,
      [row.id]: current[row.id] ? "" : String(Math.min(row.availableQty, 1)),
    }));
  }

  async function registerStock() {
    const totalQty = Number.parseInt(form.totalQty, 10);
    const cbm = Number.parseFloat(form.cbm);
    if (!form.referenceNo.trim() || !form.masterSku.trim() || !Number.isFinite(totalQty) || !Number.isFinite(cbm)) {
      setMessage(pick("Reference, Master SKU, 수량, CBM은 필수입니다.", "Reference, Master SKU, quantity, and CBM are required."));
      return;
    }
    setCreating(true);
    setMessage("");
    try {
      const response = await fetch(apiPath("/api/container-available-stock"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceType,
          referenceNo: form.referenceNo.trim(),
          masterSku: form.masterSku.trim().toUpperCase(),
          totalQty,
          cbm,
          note: form.note.trim(),
        }),
      });
      const json = await response.json();
      if (!response.ok || !json.success) throw new Error(json.error ?? pick("재고 등록에 실패했습니다.", "Failed to register stock."));
      setForm({ referenceNo: "", masterSku: "", totalQty: "", cbm: "", note: "" });
      setMessage(pick("사용 가능 재고가 등록되었습니다.", "Available stock registered."));
      await loadRows();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : pick("재고 등록에 실패했습니다.", "Failed to register stock."));
    } finally {
      setCreating(false);
    }
  }

  async function addSelected() {
    if (submitting) return;
    if (selected.length === 0) {
      setMessage(pick("하나 이상의 SKU에 적재 수량을 입력하세요.", "Enter a load quantity for at least one SKU."));
      return;
    }
    const invalid = selected.find((entry) => entry.qty > entry.row.availableQty);
    if (invalid) {
      setMessage(pick(`${invalid.row.masterSku}의 수량이 가용 수량을 초과했습니다.`, `Quantity exceeds availability for ${invalid.row.masterSku}.`));
      return;
    }
    setSubmitting(true);
    const saved = await onAdd(selected.map((entry) => ({ stockId: entry.stockId, qty: entry.qty })));
    if (!saved) setSubmitting(false);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-3"
      onClick={submitting ? undefined : onClose}
    >
      {submitting ? (
        <div className="fixed inset-0 z-[60] flex cursor-wait items-center justify-center bg-black/25">
          <div className="rounded-lg border border-[#e2dfd8] bg-white px-5 py-4 text-center shadow-xl">
            <div className="mx-auto mb-3 h-6 w-6 animate-spin rounded-full border-2 border-[#1a5cdb] border-t-transparent" />
            <div className="text-sm font-semibold">{pick("선택한 재고 추가 중...", "Adding selected stock...")}</div>
            <div className="mt-1 text-xs text-muted-foreground">{pick("할당이 완료될 때까지 잠시 기다려 주세요.", "Please wait until the allocation is complete.")}</div>
          </div>
        </div>
      ) : null}
      <div
        className="flex h-[94vh] max-h-[94vh] w-[min(96vw,1280px)] flex-col overflow-hidden rounded-2xl border border-[#e2dfd8] bg-white shadow-xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[#e2dfd8] px-6 py-3">
          <div>
            <h2 className="text-base font-semibold">{pick("컨테이너에 가용 재고 추가", "Add Available Stock to Container")}</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              {pick("Remaining 또는 Mistake Order 재고에서 이미 생산된 항목을 할당합니다.", "Allocate already-produced items from Remaining or Mistake Order stock.")}
            </p>
          </div>
          <button type="button" disabled={submitting} onClick={onClose} className="text-xl text-muted-foreground disabled:cursor-not-allowed disabled:opacity-40">X</button>
        </div>

        <div className="flex border-b border-[#e2dfd8] px-6 pt-3">
          {(["remaining", "mistake"] as StockSourceType[]).map((type) => (
            <button
              key={type}
              type="button"
              disabled={submitting}
              onClick={() => setSourceType(type)}
              className={`mr-2 rounded-t-lg border px-4 py-2 text-sm font-semibold ${
                sourceType === type
                  ? "border-[#1a5cdb] border-b-white bg-white text-[#1a5cdb]"
                  : "border-[#e2dfd8] bg-[#f0eee9] text-muted-foreground"
              }`}
            >
              {type === "remaining" ? pick("Remaining 목록", "Remaining List") : pick("Mistake Order 목록", "Mistake Order List")}
            </button>
          ))}
        </div>

        <div className="border-b border-[#e2dfd8] bg-[#f8f7f4] px-4 py-3">
          <div className="mb-2 text-xs font-semibold uppercase tracking-[0.04em] text-muted-foreground">
            {pick(`${sourceType === "remaining" ? "Remaining" : "Mistake Order"} 재고 등록`, `Register ${sourceType === "remaining" ? "Remaining" : "Mistake Order"} Stock`)}
          </div>
          <div className="grid gap-2 md:grid-cols-[130px_1fr_90px_100px_1fr_auto]">
            <input className="form-input bg-white text-xs" disabled={submitting} placeholder="Reference No." value={form.referenceNo} onChange={(e) => setForm((value) => ({ ...value, referenceNo: e.target.value }))} />
            <input className="form-input bg-white font-mono text-xs" disabled={submitting} placeholder="Master SKU" value={form.masterSku} onChange={(e) => setForm((value) => ({ ...value, masterSku: e.target.value }))} />
            <input className="form-input bg-white text-xs" disabled={submitting} type="number" placeholder="Qty" value={form.totalQty} onChange={(e) => setForm((value) => ({ ...value, totalQty: e.target.value }))} />
            <input className="form-input bg-white text-xs" disabled={submitting} type="number" step="0.000001" placeholder="CBM" value={form.cbm} onChange={(e) => setForm((value) => ({ ...value, cbm: e.target.value }))} />
            <input className="form-input bg-white text-xs" disabled={submitting} placeholder="Note (optional)" value={form.note} onChange={(e) => setForm((value) => ({ ...value, note: e.target.value }))} />
            <button type="button" disabled={creating || submitting} onClick={() => void registerStock()} className="rounded-md border border-[#1a5cdb] bg-white px-3 text-xs font-semibold text-[#1a5cdb] disabled:opacity-50">
              {creating ? pick("저장 중...", "Saving...") : pick("등록", "Register")}
            </button>
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 px-6 py-2">
          <input className="form-input w-72 bg-white text-xs" disabled={submitting} placeholder={pick("SKU / 참조번호 검색...", "Search SKU / reference...")} value={query} onChange={(event) => setQuery(event.target.value)} />
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
              <span>Qty</span>
              <input
                className="h-8 w-20 rounded border border-[#cccac4] bg-white px-2 text-xs font-normal text-foreground"
                disabled={submitting}
                type="number"
                min={1}
                value={bulkQty}
                onChange={(event) => setBulkQty(event.target.value)}
                placeholder="Qty"
                aria-label="Bulk load quantity"
              />
            </label>
            <button
              type="button"
              onClick={applyBulkQtyToSelectedVisible}
              disabled={submitting || !visibleRows.some((row) => Boolean(selectedQty[row.id]))}
              className="rounded-md border border-[#1a5cdb] bg-white px-3 py-1.5 text-xs font-semibold text-[#1a5cdb] disabled:cursor-not-allowed disabled:opacity-40"
            >
              {pick("수량 적용", "Apply Qty")}
            </button>
            <button
              type="button"
              onClick={selectAllVisible}
              disabled={submitting || selectableVisibleRows.length === 0 || allVisibleSelected}
              className="rounded-md border border-[#1a5cdb] bg-white px-3 py-1.5 text-xs font-semibold text-[#1a5cdb] disabled:cursor-not-allowed disabled:opacity-40"
            >
              {pick("전체 선택", "Select All")}
            </button>
            <button
              type="button"
              onClick={clearVisibleSelection}
              disabled={submitting || !visibleRows.some((row) => Boolean(selectedQty[row.id]))}
              className="rounded-md border border-[#cccac4] bg-white px-3 py-1.5 text-xs font-semibold text-muted-foreground disabled:cursor-not-allowed disabled:opacity-40"
            >
              {pick("선택 해제", "Clear Selection")}
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-auto px-6 pb-3">
          <div className={`grid ${STOCK_MODAL_GRID} bg-[#f0eee9] px-3 py-1.5 text-[11px] font-semibold uppercase text-muted-foreground`}>
            <input
              type="checkbox"
              aria-label="Select all visible available stock"
              checked={allVisibleSelected}
              disabled={submitting || selectableVisibleRows.length === 0}
              onChange={(event) => {
                if (event.target.checked) selectAllVisible();
                else clearVisibleSelection();
              }}
            />
            <span>{pick("참조번호", "Reference")}</span>
            <span>Master SKU</span>
            <span>{pick("가용", "Available")}</span>
            <span>{pick("적재 수량", "Load Qty")}</span>
            <span>CBM</span>
            <span>{pick("총 CBM", "Total CBM")}</span>
            <span />
          </div>
          {loading ? (
            <div className="p-8 text-center text-sm text-muted-foreground">{pick("가용 재고 불러오는 중...", "Loading available stock...")}</div>
          ) : visibleRows.length === 0 ? (
            <div className="p-8 text-center text-sm text-muted-foreground">{pick("이 목록에 등록된 가용 재고가 없습니다.", "No available stock registered for this list.")}</div>
          ) : (
            visibleRows.map((row) => {
              const qty = Number.parseInt(selectedQty[row.id] ?? "", 10) || 0;
              const allocated = row.totalQty - row.availableQty;
              if (editingId === row.id) {
                const inputClass = "h-7 w-full rounded border border-[#cccac4] px-2 text-xs disabled:bg-[#f0eee9] disabled:text-muted-foreground";
                return (
                  <div key={row.id} className={`grid ${STOCK_MODAL_GRID} items-center gap-x-2 border-b border-[#e2dfd8] bg-[#f8f7f4] px-3 py-1 text-sm`}>
                    <span />
                    <input aria-label="Reference No." className={inputClass} value={editForm.referenceNo} onChange={(event) => setEditForm((value) => ({ ...value, referenceNo: event.target.value }))} />
                    <input aria-label="Master SKU" className={`${inputClass} font-mono`} disabled={allocated > 0} value={editForm.masterSku} onChange={(event) => setEditForm((value) => ({ ...value, masterSku: event.target.value }))} />
                    <input aria-label={pick("총 수량", "Total quantity")} title={pick("총 수량 (배정된 수량 포함)", "Total quantity, including units already in containers")} className={inputClass} type="number" min={Math.max(1, allocated)} value={editForm.totalQty} onChange={(event) => setEditForm((value) => ({ ...value, totalQty: event.target.value }))} />
                    <span className="text-xs text-muted-foreground">{allocated > 0 ? pick(`배정 ${allocated}`, `${allocated} in use`) : ""}</span>
                    <input aria-label="CBM" className={inputClass} type="number" step="0.000001" disabled={allocated > 0} value={editForm.cbm} onChange={(event) => setEditForm((value) => ({ ...value, cbm: event.target.value }))} />
                    <span />
                    <div className="flex gap-2">
                      <button type="button" disabled={savingRow} onClick={() => void updateStock(row)} className="text-xs font-semibold text-[#1a5cdb] disabled:opacity-40">{pick("저장", "Save")}</button>
                      <button type="button" disabled={savingRow} onClick={() => setEditingId(null)} className="text-xs font-semibold text-muted-foreground">{pick("취소", "Cancel")}</button>
                    </div>
                  </div>
                );
              }
              return (
                <div
                  key={row.id}
                  role="button"
                  tabIndex={submitting || row.availableQty <= 0 ? -1 : 0}
                  aria-label={`Toggle ${row.masterSku}`}
                  onClick={() => toggleRowSelection(row)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    toggleRowSelection(row);
                  }}
                  className={`grid ${STOCK_MODAL_GRID} items-center border-b border-[#e2dfd8] px-3 py-1 text-sm ${
                    submitting || row.availableQty <= 0 ? "cursor-not-allowed opacity-60" : "cursor-pointer hover:bg-[#f8f7f4]"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={Boolean(selectedQty[row.id])}
                    disabled={submitting || row.availableQty <= 0}
                    onClick={(event) => event.stopPropagation()}
                    onChange={() => toggleRowSelection(row)}
                  />
                  <span className="text-xs font-semibold">{row.referenceNo}</span>
                  <span className="font-mono text-xs">{row.masterSku}</span>
                  <span className="font-semibold">{row.availableQty}</span>
                  <input
                    type="number"
                    min={0}
                    max={row.availableQty}
                    value={selectedQty[row.id] ?? ""}
                    disabled={submitting || row.availableQty <= 0}
                    onClick={(event) => event.stopPropagation()}
                    onChange={(event) => setSelectedQty((current) => ({ ...current, [row.id]: event.target.value }))}
                    className="h-7 w-20 rounded border border-[#cccac4] px-2 text-sm"
                  />
                  <span>{row.cbm.toFixed(6)}</span>
                  <span>{(qty * row.cbm).toFixed(2)}</span>
                  <div className="flex gap-2" onClick={(event) => event.stopPropagation()}>
                    {canEditStock ? (
                      <button type="button" disabled={submitting || savingRow} onClick={() => beginEdit(row)} className="text-xs font-semibold text-[#1a5cdb] disabled:opacity-40">{pick("편집", "Edit")}</button>
                    ) : null}
                    {canDeleteStock ? (
                      <button
                        type="button"
                        disabled={submitting || savingRow || allocated > 0}
                        title={allocated > 0 ? pick(`컨테이너에 ${allocated}개가 배정되어 있어 삭제할 수 없습니다.`, `${allocated} units are in a container, so this entry cannot be deleted.`) : undefined}
                        onClick={() => void deleteStock(row)}
                        className="text-xs font-semibold text-[#c42b2b] disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {pick("삭제", "Delete")}
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {message ? <div className="border-t border-[#e2dfd8] px-6 py-2 text-xs text-[#8a5300]">{message}</div> : null}
        <div className="flex items-center justify-between border-t border-[#e2dfd8] px-6 py-3">
          <span className="text-sm text-muted-foreground">
            {pick("선택됨:", "Selected:")} <strong className="text-foreground">{selectedUnits} units / {selectedCbm.toFixed(2)} CBM</strong>
          </span>
          <div className="flex gap-2">
            <button type="button" disabled={submitting} onClick={onClose} className="rounded-md border border-[#cccac4] px-4 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-40">{pick("취소", "Cancel")}</button>
            <button type="button" disabled={submitting} onClick={() => void addSelected()} className="rounded-md bg-[#1a5cdb] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
              {submitting ? pick("추가 중...", "Adding...") : pick("선택 항목 컨테이너에 추가", "Add Selected to Container")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function StatusBadge({ status, word }: { status: ContainerStatus; word?: string | null }) {
  return (
    <div className="flex flex-col items-center gap-2">
      <span
        className="h-4 w-4 rounded-full border-2 border-black/10"
        style={{
          backgroundColor: statusColors[status],
          boxShadow: `0 0 0 4px ${statusColors[status]}30`,
        }}
      />
      <span className="text-center text-xs font-medium text-foreground">
        {word ?? statusWorkflowLabels[status]}
      </span>
    </div>
  );
}

// "Current → Next" with each side labelled, so the direction of the change is
// readable at a glance instead of being implied by the arrow alone.
function StatusTransition({
  from,
  to,
  fromLabel,
  toLabel,
  tone = "default",
  workbenchStatus = null,
}: {
  /** Workbench's own status: both sides then read in Workbench's words. */
  workbenchStatus?: string | null;
  from: ContainerStatus;
  to: ContainerStatus;
  fromLabel: string;
  toLabel: string;
  tone?: "default" | "revert";
}) {
  const highlight = tone === "revert"
    ? "border-amber-300 bg-amber-50 text-amber-700"
    : "border-[#bcd0f5] bg-[#ebf0fd] text-[#1a4db0]";
  const arrowColor = tone === "revert" ? "text-amber-500" : "text-muted-foreground";
  return (
    <div className="flex items-stretch justify-center gap-3">
      <div className="flex w-36 flex-col items-center rounded-xl border border-[#e2dfd8] bg-[#fafaf7] px-3 py-3">
        <span className="mb-3 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{fromLabel}</span>
        <StatusBadge status={from} word={workbenchStatusWord(workbenchStatus)} />
      </div>
      <span className={`self-center text-xl ${arrowColor}`} aria-hidden="true">→</span>
      <div className={`flex w-36 flex-col items-center rounded-xl border px-3 py-3 ${highlight}`}>
        <span className="mb-3 text-[11px] font-semibold uppercase tracking-wide">{toLabel}</span>
        <StatusBadge status={to} word={workbenchStepWord(workbenchStatus, from, to)} />
      </div>
    </div>
  );
}

function BulkStatusChangeModal({
  containers,
  saving,
  onConfirm,
  onClose,
}: {
  containers: MockContainer[];
  saving: boolean;
  onConfirm: (newStatus: ContainerStatus) => void;
  onClose: () => void;
}) {
  const { pick } = useI18n();
  // Counted under the status each container shows in the list: Workbench's
  // word for one that is in Workbench, DP's step for one that is not.
  const currentStatuses = useMemo(() => {
    const rows = new Map<string, { word: string; color: string; count: number }>();
    for (const container of containers) {
      const word = workbenchStatusWord(container.workbenchStatus) ?? containerStatusLabels[container.status];
      const row = rows.get(word) ?? { word, color: statusColors[container.status], count: 0 };
      row.count += 1;
      rows.set(word, row);
    }
    return [...rows.values()];
  }, [containers]);
  // Per target step: how many containers move, how many Workbench will not
  // move, and what the step is called where the moved ones end up.
  const targets = useMemo(() => statusOptions.map((status) => {
    const notThere = containers.filter((container) => container.status !== status.value);
    const moving = notThere.filter((container) => !workbenchStepBlock(container.workbenchStatus, container.status, status.value));
    const words = new Set(moving.map((container) =>
      workbenchStepWord(container.workbenchStatus, container.status, status.value) ?? containerStatusLabels[status.value]));
    return {
      value: status.value,
      label: words.size === 1 ? [...words][0] : containerStatusLabels[status.value],
      moving: moving.length,
      kept: notThere.length - moving.length,
      there: containers.length - notThere.length,
      alreadyThere: notThere.length === 0,
    };
  }), [containers]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4"
      onClick={saving ? undefined : onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-[#e2dfd8] bg-white p-6 shadow-xl dark:border-slate-700 dark:bg-slate-950"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-5 flex items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold">{pick("상태 일괄 변경", "Bulk Status Change")}</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {pick(`${containers.length}개 컨테이너의 상태를 한 번에 변경합니다.`, `Change the status for ${containers.length} selected container(s).`)}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded-md border border-[#cccac4] px-2 py-1 text-xs font-medium hover:bg-[#f0eee9] disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-900"
          >
            {pick("닫기", "Close")}
          </button>
        </div>

        <div className="mb-5 rounded-lg border border-[#e2dfd8] bg-[#f5f4f0] p-3 dark:border-slate-700 dark:bg-slate-900">
          <div className="mb-2 text-xs font-semibold text-muted-foreground">
            {pick("현재 상태 분포", "Current Status")}
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {currentStatuses.map((status) => (
              <div
                key={status.word}
                className="grid grid-cols-[1fr_auto] items-center gap-3 rounded-md bg-white px-3 py-2 text-xs dark:bg-slate-950"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: status.color }} />
                  <span className="truncate font-medium">{status.word}</span>
                </div>
                <div className="min-w-8 text-right font-mono text-sm font-semibold">{status.count}</div>
              </div>
            ))}
          </div>
        </div>

        <div className="space-y-2">
          <div className="text-xs font-semibold text-muted-foreground">
            {pick("변경할 상태 선택", "Select Target Status")}
          </div>
          {targets.map((status) => {
            return (
              <button
                key={status.value}
                type="button"
                disabled={saving || status.moving === 0}
                onClick={() => onConfirm(status.value)}
                className="flex w-full items-center justify-between gap-3 rounded-lg border border-[#e2dfd8] bg-white px-4 py-3 text-left text-sm transition-colors hover:border-[#1a5cdb] hover:bg-[#ebf0fd] disabled:cursor-not-allowed disabled:bg-[#f5f4f0] disabled:text-muted-foreground disabled:opacity-70 dark:border-slate-700 dark:bg-slate-950 dark:hover:bg-slate-900"
              >
                <span className="flex items-center gap-2">
                  <span className="h-3 w-3 rounded-full" style={{ backgroundColor: statusColors[status.value] }} />
                  <span className="font-semibold">{status.label}</span>
                </span>
                <span className="text-right text-xs text-muted-foreground">
                  {status.alreadyThere
                    ? pick("이미 적용됨", "Already applied")
                    : [
                      // Each count on its own, so a button that is off says why for every container.
                      status.moving > 0 ? pick(`${status.moving}개 변경`, `${status.moving} to update`) : null,
                      status.there > 0 ? pick(`${status.there}개는 이미 적용됨`, `${status.there} already applied`) : null,
                      status.kept > 0 ? pick(`${status.kept}개는 Workbench에서 변경 불가`, `${status.kept} Workbench does not allow`) : null,
                    ].filter(Boolean).join(" · ")}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function StatusChangeModal({
  currentStatus,
  onConfirm,
  onClose,
  packingListFileId = null,
  packingListFileName = null,
  packingListDownloadUrl,
  onDeletePackingList,
  canRevert = false,
  workbenchStatus = null,
  confirmedDate = null,
  confirmedTime = null,
  destWarehouseName = null,
  onSaveConfirmed,
}: {
  /** Workbench's own status; null for a container that is DP's alone. */
  workbenchStatus?: string | null;
  currentStatus: ContainerStatus;
  onConfirm: (newStatus: ContainerStatus, packingListFile?: File) => boolean | Promise<boolean>;
  onClose: () => void;
  packingListFileId?: string | null;
  packingListFileName?: string | null;
  packingListDownloadUrl: string;
  onDeletePackingList: () => boolean | Promise<boolean>;
  canRevert?: boolean;
  confirmedDate?: string | null;
  confirmedTime?: string | null;
  destWarehouseName?: string | null;
  onSaveConfirmed: (confirmedDate: string | null, confirmedTime: string | null) => void;
}) {
  const { pick } = useI18n();
  const [revertConfirming, setRevertConfirming] = useState(false);
  const [packingListFile, setPackingListFile] = useState<File | null>(null);
  const [savingStatus, setSavingStatus] = useState(false);
  const [deletingPackingList, setDeletingPackingList] = useState(false);
  const [dateInput, setDateInput] = useState(confirmedDate ?? "");
  const [timeInput, setTimeInput] = useState(confirmedTime ?? "");
  const currentIdx = STATUS_ORDER.indexOf(currentStatus);
  const nextStatus = STATUS_ORDER[currentIdx + 1];
  const prevStatus = STATUS_ORDER[currentIdx - 1];
  // Workbench refuses these moves; say so here instead of after the click.
  const revertBlock = canRevert ? workbenchRevertBlock(workbenchStatus, prevStatus) : null;
  const showRevert = canRevert && prevStatus !== undefined && !revertBlock;
  const needsPackingList = nextStatus === "packing-list-received";
  const hasPackingList = Boolean(packingListFileId || packingListFile);
  // Reverting Stock-in completed → Shipped needs the Packing List too. A
  // container that reached Stock-in completed without one has no other way to
  // attach it, so the revert step offers the upload itself.
  const revertNeedsPackingList = prevStatus === "packing-list-received" && !packingListFileId;

  async function confirmNextStatus() {
    if (!nextStatus || savingStatus || (needsPackingList && !hasPackingList)) return;
    setSavingStatus(true);
    try {
      await onConfirm(nextStatus, packingListFile ?? undefined);
    } finally {
      setSavingStatus(false);
    }
  }

  async function confirmRevert() {
    if (!prevStatus || savingStatus || (revertNeedsPackingList && !packingListFile)) return;
    setSavingStatus(true);
    try {
      await onConfirm(prevStatus, revertNeedsPackingList ? packingListFile ?? undefined : undefined);
    } finally {
      setSavingStatus(false);
    }
  }

  async function removePackingList() {
    if (deletingPackingList || savingStatus) return;
    setDeletingPackingList(true);
    try {
      await onDeletePackingList();
    } finally {
      setDeletingPackingList(false);
    }
  }

  if (revertConfirming && prevStatus) {
    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
        onClick={onClose}
      >
        <div
          className="w-full max-w-sm rounded-2xl border border-[#e2dfd8] bg-white p-6 shadow-xl"
          onClick={(e) => e.stopPropagation()}
        >
          <h2 className="mb-1 text-base font-semibold">{pick("이전 단계로 되돌리기", "Revert Status")}</h2>
          <p className="mb-5 text-sm text-muted-foreground">
            {pick("이 작업은 신중하게 진행해주세요.", "Please proceed with caution.")}
          </p>
          <StatusTransition
            from={currentStatus}
            to={prevStatus}
            workbenchStatus={workbenchStatus}
            fromLabel={pick("현재 상태", "Current")}
            toLabel={pick("되돌릴 상태", "Revert to")}
            tone="revert"
          />
          {revertNeedsPackingList ? (
            <div className="mt-5 rounded-xl border border-[#d8d6ce] bg-[#fafaf7] p-4">
              <div className="mb-2 text-sm font-semibold">Packing List</div>
              <p className="mb-3 text-xs text-muted-foreground">
                {pick(
                  "이 컨테이너에는 Packing List가 없습니다. Shipped 상태로 되돌리려면 원본 파일을 첨부해야 합니다.",
                  "This container has no Packing List. Attach the original file to revert to Shipped.",
                )}
              </p>
              <label className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-[#9ca3af] bg-white px-4 py-3 text-xs font-semibold hover:bg-[#f0eee9]">
                <Upload className="h-4 w-4" />
                <span className="truncate">{packingListFile?.name ?? pick("Packing List 파일 선택", "Select Packing List")}</span>
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  className="hidden"
                  onChange={(event) => setPackingListFile(event.target.files?.[0] ?? null)}
                />
              </label>
              {!packingListFile ? (
                <div className="mt-2 text-xs font-medium text-[#c42b2b]">
                  {pick("Packing List 파일을 선택해야 되돌릴 수 있습니다.", "Select a Packing List file to revert.")}
                </div>
              ) : null}
            </div>
          ) : null}
          <div className="mt-6 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setRevertConfirming(false)}
              className="rounded-lg border border-[#cccac4] px-4 py-2 text-sm font-medium hover:bg-[#f0eee9]"
            >
              {pick("취소", "Cancel")}
            </button>
            <button
              type="button"
              onClick={() => void confirmRevert()}
              disabled={savingStatus || (revertNeedsPackingList && !packingListFile)}
              className="rounded-lg bg-amber-500 px-4 py-2 text-sm font-medium text-white hover:bg-amber-600 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {savingStatus ? pick("저장 중...", "Saving...") : pick("되돌리기", "Revert")}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-[#e2dfd8] bg-white p-6 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="mb-5 text-base font-semibold">{pick("상태 변경", "Change Status")}</h2>
        {nextStatus ? (
          <StatusTransition
            from={currentStatus}
            to={nextStatus}
            workbenchStatus={workbenchStatus}
            fromLabel={pick("현재 상태", "Current")}
            toLabel={pick("변경될 상태", "Changes to")}
          />
        ) : (
          <p className="text-center text-sm text-muted-foreground">
            {pick("더 이상 변경할 상태가 없습니다.", "No further status changes available.")}
          </p>
        )}
        {needsPackingList ? (
          <div className="mt-6 rounded-xl border border-[#d8d6ce] bg-[#fafaf7] p-4">
            <div className="mb-2 text-sm font-semibold">Packing List</div>
            <p className="mb-3 text-xs text-muted-foreground">
              {pick("Shipped 확정 전에 Packing List 원본 파일을 첨부해야 합니다.", "Attach the original Packing List before confirming Shipped.")}
            </p>
            {packingListFileId && packingListFileName ? (
              <div className="mb-3 flex min-w-0 items-center gap-2">
                <a
                  href={packingListDownloadUrl}
                  className="flex min-w-0 flex-1 items-center gap-2 text-xs font-semibold text-[#1a5cdb] hover:underline"
                  title={packingListFileName}
                >
                  <FileSpreadsheet className="h-4 w-4 shrink-0" />
                  <span className="truncate">{packingListFileName}</span>
                  <Download className="h-3.5 w-3.5 shrink-0" />
                </a>
                <button
                  type="button"
                  disabled={deletingPackingList || savingStatus}
                  onClick={() => void removePackingList()}
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[#c42b2b] hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-45"
                  title={pick("Packing List 삭제", "Delete Packing List")}
                  aria-label={pick("Packing List 삭제", "Delete Packing List")}
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ) : null}
            <label className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-[#9ca3af] bg-white px-4 py-3 text-xs font-semibold hover:bg-[#f0eee9]">
              <Upload className="h-4 w-4" />
              <span className="truncate">
                {packingListFile?.name ?? (packingListFileId ? pick("다른 파일로 교체", "Replace file") : pick("Packing List 파일 선택", "Select Packing List"))}
              </span>
              <input
                type="file"
                accept=".xlsx,.xls,.csv"
                className="hidden"
                onChange={(event) => setPackingListFile(event.target.files?.[0] ?? null)}
              />
            </label>
            {!hasPackingList ? (
              <div className="mt-2 text-xs font-medium text-[#c42b2b]">
                {pick("Packing List 파일을 선택해야 확인할 수 있습니다.", "Select a Packing List file to continue.")}
              </div>
            ) : null}
          </div>
        ) : null}
        {revertBlock ? (
          <p className="mt-4 text-xs text-muted-foreground">
            {revertBlock === "draft"
              ? pick("Workbench에 있는 컨테이너는 Draft로 되돌릴 수 없습니다.", "A container that is in Workbench cannot go back to Draft.")
              : revertBlock === "receiving"
                ? pick("Workbench에서 입고 중이거나 입고가 끝난 컨테이너는 되돌릴 수 없습니다.", "A container Workbench is receiving, or has received, cannot be moved back.")
                : pick("Workbench에서 취소된 컨테이너입니다.", "This container is cancelled in Workbench.")}
          </p>
        ) : null}
        <div className="mt-6 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[#cccac4] px-4 py-2 text-sm font-medium hover:bg-[#f0eee9]"
          >
            {pick("취소", "Cancel")}
          </button>
          {showRevert && (
            <button
              type="button"
              onClick={() => setRevertConfirming(true)}
              className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-sm font-medium text-amber-700 hover:bg-amber-100"
            >
              {pick("이전 단계로", "Revert")}
            </button>
          )}
          {nextStatus && (
            <button
              type="button"
              onClick={() => void confirmNextStatus()}
              disabled={savingStatus || (needsPackingList && !hasPackingList)}
              className="rounded-lg bg-[#1a5cdb] px-4 py-2 text-sm font-medium text-white hover:bg-[#1650c4] disabled:cursor-not-allowed disabled:opacity-45"
            >
              {savingStatus ? pick("저장 중...", "Saving...") : pick("확인", "Confirm")}
            </button>
          )}
        </div>

        <div className="mt-6 border-t border-[#e2dfd8] pt-5">
          <h3 className="mb-1 text-sm font-semibold">{pick("입고 확정 (Confirmed Delivery)", "Confirmed Delivery")}</h3>
          <p className="mb-3 text-xs text-muted-foreground">
            {pick(
              "트럭킹 확정 후 실제 창고 입고 예정일/시간을 입력하세요. 입력하면 타임라인에 ETA 대신 이 날짜가 표시됩니다.",
              "Once trucking confirms delivery, enter the actual warehouse arrival date/time. When set, the timeline shows this instead of ETA."
            )}
          </p>
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-xs">
              <span className="mb-1 block text-muted-foreground">{pick("확정 날짜", "Confirmed Date")}</span>
              <input
                type="date"
                value={dateInput}
                onChange={(e) => setDateInput(e.target.value)}
                className="form-input w-full"
              />
            </label>
            <label className="block text-xs">
              <span className="mb-1 block text-muted-foreground">{pick("확정 시간", "Confirmed Time")}</span>
              <input
                type="time"
                value={timeInput}
                onChange={(e) => setTimeInput(e.target.value)}
                className="form-input w-full"
              />
            </label>
          </div>
          <div className="mt-2 text-xs text-muted-foreground">
            {pick("창고", "Warehouse")}: <span className="font-medium text-foreground">{destWarehouseName || "—"}</span>
          </div>
          <div className="mt-4 flex justify-end gap-2">
            {(confirmedDate || dateInput) && (
              <button
                type="button"
                onClick={() => {
                  setDateInput("");
                  setTimeInput("");
                  onSaveConfirmed(null, null);
                }}
                className="rounded-lg border border-[#cccac4] px-4 py-2 text-sm font-medium hover:bg-[#f0eee9]"
              >
                {pick("확정 취소", "Clear")}
              </button>
            )}
            <button
              type="button"
              disabled={!dateInput}
              onClick={() => onSaveConfirmed(dateInput, timeInput || null)}
              className="rounded-lg bg-[#1a5cdb] px-4 py-2 text-sm font-medium text-white hover:bg-[#1650c4] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {pick("저장", "Save")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
