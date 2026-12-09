import { NextRequest, NextResponse } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { navigationItems } from "@/components/layout/navigation-config";
import { GET } from "@/app/manual/[menuId]/route";
import { checkManualAccess } from "@/lib/manual-access";
import { MANUAL_DOC_BY_MENU_ID, SKU_FORECAST_SECTION_ANCHOR_BY_TAB } from "@/lib/manual-docs";

vi.mock("@/lib/manual-access", () => ({ checkManualAccess: vi.fn(async () => null) }));

function openHelp(menuId: string, lang: "en" | "ko") {
  return GET(new NextRequest(`http://localhost/manual/${menuId}?lang=${lang}`), {
    params: Promise.resolve({ menuId }),
  });
}

function localizedBody(html: string, lang: "ko" | "en") {
  const start = `<div class="section-wrap ${lang}-only">`;
  const end = lang === "ko" ? '<div class="section-wrap en-only">' : "</main>";
  return html.split(start)[1].split(end)[0];
}

describe("menu help", () => {
  const topics = [...navigationItems.map((item) => item.id), "settings"];
  // Registered screens the menu does not show (main-nav's navigationGroups
  // leaves them out). They keep their own guide, but the help home does not
  // list them.
  const offMenu = new Set(["products", "signals", "analytics", "purchase-orders"]);

  it.each(["ko", "en"] as const)("lists every menu and serves its own %s guide", async (lang) => {
    const overview = localizedBody(await (await openHelp("overview", lang)).text(), lang);
    for (const id of topics) {
      if (offMenu.has(id)) expect(overview, id).not.toContain(`href="./${id}?lang=${lang}"`);
      else expect(overview, id).toContain(`href="./${id}?lang=${lang}"`);
      expect(MANUAL_DOC_BY_MENU_ID[id], id).toBeDefined();
      const response = await openHelp(id, lang);
      expect(checkManualAccess).toHaveBeenLastCalledWith(id);
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain(`<html lang="${lang}">`);
      const section = localizedBody(html, lang);
      expect(section, id).toMatch(/<h2\b/);
      expect(section, id).toMatch(lang === "ko" ? /[가-힣]/ : /[a-zA-Z]{3}/);
      for (const [, anchor] of section.matchAll(/href="#([^"]+)"/g)) {
        expect(section, `${id}#${anchor}`).toContain(`id="${anchor}"`);
      }
    }
  });

  it("targets a section in the selected language for each SKU Planning tab", async () => {
    const html = await (await openHelp("sku-forecasts", "en")).text();
    for (const anchor of Object.values(SKU_FORECAST_SECTION_ANCHOR_BY_TAB)) {
      expect(html).toContain(`id="${anchor}"`);
      expect(html).toContain(`id="en-${anchor}"`);
    }
  });

  it("returns the permission response before rendering a protected topic", async () => {
    vi.mocked(checkManualAccess).mockResolvedValueOnce(new NextResponse(null, { status: 403 }));
    const response = await openHelp("inventory-management", "en");
    expect(response.status).toBe(403);
    expect(await response.text()).toBe("");
  });
});
