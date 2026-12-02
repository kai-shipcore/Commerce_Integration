import { describe, it, expect, vi, beforeEach } from "vitest";
import { NotFoundError, ValidationError, ConflictError, ForbiddenError } from "@/lib/errors";

const repositoryMock = {
  listContainers: vi.fn(),
  findMissingSkus: vi.fn(),
  insertContainer: vi.fn(),
  insertContainerItems: vi.fn(),
  getContainer: vi.fn(),
  saveProductTypes: vi.fn(),
  lockContainer: vi.fn(),
  updateStatus: vi.fn(),
  upsertPackingListFile: vi.fn(),
  getPackingListFile: vi.fn(),
  deletePackingListFile: vi.fn(),
  updateCalendarColor: vi.fn(),
  updateConfirmed: vi.fn(),
  updateDetails: vi.fn(),
  updateEta: vi.fn(),
  updateEtaLaxLgb: vi.fn(),
  getItemSummary: vi.fn(),
  replaceContainerFull: vi.fn(),
  getContainerForDelete: vi.fn(),
  deleteContainerCascade: vi.fn(),
  listAuditLog: vi.fn(),
  getContainerNumber: vi.fn(),
  updateNote: vi.fn(),
  softDeleteNote: vi.fn(),
  getProductCbm: vi.fn(),
  getProductCbmMap: vi.fn(),
  upsertItem: vi.fn(),
  upsertItemForAutoFill: vi.fn(),
  getItemForUpdate: vi.fn(),
  updateItemQty: vi.fn(),
  deleteItem: vi.fn(),
  syncRemainingAllocationForContainerItem: vi.fn(),
  deleteRemainingAllocationsForContainerItem: vi.fn(),
  lockContainerStatus: vi.fn(),
  lockAvailableStockForAllocate: vi.fn(),
  bulkIncrementAllocations: vi.fn(),
  bulkIncrementItems: vi.fn(),
  lockAllocationsForDeallocate: vi.fn(),
  getItemQtysBySku: vi.fn(),
  deleteAllocationsByIds: vi.fn(),
  decrementOrDeleteItemsBySku: vi.fn(),
};

const withTransactionMock = vi.fn(async (fn: (client: unknown) => Promise<unknown>) => fn({ query: vi.fn() }));
const invalidateCacheMock = vi.fn();
const logContainerAuditMock = vi.fn();
const isPOApproverRoleMock = vi.fn();

vi.mock("@/lib/container-planning/repository", () => ({ ContainerPlanningRepository: repositoryMock, withTransaction: withTransactionMock }));
vi.mock("@/lib/planning/dashboard-cache", () => ({ invalidatePlanningDashboardCache: invalidateCacheMock }));
vi.mock("@/lib/container-audit", () => ({ logContainerAudit: logContainerAuditMock }));
vi.mock("@/components/layout/navigation-config", () => ({ isPOApproverRole: isPOApproverRoleMock }));

const { ContainerPlanningService } = await import("@/lib/container-planning/service");

const WHO = { userId: "u1", userName: "Alice", userEmail: "a@x.com", ip: null };

beforeEach(() => {
  vi.clearAllMocks();
  repositoryMock.saveProductTypes.mockResolvedValue([]);
});

