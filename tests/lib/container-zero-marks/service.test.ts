import { beforeEach, describe, expect, it, vi } from "vitest";
import { NotFoundError, ValidationError } from "@/lib/errors";

const repositoryMock = {
  containerExists: vi.fn(),
  setMarks: vi.fn(),
  clearMarks: vi.fn(),
};
const invalidateMock = vi.fn();

vi.mock("@/lib/container-zero-marks/repository", () => ({ ContainerZeroMarkRepository: repositoryMock }));
vi.mock("@/lib/planning/dashboard-cache", () => ({ invalidatePlanningDashboardCache: invalidateMock }));

const { ContainerZeroMarkService } = await import("@/lib/container-zero-marks/service");

beforeEach(() => {
  vi.clearAllMocks();
  repositoryMock.containerExists.mockResolvedValue(true);
});

describe("ContainerZeroMarkService.save", () => {
  it("sets the typed 0s and clears the emptied cells, then drops the dashboard cache", async () => {
    const result = await ContainerZeroMarkService.save(7, [
      { master_sku: " ca-fm-80-fm15165 ", marked: true },
      { master_sku: "CA-FM-80-FM14841", marked: false },
    ], "u1");

    expect(repositoryMock.setMarks).toHaveBeenCalledWith(7, ["CA-FM-80-FM15165"], "u1");
    expect(repositoryMock.clearMarks).toHaveBeenCalledWith(7, ["CA-FM-80-FM14841"]);
    expect(invalidateMock).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ saved: 2 });
  });

  it("takes the last word on a SKU listed twice", async () => {
    await ContainerZeroMarkService.save(7, [
      { master_sku: "A", marked: true },
      { master_sku: "a", marked: false },
    ], null);

    expect(repositoryMock.setMarks).toHaveBeenCalledWith(7, [], null);
    expect(repositoryMock.clearMarks).toHaveBeenCalledWith(7, ["A"]);
  });

  it("refuses a container that does not exist, and writes nothing", async () => {
    repositoryMock.containerExists.mockResolvedValue(false);
    await expect(ContainerZeroMarkService.save(7, [{ master_sku: "A", marked: true }], "u1"))
      .rejects.toThrow(NotFoundError);
    expect(repositoryMock.setMarks).not.toHaveBeenCalled();
    expect(invalidateMock).not.toHaveBeenCalled();
  });

  it("refuses a blank SKU", async () => {
    await expect(ContainerZeroMarkService.save(7, [{ master_sku: "  ", marked: true }], "u1"))
      .rejects.toThrow(ValidationError);
  });
});
