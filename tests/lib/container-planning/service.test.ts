import { describe, it, expect, vi, beforeEach } from "vitest";
import { NotFoundError, ValidationError, ConflictError, ForbiddenError } from "@/lib/errors";

const repositoryMock = {
  listContainers: vi.fn(),
  findMissingSkus: vi.fn(),
  getStoredSkuSpellings: vi.fn(),
  insertContainer: vi.fn(),
  insertContainerItems: vi.fn(),
  getContainer: vi.fn(),
  saveProductTypes: vi.fn(),
  lockContainer: vi.fn(),
  getContainerStatus: vi.fn(),
  getItemContainerId: vi.fn(),
  getItemContainerIds: vi.fn(),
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
// The rehearsal that is rolled back: same writes, a client of its own.
const DRY_RUN_CLIENT = { query: vi.fn(), dryRun: true };
const withRolledBackTransactionMock = vi.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(DRY_RUN_CLIENT));
const workbenchMock = {
  isConfigured: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
  loadedToPurchaseOrderSent: vi.fn(),
};
const workbenchRepositoryMock = {
  getContainer: vi.fn(),
  setWorkbenchLink: vi.fn(),
  listUnlinkedContainerIds: vi.fn(),
  countUnlinkedByStatus: vi.fn(),
};
const POOL = { query: vi.fn(), pool: true };
const invalidateCacheMock = vi.fn();
const logContainerAuditMock = vi.fn();
const isPOApproverRoleMock = vi.fn();

vi.mock("@/lib/container-planning/repository", () => ({
  ContainerPlanningRepository: repositoryMock,
  withTransaction: withTransactionMock,
  withRolledBackTransaction: withRolledBackTransactionMock,
}));
vi.mock("@/lib/workbench-container-push/writer", () => ({ WorkbenchContainerWriter: workbenchMock }));
vi.mock("@/lib/db/primary-db", () => ({ getPrimaryPool: () => POOL }));
vi.mock("@/lib/workbench-container-push/repository", () => ({ WorkbenchContainerPushRepository: workbenchRepositoryMock }));
const pullRepositoryMock = { listLinkedDraftIds: vi.fn(), listLoadedFinalIds: vi.fn(), clearLink: vi.fn() };
vi.mock("@/lib/workbench-container-pull/repository", () => ({ WorkbenchContainerPullRepository: pullRepositoryMock }));
vi.mock("@/lib/planning/dashboard-cache", () => ({ invalidatePlanningDashboardCache: invalidateCacheMock }));
vi.mock("@/lib/container-audit", () => ({ logContainerAudit: logContainerAuditMock }));
vi.mock("@/components/layout/navigation-config", () => ({ isPOApproverRole: isPOApproverRoleMock }));

const { ContainerPlanningService } = await import("@/lib/container-planning/service");

const WHO = { userId: "u1", userName: "Alice", userEmail: "a@x.com", ip: null };