describe("ContainerPlanningService.createContainer", () => {
  it("throws ValidationError listing missing skus without inserting", async () => {
    repositoryMock.findMissingSkus.mockResolvedValue(["SKU-2"]);
    await expect(
      ContainerPlanningService.createContainer({ number: "C-1", eta: "2026-01-01", cbmCapacity: 80, productTypes: ["SC"], items: [{ sku: "sku-2", qty: 1, cbm: 1 }] }, WHO),
    ).rejects.toThrow("SKU does not exist in fc_products: SKU-2");
    expect(repositoryMock.insertContainer).not.toHaveBeenCalled();
  });

  it("maps a unique-constraint violation to ConflictError", async () => {
    repositoryMock.findMissingSkus.mockResolvedValue([]);
    repositoryMock.insertContainer.mockRejectedValue({ constraint: "fc_containers_number_uk" });
    await expect(
      ContainerPlanningService.createContainer({ number: "C-1", eta: "2026-01-01", cbmCapacity: 80, productTypes: ["SC"], items: [] }, WHO),
    ).rejects.toThrow(ConflictError);
  });

  it("creates, invalidates cache, and audit-logs on success", async () => {
    repositoryMock.findMissingSkus.mockResolvedValue([]);
    repositoryMock.insertContainer.mockResolvedValue("42");
    repositoryMock.saveProductTypes.mockResolvedValue(["CC", "SWC"]);

    const result = await ContainerPlanningService.createContainer(
      { number: "C-1", eta: "2026-01-01", cbmCapacity: 80, productTypes: ["SWC", "CC"], items: [{ sku: "sku-1", qty: 2, cbm: 1 }] },
      WHO,
    );

    expect(result).toEqual({ id: "42" });
    expect(invalidateCacheMock).toHaveBeenCalled();
    expect(logContainerAuditMock).toHaveBeenCalledWith(expect.objectContaining({ action: "create", containerId: "42" }));
  });

  it("refuses a new container with no product type, before touching the database", async () => {
    for (const productTypes of [undefined, []]) {
      await expect(
        ContainerPlanningService.createContainer({ number: "C-1", eta: "2026-01-01", cbmCapacity: 80, productTypes, items: [] }, WHO),
      ).rejects.toThrow("Select at least one product type for the container.");
    }
    expect(withTransactionMock).not.toHaveBeenCalled();
    expect(repositoryMock.insertContainer).not.toHaveBeenCalled();
  });

  it("saves the product types after the items, so the types of its SKUs are included", async () => {
    repositoryMock.findMissingSkus.mockResolvedValue([]);
    repositoryMock.insertContainer.mockResolvedValue("42");
    repositoryMock.saveProductTypes.mockResolvedValue(["CC", "FM"]);

    await ContainerPlanningService.createContainer(
      { number: "C-1", eta: "2026-01-01", cbmCapacity: 80, productTypes: ["CC"], items: [{ sku: "fm-1", qty: 2, cbm: 1 }] },
      WHO,
    );

    expect(repositoryMock.saveProductTypes).toHaveBeenCalledWith("42", ["CC"], expect.anything());
    expect(repositoryMock.insertContainerItems.mock.invocationCallOrder[0])
      .toBeLessThan(repositoryMock.saveProductTypes.mock.invocationCallOrder[0]);
    // The audit entry records what was stored, which can be more than was asked for.
    expect(logContainerAuditMock).toHaveBeenCalledWith(
      expect.objectContaining({ after: expect.objectContaining({ productTypes: ["CC", "FM"] }) }),
    );
  });
});

