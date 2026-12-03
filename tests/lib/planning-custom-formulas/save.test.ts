import { afterEach, describe, expect, it, vi } from "vitest";
import { PUT, GET } from "@/app/api/planning/custom-formulas/route";
import { saveLiveFormulas } from "@/lib/planning-custom-formulas/client";
import { cellReference, fillDownFormulas, normalizeFormulaConfig } from "@/lib/planning/custom-formulas";
import { shiftFormulaRows } from "@/lib/planning/formula-addresses";

vi.mock("@/lib/permissions", () => ({ guardPermission: async () => null }));
vi.mock("@/lib/api-error-logs/service", () => ({ ApiErrorLogService: { record: vi.fn() } }));
const repository = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn() }));
vi.mock("@/lib/planning-custom-formulas/repository", () => ({ PlanningCustomFormulasRepository: repository }));
const english = (_ko: string, en: string) => en;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("Live formula saves", () => {
  it.each([555, 603])("round trips a fill into %i rows with container references", async (count) => {
    const rows = Array.from({ length: count + 1 }, (_, i) => `FLOOR-MAT-${i}`);
    const config = normalizeFormulaConfig(null);
    const column = config[0];
    column.enabled = true;
    const fields = ["tavg_c", "Previous::carry", "Previous::cbo"];
    const [ads, carry, back] = fields.map((field) => cellReference(rows[0], field));
    const qty = `${ads}*117.6-${carry}+${back}`;
    column.overrides[rows[0]] = `=IF(${qty}<=0,0,MAX(5,ROUNDUP(${qty},0)))`;
    const filled = fillDownFormulas(config, rows, [column.id], new Set(rows.map((sku) => `${sku}::${column.id}`)),
      (formula, from, to) => shiftFormulaRows(formula, from, to, rows));
    expect(filled.count).toBe(count);
    repository.save.mockImplementation(async (saved) => repository.get.mockResolvedValue(saved));
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
      const request = new Request(new URL(path, "http://localhost"), init);
      expect(request.headers.get("content-encoding")).toBe("gzip");
      expect((await request.clone().arrayBuffer()).byteLength).toBeLessThan(32 * 1024);
      const response = await PUT(request);
      expect(response.status).toBe(204);
      return response;
    });
    await saveLiveFormulas(filled.config, english);
    expect((await (await GET()).json()).data).toEqual(filled.config);
    expect(filled.config[0].overrides[rows[count]]).toContain(cellReference(rows[count], fields[2]));
  });

  it("rejects an unreadable save without replacing existing formulas", async () => {
    const request = new Request("http://localhost", { method: "PUT", body: "{" });
    expect((await PUT(request)).status).toBe(400);
    expect(repository.save).not.toHaveBeenCalled();
  });

  it("reports a formula that exceeds the stored length instead of silently dropping it", async () => {
    const config = normalizeFormulaConfig(null);
    config[0].overrides.SKU = "=" + "1".repeat(2000);
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => PUT(new Request("http://localhost", init)));
    await expect(saveLiveFormulas(config, english)).rejects.toThrow(/SKU.*2000 characters.*400/);
    expect(repository.save).not.toHaveBeenCalled();
  });

  it("explains a proxy size rejection even with an HTML response", async () => {
    vi.stubGlobal("fetch", async () => new Response("<html>Request too large</html>", { status: 413 }));
    await expect(saveLiveFormulas(normalizeFormulaConfig(null), english)).rejects.toThrow(/size limit.*413/);
  });
});
