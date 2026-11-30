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

// The next top-level declaration at column 0 ends the body. A missing end
// means the function is last in the file, which is a real body, not drift.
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
    .search(
      /^(?:export |(?:async )?function |interface |type |const |let |var )/m,
    );
  return source.slice(start, next === -1 ? source.length : start + 1 + next);
}

// A match counts only when no `//` precedes it on its line. `//` inside a
// string can sit inside a match, so this looks at the line prefix before the
// match, never at the match itself.
function codeMatches(source, regex) {
  const g = regex.global
    ? regex
    : new RegExp(regex.source, regex.flags + "g");
  return [...source.matchAll(g)].filter((m) => {
    const lineStart = source.lastIndexOf("\n", m.index) + 1;
    return !source.slice(lineStart, m.index).includes("//");
  });
}

const parseAssertion = functionBody(accessSource, accessPath, "parseAssertion");
const claimsEmail = functionBody(accessSource, accessPath, "claimsEmail");
const loadJwks = functionBody(accessSource, accessPath, "loadJwks");
const signatureValid = functionBody(accessSource, accessPath, "signatureValid");
const verifyAccessJwt = functionBody(accessSource, accessPath, "verifyAccessJwt");
const verifyWithFreshRetry = functionBody(
  accessSource,
  accessPath,
  "verifyWithFreshRetry",
);
const accessIdentity = functionBody(accessSource, accessPath, "accessIdentity");
const devIdentityAllowed = functionBody(
  indexSource,
  indexPath,
  "devIdentityAllowed",
);
const identitySource = functionBody(indexSource, indexPath, "identitySource");
const adminIdentity = functionBody(indexSource, indexPath, "adminIdentity");
const handleAdmin = functionBody(indexSource, indexPath, "handleAdmin");

// Every header/DEV_ADMIN_EMAIL read in identitySource must sit after the
// devIdentityAllowed early return. A read hoisted above it is reachable on
// a routable host — the guard must come first, lexically.
function fallbackReadsGuarded(body) {
  const guard = codeMatches(
    body,
    /if \(!devIdentityAllowed\(request, env\)\) return null;/g,
  )[0];
  if (!guard) return false;
  const reads = [
    ...codeMatches(body, /\.get\(\s*"Cf-Access-Authenticated-User-Email"/g),
    ...codeMatches(body, /\benv\.DEV_ADMIN_EMAIL\b/g),
  ];
  return reads.length > 0 && reads.every((m) => m.index > guard.index);
}

const adminCalls = codeMatches(
  handleAdmin,
  /await adminIdentity\([^)]*\)/g,
);

// A null identity is a 401, written as `{ status: 401 }` on the page path or
// as the status argument `}, 401)` to json() on the API path. A bare 401 in
// an error string is not the status.
const RESPONDS_401 = /status:\s*401|\},\s*401\s*\)/;

function callRejectsNull(body, index) {
  const lineAt = body.lastIndexOf("\n", index) + 1;
  const lineEnd = body.indexOf("\n", index);
  const line = body.slice(lineAt, lineEnd === -1 ? body.length : lineEnd);
  // The rejection is the same statement, or the next one. A 401 further down
  // the function belongs to a different branch.
  const firstSemi = body.indexOf(";", index);
  const secondSemi = firstSemi === -1 ? -1 : body.indexOf(";", firstSemi + 1);
  const after = body.slice(
    index,
    secondSemi === -1 ? body.length : secondSemi + 1,
  );
  if (line.includes("!(await adminIdentity(")) {
    return codeMatches(after, RESPONDS_401).length > 0;
  }
  const assigned = /const (\w+) = await adminIdentity\(/.exec(line);
  if (!assigned) return false;
  return codeMatches(
    after,
    new RegExp(
      `if \\(!${assigned[1]}\\)\\s*\\{?[\\s\\S]*?(?:${RESPONDS_401.source})`,
    ),
  ).length > 0;
}

const DEV_LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];

const devHostsAt = indexSource.indexOf("const DEV_HOSTS = new Set([");
if (devHostsAt < 0) {
  console.error(`DEV_HOSTS not found in ${indexPath}`);
  process.exit(2);
}
const devHostList = [
  ...indexSource
    .slice(devHostsAt, indexSource.indexOf("])", devHostsAt))
    .matchAll(/"([^"]*)"/g),
].map((m) => m[1]);

