import { expect, test } from "@playwright/test";
import { ALL_COLS, CON_SUBCOLS } from "../src/components/planning/dashboard/columns";
import { startPlanningDashboardFixture } from "./fixtures/planning-dashboard-server";

function quantityFixture() {
  const containers = [{ col: 1, container_id: 1, name: "TEST", eta: "2027-04-14", cbm_cap: 60, status: "draft", categories: ["SC"] }];
  const rows = Array.from({ length: 120 }, (_, i) => ({
    sku: `CA-SC-TEST-${String(i).padStart(3, "0")}`, category_code: "SC", sales_status: "Original",
    total_30d: 10, total_avg_curr: 1, containers: {},
  }));
  const columnVis = Object.fromEntries([
    ...ALL_COLS.map(c => [c.id, c.id === "sku"]),
    ...CON_SUBCOLS.map(c => ["con:" + c.id, ["ccbm", "inb_qty", "avail"].includes(c.id)]),
  ]);
  return { containers, rows, columnVis };
}

test("rapid Con. Qty edits stay on the clicked SKU and roll back to the last confirmed quantity", async ({ page }) => {
  test.slow();
  const server = await startPlanningDashboardFixture();
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  try {
    const { containers, rows, columnVis } = quantityFixture();
    const scenario = {
      id: "1", name: "Draft test", owner_user_id: "test", is_owner: true, visibility: "private",
      locked_by: null, locked_at: null, can_edit: true, sort_order: 0, color: null, view_state: null,
    };
    const writes: Array<[string, number]> = [];
    await page.route("**/api/**", async route => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      const ok = (data: unknown) => route.fulfill({ json: { success: true, data } });
      if (path.endsWith("/scenarios/1/items") && req.method() === "PUT") {
        const { master_sku, qty } = req.postDataJSON().items[0];
        writes.push([master_sku, qty]);
        if (qty === 5) await blocked;
        if (qty === 6 || qty === 7) return route.fulfill({ status: 409, json: { success: false } });
        return ok({});
      }
      if (req.method() !== "GET") return ok({});
      if (path.endsWith("/user/preferences")) return ok({
        "app.locale": "en", "planning-dashboard-column-settings": { columnVis, showZeroSales: true },
      });
      if (path.endsWith("/planning/dashboard")) return ok({ containers, rows });
      if (path.endsWith("/dashboard/container-details")) return ok({ containers, rows: [] });
      if (path.endsWith("/planning/scenarios")) return ok([scenario]);
      if (path.endsWith("/scenarios/1")) return ok(scenario);
      if (path.endsWith("/scenarios/1/items")) return ok({ items: [], containers: [] });
      return ok({});
    });
    await page.goto(new URL("dashboard-fixture?product=sc", server.resolvedUrls!.local[0]).href);
    const cell = (i: number) => page.locator(`.ag-row[row-id="${rows[i].sku}"] [col-id="TEST::inb_qty"]`);
    await expect(cell(0)).toBeVisible({ timeout: 30000 });
    await page.getByRole("button", { name: scenario.name, exact: true }).click();
    const selected = (i: number) => expect(cell(i)).toHaveCSS("background-color", "rgb(219, 234, 254)");
    const enter = async (digit: string, key = "Enter") => {
      await page.keyboard.press(digit);
      await page.keyboard.press(key);
    };
    await cell(0).click();
    await selected(0);
    await enter("3");
    await enter("4");
    await selected(2);
    await expect.poll(() => writes).toEqual([[rows[0].sku, 3], [rows[1].sku, 4]]);

    // One browser task guarantees that the key beats AG Grid's deferred mouse
    // callbacks. Enter must also move down without a late click moving back.
    await cell(0).locator("button").evaluate(button => {
      button.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, buttons: 1 }));
      button.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      button.dispatchEvent(new KeyboardEvent("keydown", { key: "5", bubbles: true, cancelable: true }));
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    await expect.poll(() => writes[2]).toEqual([rows[0].sku, 5]);
    await selected(1);
    await expect(cell(2)).toHaveText("");

    // Queue two failures while the previous successful edit is still in flight.
    await page.keyboard.press("ArrowUp");
    await enter("6", "ArrowUp");
    await enter("7");
    await expect(cell(0)).toHaveText("7");
    release();
    await expect.poll(() => writes.slice(3)).toEqual([[rows[0].sku, 6], [rows[0].sku, 7]]);
    await expect(cell(0)).toHaveText("5");
    await expect(cell(1)).toHaveText("4");

    await page.keyboard.press("ArrowDown");
    for (let i = 0; i < 15; i++) await enter("8");
    await selected(17);
    await expect.poll(() => writes.slice(5)).toEqual(rows.slice(2, 17).map(row => [row.sku, 8]));
    for (let i = 2; i < 17; i++) await expect(cell(i)).toHaveText("8");
  } finally {
    release();
    await server.close();
  }
});

test("Con. Qty commits on Enter and arrows without centering visible rows", async ({ page }) => {
  test.slow();
  const server = await startPlanningDashboardFixture();
  try {
    const { containers, rows, columnVis } = quantityFixture();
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
