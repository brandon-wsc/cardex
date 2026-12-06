import type { APIRoute } from "astro";
import { llmsTxt } from "../data/llms";

export const GET: APIRoute = () =>
  new Response(llmsTxt, { headers: { "content-type": "text/plain; charset=utf-8" } });
