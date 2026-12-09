// Code Guide: Serves per-menu help documentation, gated by the same
// permission the underlying page itself requires. Replaces the old
// public/manual/*.html static files, which any visitor could load
// directly regardless of role or menu permission.

import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { checkManualAccess } from "@/lib/manual-access";
import { MANUAL_DOC_BY_MENU_ID, DEFAULT_MANUAL_MENU_ID } from "@/lib/manual-docs";
import { renderManualSectionPage, rewriteScreenshotPaths, rewriteMediaPaths } from "@/lib/manual-shell";
import { withBasePath } from "@/lib/api-path";

const CONTENT_DIR = path.join(process.cwd(), "src/content/manual");

function loadManualSection(
  sectionId: string,
  locale: "ko" | "en",
  sections: Record<string, string>,
  fallback: string,
): string {
  const overridePath = path.join(CONTENT_DIR, `${sectionId}.${locale}.html`);
  if (fs.existsSync(overridePath)) {
    return fs.readFileSync(overridePath, "utf-8");
  }
  const key = locale === "en" ? `en-${sectionId}` : sectionId;
  return sections[key] ?? fallback;
}

function appendManualSupplement(sectionId: string, locale: "ko" | "en", html: string): string {
  const supplementPath = path.join(CONTENT_DIR, `${sectionId}.supplement.${locale}.html`);
  if (!fs.existsSync(supplementPath)) return html;

  const supplement = fs.readFileSync(supplementPath, "utf-8");
  const closingSectionIndex = html.lastIndexOf("</section>");
  if (closingSectionIndex < 0) return `${html}${supplement}`;

  return `${html.slice(0, closingSectionIndex)}${supplement}${html.slice(closingSectionIndex)}`;
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ menuId: string }> }) {
  const { menuId: requestedMenuId } = await params;
  const { searchParams } = new URL(request.url);
  const locale = searchParams.get("lang") === "en" ? "en" : "ko";

  const knownEntry = MANUAL_DOC_BY_MENU_ID[requestedMenuId];
  const menuId = knownEntry ? requestedMenuId : DEFAULT_MANUAL_MENU_ID;
  const entry = knownEntry ?? MANUAL_DOC_BY_MENU_ID[DEFAULT_MANUAL_MENU_ID];

  const denied = await checkManualAccess(menuId);
  if (denied) return denied;

  const screenshotsUrl = withBasePath("/manual/screenshots");
  const mediaUrl = withBasePath("/manual/media");
  const homeHref = withBasePath("/");
  const overviewHref = withBasePath(`/manual/${DEFAULT_MANUAL_MENU_ID}?lang=${locale}`);

  const sections: Record<string, string> = JSON.parse(
    fs.readFileSync(path.join(CONTENT_DIR, "sections.json"), "utf-8"),
  );
  function sectionHtml(language: "ko" | "en") {
    const fallback = language === "en" ? "Help is unavailable." : "도움말을 불러올 수 없습니다.";
    const html = loadManualSection(entry.sectionId, language, sections, `<p>${fallback}</p>`);
    return appendManualSupplement(entry.sectionId, language, html);
  }

  const prepare = (html: string) => rewriteMediaPaths(rewriteScreenshotPaths(html, screenshotsUrl), mediaUrl);

  const html = renderManualSectionPage({
    koHtml: prepare(sectionHtml("ko")),
    enHtml: prepare(sectionHtml("en")),
    initialLocale: locale,
    homeHref,
    overviewHref,
    isOverview: menuId === DEFAULT_MANUAL_MENU_ID,
  });

  return new NextResponse(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}
