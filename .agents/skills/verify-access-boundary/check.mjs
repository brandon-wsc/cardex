import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const accessPath = fileURLToPath(
  new URL("../../../packages/mcp-worker/src/access.ts", import.meta.url),
);
const indexPath = fileURLToPath(
  new URL("../../../packages/mcp-worker/src/index.ts", import.meta.url),
);
const wranglerPath = fileURLToPath(
  new URL("../../../packages/mcp-worker/wrangler.jsonc", import.meta.url),
);

const accessSource = readFileSync(accessPath, "utf8");
const indexSource = readFileSync(indexPath, "utf8");
const wranglerSource = readFileSync(wranglerPath, "utf8");

// The next function or export at column 0 ends the body. A `function` inside
// a type (a method signature) is not a boundary. A missing end means the
// function is last in the file, which is a real body, not drift.
function functionBody(source, file, name) {
  const start = source.search(
    new RegExp(`^(?:export )?(?:async )?function ${name}\\(`, "m"),
  );
  if (start < 0) {
    console.error(`${name} not found in ${file}`);
    process.exit(2);
  }
  const next = source
    .slice(start + 1)
    .search(/^(?:export |(?:async )?function )/m);
  return source.slice(start, next === -1 ? source.length : start + 1 + next);
}

const parseAssertion = functionBody(accessSource, accessPath, "parseAssertion");
const claimsEmail = functionBody(accessSource, accessPath, "claimsEmail");
const loadJwks = functionBody(accessSource, accessPath, "loadJwks");
const accessIdentity = functionBody(accessSource, accessPath, "accessIdentity");
const devIdentityAllowed = functionBody(
  indexSource,
  indexPath,
  "devIdentityAllowed",
);
const identitySource = functionBody(indexSource, indexPath, "identitySource");
const adminIdentity = functionBody(indexSource, indexPath, "adminIdentity");
const handleAdmin = functionBody(indexSource, indexPath, "handleAdmin");

