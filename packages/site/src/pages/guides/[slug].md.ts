import type { APIRoute, GetStaticPaths } from "astro";
import { guides } from "../../data/guides";

export const getStaticPaths: GetStaticPaths = () =>
  guides.map((guide) => ({
    params: { slug: guide.slug },
    props: { raw: guide.raw },
  }));

export const GET: APIRoute = ({ props }) =>
  new Response((props as { raw: string }).raw, {
    headers: { "content-type": "text/markdown; charset=utf-8" },
  });