describe("ContainerPlanningService product types on later writes", () => {
  const existing = {
    status: "draft", containerNumber: "C-1", eta: "2026-01-01", cbmCapacity: 80,
    factoryName: null, destWarehouse: null, note: null, estLoading: null, etdNgb: null, etaLaxLgb: null,
    confirmedDate: null, confirmedTime: null, calendarColor: null, packingListFileId: null,
    productTypes: ["SC" as const],
  };
  const details = { number: "C-1", eta: "2026-01-01", cbmCapacity: 80 };

  it("updateDetails leaves the product types alone when the caller sends none", async () => {
    repositoryMock.updateDetails.mockResolvedValue(true);
    await ContainerPlanningService.updateDetails("1", existing, details, WHO);
    expect(repositoryMock.saveProductTypes).not.toHaveBeenCalled();
    expect(logContainerAuditMock).not.toHaveBeenCalled();
  });

  it("updateDetails saves and audits a changed selection", async () => {
    repositoryMock.updateDetails.mockResolvedValue(true);
    repositoryMock.saveProductTypes.mockResolvedValue(["CC", "SC"]);
    await ContainerPlanningService.updateDetails("1", existing, { ...details, productTypes: ["CC", "SC"] }, WHO);
    expect(repositoryMock.saveProductTypes).toHaveBeenCalledWith("1", ["CC", "SC"]);
    expect(logContainerAuditMock).toHaveBeenCalledWith(expect.objectContaining({
      action: "details_update",
      before: expect.objectContaining({ productTypes: "SC" }),
      after: expect.objectContaining({ productTypes: "CC, SC" }),
    }));
  });

  it("replaceContainer keeps the current selection when none is sent, and still adds held types", async () => {
    repositoryMock.lockContainer.mockResolvedValue(true);
    repositoryMock.getItemSummary.mockResolvedValue({ skuCount: 0, totalQty: 0 });
    repositoryMock.findMissingSkus.mockResolvedValue([]);
    await ContainerPlanningService.replaceContainer("1", existing, { ...details, items: [] }, WHO);
    expect(repositoryMock.saveProductTypes).toHaveBeenCalledWith("1", null, expect.anything());
    expect(repositoryMock.replaceContainerFull.mock.invocationCallOrder[0])
      .toBeLessThan(repositoryMock.saveProductTypes.mock.invocationCallOrder[0]);
  });

  it("adding a SKU adds its product type to the container", async () => {
    repositoryMock.upsertItem.mockResolvedValue({ id: 5, cbmUnit: 1, totalCbm: 2, skuMemo: null });
    repositoryMock.syncRemainingAllocationForContainerItem.mockResolvedValue(0);
    await ContainerPlanningService.upsertItem(7, "fm-1", 2, 1, null);
    expect(repositoryMock.saveProductTypes).toHaveBeenCalledWith(7, null, expect.anything());
  });
});