const fetches = [...accessSource.matchAll(/\bfetch\s*\(/g)];
const jwksFetches = [
  ...accessSource.matchAll(/`https:\/\/\$\{[^}`]+\}\/cdn-cgi\/access\/certs`/g),
];

function balanced(source, openAt) {
  let depth = 0;
  for (let i = openAt; i < source.length; i++) {
    const ch = source[i];
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) return source.slice(openAt, i + 1);
    }
  }
  return null;
}

// The header read and the dev gate live in one return. The read is
// reachable only when that return sits in the else of `!devIdentityAllowed`.
function headerReturnGuarded(body) {
  const headerAt = body.indexOf("Cf-Access-Authenticated-User-Email");
  if (headerAt < 0) return false;
  const returnAt = body.lastIndexOf("return", headerAt);
  if (returnAt < 0) return false;
  const paren = body.indexOf("(", returnAt);
  if (paren < 0) return false;
  const expr = balanced(body, paren);
  if (!expr) return false;
  const before = body.slice(0, returnAt);
  const guardAt = before.lastIndexOf("if (!devIdentityAllowed(request, env))");
  if (guardAt < 0) return false;
  const between = body.slice(guardAt, returnAt);
  return /return null;/.test(between) && !/\belse\b/.test(between);
}

const adminCalls = [
  ...handleAdmin.matchAll(/await adminIdentity\(([^)]*)\)/g),
];

// A null identity is a 401, written as `{ status: 401 }` on the page path or
// as the status argument `}, 401)` to json() on the API path. A bare 401 in
// an error string is not the status.
const RESPONDS_401 = /status:\s*401|\},\s*401\s*\)/;

function callRejectsNull(body, index) {
  const lineAt = body.lastIndexOf("\n", index) + 1;
  const line = body.slice(lineAt, body.indexOf("\n", index));
  // The rejection is the same statement, or the next one. A 401 further down
  // the function belongs to a different branch.
  const firstSemi = body.indexOf(";", index);
  const secondSemi = firstSemi === -1 ? -1 : body.indexOf(";", firstSemi + 1);
  const after = body.slice(index, secondSemi === -1 ? body.length : secondSemi + 1);
  if (line.includes("!(await adminIdentity(")) return RESPONDS_401.test(after);
  const assigned = /const (\w+) = await adminIdentity\(/.exec(line);
  if (!assigned) return false;
  return new RegExp(
    `if \\(!${assigned[1]}\\)\\s*\\{?[\\s\\S]*?${RESPONDS_401.source}`,
  ).test(after);
}

const DEV_LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];

const devHostsAt = indexSource.indexOf("const DEV_HOSTS = new Set([");
const devHostList =
  devHostsAt < 0
    ? []
    : [
        ...indexSource
          .slice(devHostsAt, indexSource.indexOf("])", devHostsAt))
          .matchAll(/"([^"]*)"/g),
      ].map((m) => m[1]);

// One row per locked fact. A false predicate is a named finding. A missing
// function is not a row. functionBody already exited 2.
const facts = [
  {
    name: "alg-not-pinned",
    holds: /header\.alg !== "RS256"/.test(parseAssertion),
    detail:
      'parseAssertion does not reject header.alg !== "RS256". Verification is not pinned to RS256',
  },
  {
    name: "jwks-not-team-pinned",
    holds:
      fetches.length === 1 &&
      jwksFetches.length === 1 &&
      /fetch\(`https:\/\/\$\{team\}\/cdn-cgi\/access\/certs`\)/.test(loadJwks) &&
      !/\biss\b/.test(loadJwks),
    detail:
      "loadJwks does not fetch only https://${team}/cdn-cgi/access/certs. A token iss could choose the JWKS",
  },
  {
    name: "iss-not-team-checked",
    holds: /payload\.iss !== `https:\/\/\$\{opts\.team\}`/.test(claimsEmail),
    detail:
      "claimsEmail does not reject payload.iss !== `https://${opts.team}`",
  },
  {
    name: "exp-not-checked",
    holds: /!unexpired\(payload\)/.test(claimsEmail),
    detail: "claimsEmail does not reject an expired payload (!unexpired)",
  },
  {
    name: "aud-not-checked",
    holds: /!audMatches\(payload, opts\.aud\)/.test(claimsEmail),
    detail:
      "claimsEmail does not reject an audience mismatch (!audMatches(payload, opts.aud))",
  },
  {
    name: "spoofable-header-in-access",
    holds: !/\.get\(\s*"Cf-Access-Authenticated-User-Email"/.test(accessSource),
    detail:
      "access.ts reads Cf-Access-Authenticated-User-Email. That header is attacker-controlled wherever Access does not front the request",
  },
  {
    name: "access-config-not-required",
    holds:
      /if \(!env\.ACCESS_TEAM \|\| !env\.ACCESS_AUD\) return null;/.test(
        accessIdentity,
      ),
    detail:
      "accessIdentity no longer returns null when ACCESS_TEAM or ACCESS_AUD is unset",
  },
  {
    name: "configured-source-not-access",
    holds:
      /if \(env\.ACCESS_TEAM && env\.ACCESS_AUD\) \{\s*return accessIdentity\(request, env\);/.test(
        identitySource,
      ),
    detail:
      "identitySource does not return accessIdentity(request, env) when ACCESS_TEAM and ACCESS_AUD are set",
  },
  {
    name: "header-fallback-unguarded",
    holds:
      identitySource.includes("Cf-Access-Authenticated-User-Email") &&
      identitySource.includes("env.DEV_ADMIN_EMAIL") &&
      headerReturnGuarded(identitySource),
    detail:
      "identitySource reads Cf-Access-Authenticated-User-Email or DEV_ADMIN_EMAIL outside the else of !devIdentityAllowed",
  },
  {
    name: "dev-identity-not-explicit",
    holds: /env\.ALLOW_DEV_IDENTITY === "true"/.test(devIdentityAllowed),
    detail:
      'devIdentityAllowed does not treat only ALLOW_DEV_IDENTITY === "true" as the explicit opt-in',
  },
  {
    name: "dev-hosts-drifted",
    holds:
      devHostList.length === DEV_LOOPBACK.length &&
      DEV_LOOPBACK.every((h) => devHostList.includes(h)) &&
      /host\.endsWith\("\.localhost"\)/.test(devIdentityAllowed),
    detail:
      'devIdentityAllowed no longer allows only localhost, 127.0.0.1, [::1], and *.localhost',
  },
  {
    name: "admin-email-not-enforced",
    holds:
      /env\.ADMIN_EMAIL && email !== env\.ADMIN_EMAIL/.test(adminIdentity),
    detail:
      "adminIdentity does not return null when email !== env.ADMIN_EMAIL",
  },
  {
    name: "admin-null-not-401",
    holds:
      adminCalls.length > 0 &&
      adminCalls.every((m) => callRejectsNull(handleAdmin, m.index)),
    detail:
      "a handleAdmin call to adminIdentity does not answer 401 when the result is null",
  },
  {
    name: "workers-dev-not-pinned",
    holds: /"workers_dev"\s*:\s*false/.test(wranglerSource),
    detail:
      'wrangler.jsonc does not pin "workers_dev": false. A workers.dev hostname would route around Access',
  },
];

console.log(`source: ${accessPath}`);
console.log(`source: ${indexPath}`);
console.log(
  "properties: JWT verified only against the configured team; header fallback only on dev; /admin 401s without an admin identity",
);

const failed = facts.filter((f) => !f.holds);
for (const fact of failed) console.log(`finding ${fact.name}: ${fact.detail}`);
if (failed.length === 0) {
  console.log("result: pass");
  process.exit(0);
}
console.log("result: fail");
process.exit(1);
