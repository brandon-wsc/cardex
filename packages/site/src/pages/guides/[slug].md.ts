import type { APIRoute, GetStaticPaths } from "astro";
import { guideMarkdownWithMcpFooter, guides, type SiteGuide } from "../../data/guides";

export const getStaticPaths: GetStaticPaths = () =>
  guides.map((guide) => ({
    params: { slug: guide.slug },
    props: { guide },
  }));

export const GET: APIRoute = ({ props }) =>
  new Response(guideMarkdownWithMcpFooter((props as { guide: SiteGuide }).guide), {
    headers: { "content-type": "text/markdown; charset=utf-8" },
  });
