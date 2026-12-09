import { test as base, expect } from "@playwright/test";
import { ALL_COLS, CON_SUBCOLS } from "../src/components/planning/dashboard/columns";
import { startPlanningDashboardFixture } from "./fixtures/planning-dashboard-server";

const test = base.extend<{ dashboardUrl: string }>({
  dashboardUrl: async ({}, runTest) => {
    const server = await startPlanningDashboardFixture();
    try {
      await runTest(new URL("dashboard-fixture", server.resolvedUrls!.local[0]).href);
    } finally {
      await server.close();
    }
  },
});

const names = ["122-CA (TEMP)", "SEAT-SWC-EXTRA"];

test.beforeEach(async ({ page }) => {
  test.slow(); // A cold run builds the dashboard before the first navigation.
  // The API has matched the container tags. Its categories field describes the SKUs on board.
  const containers = names.map((name, index) => ({
    col: index + 1, container_id: index + 1, name, eta: "2026-12-08",
    cbm_cap: 60, status: index === 0 ? "shipped" : "packing_received", categories: ["SWC"],
  }));
  const columnVis = Object.fromEntries([
    ...ALL_COLS.map(column => [column.id, column.id === "sku"]),
    ...CON_SUBCOLS.map(column => ["con:" + column.id, column.id === "inb_qty"]),
  ]);
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    const ok = (data: unknown) => route.fulfill({ json: { success: true, data } });
    if (route.request().method() !== "GET") return ok({});
    if (path.endsWith("/user/preferences")) return ok({
      "app.locale": "en", "planning-dashboard-column-settings": { columnVis, showZeroSales: true },
    });
    if (path.endsWith("/planning/dashboard")) return ok({ containers, rows: [{
      sku: "CA-SWC-TEST", category_code: "SWC", sales_status: "SWC", total_30d: 10,
      total_avg_curr: 1, containers_list: names.join(", "), containers: {},
    }] });
    if (path.endsWith("/dashboard/container-details")) return ok({ containers, rows: [] });
    if (path.endsWith("/planning/scenarios")) return ok([]);
    return ok({});
  });
});

test("SWC containers stay in the grid and Container Visibility when Car Cover is also selected", async ({ page, dashboardUrl }) => {
  for (const product of ["swc", "cc,swc"]) {
    const dashboardRead = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname.endsWith("/planning/dashboard") && url.searchParams.get("product") === product;
    });
    await page.goto(`${dashboardUrl}?product=${product}`);
    await dashboardRead;
    for (const name of names) {
      await expect(page.locator(`.ag-header-cell[col-id="${name}::inb_qty"]`)).toBeVisible({ timeout: 30000 });
    }
    await page.getByRole("button", { name: /⊞ (Columns|컬럼)/ }).click();
    for (const name of names) {
      await expect(page.getByRole("checkbox", { name })).toBeChecked();
    }
  }
});

test("highlighted container columns stay aligned with their headers", async ({ page, dashboardUrl }) => {
  await page.goto(`${dashboardUrl}?product=swc`);
  for (const [index, name] of names.entries()) {
    const header = page.locator(`.ag-header-cell[col-id="${name}::inb_qty"]`);
    await header.getByRole("button", { name: /^Select entire/ }).click({
      modifiers: index === 0 ? [] : ["Control"],
    });
    for (const selected of names.slice(0, index + 1)) {
      const column = `[col-id="${selected}::inb_qty"]`;
      const header = page.locator(`.ag-header-cell${column}`);
      const cell = page.locator(`.ag-row[row-id="CA-SWC-TEST"] .ag-cell${column}`);
      await expect(header.getByRole("button", { name: /^Select entire/ })).toHaveAttribute("aria-pressed", "true");
      await expect(cell).toHaveCSS("box-shadow", /inset/);
      const headerX = await header.evaluate(el => el.getBoundingClientRect().left);
      expect(await cell.evaluate(el => el.getBoundingClientRect().left)).toBeCloseTo(headerX, 0);
    }
  }
});

test("container name search finds collapsed entries and stages visibility changes", async ({ page, dashboardUrl }) => {
  await page.goto(`${dashboardUrl}?product=cc,swc`);
  const columns = page.getByRole("button", { name: /⊞ Columns/ });
  await columns.click();
  const search = page.getByRole("searchbox", { name: "Search container names" });
  const temp = page.getByRole("checkbox", { name: names[0] });
  const extra = page.getByRole("checkbox", { name: names[1] });
  const apply = page.getByRole("button", { name: "Apply", exact: true });

  await page.getByRole("button", { name: "Collapse Shipped" }).click();
  await expect(temp).toHaveCount(0);
  await search.fill("  ca (tem  ");
  await expect(temp).toBeChecked();
  await expect(extra).toHaveCount(0);
  await expect(apply).toBeDisabled();
  await temp.uncheck();
  await search.fill("no-such-container");
  await expect(page.getByText("No matching containers.")).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /Base \(on-hand\)/ })).toBeVisible();
  await search.fill("");
  await expect(temp).toHaveCount(0);
  await expect(extra).toBeChecked();
  await search.fill("122");
  await expect(temp).not.toBeChecked();
  await apply.click();

  await expect(page.locator(`.ag-header-cell[col-id="${names[0]}::inb_qty"]`)).toHaveCount(0);
  await expect(page.locator(`.ag-header-cell[col-id="${names[1]}::inb_qty"]`)).toBeVisible();
  await columns.click();
  await expect(search).toHaveValue("");
  await search.fill("temp");
  await expect(temp).not.toBeChecked();
});
