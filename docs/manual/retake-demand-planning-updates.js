/**
 * Demand Planning 도움말 추가 스크린샷 (한국어 + 영어)
 * 사용법: node docs/manual/retake-demand-planning-updates.js <email> <password> [baseUrl]
 *   baseUrl 기본값: http://localhost:3001/forecast
 *
 * 읽기 전용: 로그인 뒤에는 GET이 아닌 모든 /api 요청을 브라우저에서 막습니다.
 * 그래서 Sync, 수량 저장, 컬럼·언어 설정 저장이 실행될 수 없습니다.
 * Sync 확인 창은 열기만 하고 "취소"로 닫습니다.
 * 결과: public/manual/screenshots/dp-*.png, dp-*-en.png
 */

const { chromium } = require("playwright");
const path = require("path");

const [,, EMAIL, PASSWORD, BASE_ARG, ONLY] = process.argv;
if (!EMAIL || !PASSWORD) {
  console.error("사용법: node docs/manual/retake-demand-planning-updates.js <email> <password> [baseUrl]");
  process.exit(1);
}
const BASE = BASE_ARG || "http://localhost:3001/forecast";
const shotDir = path.join(__dirname, "../../public/manual/screenshots");
const VIEWPORT = { width: 1680, height: 1000 };

async function login(page) {
  await page.goto(`${BASE}/auth/signin`, { waitUntil: "networkidle" });
  await page.fill('input[type="email"]', EMAIL);
  await page.fill('input[type="password"]', PASSWORD);
  await page.locator('button[type="submit"]').filter({ hasText: /^(Sign In|로그인)$/ }).first().click();
  await Promise.race([
    page.waitForURL((url) => !url.href.includes("/auth/"), { timeout: 30000 }),
    page.getByText(/Invalid email or password|이메일 또는 비밀번호/).waitFor({ timeout: 30000 })
      .then(() => { throw new Error("로그인 실패"); }),
  ]);
}

async function readOnly(page, lang) {
  await page.unroute("**/api/**").catch(() => {});
  await page.route("**/api/**", (route) => {
    const request = route.request();
    if (request.method() !== "GET") return route.abort();
    if (request.url().includes("/api/user/preferences")) {
      // Keep the account's saved layout; swap the language only.
      return route.fetch({ timeout: 180000 }).then(async (response) => {
        const json = await response.json().catch(() => null);
        if (json && json.data && typeof json.data === "object" && !Array.isArray(json.data)) json.data["app.locale"] = lang;
        return route.fulfill({ response, json: json ?? { success: true, data: { "app.locale": lang } } });
      }).catch(() => route.abort().catch(() => {}));
    }
    return route.continue();
  });
}

async function openPage(page, lang) {
  await page.evaluate((l) => localStorage.setItem("demandpilot-locale", l), lang);
  await readOnly(page, lang);
  await page.goto(`${BASE}/planning/dashboard-ag-grid`, { waitUntil: "domcontentloaded", timeout: 180000 });
  await page.locator(".ag-row").first().waitFor({ state: "visible", timeout: 180000 });
  await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
  await page.waitForTimeout(2500);
}

async function clipOf(locator, pad = 6, extra = {}) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("no bounding box");
  return {
    x: Math.max(0, box.x - pad),
    y: Math.max(0, box.y - pad),
    width: (extra.width ?? box.width) + pad * 2,
    height: (extra.height ?? box.height) + pad * 2,
  };
}

