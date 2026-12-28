import { beforeEach, describe, expect, it, vi } from "vitest";

import { ConflictError, ServiceUnavailableError, ValidationError } from "@/lib/errors";
import type { PushableContainerRow } from "@/lib/workbench-container-push/repository";

type Call = { method: string; path: string; query?: Record<string, unknown>; body?: Record<string, unknown> };

class FakeApiError extends Error {
  constructor(message: string, readonly status: number, readonly code: number | null = null, readonly apiMessage: string | null = null) {
    super(message);
  }
}

const calls: Call[] = [];
let handler: (call: Call) => unknown = () => {
  throw new Error("no handler");
};
let configured = true;

vi.mock("@/lib/workbench/client", () => ({
  WorkbenchApiError: FakeApiError,
  workbenchConfig: () => (configured ? { baseUrl: "https://wb.test", apiKey: "k" } : null),
  workbenchRequest: vi.fn(async (_config: unknown, method: string, path: string, options: { query?: Record<string, unknown>; body?: Record<string, unknown> } = {}) => {
    const call = { method, path, query: options.query, body: options.body };
    calls.push(call);
    const answer = handler(call);
    if (answer instanceof Error) throw answer;
    return answer as { data: unknown; meta?: unknown };
  }),
}));

const WAREHOUSES = new Map([
  ["FULLERTON", { id: "wh-ful", timeZone: "America/Los_Angeles" }],
  ["TTM", { id: "wh-ttm", timeZone: "America/New_York" }],
  ["NOZONE", { id: "wh-nozone", timeZone: null }],
]);
vi.mock("@/lib/workbench-container-push/service", async () => {
  const actual = await vi.importActual<typeof import("@/lib/workbench-container-push/service")>("@/lib/workbench-container-push/service");
  return {
    findWarehouseTarget: actual.findWarehouseTarget,
    cachedWarehouses: vi.fn(async () => WAREHOUSES),
    cachedPortLocationId: vi.fn(async () => "loc-port"),
  };
});

const { WorkbenchContainerWriter, itemListToSend } = await import("@/lib/workbench-container-push/writer");

function dp(overrides: Partial<PushableContainerRow> = {}): PushableContainerRow {
  return {
    id: "1",
    container_number: "C-1",
    status: "packing_received",
    dest_warehouse: "FULLERTON",
    dest_warehouse_name: null,
    eta_date: "2027-01-12",
    eta_lax_lgb_date: null,
    items: [{ sku: "SKU-A", qty: 5 }, { sku: "SKU-B", qty: 3 }],
    cbm_capacity: 80,
    note: null,
    calendar_color: null,
    workbench_container_id: "wb-1",
    // As Workbench last answered DP: DP's copy is up to date unless a test says otherwise.
    workbench_updated_at: "2026-12-18T10:00:00.000Z",
    ...overrides,
  };
}

type Stop = { place: { kind: string; id: string; name: string }; estimatedArrival: string | null };
const warehouseStop = (estimatedArrival: string | null): Stop => ({ place: { kind: "WAREHOUSE", id: "wh-ful", name: "Fullerton" }, estimatedArrival });

function wb(overrides: Record<string, unknown> = {}) {
  return {
    id: "wb-1",
    containerNumber: "C-1",
    status: "CARGO_LOADED",
    warehouse: { id: "wh-ful", name: "Fullerton" },
    route: [warehouseStop("2027-01-12")],
    capacityCbm: 80,
    note: null,
    calendarColor: null,
    archivedAt: null,
    updatedAt: "2026-12-18T10:00:00.000Z",
    ...overrides,
  };
}

const ok = (data: unknown, total?: number) => ({ data, meta: total === undefined ? undefined : { pagination: { total } } });
const written = () => calls.filter((call) => call.method !== "GET");

beforeEach(() => {
  calls.length = 0;
  configured = true;
});

