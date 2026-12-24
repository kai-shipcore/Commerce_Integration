import { beforeEach, describe, expect, it, vi } from "vitest";
import { ServiceUnavailableError, ValidationError } from "@/lib/errors";

const repositoryMock = {
  list: vi.fn(),
  findBySku: vi.fn(),
  applyStatuses: vi.fn(),
  listProcurement: vi.fn(),
  applyProcurement: vi.fn(),
  countActiveOthers: vi.fn(),
  deactivateOthers: vi.fn(),
};
const insertMissingProductsMock = vi.fn();
const workbenchRequestMock = vi.fn();
const workbenchConfigMock = vi.fn();

class WorkbenchApiErrorMock extends Error {
  constructor(message: string, readonly status: number, readonly code: number | null = null, readonly apiMessage: string | null = null) {
    super(message);
  }
}

vi.mock("@/lib/workbench-products/repository", () => ({ WorkbenchProductRepository: repositoryMock }));
vi.mock("@/lib/sku-master/repository", () => ({ SkuMasterRepository: { insertMissingProducts: insertMissingProductsMock } }));
vi.mock("@/lib/workbench/client", () => ({
  WorkbenchApiError: WorkbenchApiErrorMock,
  workbenchConfig: workbenchConfigMock,
  workbenchRequest: workbenchRequestMock,
}));

const { WorkbenchProductService } = await import("@/lib/workbench-products/service");

const product = (sku: string, productionStatus = "IN_PRODUCTION", salesStatus = "SELLABLE") => ({ id: `id-${sku}`, sku, productionStatus, salesStatus });
const config = { baseUrl: "https://workbench.test", apiKey: "k" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  workbenchConfigMock.mockReturnValue(config);
  insertMissingProductsMock.mockResolvedValue({ inserted: 0 });
  repositoryMock.applyStatuses.mockResolvedValue(0);
  repositoryMock.listProcurement.mockResolvedValue([]);
  repositoryMock.applyProcurement.mockResolvedValue(0);
  repositoryMock.countActiveOthers.mockResolvedValue({ others: 0, active: 100 });
  repositoryMock.deactivateOthers.mockResolvedValue(0);
});

describe("WorkbenchProductService.apply", () => {
  it("adds the missing products, sets the statuses and sets Inactive what Workbench lacks", async () => {
    repositoryMock.list.mockResolvedValue([product("A"), product("B", "ON_HOLD")]);
    insertMissingProductsMock.mockResolvedValue({ inserted: 1 });
    repositoryMock.applyStatuses.mockResolvedValue(4);
    repositoryMock.countActiveOthers.mockResolvedValue({ others: 3, active: 100 });
    repositoryMock.deactivateOthers.mockResolvedValue(3);

    expect(await WorkbenchProductService.apply()).toEqual({ status: "applied", products: 2, added: 1, statusChanged: 4, deactivated: 3, procurementChanged: 0 });
    expect(insertMissingProductsMock).toHaveBeenCalledWith(["A", "B"]);
    expect(repositoryMock.deactivateOthers).toHaveBeenCalledWith(["A", "B"]);
  });

  it("sets no SKU Inactive when more than a tenth of the Active ones are missing from the list", async () => {
    repositoryMock.list.mockResolvedValue([product("A")]);
    repositoryMock.countActiveOthers.mockResolvedValue({ others: 11, active: 100 });

    const result = await WorkbenchProductService.apply();

    expect(result).toMatchObject({ status: "applied", deactivated: 0 });
    expect(result).toHaveProperty("notDeactivated", "11 of 100 Active SKUs are not in Workbench's list: too many to set Inactive in one Sync");
    expect(repositoryMock.deactivateOthers).not.toHaveBeenCalled();
  });

  it("is skipped, changing nothing, without a lookup connection or when Workbench lists nothing", async () => {
    repositoryMock.list.mockResolvedValue(null);
    expect(await WorkbenchProductService.apply()).toEqual({ status: "skipped", reason: "No lookup database connection" });
    repositoryMock.list.mockResolvedValue([]);
    expect(await WorkbenchProductService.apply()).toEqual({ status: "skipped", reason: "Workbench returned no master products" });
    expect(insertMissingProductsMock).not.toHaveBeenCalled();
    expect(repositoryMock.applyStatuses).not.toHaveBeenCalled();
    expect(repositoryMock.deactivateOthers).not.toHaveBeenCalled();
  });

  it("reports a failure and does not throw", async () => {
    repositoryMock.list.mockRejectedValue(new Error("relation does not exist"));
    expect(await WorkbenchProductService.apply()).toEqual({ status: "failed", error: "relation does not exist" });
  });
});

