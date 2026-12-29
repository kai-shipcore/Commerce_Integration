import { expect, test } from "@playwright/test";
import { ALL_COLS, CON_SUBCOLS } from "../src/components/planning/dashboard/columns";
import { startPlanningDashboardFixture } from "./fixtures/planning-dashboard-server";

test("Con. Qty commits on Enter and arrows without centering visible rows", async ({ page }) => {
  test.slow();
  const server = await startPlanningDashboardFixture();
  try {
    const containers = [{ col: 1, container_id: 1, name: "TEST", eta: "2027-04-14", cbm_cap: 60, status: "draft", categories: ["SC"] }];
    const rows = Array.from({ length: 120 }, (_, i) => ({
      sku: `CA-SC-TEST-${String(i).padStart(3, "0")}`, category_code: "SC", sales_status: "Original",
      total_30d: 10, total_avg_curr: 1, containers: {},
    }));
    const columnVis = Object.fromEntries([
      ...ALL_COLS.map(c => [c.id, c.id === "sku"]),
      ...CON_SUBCOLS.map(c => ["con:" + c.id, ["ccbm", "inb_qty", "avail"].includes(c.id)]),
    ]);
    const writes: Array<{ master_sku: string; qty: number }> = [];
    await page.route("**/api/**", async route => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      const ok = (data: unknown) => route.fulfill({ json: { success: true, data } });
      if (path.endsWith("/containers/items")) writes.push(req.postDataJSON());
      if (req.method() !== "GET") return ok({});
      if (path.endsWith("/user/preferences")) return ok({
        "app.locale": "en", "planning-dashboard-column-settings": { columnVis, showZeroSales: true },
      });
      if (path.endsWith("/planning/dashboard")) return ok({ containers, rows });
      if (path.endsWith("/dashboard/container-details")) return ok({ containers, rows: [] });
      if (path.endsWith("/planning/scenarios")) return ok([]);
      return ok({});
    });
    await page.goto(new URL("dashboard-fixture?product=sc", server.resolvedUrls!.local[0]).href);
    const viewport = page.locator(".ag-body-viewport");
    const cell = (index: number, column = "inb_qty") =>
      page.locator(`.ag-row[row-index="${index}"] [col-id="TEST::${column}"]`);
    await expect(cell(0)).toBeVisible({ timeout: 30000 });
    const height = await cell(0).evaluate(el => el.parentElement!.offsetHeight);
    await viewport.evaluate((el, top) => { el.scrollTop = top; }, height * 40);
    const scrollTop = () => viewport.evaluate(el => el.scrollTop);
    const top = await scrollTop();
    expect(top).toBeGreaterThan(0);
    await cell(42).click();
    const editor = page.getByLabel("Edit Con. Qty");
    const selected = (index: number, column?: string) =>
      expect(cell(index, column)).toHaveCSS("background-color", "rgb(219, 234, 254)");
    const enter = async (index: number, qty: number, key: string, target: number, column = "inb_qty") => {
      const sku = await cell(index).evaluate(el => el.closest(".ag-row")!.getAttribute("row-id"));
      await page.keyboard.type(String(qty));
      await expect(editor).toHaveValue(String(qty));
      await page.keyboard.press(key);
      await expect(editor).toHaveCount(0);
      await expect(cell(index)).toHaveText(String(qty));
      await selected(target, column);
      await expect.poll(() => writes.at(-1)).toMatchObject({ master_sku: sku, qty });
      expect(await scrollTop()).toBe(top);
    };
    await enter(42, 12, "Enter", 43);
    await enter(43, 23, "ArrowUp", 42);
    await enter(42, 34, "ArrowDown", 43);
    await enter(43, 45, "ArrowLeft", 43, "ccbm");
    await page.keyboard.press("ArrowRight");
    await enter(43, 56, "ArrowRight", 43, "avail");
    expect(writes).toHaveLength(5);

    // Enter several SKUs without waiting for any save response or re-clicking.
    await page.keyboard.press("ArrowLeft");
    for (const value of ["71", "82", "93"]) {
      await page.keyboard.type(value);
      await page.keyboard.press("Enter");
    }
    await selected(46);
    await expect.poll(() => writes.slice(5).map(w => w.qty)).toEqual([71, 82, 93]);
    expect(await scrollTop()).toBe(top);

    await page.keyboard.type("99");
    await page.keyboard.press("Escape");
    await expect(editor).toHaveCount(0);
    await expect(cell(46)).toHaveText("");
    // At the top of the viewport reveal just the previous row.
    await cell(40).dblclick();
    await editor.fill("64");
    await editor.press("ArrowUp");
    await selected(39);
    await expect.poll(scrollTop).toBe(top - height);
    await expect.poll(() => writes.slice(8).map(w => w.qty)).toEqual([64]);
  } finally {
    await server.close();
  }
});
