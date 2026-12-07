import { expect } from "vitest";

export const CURSOR_CALLBACK =
  "https://www.cursor.com/agents/mcp/oauth/callback";

export type WorkerCall = (
  path: string,
  init?: RequestInit,
  over?: object,
  host?: string,
) => Promise<Response>;

export const b64url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

export async function makePkce(): Promise<{
  verifier: string;
  challenge: string;
}> {
  const verifier =
    "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk_extra_entropy";
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
  );
  return { verifier, challenge: b64url(digest) };
}

export function extractTx(html: string): string {
  const match = html.match(/name="tx"\s+value="([^"]+)"/);
  expect(match).not.toBeNull();
  return match![1];
}

interface FlowOpts {
  clientId?: string;
  redirectUri?: string;
  state?: string;
  ip?: string;
  host?: string;
  over?: object;
}

export function maintainerOAuthFlow(
  call: WorkerCall,
  ctx: { maintainerToken: string; host: string },
) {
  async function authorizeAndGetCode(
    opts: FlowOpts & { challenge: string },
  ): Promise<string> {
    const {
      clientId = "cursor-client-1",
      redirectUri = CURSOR_CALLBACK,
      state = "st-123",
      ip = "198.51.100.1",
      host,
      over,
      challenge,
    } = opts;
    const params = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state,
    });
    const getRes = await call(
      `/authorize?${params.toString()}`,
      { headers: { "CF-Connecting-IP": ip } },
      over,
      host,
    );
    expect(getRes.status).toBe(200);
    const tx = extractTx(await getRes.text());

    const form = new URLSearchParams({
      tx,
      action: "approve",
      maintainer_token: ctx.maintainerToken,
    });
    const postRes = await call(
      "/authorize",
      {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "CF-Connecting-IP": ip,
          "Sec-Fetch-Site": "same-origin",
          Origin: `https://${host ?? ctx.host}`,
        },
        body: form.toString(),
      },
      over,
      host,
    );
    expect(postRes.status).toBe(302);
    const loc = new URL(postRes.headers.get("Location")!);
    expect(loc.origin + loc.pathname).toBe(redirectUri);
    expect(loc.searchParams.get("state")).toBe(state);
    const code = loc.searchParams.get("code");
    expect(code).toBeTruthy();
    return code!;
  }

  async function mintAccessToken(opts: FlowOpts = {}): Promise<string> {
    const { verifier, challenge } = await makePkce();
    const clientId = opts.clientId ?? "cursor-client-1";
    const code = await authorizeAndGetCode({ ...opts, clientId, challenge });
    const tokenRes = await call(
      "/token",
      {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "CF-Connecting-IP": opts.ip ?? "198.51.100.1",
        },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          client_id: clientId,
          redirect_uri: opts.redirectUri ?? CURSOR_CALLBACK,
          code_verifier: verifier,
        }).toString(),
      },
      opts.over,
      opts.host,
    );
    expect(tokenRes.status).toBe(200);
    const tokens = (await tokenRes.json()) as { access_token: string };
    return tokens.access_token;
  }

  return { authorizeAndGetCode, mintAccessToken };
}
