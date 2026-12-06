import type { APIRoute } from "astro";
import { catalog } from "../data/catalog";
import { guides, latestGuideReviewDate } from "../data/guides";
import { links, SITE } from "../data/links";
import { localePath, locales } from "../i18n";

const pages = ["/"];
const homeLastmod =
  [catalog.seedAsOf, latestGuideReviewDate].filter(Boolean).sort().at(-1) ?? "";

export const GET: APIRoute = () => {
  const homeUrls = pages.flatMap((path) =>
    locales.map((locale) => {
      const alternates = locales
        .map((l) => `    <xhtml:link rel="alternate" hreflang="${l}" href="${SITE}${localePath(l, path)}"/>`)
        .concat(`    <xhtml:link rel="alternate" hreflang="x-default" href="${SITE}${localePath("zh-HK", path)}"/>`)
        .join("\n");
      const lastmod = homeLastmod ? `\n    <lastmod>${homeLastmod}</lastmod>` : "";
      return `  <url>\n    <loc>${SITE}${localePath(locale, path)}</loc>${lastmod}\n${alternates}\n  </url>`;
    }),
  );

  const guidesIndexLastmod = latestGuideReviewDate ? `\n    <lastmod>${latestGuideReviewDate}</lastmod>` : "";
  const guidesIndexUrl = `  <url>\n    <loc>${links.guides}</loc>${guidesIndexLastmod}\n  </url>`;

  const guideUrls = guides.map((g) => {
    const lastmod = g.last_reviewed_at ? `\n    <lastmod>${g.last_reviewed_at}</lastmod>` : "";
    return `  <url>\n    <loc>${g.htmlUrl}</loc>${lastmod}\n  </url>`;
  });

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${[...homeUrls, guidesIndexUrl, ...guideUrls].join("\n")}
</urlset>
`;
  return new Response(xml, { headers: { "content-type": "application/xml; charset=utf-8" } });
};