describe("itemListToSend", () => {
  const held = [
    { masterProduct: { sku: "SKU-A" }, loadedQuantity: 5 },
    { masterProduct: { sku: "SKU-X" }, loadedQuantity: 9 },
  ];

  it("changes only the SKUs this save changed, and keeps what Workbench holds of the others", () => {
    const list = itemListToSend(held, [{ sku: "SKU-A", qty: 5 }], [{ sku: "sku-a", qty: 7 }]);
    expect(list).toEqual([
      { sku: "SKU-A", loadedQuantity: 7 },
      { sku: "SKU-X", loadedQuantity: 9 },
    ]);
  });

  it("removes a SKU the save took out, and adds one it put in", () => {
    const list = itemListToSend(held, [{ sku: "SKU-A", qty: 5 }], [{ sku: "SKU-N", qty: 2 }]);
    expect(list).toEqual([
      { sku: "SKU-X", loadedQuantity: 9 },
      { sku: "SKU-N", loadedQuantity: 2 },
    ]);
  });

  it("is null when Workbench already holds the result", () => {
    expect(itemListToSend(held, [{ sku: "SKU-A", qty: 4 }], [{ sku: "SKU-A", qty: 5 }])).toBeNull();
  });

  it("sends DP's list as a whole with no before", () => {
    expect(itemListToSend(held, null, [{ sku: "SKU-A", qty: 5 }])).toEqual([{ sku: "SKU-A", loadedQuantity: 5 }]);
  });
});