beforeEach(() => {
  vi.clearAllMocks();
  repositoryMock.saveProductTypes.mockResolvedValue([]);
  // SKU Master spells every SKU in upper case unless a test says otherwise.
  repositoryMock.getStoredSkuSpellings.mockResolvedValue(new Map());
  // Workbench is not configured unless a test says so: saves go straight to DP.
  workbenchMock.isConfigured.mockReturnValue(false);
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

  // A SKU the inventory feed brought in under a name is stored as written,
  // while the screen sends it in upper case (planning team, 2026-12-22).
  it("writes each item in SKU Master's spelling, and one it lacks in upper case", async () => {
    const stored = "Seat Cover Repackage Box - Black (69*12*59 cm)";
    repositoryMock.getStoredSkuSpellings.mockResolvedValue(new Map([[stored.toUpperCase(), stored]]));
    repositoryMock.findMissingSkus.mockResolvedValue([]);
    repositoryMock.insertContainer.mockResolvedValue("42");

    await ContainerPlanningService.createContainer(
      {
        number: "C-1", eta: "2026-01-01", cbmCapacity: 80, productTypes: ["AC"],
        items: [{ sku: stored.toUpperCase(), qty: 1200, cbm: 0.05 }, { sku: " sku-1 ", qty: 2, cbm: 1 }],
      },
      WHO,
    );

    expect(repositoryMock.findMissingSkus).toHaveBeenCalledWith([stored, "SKU-1"], expect.anything());
    expect(repositoryMock.insertContainerItems).toHaveBeenCalledWith(
      "42",
      [{ sku: stored, qty: 1200, cbm: 0.05 }, { sku: "SKU-1", qty: 2, cbm: 1 }],
      expect.anything(),
    );
  });

  it("writes a single item in SKU Master's spelling, allocation included", async () => {
    const stored = "Repackage Box (69*12*59 cm)";
    repositoryMock.getStoredSkuSpellings.mockResolvedValue(new Map([[stored.toUpperCase(), stored]]));
    repositoryMock.upsertItem.mockResolvedValue({ id: 5, cbmUnit: 0.05, totalCbm: 0.5, skuMemo: null });
    repositoryMock.syncRemainingAllocationForContainerItem.mockResolvedValue(0);

    await ContainerPlanningService.upsertItem(7, stored.toUpperCase(), 10, 0.05, null);

    expect(repositoryMock.upsertItem).toHaveBeenCalledWith(7, stored, 10, 0.05, null, expect.anything());
    expect(repositoryMock.syncRemainingAllocationForContainerItem).toHaveBeenCalledWith(
      expect.anything(),
      { containerId: 7, masterSku: stored, targetQty: 10 },
    );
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
    expect(repositoryMock.saveProductTypes).toHaveBeenCalledWith("1", ["CC", "SC"], expect.anything());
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
    expect(repositoryMock.updateStatus).toHaveBeenCalledWith("1", "shipped", expect.anything());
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
    expect(repositoryMock.updateCalendarColor).toHaveBeenCalledWith("1", "#4285F4", expect.anything());
    expect(logContainerAuditMock).toHaveBeenCalledWith(expect.objectContaining({
      action: "color_change",
      before: { calendarColor: null },
      after: { calendarColor: "#4285F4" },
    }));

    vi.clearAllMocks();
    repositoryMock.updateCalendarColor.mockResolvedValue(true);
    await ContainerPlanningService.updateCalendarColor("1", { ...existing, calendarColor: "#4285F4" }, null, WHO);
    expect(repositoryMock.updateCalendarColor).toHaveBeenCalledWith("1", null, expect.anything());
  });

  it("maps DB shipped to blue Shipped and packing_received to amber Final without false status changes", async () => {
    repositoryMock.updateStatus.mockResolvedValue(true);

    await ContainerPlanningService.updateStatus(
      "1",
      { ...existing, status: "shipped" },
      "packing-list-received",
      WHO,
    );
    expect(repositoryMock.updateStatus).toHaveBeenLastCalledWith("1", "shipped", expect.anything());
    expect(logContainerAuditMock).not.toHaveBeenCalled();

    await ContainerPlanningService.updateStatus(
      "1",
      { ...existing, status: "packing_received" },
      "final-list-sent",
      WHO,
    );
    expect(repositoryMock.updateStatus).toHaveBeenLastCalledWith("1", "packing_received", expect.anything());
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

// Since 2026-12-16 a container is saved to Workbench as part of the save,
// before DP's own tables; since 2026-12-18 drafts too, through Workbench's
// container API, with what the save changed.
describe("ContainerPlanningService saves through Workbench", () => {
  const shipped = {
    status: "shipped", containerNumber: "C-1", eta: "2026-01-01", cbmCapacity: 80,
    factoryName: null, destWarehouse: "LA", note: null, calendarColor: null, packingListFileId: "9",
    estLoading: null, etdNgb: null, etaLaxLgb: null, confirmedDate: null, confirmedTime: null,
    productTypes: ["SC" as const],
  };
  const row = (status: string, eta = "2026-02-01") => ({
    id: "1", container_number: "C-1", status, dest_warehouse: "LA", dest_warehouse_name: null,
    eta_date: eta, eta_lax_lgb_date: null, items: [{ sku: "SKU-1", qty: 5 }],
    cbm_capacity: 80, note: null, calendar_color: null, workbench_container_id: "wb-1",
  });
  const SENT = { status: "sent", workbenchContainerId: "wb-1", updatedAt: "2026-12-18T10:00:00.000Z", workbenchStatus: "CARGO_LOADED" };

  beforeEach(() => {
    workbenchMock.isConfigured.mockReturnValue(true);
    workbenchMock.save.mockResolvedValue(SENT);
    workbenchMock.remove.mockResolvedValue({ status: "removed" });
    // Read before the change on the pool, after it on the rolled-back client.
    workbenchRepositoryMock.getContainer.mockImplementation(async (_id: string, client?: unknown) =>
      client === DRY_RUN_CLIENT ? row("shipped", "2026-02-01") : row("shipped", "2026-01-01"));
    repositoryMock.updateEta.mockResolvedValue(true);
    repositoryMock.updateStatus.mockResolvedValue(true);
    repositoryMock.updateCalendarColor.mockResolvedValue(true);
  });

  it("gives Workbench the container before and after the change, then saves and records the link", async () => {
    const result = await ContainerPlanningService.updateEta("1", shipped, "2026-02-01", WHO);

    expect(result).toEqual({ id: "1" });
    expect(repositoryMock.updateEta).toHaveBeenNthCalledWith(1, "1", "2026-02-01", DRY_RUN_CLIENT);
    expect(workbenchMock.save).toHaveBeenCalledWith(row("shipped", "2026-01-01"), row("shipped", "2026-02-01"));
    // Workbench first, DP after.
    expect(workbenchMock.save.mock.invocationCallOrder[0]).toBeLessThan(withTransactionMock.mock.invocationCallOrder[0]);
    expect(repositoryMock.updateEta).toHaveBeenCalledTimes(2);
    expect(workbenchRepositoryMock.setWorkbenchLink).toHaveBeenCalledWith("1", SENT, expect.anything());
  });

  it("leaves DP unchanged when Workbench refuses the change", async () => {
    workbenchMock.save.mockRejectedValue(new ValidationError("Workbench did not accept container C-1"));

    await expect(ContainerPlanningService.updateEta("1", shipped, "2026-02-01", WHO)).rejects.toThrow(ValidationError);

    expect(withTransactionMock).not.toHaveBeenCalled();
    expect(logContainerAuditMock).not.toHaveBeenCalled();
    expect(invalidateCacheMock).not.toHaveBeenCalled();
  });

  it("keeps a draft that is not in Workbench in DP alone", async () => {
    workbenchRepositoryMock.getContainer.mockResolvedValue({ ...row("draft"), workbench_container_id: null });

    const result = await ContainerPlanningService.updateEta("1", { ...shipped, status: "draft" }, "2026-02-01", WHO);

    expect(result).toEqual({ id: "1" });
    expect(workbenchMock.save).not.toHaveBeenCalled();
    expect(workbenchRepositoryMock.setWorkbenchLink).not.toHaveBeenCalled();
    // Rehearsed, then written.
    expect(repositoryMock.updateEta).toHaveBeenCalledTimes(2);
  });

  it("deletes a draft that is not in Workbench without asking Workbench", async () => {
    repositoryMock.getContainerForDelete.mockResolvedValue({ id: "1", status: "draft", containerNumber: "C-1", eta: null });
    repositoryMock.deleteContainerCascade.mockResolvedValue("1");
    workbenchRepositoryMock.getContainer.mockResolvedValue({ ...row("draft"), workbench_container_id: null });

    await ContainerPlanningService.deleteContainer("1", { ...WHO, role: "admin" });

    expect(workbenchMock.remove).not.toHaveBeenCalled();
    expect(repositoryMock.deleteContainerCascade).toHaveBeenCalledTimes(1);
  });

  it("saves a linked draft through Workbench: one Workbench has moved on", async () => {
    workbenchRepositoryMock.getContainer.mockResolvedValue(row("draft"));

    await ContainerPlanningService.updateEta("1", { ...shipped, status: "draft" }, "2026-02-01", WHO);

    expect(workbenchMock.save).toHaveBeenCalledTimes(1);
  });

  it("gives a new container no before, and links the id the real save created", async () => {
    repositoryMock.findMissingSkus.mockResolvedValue([]);
    repositoryMock.insertContainer.mockResolvedValueOnce("41").mockResolvedValueOnce("42");
    repositoryMock.saveProductTypes.mockResolvedValue(["SC"]);

    const result = await ContainerPlanningService.createContainer(
      { number: "C-9", eta: "2026-02-01", cbmCapacity: 80, productTypes: ["SC"], items: [] },
      WHO,
    );

    expect(result).toEqual({ id: "42" });
    expect(workbenchRepositoryMock.getContainer).toHaveBeenCalledWith("41", DRY_RUN_CLIENT);
    expect(workbenchMock.save.mock.calls[0][0]).toBeNull();
    expect(workbenchRepositoryMock.setWorkbenchLink).toHaveBeenCalledWith("42", SENT, expect.anything());
  });

  it("saves a container that cannot be saved to Workbench as it is, and returns the reason", async () => {
    workbenchMock.save.mockResolvedValue({ status: "not_sent", reason: "no destination warehouse" });

    const result = await ContainerPlanningService.updateEta("1", shipped, "2026-02-01", WHO);

    expect(result).toEqual({ id: "1", workbench: { status: "not_sent", reason: "no destination warehouse" } });
    expect(withTransactionMock).toHaveBeenCalledTimes(1);
    expect(workbenchRepositoryMock.setWorkbenchLink).not.toHaveBeenCalled();
  });

  it("sends an item change through the container the item is in", async () => {
    repositoryMock.getItemContainerId.mockResolvedValue("1");
    repositoryMock.getItemForUpdate.mockResolvedValue({ id: 7, containerId: 1, masterSku: "SKU-1", cbmUnit: 0.5, totalCbm: 2.5 });
    repositoryMock.updateItemQty.mockResolvedValue({ cbmUnit: 0.5, totalCbm: 4 });
    repositoryMock.syncRemainingAllocationForContainerItem.mockResolvedValue(0);

    await ContainerPlanningService.updateItem(7, 8, null);

    expect(workbenchRepositoryMock.getContainer).toHaveBeenCalledWith("1", DRY_RUN_CLIENT);
    expect(workbenchMock.save).toHaveBeenCalledTimes(1);
  });

  it("sends a calendar colour change", async () => {
    await ContainerPlanningService.updateCalendarColor("1", shipped, "#112233", WHO);

    expect(repositoryMock.updateCalendarColor).toHaveBeenNthCalledWith(1, "1", "#112233", DRY_RUN_CLIENT);
    expect(workbenchMock.save).toHaveBeenCalledTimes(1);
  });

  it("runs two saves of one container one after the other", async () => {
    const order: string[] = [];
    let releaseFirst: () => void = () => {};
    workbenchMock.save
      .mockImplementationOnce(() => new Promise((resolve) => {
        order.push("first sent");
        releaseFirst = () => resolve(SENT);
      }))
      .mockImplementationOnce(async () => {
        order.push("second sent");
        return SENT;
      });

    const first = ContainerPlanningService.updateEta("1", shipped, "2026-02-01", WHO).then(() => order.push("first saved"));
    const second = ContainerPlanningService.updateEta("1", shipped, "2026-02-02", WHO).then(() => order.push("second saved"));
    await vi.waitFor(() => expect(order).toEqual(["first sent"]));
    releaseFirst();
    await Promise.all([first, second]);

    expect(order).toEqual(["first sent", "first saved", "second sent", "second saved"]);
  });

  it("asks Workbench to remove a deleted container first, then deletes it here", async () => {
    repositoryMock.getContainerForDelete.mockResolvedValue({ id: "1", status: "draft", containerNumber: "C-1", eta: null });
    repositoryMock.deleteContainerCascade.mockResolvedValue("1");

    const result = await ContainerPlanningService.deleteContainer("1", { ...WHO, role: "admin" });

    expect(workbenchMock.remove).toHaveBeenCalledWith(row("shipped", "2026-01-01"));
    expect(workbenchMock.remove.mock.invocationCallOrder[0]).toBeLessThan(withTransactionMock.mock.invocationCallOrder[0]);
    expect(result).toEqual({ id: "1" });
  });

  it("refuses to delete a container Workbench keeps: the next read would bring it back", async () => {
    repositoryMock.getContainerForDelete.mockResolvedValue({ id: "1", status: "shipped", containerNumber: "C-1", eta: null });
    workbenchMock.remove.mockResolvedValue({ status: "not_sent", reason: "Workbench keeps container C-1 (IN_TRANSIT)" });

    await expect(ContainerPlanningService.deleteContainer("1", { ...WHO, role: "admin" }))
      .rejects.toThrow(/Workbench keeps container C-1 \(IN_TRANSIT\), so it cannot be deleted here\. Cancel it in Workbench/);

    expect(repositoryMock.deleteContainerCascade).not.toHaveBeenCalled();
    expect(withTransactionMock).not.toHaveBeenCalled();
  });

  it("deletes nothing when Workbench cannot archive the draft", async () => {
    repositoryMock.getContainerForDelete.mockResolvedValue({ id: "1", status: "draft", containerNumber: "C-1", eta: null });
    workbenchMock.remove.mockRejectedValue(new Error("Workbench down"));

    await expect(ContainerPlanningService.deleteContainer("1", { ...WHO, role: "admin" })).rejects.toThrow("Workbench down");
    expect(repositoryMock.deleteContainerCascade).not.toHaveBeenCalled();
  });

  it("saves a stock allocation on a draft through Workbench", async () => {
    repositoryMock.lockContainerStatus.mockResolvedValue("draft");
    repositoryMock.lockAvailableStockForAllocate.mockResolvedValue([{ id: "s1", masterSku: "SKU-1", availableQty: 10, cbm: 0.5 }]);

    await ContainerPlanningService.allocateStock("1", [{ stockId: "s1", qty: 2 }]);

    expect(workbenchMock.save).toHaveBeenCalledTimes(1);
    expect(repositoryMock.bulkIncrementItems).toHaveBeenCalledTimes(2);
  });
});

describe("ContainerPlanningService.deleteItems", () => {
  const item = (id: number, masterSku: string) => ({ id, containerId: 1, masterSku, cbmUnit: 0.5, totalCbm: 1 });

  it("deletes every item, with its allocations, in one transaction", async () => {
    repositoryMock.getItemContainerIds.mockResolvedValue(["1"]);
    repositoryMock.getItemForUpdate.mockImplementation(async (id: number) => item(id, `SKU-${id}`));

    const result = await ContainerPlanningService.deleteItems([7, 8, 8]);

    expect(result).toEqual({ deleted: 2 });
    expect(withTransactionMock).toHaveBeenCalledTimes(1);
    expect(repositoryMock.deleteItem).toHaveBeenCalledTimes(2);
    expect(repositoryMock.deleteRemainingAllocationsForContainerItem).toHaveBeenCalledWith(
      expect.anything(),
      { containerId: 1, masterSku: "SKU-7" },
    );
    expect(invalidateCacheMock).toHaveBeenCalled();
  });

  it("skips an item that is already gone, and does nothing when all are", async () => {
    repositoryMock.getItemContainerIds.mockResolvedValue(["1"]);
    repositoryMock.getItemForUpdate.mockImplementation(async (id: number) => (id === 7 ? item(7, "SKU-7") : null));
    await expect(ContainerPlanningService.deleteItems([7, 8])).resolves.toEqual({ deleted: 1 });

    repositoryMock.getItemContainerIds.mockResolvedValue([]);
    withTransactionMock.mockClear();
    await expect(ContainerPlanningService.deleteItems([9])).resolves.toEqual({ deleted: 0 });
    expect(withTransactionMock).not.toHaveBeenCalled();
  });

  it("refuses items of different containers", async () => {
    repositoryMock.getItemContainerIds.mockResolvedValue(["1", "2"]);
    await expect(ContainerPlanningService.deleteItems([7, 8])).rejects.toThrow(ValidationError);
    expect(repositoryMock.deleteItem).not.toHaveBeenCalled();
  });

  // The reason this exists: one delete at a time, Workbench is given a
  // container that still holds the other SKUs it refuses.
  it("sends Workbench the container once, as it is with all of them gone", async () => {
    workbenchMock.isConfigured.mockReturnValue(true);
    workbenchMock.save.mockResolvedValue({ status: "sent", workbenchContainerId: "wb-1", updatedAt: "2026-12-18T10:00:00.000Z" });
    const left = {
      id: "1", container_number: "237-CA-SEAT", status: "packing_received", dest_warehouse: "FULLERTON",
      dest_warehouse_name: null, eta_date: "2027-01-12", eta_lax_lgb_date: null, items: [{ sku: "KEPT", qty: 5 }],
      cbm_capacity: 80, note: null, calendar_color: null, workbench_container_id: "wb-1",
    };
    workbenchRepositoryMock.getContainer.mockImplementation(async (_id: string, client?: unknown) => (client === DRY_RUN_CLIENT ? left : null));
    repositoryMock.getItemContainerIds.mockResolvedValue(["1"]);
    repositoryMock.getContainerStatus.mockResolvedValue("packing_received");
    repositoryMock.getItemForUpdate.mockImplementation(async (id: number) => item(id, `SKU-${id}`));

    await ContainerPlanningService.deleteItems([7, 8]);

    expect(workbenchMock.save).toHaveBeenCalledTimes(1);
    expect(workbenchMock.save).toHaveBeenCalledWith(null, left);
    // Once in the rehearsal, once for real.
    expect(repositoryMock.deleteItem).toHaveBeenCalledTimes(4);
  });
});

describe("ContainerPlanningService.releaseDraftsFromWorkbench", () => {
  const draft = (id: string, status = "draft") => ({
    id, container_number: `C-${id}`, status, dest_warehouse: "LA", dest_warehouse_name: null,
    eta_date: null, eta_lax_lgb_date: null, items: [], cbm_capacity: null, note: null, calendar_color: null,
    workbench_container_id: `wb-${id}`, workbench_updated_at: null,
  });

  beforeEach(() => {
    workbenchMock.isConfigured.mockReturnValue(true);
  });

  it("archives each draft in Workbench and unlinks it, and keeps one Workbench has moved on", async () => {
    pullRepositoryMock.listLinkedDraftIds.mockResolvedValue(["1", "2", "3"]);
    workbenchRepositoryMock.getContainer.mockImplementation(async (id: string) => draft(id));
    workbenchMock.remove
      .mockResolvedValueOnce({ status: "removed" })
      .mockResolvedValueOnce({ status: "not_sent", reason: "Workbench keeps container C-2 (PURCHASE_ORDER_SENT)" })
      .mockRejectedValueOnce(new Error("could not be archived"));

    const result = await ContainerPlanningService.releaseDraftsFromWorkbench("0", 3);

    expect(pullRepositoryMock.clearLink).toHaveBeenCalledTimes(1);
    expect(pullRepositoryMock.clearLink).toHaveBeenCalledWith("1");
    expect(result).toEqual({
      outcomes: [
        { containerNumber: "C-1", status: "draft", outcome: "unlinked" },
        { containerNumber: "C-2", status: "draft", outcome: "linked", reason: "Workbench has moved it past Draft" },
        { containerNumber: "C-3", status: "draft", outcome: "failed", reason: "could not be archived" },
      ],
      nextAfterId: "3",
    });
  });
});

describe("ContainerPlanningService.moveLoadedToPurchaseOrderSent", () => {
  const final = (id: string) => ({
    id, container_number: `C-${id}`, status: "packing_received", dest_warehouse: "LA", dest_warehouse_name: null,
    eta_date: null, eta_lax_lgb_date: null, items: [], cbm_capacity: null, note: null, calendar_color: null,
    workbench_container_id: `wb-${id}`, workbench_updated_at: "2026-12-18T10:00:00.000Z", workbench_status: "CARGO_LOADED",
  });

  beforeEach(() => {
    workbenchMock.isConfigured.mockReturnValue(true);
    pullRepositoryMock.listLoadedFinalIds.mockResolvedValue(["1", "2"]);
    workbenchRepositoryMock.getContainer.mockImplementation(async (id: string) => final(id));
  });

  it("moves each one Workbench still holds as Loaded, and leaves the next pull to read it", async () => {
    workbenchMock.loadedToPurchaseOrderSent
      .mockResolvedValueOnce({ status: "moved", updatedAt: "2026-12-28T10:00:00.000Z", workbenchStatus: "PURCHASE_ORDER_SENT" })
      .mockResolvedValueOnce({ status: "not_sent", reason: "IN_TRANSIT in Workbench" });

    const result = await ContainerPlanningService.moveLoadedToPurchaseOrderSent("0", 2, false);

    expect(workbenchRepositoryMock.setWorkbenchLink).toHaveBeenCalledTimes(1);
    expect(workbenchRepositoryMock.setWorkbenchLink).toHaveBeenCalledWith("1", { workbenchContainerId: "wb-1", updatedAt: null, workbenchStatus: "PURCHASE_ORDER_SENT" });
    expect(result).toEqual({
      outcomes: [
        { containerNumber: "C-1", status: "packing_received", outcome: "moved" },
        { containerNumber: "C-2", status: "packing_received", outcome: "not_sent", reason: "IN_TRANSIT in Workbench" },
      ],
      nextAfterId: "2",
    });
  });

  it("changes nothing on a dry run", async () => {
    workbenchMock.loadedToPurchaseOrderSent.mockResolvedValue({ status: "would_move", updatedAt: "x", workbenchStatus: "CARGO_LOADED" });
    const result = await ContainerPlanningService.moveLoadedToPurchaseOrderSent("0", 5, true);
    expect(workbenchMock.loadedToPurchaseOrderSent).toHaveBeenCalledWith(expect.objectContaining({ id: "1" }), true);
    expect(workbenchRepositoryMock.setWorkbenchLink).not.toHaveBeenCalled();
    expect(result.outcomes.map((outcome) => outcome.outcome)).toEqual(["would_move", "would_move"]);
    expect(result.nextAfterId).toBeNull();
  });
});

describe("ContainerPlanningService.linkContainersToWorkbench", () => {
  const row = (id: string, status: string, linked: string | null = null) => ({
    id, container_number: `C-${id}`, status, dest_warehouse: "LA", dest_warehouse_name: null,
    eta_date: null, eta_lax_lgb_date: null, items: [], cbm_capacity: null, note: null, calendar_color: null,
    workbench_container_id: linked,
    workbench_updated_at: null,
  });

  beforeEach(() => {
    workbenchMock.isConfigured.mockReturnValue(true);
  });

  it("links each container, creates none for a completed one, leaves drafts in DP, and reports the rest", async () => {
    workbenchRepositoryMock.listUnlinkedContainerIds.mockResolvedValue(["1", "2", "3", "4"]);
    workbenchRepositoryMock.getContainer.mockImplementation(async (id: string) => row(id, id === "2" ? "complete" : id === "4" ? "draft" : "shipped"));
    workbenchMock.save
      .mockResolvedValueOnce({ status: "sent", workbenchContainerId: "wb-1", updatedAt: "2026-12-18T10:00:00.000Z", workbenchStatus: "DRAFT" })
      .mockResolvedValueOnce({ status: "not_sent", reason: "not in Workbench" })
      .mockRejectedValueOnce(new ValidationError("Workbench did not accept container C-3"));

    const result = await ContainerPlanningService.linkContainersToWorkbench("0", 4);

    expect(workbenchMock.save).toHaveBeenNthCalledWith(1, row("1", "shipped"), row("1", "shipped"), { createIfMissing: true });
    expect(workbenchMock.save).toHaveBeenNthCalledWith(2, row("2", "complete"), row("2", "complete"), { createIfMissing: false });
    expect(workbenchMock.save).toHaveBeenCalledTimes(3);
    expect(workbenchRepositoryMock.setWorkbenchLink).toHaveBeenCalledTimes(1);
    expect(workbenchRepositoryMock.setWorkbenchLink).toHaveBeenCalledWith("1", {
      status: "sent",
      workbenchContainerId: "wb-1",
      updatedAt: "2026-12-18T10:00:00.000Z",
      workbenchStatus: "DRAFT",
    });
    expect(result).toEqual({
      outcomes: [
        { containerNumber: "C-1", status: "shipped", outcome: "linked" },
        { containerNumber: "C-2", status: "complete", outcome: "not_sent", reason: "not in Workbench" },
        { containerNumber: "C-3", status: "shipped", outcome: "failed", reason: "Workbench did not accept container C-3" },
        { containerNumber: "C-4", status: "draft", outcome: "not_sent", reason: "a draft stays in DP" },
      ],
      nextAfterId: "4",
    });
  });

  it("says when there are no more containers to look at", async () => {
    workbenchRepositoryMock.listUnlinkedContainerIds.mockResolvedValue([]);
    await expect(ContainerPlanningService.linkContainersToWorkbench("10", 20)).resolves.toEqual({ outcomes: [], nextAfterId: null });
  });
});
