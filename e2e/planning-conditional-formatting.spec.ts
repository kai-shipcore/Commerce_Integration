import { test, expect } from "@playwright/test";
import { ALL_COLS, CON_SUBCOLS } from "../src/components/planning/dashboard/columns";
import { startPlanningDashboardFixture } from "./fixtures/planning-dashboard-server";

test("Car Cover CBM rules use the selected row column and survive a reload", async ({ page }) => {
  test.slow();
  const server = await startPlanningDashboardFixture();
  const names = ["122-CA", "145-CA"];
  const containers = names.map((name, i) => ({
    name, container_id: i + 1, col: i + 1, eta: "2026-12-08", cbm_cap: 60, status: "shipped", categories: ["CC"],
  }));
  const rows = [2, 3].map(qty => ({
    sku: `CC-TEST-${qty}`, category_code: "CC", case_qty: qty, sales_status: "Original",
    total_30d: 10, total_avg_curr: 1, containers_list: names.join(", "), containers: {},
  }));
  const columnVis = Object.fromEntries([
    ...ALL_COLS.map(column => [column.id, column.id === "sku"]),
    ...CON_SUBCOLS.map(column => ["con:" + column.id, column.id === "ccbm"]),
  ]);
  const prefs: Record<string, unknown> = {
    "app.locale": "en", "planning-dashboard-column-settings": { columnVis, showZeroSales: true },
  };
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    const ok = (data: unknown) => route.fulfill({ json: { success: true, data } });
    if (path.endsWith("/user/preferences")) {
      if (route.request().method() === "PUT") Object.assign(prefs, route.request().postDataJSON().preferences);
      return ok(prefs);
    }
    if (path.endsWith("/planning/dashboard")) return ok({ containers, rows });
    if (path.endsWith("/dashboard/container-details")) return ok({ containers, rows: [] });
    if (path.endsWith("/planning/scenarios")) return ok([]);
    return ok({});
  });
  const cell = (qty: number, container: string) =>
    page.locator(`.ag-row[row-id="CC-TEST-${qty}"] .ag-cell[col-id="${container}::ccbm"]`);
  const pink = "rgb(244, 204, 204)";
  try {
    await page.goto(new URL("dashboard-fixture?product=cc", server.resolvedUrls!.local[0]).href);
    for (const name of names) {
      await expect(cell(2, name)).toHaveCSS("background-color", pink, { timeout: 30000 });
      await expect(cell(3, name)).not.toHaveCSS("background-color", pink);
    }
    const openRules = page.getByRole("button", { name: "Conditional formatting", exact: true });
    await openRules.click();
    const rule = page.locator("aside section").filter({ hasText: "Car Cover SKUs" });
    await expect(rule.getByLabel("Column to check")).toHaveValue("qty_ctn");
    await rule.getByLabel("Column to check").selectOption("sku");
    await rule.getByLabel("Format cells if...").selectOption("textEndsWith");
    await rule.getByRole("textbox").fill("3");
    await expect(cell(3, names[0])).toHaveCSS("background-color", pink);
    await expect(cell(2, names[0])).not.toHaveCSS("background-color", pink);
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await expect.poll(() => JSON.stringify(prefs["planning-dashboard-conditional-format-rules"])).toContain('"sourceColumnId":"sku"');
    await page.reload();
    await expect(cell(3, names[1])).toHaveCSS("background-color", pink);
    await expect(cell(2, names[1])).not.toHaveCSS("background-color", pink);

    await cell(2, names[0]).click();
    await openRules.click();
    const personal = page.locator("aside section").filter({ has: page.getByRole("button", { name: "Delete rule" }) });
    await personal.getByLabel("Apply to range").selectOption("cbm");
    await personal.getByLabel("Column to check").selectOption("qty_ctn");
    await personal.getByLabel("Format cells if...").selectOption("equal");
    await personal.getByRole("textbox").fill("2");
    await personal.getByTitle("Bold", { exact: true }).click();
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await expect(cell(2, names[1])).toHaveCSS("font-weight", "700");
    await expect(cell(3, names[1])).not.toHaveCSS("font-weight", "700");
  } finally {
    await server.close();
  }
});