describe("ContainerPlanningService PATCH branches", () => {
  const existing = {
    status: "draft", containerNumber: "C-1", eta: "2026-01-01", cbmCapacity: 80,
    factoryName: null, destWarehouse: null, note: null, estLoading: null, etdNgb: null, etaLaxLgb: null,
    confirmedDate: null, confirmedTime: null, calendarColor: null, packingListFileId: null,
    productTypes: [],
  };

  it("getExistingOrThrow throws NotFoundError when missing", async () => {
    repositoryMock.getContainer.mockResolvedValue(null);
    await expect(ContainerPlanningService.getExistingOrThrow("1")).rejects.toThrow(NotFoundError);
  });

  it("assertNotComplete throws ForbiddenError only when status is complete", () => {
    expect(() => ContainerPlanningService.assertNotComplete(existing)).not.toThrow();
    expect(() => ContainerPlanningService.assertNotComplete({ ...existing, status: "complete" })).toThrow(ForbiddenError);
  });

  it("updateStatus throws NotFoundError when the row disappeared, else audits only on real change", async () => {
    repositoryMock.updateStatus.mockResolvedValue(false);
    await expect(ContainerPlanningService.updateStatus("1", existing, "complete", WHO)).rejects.toThrow(NotFoundError);

    repositoryMock.updateStatus.mockResolvedValue(true);
    await ContainerPlanningService.updateStatus("1", existing, "draft", WHO);
    expect(logContainerAuditMock).not.toHaveBeenCalled();

    await ContainerPlanningService.updateStatus("1", existing, "complete", WHO);
    expect(logContainerAuditMock).toHaveBeenCalledWith(expect.objectContaining({ action: "status_change" }));
  });

  it("requires a Packing List before changing the status to Shipped", async () => {
    await expect(
      ContainerPlanningService.updateStatus("1", existing, "packing-list-received", WHO),
    ).rejects.toThrow("A Packing List file is required");
    expect(repositoryMock.updateStatus).not.toHaveBeenCalled();

    repositoryMock.updateStatus.mockResolvedValue(true);
    await expect(
      ContainerPlanningService.updateStatus("1", { ...existing, packingListFileId: "9" }, "packing-list-received", WHO),
    ).resolves.toEqual({ id: "1" });
    expect(repositoryMock.updateStatus).toHaveBeenCalledWith("1", "shipped");
  });

  it("stores an Excel Packing List and rejects unsupported files", async () => {
    repositoryMock.getContainer.mockResolvedValue(existing);
    repositoryMock.upsertPackingListFile.mockResolvedValue({ id: "9", originalName: "packing-list.xlsx" });

    const file = new File([new Uint8Array([1, 2, 3])], "packing-list.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    await expect(ContainerPlanningService.uploadPackingList("1", file, WHO)).resolves.toEqual({
      id: "9",
      originalName: "packing-list.xlsx",
    });
    expect(repositoryMock.upsertPackingListFile).toHaveBeenCalledWith(expect.objectContaining({
      containerId: "1",
      originalName: "packing-list.xlsx",
      sizeBytes: 3,
    }));

    await expect(
      ContainerPlanningService.uploadPackingList("1", new File(["x"], "packing-list.txt"), WHO),
    ).rejects.toThrow("Excel or CSV");
  });

  it("lets a Stock-in completed container without a Packing List attach one, but not replace one", async () => {
    const file = new File([new Uint8Array([1, 2, 3])], "packing-list.xlsx");
    repositoryMock.upsertPackingListFile.mockResolvedValue({ id: "9", originalName: "packing-list.xlsx" });

    // Reverting complete → Shipped requires the file, and this is the only way to attach it.
    repositoryMock.getContainer.mockResolvedValue({ ...existing, status: "complete", packingListFileId: null });
    await expect(ContainerPlanningService.uploadPackingList("1", file, WHO)).resolves.toEqual({
      id: "9",
      originalName: "packing-list.xlsx",
    });
    expect(repositoryMock.upsertPackingListFile).toHaveBeenCalledTimes(1);

    repositoryMock.getContainer.mockResolvedValue({ ...existing, status: "complete", packingListFileId: "8" });
    await expect(ContainerPlanningService.uploadPackingList("1", file, WHO)).rejects.toThrow(ForbiddenError);
    expect(repositoryMock.upsertPackingListFile).toHaveBeenCalledTimes(1);
  });

  it("deletes a Packing List before shipment and blocks deletion after shipment", async () => {
    repositoryMock.getContainer.mockResolvedValue({ ...existing, packingListFileId: "9" });
    repositoryMock.deletePackingListFile.mockResolvedValue({ id: "9", originalName: "packing-list.xlsx" });

    await expect(ContainerPlanningService.deletePackingList("1", WHO)).resolves.toEqual({ id: "1" });
    expect(repositoryMock.deletePackingListFile).toHaveBeenCalledWith("1");
    expect(logContainerAuditMock).toHaveBeenCalledWith(expect.objectContaining({
      action: "packing_list_delete",
      before: { fileId: "9", fileName: "packing-list.xlsx" },
    }));

    repositoryMock.getContainer.mockResolvedValue({ ...existing, status: "shipped", packingListFileId: "9" });
    await expect(ContainerPlanningService.deletePackingList("1", WHO)).rejects.toThrow(ConflictError);
  });

  it("updates and audits a custom calendar color, including resetting to default", async () => {
    repositoryMock.updateCalendarColor.mockResolvedValue(true);

    await ContainerPlanningService.updateCalendarColor("1", existing, "#4285F4", WHO);
    expect(repositoryMock.updateCalendarColor).toHaveBeenCalledWith("1", "#4285F4");
    expect(logContainerAuditMock).toHaveBeenCalledWith(expect.objectContaining({
      action: "color_change",
      before: { calendarColor: null },
      after: { calendarColor: "#4285F4" },
    }));

    vi.clearAllMocks();
    repositoryMock.updateCalendarColor.mockResolvedValue(true);
    await ContainerPlanningService.updateCalendarColor("1", { ...existing, calendarColor: "#4285F4" }, null, WHO);
    expect(repositoryMock.updateCalendarColor).toHaveBeenCalledWith("1", null);
  });

  it("maps DB shipped to blue Shipped and packing_received to amber Final without false status changes", async () => {
    repositoryMock.updateStatus.mockResolvedValue(true);

    await ContainerPlanningService.updateStatus(
      "1",
      { ...existing, status: "shipped" },
      "packing-list-received",
      WHO,
    );
    expect(repositoryMock.updateStatus).toHaveBeenLastCalledWith("1", "shipped");
    expect(logContainerAuditMock).not.toHaveBeenCalled();

    await ContainerPlanningService.updateStatus(
      "1",
      { ...existing, status: "packing_received" },
      "final-list-sent",
      WHO,
    );
    expect(repositoryMock.updateStatus).toHaveBeenLastCalledWith("1", "packing_received");
    expect(logContainerAuditMock).not.toHaveBeenCalled();
  });

  it("updateDetails logs status_change, eta_change, and details_update independently", async () => {
    repositoryMock.updateDetails.mockResolvedValue(true);
    await ContainerPlanningService.updateDetails(
      "1",
      existing,
      { number: "C-1", eta: "2026-02-01", cbmCapacity: 100, factory: "F2" },
      WHO,
    );
    const actions = logContainerAuditMock.mock.calls.map((c) => c[0].action);
    expect(actions).toContain("eta_change");
    expect(actions).toContain("details_update");
    expect(actions).not.toContain("status_change");
  });

  it("replaceContainer throws NotFoundError when the lock misses, ValidationError on missing skus", async () => {
    repositoryMock.lockContainer.mockResolvedValue(false);
    await expect(
      ContainerPlanningService.replaceContainer("1", existing, { number: "C-1", eta: "2026-01-01", cbmCapacity: 80, items: [] }, WHO),
    ).rejects.toThrow(NotFoundError);

    repositoryMock.lockContainer.mockResolvedValue(true);
    repositoryMock.getItemSummary.mockResolvedValue({ skuCount: 0, totalQty: 0 });
    repositoryMock.findMissingSkus.mockResolvedValue(["SKU-9"]);
    await expect(
      ContainerPlanningService.replaceContainer("1", existing, { number: "C-1", eta: "2026-01-01", cbmCapacity: 80, items: [{ sku: "sku-9", qty: 1, cbm: 1 }] }, WHO),
    ).rejects.toThrow(ValidationError);
  });

  it("replaceContainer logs items_update only when sku count or qty actually changed", async () => {
    repositoryMock.lockContainer.mockResolvedValue(true);
    repositoryMock.getItemSummary.mockResolvedValue({ skuCount: 1, totalQty: 5 });
    repositoryMock.findMissingSkus.mockResolvedValue([]);

    await ContainerPlanningService.replaceContainer(
      "1", existing,
      { number: "C-1", eta: "2026-01-01", cbmCapacity: 80, items: [{ sku: "sku-1", qty: 5, cbm: 1 }] },
      WHO,
    );
    expect(logContainerAuditMock).not.toHaveBeenCalledWith(expect.objectContaining({ action: "items_update" }));

    await ContainerPlanningService.replaceContainer(
      "1", existing,
      { number: "C-1", eta: "2026-01-01", cbmCapacity: 80, items: [{ sku: "sku-1", qty: 9, cbm: 1 }] },
      WHO,
    );
    expect(logContainerAuditMock).toHaveBeenCalledWith(expect.objectContaining({ action: "items_update" }));
  });
});