describe("WorkbenchContainerWriter.save", () => {
  it("does nothing without Workbench settings", async () => {
    configured = false;
    await expect(WorkbenchContainerWriter.save(null, dp())).resolves.toEqual({ status: "not_sent", reason: "Workbench is not configured" });
    expect(calls).toEqual([]);
  });

  it("creates a container Workbench does not have, then sets its route and status", async () => {
    let state = wb({ status: "DRAFT", route: [warehouseStop(null)] });
    handler = (call) => {
      if (call.method === "GET" && call.path === "/api/v1/inbound-containers") return ok([]);
      if (call.method === "POST" && call.path === "/api/v1/inbound-containers") {
        return ok((state = { ...state, note: call.body?.note as null, calendarColor: call.body?.calendarColor as null }));
      }
      if (call.method === "GET" && call.path.endsWith("/items")) {
        return ok([{ masterProduct: { sku: "SKU-A" }, loadedQuantity: 5 }, { masterProduct: { sku: "SKU-B" }, loadedQuantity: 3 }], 2);
      }
      if (call.method === "PATCH") return ok((state = { ...state, updatedAt: "2026-12-18T10:00:01.000Z" }));
      if (call.path.endsWith("/update-status")) return ok((state = { ...state, status: "PURCHASE_ORDER_SENT", updatedAt: "2026-12-18T10:00:02.000Z" }));
      throw new Error(`unexpected ${call.method} ${call.path}`);
    };

    const result = await WorkbenchContainerWriter.save(null, dp({ workbench_container_id: null, note: " Rush ", calendar_color: "#aabbcc" }));

    // Made here, so read back once by the next pull: null.
    expect(result).toEqual({ status: "sent", workbenchContainerId: "wb-1", updatedAt: null, workbenchStatus: "PURCHASE_ORDER_SENT" });
    expect(written().map((call) => `${call.method} ${call.path}`)).toEqual([
      "POST /api/v1/inbound-containers",
      "PATCH /api/v1/inbound-containers/wb-1",
      "POST /api/v1/inbound-containers/wb-1/update-status",
    ]);
    expect(written()[0].body).toEqual({
      containerNumber: "C-1",
      warehouseId: "wh-ful",
      capacityCbm: 80,
      note: "Rush",
      calendarColor: "#AABBCC",
      items: [{ sku: "SKU-A", loadedQuantity: 5 }, { sku: "SKU-B", loadedQuantity: 3 }],
    });
    expect(written()[1].body).toEqual({
      route: { stops: [], warehouseStop: { estimatedArrival: "2027-01-12" } },
      expectedUpdatedAt: "2026-12-18T10:00:00.000Z",
    });
    // Final is Purchase Order Sent in Workbench.
    expect(written()[2].body).toEqual({ status: "PURCHASE_ORDER_SENT", expectedUpdatedAt: "2026-12-18T10:00:01.000Z" });
  });

  it("sends a draft with no destination nowhere, and says why", async () => {
    handler = () => ok([]);
    await expect(WorkbenchContainerWriter.save(null, dp({ workbench_container_id: null, status: "draft", dest_warehouse: null })))
      .resolves.toEqual({ status: "not_sent", reason: "no destination warehouse" });
    expect(written()).toEqual([]);
  });

  it("sends a quantity change as Workbench's list with that SKU changed", async () => {
    handler = (call) => {
      if (call.method === "GET" && call.path === "/api/v1/inbound-containers/wb-1") return ok(wb());
      if (call.path.endsWith("/items")) {
        // Workbench holds SKU-B at 4: changed there, and this save did not touch it.
        return ok([{ masterProduct: { sku: "SKU-A" }, loadedQuantity: 5 }, { masterProduct: { sku: "SKU-B" }, loadedQuantity: 4 }], 2);
      }
      if (call.method === "PATCH") return ok(wb({ updatedAt: "2026-12-18T10:00:05.000Z" }));
      throw new Error(`unexpected ${call.method} ${call.path}`);
    };

    const result = await WorkbenchContainerWriter.save(dp(), dp({ items: [{ sku: "SKU-A", qty: 6 }, { sku: "SKU-B", qty: 3 }] }));

    expect(result).toMatchObject({ status: "sent", updatedAt: "2026-12-18T10:00:05.000Z" });
    expect(written()).toEqual([{
      method: "PATCH",
      path: "/api/v1/inbound-containers/wb-1",
      query: undefined,
      body: {
        items: [{ sku: "SKU-A", loadedQuantity: 6 }, { sku: "SKU-B", loadedQuantity: 4 }],
        expectedUpdatedAt: "2026-12-18T10:00:00.000Z",
      },
    }]);
  });

  it("leaves changes made in Workbench since DP last read it for the next pull", async () => {
    // Staff changed the container in Workbench after DP's last save (10:00:00).
    handler = (call) => {
      if (call.method === "GET" && call.path === "/api/v1/inbound-containers/wb-1") return ok(wb({ updatedAt: "2026-12-18T10:00:03.000Z" }));
      if (call.method === "PATCH") return ok(wb({ note: "n", updatedAt: "2026-12-18T10:00:05.000Z" }));
      throw new Error(`unexpected ${call.method} ${call.path}`);
    };

    const result = await WorkbenchContainerWriter.save(dp(), dp({ note: "n" }));

    expect(result).toEqual({ status: "sent", workbenchContainerId: "wb-1", updatedAt: null, workbenchStatus: "CARGO_LOADED" });
    expect(written()[0].body).toEqual({ note: "n", expectedUpdatedAt: "2026-12-18T10:00:03.000Z" });
  });

  it("refuses any change to a container cancelled in Workbench, and writes nothing", async () => {
    handler = () => ok(wb({ status: "CANCELLED" }));
    await expect(WorkbenchContainerWriter.save(dp(), dp({ note: "n" }))).rejects.toThrow(ValidationError);
    expect(written()).toEqual([]);
  });

  it("refuses a change to DP's copy of a cancelled container without asking Workbench", async () => {
    handler = () => ok(wb({ status: "CANCELLED" }));
    await expect(WorkbenchContainerWriter.save(dp({ status: "cancelled" }), dp({ status: "cancelled", note: "n" })))
      .rejects.toThrow(/cancelled in Workbench/);
    expect(calls).toEqual([]);
  });

  it("sends an ETA change as the route, keeping the stops Workbench has by location", async () => {
    const ningbo: Stop = { place: { kind: "ROUTE_LOCATION", id: "loc-ngb", name: "Ningbo" }, estimatedArrival: "2026-12-20" };
    const port: Stop = { place: { kind: "ROUTE_LOCATION", id: "loc-port", name: "Los Angeles / Long Beach" }, estimatedArrival: "2027-01-02T08:00" };
    handler = (call) => {
      if (call.method === "GET") return ok(wb({ route: [ningbo, port, warehouseStop("2027-01-12")] }));
      if (call.method === "PATCH") return ok(wb());
      throw new Error(`unexpected ${call.method} ${call.path}`);
    };

    await WorkbenchContainerWriter.save(
      dp({ eta_lax_lgb_date: "2027-01-02" }),
      dp({ eta_lax_lgb_date: "2027-01-05", eta_date: "2027-01-15" }),
    );

    expect(calls.some((call) => call.path.endsWith("/items"))).toBe(false);
    expect(written()[0].body).toEqual({
      route: {
        stops: [{ routeLocationId: "loc-ngb" }, { routeLocationId: "loc-port", estimatedArrival: "2027-01-05" }],
        warehouseStop: { estimatedArrival: "2027-01-15" },
      },
      expectedUpdatedAt: "2026-12-18T10:00:00.000Z",
    });
  });

  it("writes nothing when Workbench already has what the save changed", async () => {
    handler = () => ok(wb({ route: [warehouseStop("2027-01-15T09:30")] }));
    const result = await WorkbenchContainerWriter.save(dp(), dp({ eta_date: "2027-01-15" }));
    expect(result).toMatchObject({ status: "sent", workbenchContainerId: "wb-1" });
    expect(written()).toEqual([]);
  });

  it("refuses an ETA for a warehouse Workbench has no time zone for", async () => {
    handler = () => ok(wb({ route: [warehouseStop(null)] }));
    await expect(WorkbenchContainerWriter.save(dp({ dest_warehouse: "NOZONE", eta_date: null }), dp({ dest_warehouse: "NOZONE" })))
      .resolves.toEqual({ status: "not_sent", reason: "warehouse NOZONE has no time zone in Workbench" });
  });

  it("moves forward after the change, and back before it", async () => {
    let state = wb({ status: "CARGO_LOADED" });
    handler = (call) => {
      if (call.method === "GET" && call.path.endsWith("/items")) return ok([{ masterProduct: { sku: "SKU-A" }, loadedQuantity: 5 }, { masterProduct: { sku: "SKU-B" }, loadedQuantity: 3 }], 2);
      if (call.method === "GET") return ok(state);
      if (call.path.endsWith("/update-status")) return ok((state = { ...state, status: String(call.body?.status) }));
      return ok(state);
    };

    await WorkbenchContainerWriter.save(dp(), dp({ status: "shipped", items: [{ sku: "SKU-A", qty: 6 }, { sku: "SKU-B", qty: 3 }] }));
    expect(written().map((call) => call.method)).toEqual(["PATCH", "POST"]);

    calls.length = 0;
    state = wb({ status: "IN_TRANSIT" });
    await WorkbenchContainerWriter.save(dp({ status: "shipped" }), dp({ status: "packing_received", items: [{ sku: "SKU-A", qty: 7 }, { sku: "SKU-B", qty: 3 }] }));
    expect(written().map((call) => call.method)).toEqual(["POST", "PATCH"]);
    expect(written()[0].body).toMatchObject({ status: "CARGO_LOADED" });
  });

  it("keeps the Final status Workbench already holds", async () => {
    for (const status of ["PURCHASE_ORDER_SENT", "CONTAINER_LIST_SENT", "PACKING_LIST_CONFIRMED", "CARGO_LOADED"]) {
      calls.length = 0;
      handler = (call) => {
        if (call.method === "GET" && call.path === "/api/v1/inbound-containers") return ok([wb({ status })]);
        if (call.method === "GET" && call.path.endsWith("/items")) return ok([{ masterProduct: { sku: "SKU-A" }, loadedQuantity: 5 }, { masterProduct: { sku: "SKU-B" }, loadedQuantity: 3 }], 2);
        return ok(wb({ status }));
      };
      // A first save links the container and sends every field DP keeps: the status stays.
      const result = await WorkbenchContainerWriter.save(null, dp({ workbench_container_id: null }));
      expect(result).toMatchObject({ status: "sent", workbenchStatus: status });
      expect(written().filter((call) => call.path.endsWith("/update-status"))).toEqual([]);
    }
  });

  it("refuses to set a container back to Draft, and writes nothing", async () => {
    handler = () => ok(wb({ status: "CARGO_LOADED" }));
    await expect(WorkbenchContainerWriter.save(dp(), dp({ status: "draft" }))).rejects.toThrow(/does not take container C-1 back to Draft/);
    expect(written()).toEqual([]);
  });

  it("leaves a container Workbench is receiving where it is when DP sets it complete", async () => {
    handler = () => ok(wb({ status: "RECEIVING" }));
    await WorkbenchContainerWriter.save(dp({ status: "shipped" }), dp({ status: "complete" }));
    expect(written()).toEqual([]);
  });

  it("tries once more on a fresh read when Workbench changed in between, then gives up", async () => {
    let patches = 0;
    handler = (call) => {
      if (call.method === "GET") return ok(wb({ route: [warehouseStop(null)] }));
      patches += 1;
      return new FakeApiError("stale", 409, 34017, "changed since it was read");
    };
    await expect(WorkbenchContainerWriter.save(dp(), dp({ eta_date: "2027-02-01" }))).rejects.toBeInstanceOf(ConflictError);
    expect(patches).toBe(2);
  });

  it("passes Workbench's reasons on as a refusal", async () => {
    handler = (call) => {
      if (call.method === "GET" && call.path.endsWith("/items")) return ok([], 0);
      if (call.method === "GET") return ok(wb());
      return new FakeApiError("x", 422, 34015, "Inbound container rejected; nothing was saved: unknown SKU SKU-Z; SKU SKU-Y is a draft product; activate it first");
    };
    await expect(WorkbenchContainerWriter.save(dp(), dp({ items: [{ sku: "SKU-Z", qty: 1 }] }))).rejects.toThrow(
      new ValidationError("Workbench did not accept container C-1: unknown SKU SKU-Z; SKU SKU-Y is a draft product; activate it first. Nothing was saved."),
    );
  });

  it("reports an outage as unavailable", async () => {
    handler = () => new FakeApiError("did not answer", 0);
    await expect(WorkbenchContainerWriter.save(dp(), dp({ note: "x" }))).rejects.toBeInstanceOf(ServiceUnavailableError);
  });

  it("links an unlinked container by its number, sending everything DP keeps once", async () => {
    handler = (call) => {
      if (call.method === "GET" && call.path === "/api/v1/inbound-containers") return ok([wb({ containerNumber: "C-10" }), wb({ id: "wb-9", note: "old" })]);
      if (call.method === "GET" && call.path.endsWith("/items")) return ok([{ masterProduct: { sku: "SKU-A" }, loadedQuantity: 5 }, { masterProduct: { sku: "SKU-B" }, loadedQuantity: 3 }], 2);
      return ok(wb({ id: "wb-9" }));
    };

    const result = await WorkbenchContainerWriter.save(dp({ workbench_container_id: null }), dp({ workbench_container_id: null }));

    expect(result).toMatchObject({ workbenchContainerId: "wb-9" });
    expect(written()).toEqual([expect.objectContaining({ method: "PATCH", path: "/api/v1/inbound-containers/wb-9", body: { note: null, expectedUpdatedAt: "2026-12-18T10:00:00.000Z" } })]);
  });

  it("creates nothing when told not to, and says the container is not in Workbench", async () => {
    handler = () => ok([]);
    await expect(WorkbenchContainerWriter.save(dp({ workbench_container_id: null, status: "complete" }), dp({ workbench_container_id: null, status: "complete" }), { createIfMissing: false }))
      .resolves.toEqual({ status: "not_sent", reason: "not in Workbench" });
    expect(written()).toEqual([]);
  });

  it("brings back an archived container of the same number", async () => {
    handler = (call) => {
      if (call.method === "GET" && call.path === "/api/v1/inbound-containers") return ok([wb({ status: "DRAFT", archivedAt: "2026-12-17T00:00:00.000Z" })]);
      if (call.method === "GET") return ok([], 0);
      return ok(wb({ status: "DRAFT" }));
    };
    await WorkbenchContainerWriter.save(null, dp({ workbench_container_id: null, status: "draft", items: [] }));
    expect(written()[0].path).toBe("/api/v1/inbound-containers/wb-1/unarchive");
  });
});

describe("WorkbenchContainerWriter.remove", () => {
  it("archives a draft", async () => {
    handler = (call) => (call.method === "GET" ? ok(wb({ status: "DRAFT" })) : ok(wb({ status: "DRAFT" })));
    await expect(WorkbenchContainerWriter.remove(dp({ status: "draft" }))).resolves.toEqual({ status: "removed" });
    expect(written()).toEqual([expect.objectContaining({ path: "/api/v1/inbound-containers/wb-1/archive" })]);
  });

  it("keeps a container past Draft, and says so", async () => {
    handler = () => ok(wb({ status: "IN_TRANSIT" }));
    await expect(WorkbenchContainerWriter.remove(dp())).resolves.toEqual({
      status: "not_sent",
      reason: expect.stringContaining("Workbench keeps container C-1 (IN_TRANSIT)"),
    });
    expect(written()).toEqual([]);
  });

  it("has nothing to do for a container Workbench never had", async () => {
    handler = () => ok([]);
    await expect(WorkbenchContainerWriter.remove(dp({ workbench_container_id: null }))).resolves.toEqual({ status: "removed" });
  });
});
