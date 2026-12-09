/**
 * Inventory Management 도움말 스크린샷 캡처 (한국어 + 영어)
 * 사용법: node docs/manual/retake-inventory-management.js <email> <password> [baseUrl]
 *   baseUrl 기본값: http://localhost:3001/forecast
 *
 * 읽기 전용 화면이며, 필터와 정렬만 바꿉니다.
 * 결과: public/manual/screenshots/inventory-management-0N-*.png, *-en.png
 */

const { chromium } = require("playwright");
const path = require("path");

const [,, EMAIL, PASSWORD, BASE_ARG] = process.argv;
if (!EMAIL || !PASSWORD) {
  console.error("사용법: node docs/manual/retake-inventory-management.js <email> <password> [baseUrl]");
  process.exit(1);
}
const BASE = BASE_ARG || "http://localhost:3001/forecast";
const shotDir = path.join(__dirname, "../../public/manual/screenshots");
// Wide enough for every warehouse column and the total.
const VIEWPORT = { width: 1840, height: 1000 };

async function login(page) {
  await page.goto(`${BASE}/auth/signin`, { waitUntil: "networkidle" });
  await page.fill('input[type="email"]', EMAIL);
  await page.fill('input[type="password"]', PASSWORD);
  // The Google button is also type="submit" and comes first, so name the button.
  await page.locator('button[type="submit"]').filter({ hasText: /^(Sign In|로그인)$/ }).first().click();
  await Promise.race([
    page.waitForURL((url) => !url.href.includes("/auth/"), { timeout: 30000 }),
    page.getByText(/Invalid email or password|이메일 또는 비밀번호/).waitFor({ timeout: 30000 })
      .then(() => { throw new Error("로그인 실패: 이메일 또는 비밀번호가 올바르지 않습니다."); }),
  ]);
}

async function openPage(page, lang) {
  await page.evaluate((l) => localStorage.setItem("demandpilot-locale", l), lang);
  // The app re-reads the locale from the account's saved preferences, which
  // would override localStorage. Answer that read inside this browser only,
  // and drop any write, so the account's own setting is never changed.
  await page.unroute("**/api/user/preferences").catch(() => {});
  await page.route("**/api/user/preferences", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: { success: true, data: { "app.locale": lang } } })
      : route.abort());
  await page.goto(`${BASE}/planning/inventory-management`, { waitUntil: "networkidle", timeout: 120000 });
  // The whole list is one large response; wait until it has rendered.
  await page.waitForFunction(
    () => !document.body.innerText.includes("불러오는 중...") && !document.body.innerText.includes("Loading..."),
    null,
    { timeout: 120000 },
  );
  // Hide the Next.js dev-mode indicator, which sits over the logo.
  await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
  await page.waitForTimeout(1200);
}

function panel(page) {
  return page.locator("section").filter({ has: page.locator('select[aria-label="ShipHero status"]') }).first();
}

async function selectByLabel(page, ariaLabel, optionLabel) {
  const select = page.locator(`select[aria-label="${ariaLabel}"]`);
  const options = await select.locator("option").allInnerTexts();
  const match = options.find((text) => text.trim() === optionLabel) ?? options.find((text) => text.includes(optionLabel));
  if (!match) throw new Error(`${ariaLabel}: no option "${optionLabel}" (${options.join(" | ")})`);
  await select.selectOption({ label: match.trim() });
  await page.waitForTimeout(500);
}

async function run(page, lang) {
  const sfx = lang === "en" ? "-en" : "";
  const t = (ko, en) => (lang === "en" ? en : ko);
  const shot = async (name, opts = {}) => {
    const file = path.join(shotDir, `inventory-management-${name}${sfx}.png`);
    await page.screenshot({ path: file, ...opts });
    console.log("saved", file);
  };
  const list = () => page.locator("div.overflow-auto.px-5").first();
  const listClip = async (height = 430) => {
    const box = await list().boundingBox();
    return { x: box.x, y: box.y, width: box.width, height: Math.min(box.height, height) };
  };

  // 1. Whole screen, default view (Available, sorted by SKU).
  await openPage(page, lang);
  await shot("01-overview");

  // 2. Header, status cards and filter bar.
  const root = panel(page);
  const rootBox = await root.boundingBox();
  const listBox = await list().boundingBox();
  await shot("02-top", { clip: { x: rootBox.x, y: rootBox.y, width: rootBox.width, height: listBox.y - rootBox.y } });

  // 3. Stock that ShipHero stopped updating (red figures).
  await selectByLabel(page, "ShipHero status", t("ShipHero Inactive", "ShipHero: Inactive"));
  await page.getByLabel(t("재고 있는 SKU만", "With stock only")).check();
  await page.waitForTimeout(500);
  await shot("03-shiphero-inactive", { clip: await listClip() });

  // 4. Rows whose stock comes from another SKU (blue / amber notes).
  await openPage(page, lang);
  await page.getByLabel(t("다른 SKU 재고 포함만", "Stock from another SKU only")).check();
  await page.waitForTimeout(500);
  await shot("04-other-sku", { clip: await listClip() });


  // 5. Use case: Discontinued SKUs still holding stock, largest total first.
  await openPage(page, lang);
  await selectByLabel(page, "Sales Status", "Discontinued");
  await page.getByLabel(t("재고 있는 SKU만", "With stock only")).check();
  await panel(page).getByRole("button", { name: /^(합계|Total)/ }).click();
  await page.waitForTimeout(600);
  // Clicking the far-right header scrolls the list sideways; bring the SKU back.
  await list().evaluate((element) => { element.scrollLeft = 0; });
  await page.waitForTimeout(300);
  await shot("05-discontinued");

  // 6. The On Hand / Available switch, on the same view.
  await panel(page).getByRole("button", { name: "On Hand", exact: true }).click();
  await page.waitForTimeout(500);
  const header = panel(page).locator("header");
  await shot("06-on-hand", { clip: await header.boundingBox() });
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await login(page);
  for (const lang of ["ko", "en"]) await run(page, lang);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