describe("ContainerPlanningService.deleteContainer", () => {
  it("throws NotFoundError when the container doesn't exist", async () => {
    repositoryMock.getContainerForDelete.mockResolvedValue(null);
    await expect(ContainerPlanningService.deleteContainer("1", { ...WHO, role: "user" })).rejects.toThrow(NotFoundError);
  });

  it("throws ForbiddenError for a complete container unless the role is a PO approver", async () => {
    repositoryMock.getContainerForDelete.mockResolvedValue({ id: "1", status: "complete", containerNumber: "C-1", eta: null });
    isPOApproverRoleMock.mockReturnValue(false);
    await expect(ContainerPlanningService.deleteContainer("1", { ...WHO, role: "user" })).rejects.toThrow(ForbiddenError);

    isPOApproverRoleMock.mockReturnValue(true);
    repositoryMock.deleteContainerCascade.mockResolvedValue("1");
    await expect(ContainerPlanningService.deleteContainer("1", { ...WHO, role: "admin" })).resolves.toEqual({ id: "1" });
  });
});

describe("ContainerPlanningService history notes", () => {
  it("addHistoryNote throws NotFoundError when the container is missing", async () => {
    repositoryMock.getContainerNumber.mockResolvedValue(null);
    await expect(ContainerPlanningService.addHistoryNote("1", "hello", WHO)).rejects.toThrow(NotFoundError);
  });

  it("editHistoryNote/deleteHistoryNote throw NotFoundError when the update affects no rows", async () => {
    repositoryMock.updateNote.mockResolvedValue(false);
    await expect(ContainerPlanningService.editHistoryNote("1", "1", "hi", "u1")).rejects.toThrow(NotFoundError);

    repositoryMock.softDeleteNote.mockResolvedValue(false);
    await expect(ContainerPlanningService.deleteHistoryNote("1", "1", "u1")).rejects.toThrow(NotFoundError);
  });
});