const facts = [
  {
    name: "alg-not-pinned",
    holds:
      codeMatches(parseAssertion, /header\.alg !== "RS256"/g).length > 0,
    detail:
      'parseAssertion does not reject header.alg !== "RS256". Verification is not pinned to RS256',
  },
  {
    name: "jwks-not-team-pinned",
    holds:
      codeMatches(loadJwks, /\bfetch\s*\(/g).length === 1 &&
      codeMatches(
        loadJwks,
        /fetch\(`https:\/\/\$\{team\}\/cdn-cgi\/access\/certs`\)/g,
      ).length === 1 &&
      codeMatches(loadJwks, /\biss\b/g).length === 0,
    detail:
      "loadJwks does not fetch only https://${team}/cdn-cgi/access/certs. A token iss could choose the JWKS",
  },
  {
    name: "jwks-team-not-from-env",
    holds:
      codeMatches(
        accessIdentity,
        /verifyWithFreshRetry\(assertion, env\.ACCESS_TEAM, env\.ACCESS_AUD\)/g,
      ).length === 1,
    detail:
      "accessIdentity no longer passes env.ACCESS_TEAM and env.ACCESS_AUD to verifyWithFreshRetry. The configured team is not what keys get fetched for",
  },
  {
    name: "signature-not-verified",
    holds:
      codeMatches(signatureValid, /RSASSA-PKCS1-v1_5/g).length >= 2 &&
      codeMatches(verifyAccessJwt, /signatureValid\(parsed/g).length === 1 &&
      codeMatches(verifyWithFreshRetry, /verifyAccessJwt\(assertion, jwks/g)
        .length === 1,
    detail:
      "the assertion is not run through signatureValid's RSASSA-PKCS1-v1_5 check inside verifyAccessJwt. An unsigned JWT could mint an admin identity",
  },
  {
    name: "iss-not-team-checked",
    holds:
      codeMatches(claimsEmail, /payload\.iss !== `https:\/\/\$\{opts\.team\}`/g)
        .length > 0,
    detail:
      "claimsEmail does not reject payload.iss !== `https://${opts.team}`",
  },
  {
    name: "exp-not-checked",
    holds: codeMatches(claimsEmail, /!unexpired\(payload\)/g).length > 0,
    detail: "claimsEmail does not reject an expired payload (!unexpired)",
  },
  {
    name: "aud-not-checked",
    holds:
      codeMatches(claimsEmail, /!audMatches\(payload, opts\.aud\)/g).length >
      0,
    detail:
      "claimsEmail does not reject an audience mismatch (!audMatches(payload, opts.aud))",
  },
  {
    name: "spoofable-header-in-access",
    holds:
      codeMatches(accessSource, /\.get\(\s*"Cf-Access-Authenticated-User-Email"/g)
        .length === 0,
    detail:
      "access.ts reads Cf-Access-Authenticated-User-Email. That header is attacker-controlled wherever Access does not front the request",
  },
  {
    name: "access-config-not-required",
    holds:
      codeMatches(
        accessIdentity,
        /if \(!env\.ACCESS_TEAM \|\| !env\.ACCESS_AUD\) return null;/g,
      ).length > 0,
    detail:
      "accessIdentity no longer returns null when ACCESS_TEAM or ACCESS_AUD is unset",
  },
  {
    name: "configured-source-not-access",
    holds:
      codeMatches(
        identitySource,
        /if \(env\.ACCESS_TEAM && env\.ACCESS_AUD\) \{\s*return accessIdentity\(request, env\);/g,
      ).length > 0,
    detail:
      "identitySource does not return accessIdentity(request, env) when ACCESS_TEAM and ACCESS_AUD are set",
  },
  {
    name: "header-fallback-unguarded",
    holds: fallbackReadsGuarded(identitySource),
    detail:
      "identitySource reads Cf-Access-Authenticated-User-Email or DEV_ADMIN_EMAIL before or without the !devIdentityAllowed early return",
  },
  {
    name: "dev-identity-not-explicit",
    holds:
      codeMatches(
        devIdentityAllowed,
        /if \(env\.ALLOW_DEV_IDENTITY === "true"\) return true;/g,
      ).length === 1,
    detail:
      'devIdentityAllowed no longer treats only ALLOW_DEV_IDENTITY === "true" as the explicit opt-in',
  },
  {
    name: "dev-hosts-drifted",
    holds:
      devHostList.length === DEV_LOOPBACK.length &&
      DEV_LOOPBACK.every((h) => devHostList.includes(h)) &&
      codeMatches(
        devIdentityAllowed,
        /return DEV_HOSTS\.has\(host\) \|\| host\.endsWith\("\.localhost"\);/g,
      ).length === 1,
    detail:
      'devIdentityAllowed no longer allows only localhost, 127.0.0.1, [::1], and *.localhost',
  },
  {
    name: "admin-email-not-enforced",
    holds:
      codeMatches(adminIdentity, /env\.ADMIN_EMAIL && email !== env\.ADMIN_EMAIL/g)
        .length > 0,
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
    holds: codeMatches(wranglerSource, /"workers_dev"\s*:\s*false/g).length > 0,
    detail:
      'wrangler.jsonc does not pin "workers_dev": false. A workers.dev hostname would route around Access',
  },
  {
    name: "preview-urls-not-pinned",
    holds:
      codeMatches(wranglerSource, /"preview_urls"\s*:\s*false/g).length > 0,
    detail:
      'wrangler.jsonc does not pin "preview_urls": false. A preview hostname would route around Access',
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
