import { beforeEach, describe, expect, it, vi } from "vitest";

type Call = { method: string; path: string; query?: Record<string, unknown> };

const calls: Call[] = [];
let configured = true;
let workbenchContainers: Record<string, unknown>[] = [];
let workbenchItems: Record<string, unknown>[] = [];

vi.mock("@/lib/workbench/client", () => ({
  workbenchConfig: () => (configured ? { baseUrl: "https://wb.test", apiKey: "k" } : null),
  workbenchRequest: vi.fn(async (_config: unknown, method: string, path: string, options: { query?: Record<string, unknown> } = {}) => {
    calls.push({ method, path, query: options.query });
    if (path === "/api/v1/inbound-containers") {
      return { data: workbenchContainers, meta: { pagination: { total: workbenchContainers.length } } };
    }
    if (path === "/api/v1/inbound-container-items") {
      const ids = String(options.query?.inboundContainerIds ?? "").split(",");
      const data = workbenchItems.filter((item) => ids.includes(String(item.inboundContainerId)));
      return { data, meta: { pagination: { total: data.length } } };
    }
    throw new Error(`unexpected ${method} ${path}`);
  }),
}));

const pullRepo = {
  listContainers: vi.fn(),
  lockContainer: vi.fn(),
  listWarehouses: vi.fn(),
  getDestWarehouse: vi.fn(),
  findIdByNumber: vi.fn(),
  insertContainer: vi.fn(),
  updateContainer: vi.fn(),
  listItems: vi.fn(),
  setItemQuantity: vi.fn(),
  deleteItems: vi.fn(),
  clearLink: vi.fn(),
};
vi.mock("@/lib/workbench-container-pull/repository", () => ({ WorkbenchContainerPullRepository: pullRepo }));

const planningRepo = {
  getProductCbmMap: vi.fn(),
  getStoredSkuSpellings: vi.fn(),
  insertContainerItems: vi.fn(),
  trimAllocationsToItemQuantities: vi.fn(),
  saveProductTypes: vi.fn(),
  deleteContainerCascade: vi.fn(),
};
const client = { query: vi.fn() };
vi.mock("@/lib/container-planning/repository", () => ({
  ContainerPlanningRepository: planningRepo,
  withTransaction: vi.fn(async (fn: (c: unknown) => unknown) => fn(client)),
}));

const invalidate = vi.fn();
vi.mock("@/lib/planning/dashboard-cache", () => ({ invalidatePlanningDashboardCache: invalidate }));

const { WorkbenchContainerPullService, DP_STATUS_FOR_WORKBENCH, destinationFor, fieldsFrom } = await import(
  "@/lib/workbench-container-pull/service"
);

const WAREHOUSES = [
  { warehouse_code: "FULLERTON", warehouse_name: "Fullerton Primary" },
  { warehouse_code: "TTMGROUP", warehouse_name: "TTM Group" },
];

const warehouseStop = (day: string | null) => ({ place: { kind: "WAREHOUSE", id: "wh-ful", name: "Fullerton" }, estimatedArrival: day });
const portStop = (day: string | null) => ({ place: { kind: "ROUTE_LOCATION", id: "loc-port", name: "Los Angeles / Long Beach" }, estimatedArrival: day });

function wb(overrides: Record<string, unknown> = {}) {
  return {
    id: "wb-1",
    containerNumber: "C-1",
    status: "CARGO_LOADED",
    warehouse: { id: "wh-ful", name: "Fullerton" },
    route: [portStop("2027-01-02T08:00"), warehouseStop("2027-01-12")],
    capacityCbm: 76,
    note: "from Workbench",
    calendarColor: null,
    archivedAt: null,
    updatedAt: "2026-12-18T10:00:05.000Z",
    ...overrides,
  };
}

function dpRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "11",
    container_number: "C-1",
    workbench_container_id: "wb-1",
    workbench_updated_at: "2026-12-18T10:00:00.000Z",
    workbench_status: "CARGO_LOADED",
    ...overrides,
  };
}

const item = (containerId: string, sku: string, qty: number) => ({
  inboundContainerId: containerId,
  masterProduct: { sku },
  loadedQuantity: qty,
});