describe("ContainerPlanningService.upsertItem", () => {
  it("throws ValidationError when no cbm is available from input or product lookup", async () => {
    repositoryMock.getProductCbm.mockResolvedValue(null);
    await expect(ContainerPlanningService.upsertItem(1, "sku-1", 5, 0, null)).rejects.toThrow(
      "No CBM per unit on file for this SKU. Set it in SKU Master first.",
    );
  });

  it("looks up cbm from the product when not supplied, syncs allocation, invalidates cache", async () => {
    repositoryMock.getProductCbm.mockResolvedValue(2);
    repositoryMock.upsertItem.mockResolvedValue({ id: 5, cbmUnit: 2, totalCbm: 10, skuMemo: null });
    repositoryMock.syncRemainingAllocationForContainerItem.mockResolvedValue(3);

    const result = await ContainerPlanningService.upsertItem(1, "sku-1", 5, 0, null);

    expect(result).toEqual({ item_id: 5, qty: 5, allocated_qty: 3, cbm_unit: 2, total_cbm: 10, sku_memo: null });
    expect(invalidateCacheMock).toHaveBeenCalled();
  });
});

describe("ContainerPlanningService.updateItem / deleteItem", () => {
  it("updateItem throws NotFoundError when the item doesn't exist", async () => {
    repositoryMock.getItemForUpdate.mockResolvedValue(null);
    await expect(ContainerPlanningService.updateItem(1, 5, null)).rejects.toThrow(NotFoundError);
  });

  it("deleteItem is idempotent when the item no longer exists", async () => {
    repositoryMock.getItemForUpdate.mockResolvedValue(null);
    await expect(ContainerPlanningService.deleteItem(1)).resolves.toBeUndefined();
    expect(repositoryMock.deleteItem).not.toHaveBeenCalled();
    expect(invalidateCacheMock).toHaveBeenCalled();
  });
});

describe("ContainerPlanningService.autoFill", () => {
  it("skips items with no positive cbm on file", async () => {
    repositoryMock.getProductCbmMap.mockResolvedValue(new Map([["SKU-1", 0], ["SKU-2", 2]]));
    repositoryMock.upsertItemForAutoFill.mockResolvedValue({ id: 1, cbmUnit: 2, totalCbm: 4 });
    repositoryMock.syncRemainingAllocationForContainerItem.mockResolvedValue(2);

    const results = await ContainerPlanningService.autoFill(1, [{ sku: "sku-1", qty: 5 }, { sku: "sku-2", qty: 2 }]);

    expect(results).toEqual([{ sku: "SKU-2", item_id: 1, qty: 2, cbm_unit: 2, total_cbm: 4, allocated_qty: 2 }]);
  });
});

