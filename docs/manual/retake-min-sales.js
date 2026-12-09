/**
 * Min Sales 도움말 스크린샷 캡처 (한국어 + 영어)
 * 사용법: node docs/manual/retake-min-sales.js <email> <password> [baseUrl]
 *   baseUrl 기본값: http://localhost:3001/forecast
 *
 * 읽기 전용: 폼을 채우고 미리보기만 누르며, 등록·저장·삭제 버튼은 누르지 않습니다.
 * 결과: public/manual/screenshots/min-sales-0N-*.png, *-en.png
 */

const { chromium } = require("playwright");
const path = require("path");

const [,, EMAIL, PASSWORD, BASE_ARG] = process.argv;
if (!EMAIL || !PASSWORD) {
  console.error("사용법: node docs/manual/retake-min-sales.js <email> <password> [baseUrl]");
  process.exit(1);
}
const BASE = BASE_ARG || "http://localhost:3001/forecast";
const shotDir = path.join(__dirname, "../../public/manual/screenshots");
// Wide enough for the whole registration list, Actions column included.
const VIEWPORT = { width: 1680, height: 960 };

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
  await page.goto(`${BASE}/planning/min-sales`, { waitUntil: "networkidle" });
  // Wait until the list has rows (or the empty state).
  await page.waitForFunction(() => !document.body.innerText.includes("불러오는 중...") && !document.body.innerText.includes("Loading..."), null, { timeout: 30000 });
  // Hide the Next.js dev-mode indicator, which sits over the logo.
  await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
  await page.waitForTimeout(1200);
}

/** Opens a SKU picker, types a search, and picks the first result (or the exact match). */
async function pickSku(page, picker, listId, search, exact) {
  await picker.click();
  await picker.fill(search);
  await page.waitForTimeout(1200);
  const options = page.locator(`#${listId} [role=option]`);
  await options.first().waitFor({ timeout: 15000 });
  const match = exact ? options.filter({ hasText: exact }).first() : null;
  const target = match && (await match.count()) ? match : options.first();
  const sku = (await target.locator(".font-mono").first().innerText()).trim();
  await target.dispatchEvent("mousedown");
  await page.waitForTimeout(400);
  return sku;
}

function section(page) {
  return page.locator("section").filter({ has: page.locator('[role="tablist"]') }).first();
}

async function clipOf(locator, pad = 0, maxHeight) {
  const box = await locator.boundingBox();
  const clip = { x: Math.max(0, box.x - pad), y: Math.max(0, box.y - pad), width: box.width + pad * 2, height: box.height + pad * 2 };
  if (maxHeight) clip.height = Math.min(clip.height, maxHeight);
  return clip;
}

async function run(page, lang) {
  const sfx = lang === "en" ? "-en" : "";
  const t = (ko, en) => (lang === "en" ? en : ko);
  const shot = async (name, opts = {}) => {
    const file = path.join(shotDir, `min-sales-${name}${sfx}.png`);
    await page.screenshot({ path: file, ...opts });
    console.log("saved", file);
  };

  await openPage(page, lang);
  const root = section(page);

  // 1. Whole screen, Per SKU tab.
  await shot("01-overview");

  // 2. Header + tabs + status cards (top of the panel).
  // The Colour rules panel stays mounted (hidden) ahead of this one with the
  // same classes, so pick the form that holds the SKU pickers.
  const formBlock = root.locator("div.border-b.bg-\\[\\#f8f7f4\\].px-5").filter({ has: page.locator('input[role="combobox"]') }).first();
  const rootBox = await root.boundingBox();
  const formBox = await formBlock.boundingBox();
  await shot("02-top", { clip: { x: rootBox.x, y: rootBox.y, width: rootBox.width, height: formBox.y - rootBox.y } });

  // 3. Register form with the SKU picker open.
  const pickers = formBlock.locator('input[role="combobox"]');
  await pickers.nth(0).click();
  await pickers.nth(0).fill("CA-SC-10-B-1");
  await page.waitForTimeout(1200);
  await page.waitForSelector("#min-sales-sku-list [role=option]", { timeout: 15000 });
  await shot("03-picker", { clip: { x: formBox.x, y: formBox.y, width: formBox.width, height: Math.min(380, VIEWPORT.height - formBox.y) } });
  await page.keyboard.press("Escape");

  // A new IB seat cover planned on the same SKU in BE, with a floor. Not saved.
  const ibSku = await pickSku(page, pickers.nth(0), "min-sales-sku-list", "-IB-1TO");
  await formBlock.locator('input[type="number"]').first().fill("0.5");
  const beSku = ibSku.replace(/-[A-Z]+-([A-Z0-9]+)$/, "-BE-$1");
  await pickSku(page, pickers.nth(1), "min-sales-reference-sku-list", beSku === ibSku ? "-BE-1TO" : beSku, beSku);
  await formBlock.locator('input[placeholder*="' + t("메모", "Note") + '"]').fill(t("신규 색상, 판매 이력 없음", "New colour, no history"));
  await page.mouse.click(5, 5);
  await page.waitForTimeout(400);
  await shot("04-form-filled", { clip: await clipOf(formBlock, 0) });

  // Reset the form by reloading (nothing was saved).
  await openPage(page, lang);

  // 5. Registered list with one row in edit mode.
  const root2 = section(page);
  const editBtn = root2.getByRole("button", { name: t("편집", "Edit"), exact: true }).first();
  if (await editBtn.count()) {
    await editBtn.click();
    await page.waitForTimeout(400);
  }
  const listBox = await root2.locator("div.overflow-auto.px-5:visible").first().boundingBox();
  await shot("05-list-edit", { clip: { x: listBox.x, y: listBox.y, width: listBox.width, height: Math.min(listBox.height, 330) } });

  // 6. Status filter: Min applied.
  await openPage(page, lang);
  const root3 = section(page);
  await root3.getByRole("button", { name: new RegExp(t("^최소값 적용", "^Min applied")) }).first().click();
  await page.waitForTimeout(500);
  await shot("06-filter-applied");

  // 7. Colour rules tab with a preview (preview is read-only on the server).
  await root3.getByRole("tab", { name: new RegExp(t("색상 규칙", "Colour rules")) }).click();
  await page.waitForTimeout(1500);
  await shot("07-color-rules");
  const colorForm = root3.locator("div.border-b.bg-\\[\\#f8f7f4\\].px-5").filter({ has: page.locator("select") }).first();
  await colorForm.locator("select").selectOption("SC");
  await colorForm.locator('input[aria-label="' + t("소재", "Material") + '"]').fill("10");
  await colorForm.locator('input[aria-label="' + t("신규 색상", "New colour") + '"]').fill("DB");
  await colorForm.locator('input[aria-label="' + t("기준 색상", "Reference colour") + '"]').fill("IB");
  await colorForm.locator('input[aria-label="%"]').fill("30");
  await colorForm.getByRole("button", { name: t("미리보기", "Preview"), exact: true }).click();
  await page.waitForTimeout(2500);
  await shot("08-color-preview", { clip: await clipOf(colorForm, 0) });
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await login(page);
  for (const lang of ["ko", "en"]) await run(page, lang);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