// CBM, MOQ and order multiple are Workbench's (Taeho, 2026-12-24).
describe("WorkbenchProductService.apply: CBM, MOQ and order multiple", () => {
  const figures = [{ id: "id-A", sku: "A", cbmPerUnit: 0.048, moq: 5, orderMultiple: 5 }];

  it("writes Workbench's figures and counts the SKUs changed", async () => {
    repositoryMock.list.mockResolvedValue([product("A")]);
    repositoryMock.listProcurement.mockResolvedValue(figures);
    repositoryMock.applyProcurement.mockResolvedValue(80);

    expect(await WorkbenchProductService.apply()).toMatchObject({ status: "applied", procurementChanged: 80 });
    expect(repositoryMock.applyProcurement).toHaveBeenCalledWith(figures);
  });

  it("keeps the statuses applied when the figures cannot be read", async () => {
    repositoryMock.list.mockResolvedValue([product("A")]);
    repositoryMock.applyStatuses.mockResolvedValue(2);
    repositoryMock.listProcurement.mockRejectedValue(new Error('relation "master_product_procurement_view" does not exist'));

    expect(await WorkbenchProductService.apply()).toMatchObject({
      status: "applied",
      statusChanged: 2,
      procurementChanged: 0,
      procurementError: 'relation "master_product_procurement_view" does not exist',
    });
    expect(repositoryMock.applyProcurement).not.toHaveBeenCalled();
  });

  it("changes nothing without a lookup connection", async () => {
    repositoryMock.listProcurement.mockResolvedValue(null);
    expect(await WorkbenchProductService.applyProcurement()).toEqual({ procurementChanged: 0 });
    expect(repositoryMock.applyProcurement).not.toHaveBeenCalled();
  });
});

describe("WorkbenchProductService.registered", () => {
  it("keeps the SKUs Workbench has a master product for", async () => {
    repositoryMock.list.mockResolvedValue([product("A"), product("B")]);
    expect(await WorkbenchProductService.registered(["A", "X", "B"])).toEqual(["A", "B"]);
  });

  it("keeps every SKU when Workbench cannot be read", async () => {
    repositoryMock.list.mockResolvedValue(null);
    expect(await WorkbenchProductService.registered(["A", "X"])).toEqual(["A", "X"]);
    repositoryMock.list.mockRejectedValue(new Error("down"));
    expect(await WorkbenchProductService.registered(["A", "X"])).toEqual(["A", "X"]);
  });
});

describe("WorkbenchProductService.send", () => {
  it("sends only the status that differs, with who changed it", async () => {
    repositoryMock.findBySku.mockResolvedValue(product("A"));

    await WorkbenchProductService.send("A", "active", "Hold", "Tester");

    expect(workbenchRequestMock).toHaveBeenCalledWith(config, "POST", "/api/v1/master-products/id-A/change-status", {
      body: { productionStatus: "ON_HOLD", reason: "Changed in Demand Pilot SKU Master by Tester" },
    });
  });

  it("sends Inactive as Discontinued and Blocked", async () => {
    repositoryMock.findBySku.mockResolvedValue(product("A"));
    await WorkbenchProductService.send("A", "inactive", null, null);
    expect(workbenchRequestMock.mock.calls[0][3]).toEqual({
      body: { productionStatus: "DISCONTINUED", salesStatus: "BLOCKED", reason: "Changed in Demand Pilot SKU Master" },
    });
  });

  it("sends nothing when Workbench already has that status, or is not configured, or cannot be asked", async () => {
    repositoryMock.findBySku.mockResolvedValue(product("A", "DISCONTINUED", "SELLABLE"));
    await WorkbenchProductService.send("A", "active", "TBD", null);
    repositoryMock.findBySku.mockResolvedValue(undefined);
    await WorkbenchProductService.send("A", "active", "Hold", null);
    workbenchConfigMock.mockReturnValue(null);
    await WorkbenchProductService.send("A", "active", "Hold", null);
    expect(workbenchRequestMock).not.toHaveBeenCalled();
  });

  it("refuses to set Active a SKU Workbench has no master product for, and lets it be set Inactive", async () => {
    repositoryMock.findBySku.mockResolvedValue(null);
    await expect(WorkbenchProductService.send("X", "active", null, null)).rejects.toThrow(ValidationError);
    await expect(WorkbenchProductService.send("X", "inactive", null, null)).resolves.toBeUndefined();
    expect(workbenchRequestMock).not.toHaveBeenCalled();
  });

  it("turns Workbench's refusal into a validation error and an outage into service unavailable", async () => {
    repositoryMock.findBySku.mockResolvedValue(product("A"));
    workbenchRequestMock.mockRejectedValueOnce(new WorkbenchApiErrorMock("422", 422, 1, "A pending approval blocks this"));
    await expect(WorkbenchProductService.send("A", "inactive", null, null)).rejects.toThrow(
      new ValidationError("Workbench did not take the status of A: A pending approval blocks this"),
    );
    workbenchRequestMock.mockRejectedValueOnce(new WorkbenchApiErrorMock("401", 401));
    await expect(WorkbenchProductService.send("A", "inactive", null, null)).rejects.toThrow(ServiceUnavailableError);
    workbenchRequestMock.mockRejectedValueOnce(new Error("fetch failed"));
    await expect(WorkbenchProductService.send("A", "inactive", null, null)).rejects.toThrow(ServiceUnavailableError);
  });
});