beforeEach(() => {
  vi.clearAllMocks();
  calls.length = 0;
  configured = true;
  workbenchContainers = [];
  workbenchItems = [];
  pullRepo.listWarehouses.mockResolvedValue(WAREHOUSES);
  pullRepo.getDestWarehouse.mockResolvedValue("FULLERTON");
  pullRepo.findIdByNumber.mockResolvedValue(null);
  pullRepo.listItems.mockResolvedValue([]);
  pullRepo.insertContainer.mockResolvedValue("99");
  planningRepo.getProductCbmMap.mockResolvedValue(new Map([["SKU-N", 0.05]]));
  planningRepo.getStoredSkuSpellings.mockResolvedValue(new Map());
});

describe("DP_STATUS_FOR_WORKBENCH", () => {
  it("counts a container as Final from the purchase order on, and arrived from the warehouse arrival on", () => {
    expect(DP_STATUS_FOR_WORKBENCH).toEqual({
      DRAFT: "draft",
      PURCHASE_ORDER_SENT: "packing_received",
      CONTAINER_LIST_SENT: "packing_received",
      PACKING_LIST_CONFIRMED: "packing_received",
      CARGO_LOADED: "packing_received",
      IN_TRANSIT: "shipped",
      ARRIVED: "complete",
      RECEIVING: "complete",
      RECEIVED: "complete",
      CANCELLED: "cancelled",
    });
  });
});

describe("fieldsFrom", () => {
  it("reads the port and warehouse arrivals as days, and keeps Workbench's status alongside DP's step", () => {
    expect(fieldsFrom(wb({ status: "PACKING_LIST_CONFIRMED" }) as never, "FULLERTON")).toEqual({
      containerNumber: "C-1",
      status: "packing_received",
      workbenchStatus: "PACKING_LIST_CONFIRMED",
      destWarehouse: "FULLERTON",
      etaDate: "2027-01-12",
      etaLaxLgbDate: "2027-01-02",
      cbmCapacity: 76,
      note: "from Workbench",
      calendarColor: null,
      workbenchContainerId: "wb-1",
      workbenchUpdatedAt: "2026-12-18T10:00:05.000Z",
    });
  });

  it("has no port arrival when Workbench's route has no LA / Long Beach stop", () => {
    const fields = fieldsFrom(wb({ route: [warehouseStop(null)], capacityCbm: null }) as never, "FULLERTON");
    expect(fields).toMatchObject({ etaDate: null, etaLaxLgbDate: null, cbmCapacity: null });
  });
});

describe("destinationFor", () => {
  it("keeps DP's code when it already is that warehouse", () => {
    expect(destinationFor("Fullerton Primary", "FULLERTON", WAREHOUSES)).toBe("FULLERTON");
  });

  it("finds DP's code by name, ignoring case and punctuation", () => {
    expect(destinationFor("ttm-group", "FULLERTON", WAREHOUSES)).toBe("TTMGROUP");
  });

  it("stores a warehouse DP has no code for by its Workbench name", () => {
    expect(destinationFor("Ontario", null, WAREHOUSES)).toBe("Ontario");
  });
});

