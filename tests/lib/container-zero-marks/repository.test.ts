import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.fn();
vi.mock("@/lib/db/primary-db", () => ({ getPrimaryPool: () => ({ query }) }));

const { ContainerZeroMarkRepository } = await import("@/lib/container-zero-marks/repository");

beforeEach(() => {
  query.mockReset();
  query.mockResolvedValue({ rows: [], rowCount: 0 });
});

describe("ContainerZeroMarkRepository", () => {
  it("inserts marks without touching one that is already there", async () => {
    await ContainerZeroMarkRepository.setMarks(7, ["A", "B"], "u1");
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain("INSERT INTO shipcore.fc_container_zero_marks");
    expect(sql).toContain("ON CONFLICT (container_id, master_sku) DO NOTHING");
    expect(params).toEqual([7, ["A", "B"], "u1"]);
  });

  it("deletes the marks of the given SKUs in that container only", async () => {
    await ContainerZeroMarkRepository.clearMarks(7, ["A"]);
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain("DELETE FROM shipcore.fc_container_zero_marks");
    expect(sql).toContain("container_id = $1 AND master_sku = ANY($2::text[])");
    expect(params).toEqual([7, ["A"]]);
  });

  it("runs no query for an empty list", async () => {
    await ContainerZeroMarkRepository.setMarks(7, [], null);
    await ContainerZeroMarkRepository.clearMarks(7, []);
    expect(query).not.toHaveBeenCalled();
  });

  it("says whether the container exists", async () => {
    query.mockResolvedValueOnce({ rows: [{}], rowCount: 1 });
    expect(await ContainerZeroMarkRepository.containerExists(7)).toBe(true);
    expect(await ContainerZeroMarkRepository.containerExists(8)).toBe(false);
  });
});
