import { type Locale, localePath, locales, t } from "../i18n";
import { cardPageUrl, catalog, tools, type CatalogCard } from "./catalog";
import { guideCopy, guidePageUrl, type SiteGuide } from "./guides";
import { links, SITE, VERSION } from "./links";

function mcpWebApiNode(): object {
  return {
    "@context": "https://schema.org",
    "@type": "WebAPI",
    "@id": `${SITE}/#mcp`,
    name: "TapClause Remote MCP",
    url: links.mcp,
    documentation: links.serverCard,
    subjectOf: links.skill,
    provider: { "@id": `${SITE}/#software` },
    isAccessibleForFree: true,
    areaServed: { "@type": "AdministrativeArea", name: "Hong Kong" },
    potentialAction: {
      "@type": "SearchAction",
      name: "Query Hong Kong credit-card facts via TapClause MCP",
      target: {
        "@type": "EntryPoint",
        urlTemplate: links.mcp,
        httpMethod: "POST",
        contentType: "application/json",
      },
    },
  };
}

export function homeJsonLd(locale: Locale): object[] {
  const ui = t(locale);
  const pageUrl = `${SITE}${localePath(locale)}`;
  const faqUrl = `${SITE}${localePath(locale, "/faq")}`;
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
        { "@id": `${faqUrl}#faq` },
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
    mcpWebApiNode(),
  ];
}

export function cardsIndexJsonLd(locale: Locale): object[] {
  const ui = t(locale);
  const pageUrl = `${SITE}${localePath(locale, "/cards")}`;
  const homeUrl = `${SITE}${localePath(locale)}`;
  return [
    {
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      "@id": `${pageUrl}#collection`,
      name: ui.cardsPage.metaTitle,
      description: ui.cardsPage.metaDescription,
      url: pageUrl,
      inLanguage: locale,
      isPartOf: { "@id": `${SITE}/#website` },
      mentions: { "@id": `${SITE}/#mcp` },
      mainEntity: {
        "@type": "ItemList",
        itemListElement: catalog.cards.map((card, i) => ({
          "@type": "ListItem",
          position: i + 1,
          name: `${card.issuer} ${card.name}`,
          url: cardPageUrl(locale, card.slug),
        })),
      },
    },
    mcpWebApiNode(),
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "TapClause", item: homeUrl },
        { "@type": "ListItem", position: 2, name: ui.cardsPage.eyebrow, item: pageUrl },
      ],
    },
  ];
}

export function cardDetailJsonLd(locale: Locale, card: CatalogCard): object[] {
  const ui = t(locale);
  const pageUrl = cardPageUrl(locale, card.slug);
  const indexUrl = cardPageUrl(locale);
  const homeUrl = `${SITE}${localePath(locale)}`;
  const description = ui.cardDetail.metaDescription
    .replace("{name}", card.name)
    .replace("{issuer}", card.issuer);

  return [
    {
      "@context": "https://schema.org",
      "@type": "WebPage",
      "@id": `${pageUrl}#webpage`,
      name: `${card.name} — ${ui.cardDetail.metaTitleSuffix}`,
      description,
      url: pageUrl,
      inLanguage: locale,
      dateModified: card.lastVerifiedAt,
      isPartOf: { "@id": `${SITE}/#website` },
      mainEntity: { "@id": `${pageUrl}#card` },
      mentions: { "@id": `${SITE}/#mcp` },
      encoding: {
        "@type": "MediaObject",
        encodingFormat: "text/markdown",
        contentUrl: card.mdUrl,
      },
    },
    {
      "@context": "https://schema.org",
      "@type": "PaymentCard",
      "@id": `${pageUrl}#card`,
      name: card.name,
      ...(card.aliases.length > 0 ? { alternateName: card.aliases } : {}),
      description,
      url: pageUrl,
      provider: {
        "@type": "BankOrCreditUnion",
        name: card.issuer,
      },
      areaServed: { "@type": "AdministrativeArea", name: "Hong Kong" },
      ...(card.sourceUrls.length > 0 ? { subjectOf: card.sourceUrls } : {}),
    },
    mcpWebApiNode(),
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "TapClause", item: homeUrl },
        { "@type": "ListItem", position: 2, name: ui.cardsPage.eyebrow, item: indexUrl },
        { "@type": "ListItem", position: 3, name: card.name, item: pageUrl },
      ],
    },
  ];
}