describe("WorkbenchContainerPullService.pullNow", () => {
  it("does nothing without Workbench settings", async () => {
    configured = false;
    await expect(WorkbenchContainerPullService.pullNow()).resolves.toMatchObject({ status: "skipped" });
    expect(calls).toEqual([]);
  });

  it("reads nothing more when every container is as DP last saw it", async () => {
    workbenchContainers = [wb({ updatedAt: "2026-12-18T10:00:00.000Z" })];
    pullRepo.listContainers.mockResolvedValue([dpRow()]);

    const result = await WorkbenchContainerPullService.pullNow();

    expect(result).toEqual({ status: "done", read: 1, changed: 0, outcomes: [] });
    expect(calls.map((call) => call.path)).toEqual(["/api/v1/inbound-containers"]);
    expect(pullRepo.updateContainer).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("sets a container changed in Workbench, keeping each SKU's line when only its quantity moved", async () => {
    workbenchContainers = [wb()];
    workbenchItems = [item("wb-1", "SKU-A", 7), item("wb-1", "SKU-N", 2)];
    pullRepo.listContainers.mockResolvedValue([dpRow()]);
    pullRepo.lockContainer.mockResolvedValue(dpRow());
    pullRepo.listItems.mockResolvedValue([
      { id: "501", master_sku: "SKU-A", qty: 5 },
      { id: "502", master_sku: "SKU-GONE", qty: 3 },
    ]);

    const result = await WorkbenchContainerPullService.pullNow();

    expect(result).toMatchObject({ status: "done", changed: 1, outcomes: [{ containerNumber: "C-1", outcome: "updated" }] });
    expect(pullRepo.updateContainer).toHaveBeenCalledWith(
      "11",
      expect.objectContaining({ status: "packing_received", workbenchStatus: "CARGO_LOADED", etaDate: "2027-01-12", workbenchUpdatedAt: "2026-12-18T10:00:05.000Z" }),
      client,
    );
    expect(pullRepo.setItemQuantity).toHaveBeenCalledWith("501", 7, client);
    expect(pullRepo.deleteItems).toHaveBeenCalledWith(["502"], client);
    expect(planningRepo.insertContainerItems).toHaveBeenCalledWith("11", [{ sku: "SKU-N", qty: 2, cbm: 0.05 }], client);
    expect(planningRepo.trimAllocationsToItemQuantities).toHaveBeenCalledWith("11", client);
    expect(planningRepo.saveProductTypes).toHaveBeenCalledWith("11", null, client);
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it("reads a container whose stamp DP left empty: a DP save found Workbench changes it had not read", async () => {
    workbenchContainers = [wb({ updatedAt: "2026-12-18T10:00:00.000Z" })];
    pullRepo.listContainers.mockResolvedValue([dpRow({ workbench_updated_at: null })]);
    pullRepo.lockContainer.mockResolvedValue(dpRow({ workbench_updated_at: null }));

    const result = await WorkbenchContainerPullService.pullNow();

    expect(result).toMatchObject({ changed: 1, outcomes: [{ outcome: "updated" }] });
  });

  it("reads a container linked before DP kept Workbench's status, though nothing changed there", async () => {
    workbenchContainers = [wb({ updatedAt: "2026-12-18T10:00:00.000Z", status: "PACKING_LIST_CONFIRMED" })];
    pullRepo.listContainers.mockResolvedValue([dpRow({ workbench_status: null })]);
    pullRepo.lockContainer.mockResolvedValue(dpRow({ workbench_status: null }));

    await WorkbenchContainerPullService.pullNow();

    expect(pullRepo.updateContainer).toHaveBeenCalledWith("11", expect.objectContaining({ workbenchStatus: "PACKING_LIST_CONFIRMED" }), client);
  });

  it("adds a container made in Workbench, with no DP-only fields", async () => {
    workbenchContainers = [wb({ id: "wb-new", containerNumber: "NEW-1", status: "PURCHASE_ORDER_SENT" })];
    workbenchItems = [item("wb-new", "SKU-N", 4)];
    pullRepo.listContainers.mockResolvedValue([]);

    const result = await WorkbenchContainerPullService.pullNow();

    expect(result).toMatchObject({ outcomes: [{ containerNumber: "NEW-1", outcome: "added" }] });
    expect(pullRepo.insertContainer).toHaveBeenCalledWith(
      expect.objectContaining({ containerNumber: "NEW-1", status: "packing_received", workbenchStatus: "PURCHASE_ORDER_SENT", workbenchContainerId: "wb-new" }),
      client,
    );
    expect(planningRepo.insertContainerItems).toHaveBeenCalledWith("99", [{ sku: "SKU-N", qty: 4, cbm: 0.05 }], client);
  });

  it("does not add a Workbench container whose number another DP container holds", async () => {
    workbenchContainers = [wb({ id: "wb-new", containerNumber: "C-9" })];
    pullRepo.listContainers.mockResolvedValue([dpRow({ id: "12", container_number: "OTHER", workbench_container_id: "wb-other" })]);
    pullRepo.findIdByNumber.mockResolvedValue("13");

    const result = await WorkbenchContainerPullService.pullNow();

    expect(result).toMatchObject({ outcomes: [{ containerNumber: "C-9", outcome: "skipped" }] });
    expect(pullRepo.insertContainer).not.toHaveBeenCalled();
  });

  it("unlinks DP's draft when its Workbench container is archived, and adds no archived one", async () => {
    workbenchContainers = [
      wb({ status: "DRAFT", archivedAt: "2026-12-18T09:00:00.000Z" }),
      wb({ id: "wb-old", containerNumber: "OLD", archivedAt: "2026-12-01T00:00:00.000Z" }),
    ];
    pullRepo.listContainers.mockResolvedValue([dpRow()]);
    pullRepo.lockContainer.mockResolvedValue(dpRow());

    const result = await WorkbenchContainerPullService.pullNow();

    expect(result).toMatchObject({ changed: 1, outcomes: [{ containerNumber: "C-1", outcome: "unlinked" }] });
    expect(pullRepo.clearLink).toHaveBeenCalledWith("11", client);
    expect(planningRepo.deleteContainerCascade).not.toHaveBeenCalled();
    expect(calls.some((call) => call.path === "/api/v1/inbound-container-items")).toBe(false);
  });

  it("leaves drafts to DP: adds no Workbench draft, reads no linked one, and matches none by number", async () => {
    workbenchContainers = [
      wb({ id: "wb-d1", containerNumber: "WB-DRAFT", status: "DRAFT" }),
      wb({ status: "DRAFT" }),
      wb({ id: "wb-d3", containerNumber: "C-3", status: "DRAFT" }),
    ];
    pullRepo.listContainers.mockResolvedValue([
      dpRow({ workbench_status: "DRAFT" }),
      dpRow({ id: "13", container_number: "C-3", workbench_container_id: null, workbench_updated_at: null, workbench_status: null }),
    ]);

    const result = await WorkbenchContainerPullService.pullNow();

    expect(result).toEqual({ status: "done", read: 3, changed: 0, outcomes: [] });
    expect(pullRepo.insertContainer).not.toHaveBeenCalled();
    expect(pullRepo.updateContainer).not.toHaveBeenCalled();
  });

  it("keeps a cancelled container, counted in no step", async () => {
    workbenchContainers = [wb({ status: "CANCELLED" })];
    pullRepo.listContainers.mockResolvedValue([dpRow()]);
    pullRepo.lockContainer.mockResolvedValue(dpRow());

    await WorkbenchContainerPullService.pullNow();

    expect(pullRepo.updateContainer).toHaveBeenCalledWith("11", expect.objectContaining({ status: "cancelled", workbenchStatus: "CANCELLED" }), client);
    expect(planningRepo.deleteContainerCascade).not.toHaveBeenCalled();
  });

  it("leaves a container a DP save brought up to date while the pull waited its turn", async () => {
    workbenchContainers = [wb()];
    pullRepo.listContainers.mockResolvedValue([dpRow()]);
    pullRepo.lockContainer.mockResolvedValue(dpRow({ workbench_updated_at: "2026-12-18T10:00:06.000Z" }));

    const result = await WorkbenchContainerPullService.pullNow();

    expect(result).toMatchObject({ outcomes: [{ outcome: "skipped", reason: "already up to date" }] });
    expect(pullRepo.updateContainer).not.toHaveBeenCalled();
  });

  it("links an unlinked DP container of the same number", async () => {
    workbenchContainers = [wb()];
    pullRepo.listContainers.mockResolvedValue([dpRow({ workbench_container_id: null, workbench_updated_at: null })]);
    pullRepo.lockContainer.mockResolvedValue(dpRow({ workbench_container_id: null, workbench_updated_at: null }));

    await WorkbenchContainerPullService.pullNow();

    expect(pullRepo.updateContainer).toHaveBeenCalledWith("11", expect.objectContaining({ workbenchContainerId: "wb-1" }), client);
  });

  it("reports a container that fails and goes on with the rest", async () => {
    workbenchContainers = [wb(), wb({ id: "wb-2", containerNumber: "C-2" })];
    pullRepo.listContainers.mockResolvedValue([dpRow(), dpRow({ id: "12", container_number: "C-2", workbench_container_id: "wb-2" })]);
    pullRepo.lockContainer.mockImplementation(async (id: string) => {
      if (id === "11") throw new Error("deadlock");
      return dpRow({ id: "12", container_number: "C-2", workbench_container_id: "wb-2" });
    });

    const result = await WorkbenchContainerPullService.pullNow();

    expect(result).toMatchObject({
      outcomes: [
        { containerNumber: "C-1", outcome: "failed", reason: "deadlock" },
        { containerNumber: "C-2", outcome: "updated" },
      ],
    });
  });
});
