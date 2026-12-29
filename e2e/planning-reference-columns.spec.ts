import { expect, test } from "@playwright/test";
import { ALL_COLS, CON_SUBCOLS } from "../src/components/planning/dashboard/columns";
import { startPlanningDashboardFixture } from "./fixtures/planning-dashboard-server";

test("container references stay beside S.O.D. and reflect earlier quantity edits", async ({ page }) => {
  test.setTimeout(120000);
  const server = await startPlanningDashboardFixture();
  try {
    const containers = Array.from({ length: 13 }, (_, i) => ({
      col: i, name: i ? `TEST-${100 + i}` : "Base", container_id: i,
      eta: `2027-06-${String(i + 1).padStart(2, "0")}`, cbm_cap: 60,
      status: i ? "draft" : "baseline", categories: ["SC"],
    }));
    const sku = "CA-SC-10-F-10-TEST-1TO";
    const rows = [{ sku, category_code: "SC", sales_status: "Original", containers: {},
      total_stock: 100, west_available_stock: 100, total_30d: 30, total_avg_curr: 1, back: 0 }];
    const columnVis = Object.fromEntries([
      ...ALL_COLS.map(c => [c.id, ["sku", "sod"].includes(c.id)]),
      ...CON_SUBCOLS.map(c => ["con:" + c.id, ["inb_qty", "avail", "life", "esod"].includes(c.id)]),
    ]);
    const preferences: Record<string, unknown> = {
      "app.locale": "en",
      "planning-dashboard-column-settings": { columnVis, freezeUntil: "sod", showZeroSales: true },
    };
    const scenario = {
      id: "1", name: "Trial", is_owner: true, can_edit: true, visibility: "private",
      view_state: { ...preferences },
    };
    const writes: number[] = [];
    await page.route("**/api/**", async route => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      const ok = (data: unknown) => route.fulfill({ json: { success: true, data } });
      if (path.endsWith("/user/preferences")) {
        if (req.method() === "PUT") Object.assign(preferences, req.postDataJSON().preferences);
        return ok(preferences);
      }
      if (path.endsWith("/containers/items")) {
        writes.push(req.postDataJSON().qty);
        return ok({});
      }
      if (path.endsWith("/planning/dashboard")) return ok({ containers, rows });
      if (path.endsWith("/dashboard/container-details")) return ok({ containers, rows: [] });
      if (path.endsWith("/planning/scenarios")) return ok([scenario]);
      if (path.endsWith("/scenarios/1")) {
        if (req.method() === "PATCH") scenario.view_state = req.postDataJSON().view_state;
        return ok(scenario);
      }
      if (path.endsWith("/scenarios/1/items")) return ok({ items: [], containers: [] });
      return ok({});
    });
    await page.goto(new URL("dashboard-fixture?product=sc", server.resolvedUrls!.local[0]).href);
    const scroll = page.locator(".ag-body-horizontal-scroll-viewport");
    const scrollToEnd = () => scroll.evaluate(el => { el.scrollLeft = el.scrollWidth; });
    const header = (col: string) => page.locator(`.ag-header-cell[col-id="${col}"]`);
    const pinned = (col: string) => page.locator(`.ag-pinned-left-cols-container [row-id="${sku}"] [col-id="${col}"]`);
    const toggle = async (col: string, action: "Pin as" | "Unpin") => {
      await header(col).click({ button: "right" });
      await page.getByRole("button", { name: action + " reference column", exact: true }).click();
    };
    const life = "TEST-112::life";
    const qty = "TEST-112::inb_qty";
    await expect(pinned("sod")).toBeVisible({ timeout: 30000 });
    await scrollToEnd();
    await toggle(life, "Pin as");
    await expect(pinned(life)).toHaveText("88");
    const edge = await pinned("sod").evaluate(el => el.getBoundingClientRect().right);
    await toggle(qty, "Pin as");
    await expect(pinned(qty)).toBeVisible();
    await expect.poll(() => preferences["planning-dashboard-pinned-container-columns"]).toHaveLength(2);
    await page.reload();
    await expect(pinned(life)).toHaveText("88");
    await expect(pinned(qty)).toBeVisible();
    await toggle(qty, "Unpin");
    await expect(pinned(qty)).toHaveCount(0);
    await expect.poll(() => preferences["planning-dashboard-pinned-container-columns"]).toEqual(["12::life"]);
    // A tab created without pins should open without the Live tab's references.
    await page.getByRole("button", { name: "Trial", exact: true }).click();
    await expect(pinned(life)).toHaveCount(0);
    await toggle("TEST-101::avail", "Pin as");
    await expect(pinned("TEST-101::avail")).toBeVisible();
    await expect.poll(() => scenario.view_state["planning-dashboard-pinned-container-columns"]).toEqual(["1::avail"]);
    await page.getByRole("button", { name: "Live", exact: true }).click();
    await expect(pinned(life)).toHaveText("88");
    await expect(pinned("TEST-101::avail")).toHaveCount(0);
    await scrollToEnd();
    await expect(header(qty)).toBeVisible();
    await expect.poll(() => pinned(life).evaluate(el => el.getBoundingClientRect().left)).toBeCloseTo(edge, 0);
    await scroll.evaluate(el => { el.scrollLeft = 0; });
    const early = page.locator(`[row-id="${sku}"] [col-id="TEST-101::inb_qty"]`);
    await early.dblclick();
    const editor = early.getByLabel("Edit Con. Qty");
    await editor.fill("25");
    await editor.press("Enter");
    await expect(early).toHaveText("25");
    await expect.poll(() => writes).toEqual([25]);
    await expect(pinned(life)).toHaveText("113");
    await page.getByRole("button", { name: "Unpin references for TEST-112" }).click();
    await expect(pinned(life)).toHaveCount(0);
    await scrollToEnd();
    await expect(page.locator(`.ag-center-cols-container [row-id="${sku}"] [col-id="${life}"]`)).toHaveText("113");
  } finally {
    await server.close();
  }
});