describe("ContainerPlanningService.allocateStock", () => {
  it("throws NotFoundError when the container doesn't exist", async () => {
    repositoryMock.lockContainerStatus.mockResolvedValue(null);
    await expect(ContainerPlanningService.allocateStock("1", [{ stockId: "1", qty: 1 }])).rejects.toThrow(NotFoundError);
  });

  it("throws ConflictError when the container isn't draft", async () => {
    repositoryMock.lockContainerStatus.mockResolvedValue("complete");
    await expect(ContainerPlanningService.allocateStock("1", [{ stockId: "1", qty: 1 }])).rejects.toThrow(ConflictError);
  });

  it("throws ValidationError when a stock row is missing or over-requested", async () => {
    repositoryMock.lockContainerStatus.mockResolvedValue("draft");
    repositoryMock.lockAvailableStockForAllocate.mockResolvedValue([]);
    await expect(ContainerPlanningService.allocateStock("1", [{ stockId: "1", qty: 1 }])).rejects.toThrow(
      "One or more available stock records were not found.",
    );

    repositoryMock.lockAvailableStockForAllocate.mockResolvedValue([{ id: "1", masterSku: "SKU-1", cbm: 1, availableQty: 0 }]);
    await expect(ContainerPlanningService.allocateStock("1", [{ stockId: "1", qty: 1 }])).rejects.toThrow(
      "Requested quantity exceeds available quantity for SKU-1",
    );
  });

  it("allocates successfully and invalidates cache", async () => {
    repositoryMock.lockContainerStatus.mockResolvedValue("draft");
    repositoryMock.lockAvailableStockForAllocate.mockResolvedValue([{ id: "1", masterSku: "SKU-1", cbm: 1, availableQty: 5 }]);

    await ContainerPlanningService.allocateStock("1", [{ stockId: "1", qty: 3 }]);

    expect(repositoryMock.bulkIncrementAllocations).toHaveBeenCalledWith("1", ["1"], [3], expect.anything());
    expect(repositoryMock.bulkIncrementItems).toHaveBeenCalledWith("1", ["SKU-1"], [3], [1], expect.anything());
    expect(invalidateCacheMock).toHaveBeenCalled();
  });
});

describe("ContainerPlanningService.deallocateStock", () => {
  it("throws NotFoundError when an allocation id doesn't resolve", async () => {
    repositoryMock.lockAllocationsForDeallocate.mockResolvedValue([]);
    await expect(ContainerPlanningService.deallocateStock(["1"])).rejects.toThrow(NotFoundError);
  });

  it("throws ValidationError when allocations span multiple containers", async () => {
    repositoryMock.lockAllocationsForDeallocate.mockResolvedValue([
      { id: "1", containerId: "1", masterSku: "SKU-1", qty: 1, status: "draft" },
      { id: "2", containerId: "2", masterSku: "SKU-1", qty: 1, status: "draft" },
    ]);
    await expect(ContainerPlanningService.deallocateStock(["1", "2"])).rejects.toThrow(
      "Selected allocations must belong to the same container.",
    );
  });

  it("throws ConflictError when the container isn't draft", async () => {
    repositoryMock.lockAllocationsForDeallocate.mockResolvedValue([
      { id: "1", containerId: "1", masterSku: "SKU-1", qty: 1, status: "complete" },
    ]);
    await expect(ContainerPlanningService.deallocateStock(["1"])).rejects.toThrow(
      "Allocated stock can be removed only while the container is Draft.",
    );
  });

  it("throws ConflictError when item qty is inconsistent with allocated qty", async () => {
    repositoryMock.lockAllocationsForDeallocate.mockResolvedValue([
      { id: "1", containerId: "1", masterSku: "SKU-1", qty: 5, status: "draft" },
    ]);
    repositoryMock.getItemQtysBySku.mockResolvedValue(new Map([["SKU-1", 2]]));
    await expect(ContainerPlanningService.deallocateStock(["1"])).rejects.toThrow(
      "Container item quantity is inconsistent with allocated stock.",
    );
  });

  it("deallocates successfully and invalidates cache", async () => {
    repositoryMock.lockAllocationsForDeallocate.mockResolvedValue([
      { id: "1", containerId: "1", masterSku: "SKU-1", qty: 2, status: "draft" },
    ]);
    repositoryMock.getItemQtysBySku.mockResolvedValue(new Map([["SKU-1", 5]]));

    const result = await ContainerPlanningService.deallocateStock(["1"]);

    expect(result).toEqual({ containerId: "1", deletedCount: 1 });
    expect(repositoryMock.deleteAllocationsByIds).toHaveBeenCalledWith(["1"], expect.anything());
    expect(invalidateCacheMock).toHaveBeenCalled();
  });
});
