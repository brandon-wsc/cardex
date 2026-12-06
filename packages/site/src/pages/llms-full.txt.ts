import type { APIRoute } from "astro";
import { llmsFullTxt } from "../data/llms";

export const GET: APIRoute = () =>
  new Response(llmsFullTxt, { headers: { "content-type": "text/plain; charset=utf-8" } });
