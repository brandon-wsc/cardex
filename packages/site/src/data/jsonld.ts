import { type Locale, localePath, locales, t } from "../i18n";
import { tools } from "./catalog";
import type { SiteGuide } from "./guides";
import { links, SITE, VERSION } from "./links";

export function homeJsonLd(locale: Locale): object[] {
  const ui = t(locale);
  const pageUrl = `${SITE}${localePath(locale)}`;
  return [
    {
      "@context": "https://schema.org",
      "@type": "WebSite",
      "@id": `${SITE}/#website`,
      name: "TapClause",
      url: `${SITE}/`,
      inLanguage: [...locales],
      about: { "@id": `${SITE}/#software` },
      hasPart: [
        { "@id": `${SITE}/#software` },
        { "@id": `${SITE}/#mcp` },
        { "@id": `${pageUrl}#faq` },
      ],
    },
    {
      "@context": "https://schema.org",
      "@type": ["SoftwareApplication", "SoftwareSourceCode"],
      "@id": `${SITE}/#software`,
      name: "TapClause",
      url: pageUrl,
      description: ui.meta.description,
      applicationCategory: "FinanceApplication",
      operatingSystem: "Any (AI assistant with skill or MCP support)",
      softwareVersion: VERSION,
      isAccessibleForFree: true,
      offers: {
        "@type": "Offer",
        price: "0",
        priceCurrency: "HKD",
      },
      inLanguage: [...locales],
      license: "https://opensource.org/licenses/MIT",
      codeRepository: links.github,
      sameAs: [links.github],
      areaServed: { "@type": "AdministrativeArea", name: "Hong Kong" },
      keywords: [
        "Hong Kong credit cards",
        "credit card rebate",
        "MCP server",
        "Agent Skill",
        "香港信用卡",
        "信用卡回贈",
        "跨境港幣交易費",
      ],
      featureList: tools.map((tool) => tool.name),
    },
    {
      "@context": "https://schema.org",
      "@type": "WebAPI",
      "@id": `${SITE}/#mcp`,
      name: "TapClause Remote MCP",
      url: links.mcp,
      documentation: links.skill,
      provider: { "@id": `${SITE}/#software` },
      isAccessibleForFree: true,
      areaServed: { "@type": "AdministrativeArea", name: "Hong Kong" },
    },
    {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      "@id": `${pageUrl}#faq`,
      url: `${pageUrl}#faq`,
      inLanguage: locale,
      isPartOf: { "@id": `${SITE}/#website` },
      mainEntity: ui.faq.items.map((item) => ({
        "@type": "Question",
        name: item.q,
        acceptedAnswer: { "@type": "Answer", text: item.a },
      })),
    },
  ];
}

export function guidesIndexJsonLd(guides: SiteGuide[]): object[] {
  return [
    {
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      "@id": `${links.guides}#collection`,
      name: "Hong Kong Credit-Card Guides — TapClause",
      url: links.guides,
      inLanguage: "en",
      isPartOf: { "@id": `${SITE}/#website` },
      mainEntity: {
        "@type": "ItemList",
        itemListElement: guides.map((g, i) => ({
          "@type": "ListItem",
          position: i + 1,
          name: g.title,
          description: g.summary,
          url: g.htmlUrl,
        })),
      },
    },
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "TapClause", item: `${SITE}/` },
        { "@type": "ListItem", position: 2, name: "Guides", item: links.guides },
      ],
    },
  ];
}

export function guideJsonLd(guide: SiteGuide): object[] {
  return [
    {
      "@context": "https://schema.org",
      "@type": "TechArticle",
      "@id": `${guide.htmlUrl}#article`,
      headline: guide.title,
      description: guide.summary,
      url: guide.htmlUrl,
      dateModified: guide.last_reviewed_at,
      inLanguage: "en",
      keywords: guide.keywords,
      isPartOf: { "@id": `${SITE}/#website` },
      publisher: { "@id": `${SITE}/#software` },
      about: { "@type": "AdministrativeArea", name: "Hong Kong" },
      encoding: {
        "@type": "MediaObject",
        encodingFormat: "text/markdown",
        contentUrl: guide.url,
      },
    },
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "TapClause", item: `${SITE}/` },
        { "@type": "ListItem", position: 2, name: "Guides", item: links.guides },
        { "@type": "ListItem", position: 3, name: guide.title, item: guide.htmlUrl },
      ],
    },
  ];
}
