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
const columnVis = Object.fromEntries([
  ...ALL_COLS.map(column => [column.id, column.id === "sku"]),
  ...CON_SUBCOLS.map(column => ["con:" + column.id, column.id === "inb_qty"]),
]);

test.beforeEach(async ({ page }) => {
  test.slow(); // A cold run builds the dashboard before the first navigation.
  // The API has matched the container tags. Its categories field describes the SKUs on board.
  const containers = names.map((name, index) => ({
    col: index + 1, container_id: index + 1, name, eta: "2026-12-08",
    cbm_cap: 60, status: index === 0 ? "shipped" : "packing_received", categories: ["SWC"],
  }));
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

test("showing # and CBM restores them to Basic Info in a partial saved layout", async ({ page, dashboardUrl }) => {
  const preferences: Record<string, unknown> = {
    "app.locale": "en",
    "planning-dashboard-column-settings": {
      columnVis: { ...columnVis, back: true, status: true, sod: true },
      freezeUntil: "sod", showZeroSales: true,
    },
    "planning-dashboard-column-order": ["back", "status", "sku", "sod", ...names.map(name => name + "::inb_qty")],
    "planning-dashboard-container-order-customized": true,
  };
  await page.route("**/user/preferences*", route => {
    if (route.request().method() === "PUT") Object.assign(preferences, route.request().postDataJSON().preferences);
    return route.fulfill({ json: { success: true, data: preferences } });
  });
  await page.goto(`${dashboardUrl}?product=swc`);
  const pinned = page.locator(".ag-pinned-left-header .ag-header-cell[col-id]");
  const order = () => pinned.evaluateAll(headers =>
    headers.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
      .map(header => header.getAttribute("col-id")));
  await expect.poll(order, { timeout: 30000 }).toEqual(["back", "status", "sku", "sod"]);
  await page.getByRole("button", { name: /⊞ Columns/ }).click();
  for (const name of ["#", "CBM"]) await page.getByRole("checkbox", { name, exact: true }).first().check();
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  const restored = ["back", "status", "sku", "row_num", "cbm", "sod"];
  await expect.poll(order).toEqual(restored);
  await expect(page.locator('.ag-row[row-id="CA-SWC-TEST"] [col-id="row_num"]')).toHaveText("1");
  await expect.poll(() => preferences["planning-dashboard-column-settings"]).toMatchObject({
    columnVis: { row_num: true, cbm: true },
  });
  await page.reload();
  await expect.poll(order, { timeout: 30000 }).toEqual(restored);
  await page.getByRole("button", { name: /⊞ Columns/ }).click();
  for (const name of ["#", "CBM"]) {
    await expect(page.getByRole("checkbox", { name, exact: true }).first()).toBeChecked();
  }
});

test("Reset Order restores Base first, then sorts shipments by ETA and name", async ({ page, dashboardUrl }) => {
  const containers = [
    { name: "Base", status: "baseline", eta: "2026-12-30" },
    { name: "260-CA-SEAT", status: "draft", eta: "2027-04-14" },
    { name: "259-CA-SEAT", status: "draft", eta: "2027-04-14" },
    { name: "261-CA-SEAT", status: "draft", eta: "2026-12-01" },
  ].map((c, i) => ({ ...c, col: i, container_id: i, cbm_cap: 60, categories: ["SC"] }));
  const savedOrder = ["260-CA-SEAT", "259-CA-SEAT", "Base", "261-CA-SEAT"];
  await page.route("**/api/**", route => {
    const path = new URL(route.request().url()).pathname;
    const ok = (data: unknown) => route.fulfill({ json: { success: true, data } });
    if (route.request().method() !== "GET") return route.fallback();
    if (path.endsWith("/user/preferences")) return ok({
      "app.locale": "en",
      "planning-dashboard-column-settings": { columnVis, freezeUntil: "sku", showZeroSales: true },
      "planning-dashboard-column-order": ["sku", ...savedOrder.map(name => name + "::inb_qty")],
      "planning-dashboard-container-order-customized": true,
    });
    if (path.endsWith("/planning/dashboard")) return ok({ containers, rows: [{
      sku: "CA-SC-TEST", category_code: "SC", sales_status: "Original", total_30d: 30,
      total_avg_curr: 1, containers: {},
    }] });
    if (path.endsWith("/dashboard/container-details")) return ok({ containers, rows: [] });
    return route.fallback();
  });
  await page.goto(`${dashboardUrl}?product=sc`);
  const visibleOrder = () => page.locator('.ag-header-cell[col-id$="::inb_qty"]').evaluateAll(headers =>
    headers.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
      .map(header => header.getAttribute("col-id")!.split("::")[0]));
  await expect.poll(visibleOrder, { timeout: 30000 }).toEqual(savedOrder);
  await page.getByRole("button", { name: /⊞ Columns/ }).click();
  await page.getByRole("button", { name: "Reset Order", exact: true }).click();
  await expect.poll(visibleOrder).toEqual(["Base", "261-CA-SEAT", "259-CA-SEAT", "260-CA-SEAT"]);
});

test("switching between the grid and scrollbar keeps the first container reachable", async ({ page, dashboardUrl }) => {
  const containers = Array.from({ length: 60 }, (_, i) => ({
    col: i, container_id: i, name: i ? `TEST-${i}` : "Base", eta: "2027-04-14",
    cbm_cap: 60, status: i ? "shipped" : "baseline", categories: ["SWC"],
  }));
  await page.route("**/api/**", route => {
    const path = new URL(route.request().url()).pathname;
    const ok = (data: unknown) => route.fulfill({ json: { success: true, data } });
    if (path.endsWith("/planning/dashboard")) return ok({ containers, rows: [{
      sku: "CA-SWC-TEST", category_code: "SWC", sales_status: "SWC", total_30d: 10,
      total_avg_curr: 1, containers: {},
    }] });
    if (path.endsWith("/dashboard/container-details")) return ok({ containers, rows: [] });
    return route.fallback();
  });
  await page.goto(`${dashboardUrl}?product=swc`);
  const base = page.locator('.ag-center-cols-container .ag-cell[col-id="Base::inb_qty"]').first();
  await expect(base).toBeInViewport({ timeout: 30000 });
  const grid = page.locator(".planning-ag-grid");
  const positions = () => grid.evaluate(el => [
    ".ag-center-cols-viewport", ".ag-body-horizontal-scroll-viewport", ".ag-header-viewport",
  ].map(selector => el.querySelector(selector)!.scrollLeft));

  // Switch input as soon as AG reflects a scroll, before the previous source
  // is released. Driving the native viewports avoids relying on OS thumb sizes.
  const switchInput = (startOnBar: boolean, end: number) => grid.evaluate(async (el, { startOnBar, end }) => {
    const body = el.querySelector(".ag-center-cols-viewport")!;
    const bar = el.querySelector(".ag-body-horizontal-scroll-viewport")!;
    const [first, second] = startOnBar ? [bar, body] : [body, bar];
    const nextScroll = () => new Promise<void>(resolve => second.addEventListener("scroll", () => resolve(), { once: true }));
    const reflected = nextScroll();
    first.scrollLeft = 900;
    await reflected;
    const left = second.scrollLeft;
    const moving = nextScroll();
    second.scrollLeft = 350;
    await moving;
    second.scrollLeft = end;
    return left;
  }, { startOnBar, end });
  expect(await switchInput(false, 0)).toBe(900);
  await expect.poll(positions).toEqual([0, 0, 0]);
  await expect(base).toBeInViewport();
  expect(await switchInput(true, 210)).toBe(900);
  await expect.poll(positions).toEqual([210, 210, 210]);
});

test("Shipped, Purchase Order Sent and Draft headers allow custom fills and reset", async ({ page, dashboardUrl }) => {
  await page.setViewportSize({ width: 1960, height: 720 });
  const containers = [
    { name: "SEAT-SWC-EXTRA", status: "shipped", workbench_status: "IN_TRANSIT" },
    { name: "2026-SEAT-EXTRA-37", status: "packing_received", workbench_status: "PURCHASE_ORDER_SENT" },
    { name: "260-CA-SEAT", status: "draft", workbench_status: "DRAFT" },
  ].map((c, i) => ({ ...c, col: i + 1, container_id: i + 1, eta: ["2027-01-18", "2027-02-10", "2027-04-14"][i], cbm_cap: 60, categories: ["SC"] }));
  const sku = "CA-SC-TEST";
  const row = { sku, category_code: "SC", sales_status: "Original", total_30d: 30, total_avg_curr: 1, cbm_per_unit: 0.05 };
  const items = Object.fromEntries(containers.map((c, i) => [c.name, { inbound_qty: [491, 1415, 1340][i], cbm_unit: 0.05 }]));
  await page.route("**/api/**", route => {
    const path = new URL(route.request().url()).pathname;
    const ok = (data: unknown) => route.fulfill({ json: { success: true, data } });
    if (path.endsWith("/user/preferences")) return ok({
      "app.locale": "en",
      "planning-dashboard-column-settings": {
        columnVis: Object.fromEntries(ALL_COLS.map(c => [c.id, c.id === "sku"])), freezeUntil: "sku", showZeroSales: true,
      },
    });
    if (path.endsWith("/planning/dashboard")) return ok({ containers, rows: [{ ...row, containers: {} }] });
    if (path.endsWith("/dashboard/container-details")) return ok({ containers, rows: [{ sku, containers: items }] });
    return route.fallback();
  });
  await page.goto(`${dashboardUrl}?product=sc`);
  const group = (name: string) => page.locator(".ag-header-group-cell").filter({ hasText: name });
  const [shipped, sent, draft] = containers.map(c => group(c.name));
  await expect(sent).toContainText("Purchase Order Sent", { timeout: 30000 });
  await expect(draft).toContainText("Draft");
  await expect(shipped).toHaveCSS("background-color", "rgb(43, 57, 81)");
  await expect(sent).toHaveCSS("background-color", "rgb(255, 237, 189)");
  await expect(draft).toHaveCSS("background-color", "rgb(159, 197, 232)");
  const sentName = sent.getByRole("button", { name: containers[1].name, exact: true });
  await expect(sentName).toHaveCSS("color", "rgb(26, 25, 23)");
  await expect(draft.getByRole("button", { name: containers[2].name, exact: true })).toHaveCSS("color", "rgb(26, 25, 23)");
  await expect(sent.getByText("Purchase Order Sent", { exact: true })).toHaveCSS("color", "rgb(130, 53, 0)");
  await expect(draft.getByText("Draft", { exact: true })).toHaveCSS("color", "rgb(26, 25, 23)");
  await expect(sent.locator('[data-summary-column-id$="::inb_qty"]')).toHaveCSS("color", "rgb(0, 79, 61)");
  await expect(draft.locator('[data-summary-column-id$="::inb_qty"]')).toHaveCSS("color", "rgb(26, 25, 23)");
  await sentName.click();
  const fill = page.getByRole("button", { name: "Fill color", exact: true });
  await fill.click();
  await page.getByRole("button", { name: "Set fill color #000000-0" }).click();
  await expect(sent).toHaveCSS("background-color", "rgb(0, 0, 0)");
  await expect(sent.locator('[data-summary-column-id$="::inb_qty"]')).toHaveCSS("color", "rgb(255, 255, 255)");
  await fill.click();
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(sent).toHaveCSS("background-color", "rgb(255, 237, 189)");
  await page.locator(`.ag-header-cell[col-id="${containers[2].name}::life"]`).click({ button: "right" });
  await page.getByRole("button", { name: "Pin as reference column" }).click();
  const pinnedDraft = page.locator(".ag-pinned-left-header .ag-header-group-cell").filter({ hasText: containers[2].name });
  await expect(pinnedDraft).toHaveCSS("background-color", "rgb(159, 197, 232)");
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
