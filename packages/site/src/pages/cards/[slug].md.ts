import type { APIRoute, GetStaticPaths } from "astro";
import { cardMarkdown, catalog, type CatalogCard } from "../../data/catalog";

export const getStaticPaths: GetStaticPaths = () =>
  catalog.cards.map((card) => ({
    params: { slug: card.slug },
    props: { card },
  }));

export const GET: APIRoute = ({ props }) =>
  new Response(cardMarkdown((props as { card: CatalogCard }).card), {
    headers: { "content-type": "text/markdown; charset=utf-8" },
  });