async function run(page, lang) {
  const sfx = lang === "en" ? "-en" : "";
  const t = (ko, en) => (lang === "en" ? en : ko);
  const shot = async (name, opts = {}) => {
    if (ONLY && !name.startsWith(ONLY)) return;
    const file = path.join(shotDir, `dp-${name}${sfx}.png`);
    await page.screenshot({ path: file, ...opts });
    console.log("saved", file);
  };

  // Wide enough that the whole toolbar fits on one line.
  await page.setViewportSize({ width: 2300, height: 1000 });
  await openPage(page, lang);
  await page.waitForTimeout(2000);
  // Blocked saves raise an error toast; it is not part of the screen.
  await page.addStyleTag({ content: "[data-sonner-toaster], [data-sonner-toast] { display: none !important; }" });

  // 4. A container header: ETA, target days, the two automatic order buttons.
  // The frozen columns take most of the width, so widen the window rather than scroll.
  await page.setViewportSize({ width: 2700, height: 1000 });
  await page.waitForTimeout(2500);
  {
    const groupCell = page.locator(".ag-header-group-cell").filter({ has: page.locator("input[type=date]") }).first();
    await groupCell.waitFor({ state: "visible" });
    const g = await groupCell.boundingBox();
    const x = Math.max(0, g.x - 4);
    await shot("container-header", { clip: { x, y: g.y - 4, width: Math.min(2700 - x, Math.max(g.width + 8, 900)), height: 290 } });
  }
  await page.setViewportSize({ width: 2300, height: 1000 });
  await page.waitForTimeout(800);

  // 6. Sync confirmation: opened, read, cancelled. Never confirmed.
  const syncButton = page.locator("button", { hasText: /^Sync$/ }).last();
  await syncButton.waitFor({ state: "visible", timeout: 180000 });
  await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Sync" && !b.disabled), null, { timeout: 180000 });
  await syncButton.click();
  const dialog = page.locator('[data-slot="alert-dialog-content"]');
  await page.waitForTimeout(1500);
  if (!(await dialog.isVisible())) {
    await page.screenshot({ path: "tmp-dp-debug.png" });
    throw new Error("Sync confirmation did not open (see tmp-dp-debug.png)");
  }
  await page.waitForTimeout(400);
  await shot("sync-confirm", { clip: await clipOf(dialog, 0) });
  await dialog.locator("button", { hasText: /^(취소|Cancel)$/ }).click();
  await dialog.waitFor({ state: "hidden" });

  // 7. Sync History.
  await page.locator("button", { hasText: /^(동기화 이력|Sync History)$/ }).first().click();
  const history = page.locator('[data-slot="dialog-content"]').last();
  await history.waitFor({ state: "visible" });
  await page.waitForTimeout(2500);
  const firstJob = history.locator("tbody tr, [role=row]").first();
  if (await firstJob.isVisible().catch(() => false)) { await firstJob.click(); await page.waitForTimeout(800); }
  // Colleagues' addresses are not for the help page.
  await page.evaluate(() => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      node.nodeValue = node.nodeValue.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "planner@example.com");
    }
  });
  await shot("sync-history", { clip: await clipOf(history, 0) });
  await page.keyboard.press("Escape");
  await history.waitFor({ state: "hidden" });

  // 1. The toolbar, left to right, with no filter left over from an earlier pass.
  {
    const clear = page.locator("button", { hasText: /필터 해제|Clear filters/ }).first();
    if (await clear.isEnabled()) { await clear.click(); await page.waitForTimeout(2500); }
  }
  const toolbar = page.locator('button[aria-label="Product category"]').locator("xpath=ancestor::div[.//button[normalize-space()='Sync']][1]");
  {
    const c = await clipOf(toolbar, 4);
    const right = await page.getByText(/^Synced /).first().boundingBox();
    // The left half is too wide to read once scaled down, so split it at the Edit menu.
    const edit = await page.locator("button", { hasText: /^(편집|Edit) ▾$/ }).first().boundingBox();
    await shot("toolbar-filters", { clip: { ...c, width: edit.x - 6 - c.x } });
    const tools = page.locator("button", { hasText: /^(계산 컬럼|Formula columns)$/ }).first();
    const toolsBox = await tools.boundingBox();
    await shot("toolbar-tools", { clip: { ...c, x: edit.x - 6, width: toolsBox.x + toolsBox.width + 6 - (edit.x - 6) } });
    await shot("toolbar-right", { clip: { ...c, x: right.x - 12, width: c.x + c.width - right.x + 12 } });
  }

  // 2. Status filter open.
  await page.locator('button[aria-label="Urgency filter"]').click();
  const statusGroup = page.locator('[role="group"][aria-label="Urgency filter"]');
  await statusGroup.waitFor({ state: "visible" });
  await page.waitForTimeout(300);
  {
    const b = await page.locator('button[aria-label="Urgency filter"]').boundingBox();
    const g = await statusGroup.boundingBox();
    const x = Math.min(b.x, g.x) - 8;
    await shot("status-filter", { clip: { x, y: b.y - 8, width: Math.max(b.x + b.width, g.x + g.width) - x + 8, height: g.y + g.height - b.y + 16 } });
  }

  // 3. Rows with the Replacing Soon mark.
  const urgencyButton = page.locator('button[aria-label="Urgency filter"]');
  for (let attempt = 0; attempt < 3 && !(await urgencyButton.innerText()).includes("Replacing Soon"); attempt += 1) {
    if (!(await statusGroup.isVisible())) await urgencyButton.click();
    await statusGroup.getByText("Replacing Soon", { exact: true }).click();
    const apply = statusGroup.getByRole("button", { name: /^(적용|Apply)$/ });
    if (await apply.count()) await apply.first().click();
    await page.keyboard.press("Escape");
    await page.waitForTimeout(1500);
  }
  if (await statusGroup.isVisible()) await urgencyButton.click();
  await page.waitForTimeout(400);
  await page.mouse.move(5, 500);
  {
    const sku = await page.locator(".ag-header-cell").filter({ hasText: "Master SKU" }).first().boundingBox();
    await shot("replacing-soon-rows", { clip: { x: 0, y: 55, width: Math.min(1100, sku.x + sku.width + 40), height: 330 } });
  }
  // Back to every row.
  const clear = page.locator("button", { hasText: /필터 해제|Clear filters/ }).first();
  if (await clear.isEnabled()) await clear.click();
  await page.waitForTimeout(1500);

  // 5. Conditional formatting panel.
  await page.getByRole("button", { name: /^(조건부 서식|Conditional formatting)$/ }).first().click();
  const cf = page.getByText(t("조건부 서식 규칙", "Conditional formatting rules"), { exact: true }).first()
    .locator("xpath=ancestor::*[self::aside or self::section or @role='dialog' or contains(@class,'fixed') or contains(@class,'absolute')][1]");
  await cf.waitFor({ state: "visible" });
  await page.waitForTimeout(400);
  {
    // The panel's own title row sits under the sticky app header; start below it.
    const c = await clipOf(cf, 0);
    const header = await page.locator("header").first().boundingBox();
    const top = header.y + header.height;
    await shot("conditional-formatting", { clip: { ...c, y: top, height: c.y + c.height - top } });
  }
  await page.getByRole("button", { name: /^(완료|Done)$/ }).last().click();
  await page.waitForTimeout(500);

  // 8. Plan tabs along the bottom, with a tab's menu open.
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.waitForTimeout(800);
  const liveTab = page.getByRole("button", { name: "Live", exact: true }).last();
  const tabBar = liveTab.locator("xpath=..");
  await shot("tabs", { clip: await clipOf(tabBar, 2, { width: 1000 }) });
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    await login(page);
    for (const lang of ["ko", "en"]) await run(page, lang);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