export function faqPageJsonLd(locale: Locale): object[] {
  const ui = t(locale);
  const pageUrl = `${SITE}${localePath(locale, "/faq")}`;
  const homeUrl = `${SITE}${localePath(locale)}`;
  return [
    {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      "@id": `${pageUrl}#faq`,
      name: ui.faq.metaTitle,
      description: ui.faq.metaDescription,
      url: pageUrl,
      inLanguage: locale,
      isPartOf: { "@id": `${SITE}/#website` },
      mentions: { "@id": `${SITE}/#mcp` },
      mainEntity: ui.faq.items.map((item) => ({
        "@type": "Question",
        name: item.q,
        acceptedAnswer: { "@type": "Answer", text: item.a },
      })),
    },
    mcpWebApiNode(),
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "TapClause", item: homeUrl },
        { "@type": "ListItem", position: 2, name: ui.faq.eyebrow, item: pageUrl },
      ],
    },
  ];
}

export function guidesIndexJsonLd(locale: Locale, guides: SiteGuide[]): object[] {
  const ui = t(locale);
  const indexUrl = guidePageUrl(locale);
  const homeUrl = `${SITE}${localePath(locale)}`;
  return [
    {
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      "@id": `${indexUrl}#collection`,
      name: ui.guides.metaTitle,
      description: ui.guides.metaDescription,
      url: indexUrl,
      inLanguage: locale,
      isPartOf: { "@id": `${SITE}/#website` },
      mentions: { "@id": `${SITE}/#mcp` },
      mainEntity: {
        "@type": "ItemList",
        itemListElement: guides.map((g, i) => {
          const copy = guideCopy(locale, g);
          return {
            "@type": "ListItem",
            position: i + 1,
            name: copy.title,
            description: copy.summary,
            url: guidePageUrl(locale, g.slug),
          };
        }),
      },
    },
    mcpWebApiNode(),
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "TapClause", item: homeUrl },
        { "@type": "ListItem", position: 2, name: ui.guides.eyebrow, item: indexUrl },
      ],
    },
  ];
}

export function guideJsonLd(locale: Locale, guide: SiteGuide): object[] {
  const ui = t(locale);
  const copy = guideCopy(locale, guide);
  const pageUrl = guidePageUrl(locale, guide.slug);
  const indexUrl = guidePageUrl(locale);
  const homeUrl = `${SITE}${localePath(locale)}`;

  const nodes: object[] = [
    {
      "@context": "https://schema.org",
      "@type": "TechArticle",
      "@id": `${pageUrl}#article`,
      headline: copy.title,
      description: copy.summary,
      url: pageUrl,
      dateModified: guide.last_reviewed_at,
      inLanguage: locale,
      keywords: guide.keywords,
      isPartOf: { "@id": `${SITE}/#website` },
      publisher: { "@id": `${SITE}/#software` },
      mentions: { "@id": `${SITE}/#mcp` },
      about: { "@type": "AdministrativeArea", name: "Hong Kong" },
      encoding: {
        "@type": "MediaObject",
        encodingFormat: "text/markdown",
        contentUrl: guide.url,
      },
    },
    mcpWebApiNode(),
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "TapClause", item: homeUrl },
        { "@type": "ListItem", position: 2, name: ui.guides.eyebrow, item: indexUrl },
        { "@type": "ListItem", position: 3, name: copy.title, item: pageUrl },
      ],
    },
  ];

  if (copy.faqs.length > 0) {
    nodes.push({
      "@context": "https://schema.org",
      "@type": "FAQPage",
      "@id": `${pageUrl}#faq`,
      url: `${pageUrl}#faq`,
      inLanguage: locale,
      isPartOf: { "@id": `${pageUrl}#article` },
      mainEntity: copy.faqs.map((item) => ({
        "@type": "Question",
        name: item.q,
        acceptedAnswer: { "@type": "Answer", text: item.a },
      })),
    });
  }

  return nodes;
}
