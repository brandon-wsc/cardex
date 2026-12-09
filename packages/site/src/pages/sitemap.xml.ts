import type { APIRoute } from "astro";
import { catalog } from "../data/catalog";
import { guides, latestGuideReviewDate } from "../data/guides";
import { SITE } from "../data/links";
import { localePath, locales } from "../i18n";

const homeLastmod =
  [catalog.seedAsOf, latestGuideReviewDate].filter(Boolean).sort().at(-1) ?? "";

function bilingualEntries(path: string, lastmodDate: string): string[] {
  const lastmod = lastmodDate ? `\n    <lastmod>${lastmodDate}</lastmod>` : "";
  return locales.map((locale) => {
    const alternates = locales
      .map((l) => `    <xhtml:link rel="alternate" hreflang="${l}" href="${SITE}${localePath(l, path)}"/>`)
      .concat(`    <xhtml:link rel="alternate" hreflang="x-default" href="${SITE}${localePath("zh-HK", path)}"/>`)
      .join("\n");
    return `  <url>\n    <loc>${SITE}${localePath(locale, path)}</loc>${lastmod}\n${alternates}\n  </url>`;
  });
}

export const GET: APIRoute = () => {
  const urls = [
    ...bilingualEntries("/", homeLastmod),
    ...bilingualEntries("/cards", catalog.seedAsOf),
    ...catalog.cards.flatMap((c) => bilingualEntries(c.htmlPath, c.lastVerifiedAt)),
    ...bilingualEntries("/guides", latestGuideReviewDate),
    ...guides.flatMap((g) => bilingualEntries(g.htmlPath, g.last_reviewed_at)),
    ...bilingualEntries("/faq", homeLastmod),
  ];

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${urls.join("\n")}
</urlset>
`;
  return new Response(xml, { headers: { "content-type": "application/xml; charset=utf-8" } });
};
