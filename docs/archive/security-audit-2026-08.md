---
status: archived
last_validated: 2026-09-23
---

# Dependency Audit — August 2026, re-triaged September 2026

> **Archived 2026-11-14.** Superseded by [`docs/security-log.md`](../security-log.md)
> (§ 2026-10-10 onward), which tracks the open alerts. Kept as the record of the
> August and September trees; read it for the reasoning, not for current state.

Triage of the 51 findings `npm audit` reported at the repo root on 2026-08-08
(2 critical, 26 high, 21 moderate, 2 low), **re-triaged against the tree on
2026-09-23** (36 findings — see the next section). Scope is **supply chain
only** — this is not an application security review. For the last code-level
review see
[`docs/archive/security-audit-2026-06.md`](security-audit-2026-06.md).

**Note:** `docs/` is not part of the public-mirror sync set, so this report stays
private.

---

## Re-triage — 2026-09-23 (read this first)

> **Superseded on 2026-10-10** by the Dependabot triage in
> [`docs/security-log.md`](../security-log.md) (§ 2026-10-10). That pass applied
> next actions 1–3 below (it removed `google-auth-library`, took the in-range
> fixes and moved wrangler to 4.149.0, not 4.136.3) and lists the 12 alerts
> still open, with recommended dismissal reasons. This section stays as the
> record of the 2026-09-23 tree.

**The August body below is a historical record of a different deployment.** It
was written when the BFF and telephony ran as Cloud Run containers, `apps/web`
ran on Firebase App Hosting as a Next standalone server, and `functions/` and
`firebase-admin` were in the tree. All of that is gone: every deployable is now
a Cloudflare Worker (`vox-pop-inbox` = `apps/web` via OpenNext, `vox-pop-public`,
`vox-pop-embed`, `vox-pop-api`, `vox-pop-telephony`), `firebase-admin`,
`firebase-tools` and `@google-cloud/*` have no node in `package-lock.json`, and
there is no `Dockerfile`. Read the August verdicts for their reasoning, not as
a description of what ships.

**`npm audit` on 2026-09-23 (lockfile at `09b98a0`): 36 findings — 0 critical,
14 high, 20 moderate, 2 low.** **None reaches a deployed Worker through a path
untrusted input can drive.** Every finding falls in one of four buckets:

| Bucket | Findings | Verdict |
|---|---|---|
| **`apps/mobile` build tooling** — `expo`, `@expo/*`, `metro*`, `image-size`, `xcode`, `@xmldom/xmldom` (via `plist`), `uuid` (under `xcode`), `expo-router` / `@react-navigation/core` / `query-string` / `decode-uri-component` | 19 | Not deployed. `apps/mobile` has no store build; these run on a developer machine. Deliberately **not** bumped: `.github/dependabot.yml` holds the RN/Expo ecosystem until the mobile build is finalised (see `docs/tech-debt.md` § Expo SDK 55 drift). `npm audit fix --force` proposes `expo@46`, a nine-SDK *downgrade*. |
| **Dev and build tooling** — `wrangler`, `miniflare`, `sharp` (under `miniflare`), `@cloudflare/vite-plugin`, `vitest`, `@vitest/mocker`, `@humanfs/node` (eslint), `esbuild` (under `tsup`), `postcss-selector-parser` (Tailwind 3 in `packages/design-tokens`), `svgo` (Astro build-time SVG optimisation of our own assets), `fast-uri` (`@astrojs/check`'s YAML language server), `js-yaml` | 12 | Not in any Worker bundle. `wrangler` is pinned exactly at `4.127.1` in five workspaces and kept to one hoisted copy by the #979 guard; the fix (`4.136.3`) is in-range and should move all five together, not one at a time. |
| **`next` + its pinned `postcss` 8.4.31** (`apps/web`) | 2 | Unchanged from August: build-time only, on CSS we author. Clears with Next 16 — `docs/tech-debt.md` § Next 15 → 16. |
| **Deployed, but the vulnerable call is never made** | 3 | See below. |

The three that sit in a deployed dependency graph, and why none is reachable:

- **`qs` 6.15.2** (array-limit bypass, `isBuffer` DoS — both in `parse`).
  Pulled by `twilio` (BFF `auth-otp.ts`, telephony `lib/`) and by `express`
  under `@opennextjs/aws`. The Twilio SDK uses `qs` to **stringify** outbound
  request bodies; nothing hands it an inbound query string to parse. The OpenNext
  `express` is its Node-server path, which the Cloudflare adapter does not use.
  *Inferred from the dependency paths and source, not from a bundle grep.*
- **`devalue` 5.9.0** (DoS via malformed input to `parse`) in `apps/public`.
  Astro runs `devalue.parse` server-side for Actions and server islands;
  `apps/public/src` uses neither (no `astro:actions`, no `server:defer`), and
  the React islands (`client:load`) deserialize in the browser. In-range fix
  (5.9.1) exists — take it with the next Astro patch.
- **`gaxios` 6.7.1 → `uuid`** (missing bounds check only when a caller passes
  `buf`) in the BFF. Same v4-without-`buf` reasoning as August. More useful
  finding: it arrives through **`google-auth-library@^9.15.1`, which is declared
  in `apps/vox-pop-api/package.json` and imported by nothing** — FCM access
  tokens are minted with `jose` in `apps/vox-pop-api/src/lib/google-access-token.ts`.
  Removing the dead dependency drops this row entirely. `@google/genai` carries
  its own `google-auth-library@10` / `gaxios@7`, which audit does not flag.

**What changed on the August "deferred — deployed" rows:**

| August row | Now |
|---|---|
| `sharp` 0.34.5 in `apps/web` — "reachable, the one to watch" | **Closed.** Not in the Worker bundle (libvips cannot run on workerd; `/_next/image` is served by OpenNext's Cloudflare image path), and the installed `sharp` under `next` is 0.35.4, outside the advisory range anyway. The only flagged copy is `miniflare`'s 0.35.2 — dev tooling. |
| `postcss` 8.4.31 under `next` | Unchanged — build-time only. |
| `next` as a carrier | Unchanged — carrier for `postcss`. |
| `@google-cloud/storage`, `@google-cloud/firestore`, `google-gax`, `retry-request`, `teeny-request` | **Gone** — no node in the lockfile. |
| `@hono/node-server` 1.19.14 | **Fixed** — 2.1.1, and it is the local dev server only; the deployed entry is `src/worker.ts`. |
| `astro` 5.18.2 / `@astrojs/cloudflare` | **Fixed** — Astro 7.3.2 / adapter 14.3.1 (2026-08-31). |

**Next actions, smallest first:**

1. Remove `google-auth-library` from `apps/vox-pop-api/package.json` (and
   regenerate the lockfile with `npm install`).
2. Let the in-range fixes land through Dependabot: `devalue`, `qs`, `vitest`,
   `svgo`, `js-yaml`, `fast-uri`, `@humanfs/node`. None is urgent.
3. Move `wrangler` to `4.136.3` in all five workspaces in one change.
4. The `postcss` pair closes with Next 16; the mobile bucket closes when the
   Expo SDK hold is lifted. Neither is security-motivated.

**Do not treat a non-zero `npm audit` as a regression signal.** Re-triage
against this section instead, starting with the "deployed" bucket.

---

## August 2026 record

*Everything below is the 2026-08-08 triage, kept as written. Paths such as
`.next/standalone`, `Dockerfile`, Cloud Run and `functions/` describe the
retired deployment.*

### Executive summary

**13 findings fixed** by in-range bumps (both criticals, 8 highs, 2 moderates,
1 low). **38 remain**, every one of them either dev-only tooling, `apps/mobile`
(which is not deployed), or gated behind a semver-major upgrade that is a
migration project rather than a security fix.

The three that actually mattered — the ones sitting in a request path with
untrusted input reaching them — were all in-range and are all fixed:

1. **`hono` 4.12.26 → 4.13.1.** `GHSA-8j4g-w8fx-2239` is a ReDoS in the CORS
   middleware reachable through the `Access-Control-Request-Headers` header.
   Both `apps/vox-pop-api` and `apps/telephony` mount `cors()` as their
   outermost middleware (`app.ts:2,144` and `app.ts:2,62`), so this was
   reachable by any unauthenticated preflight against either Cloud Run service.
   This is the single finding in the set with a clear pre-auth remote path.
2. **`undici` 6.27.0 → 6.28.0.** Reached through
   `@atproto/oauth-client-node` → `@atproto-labs/handle-resolver-node` →
   `@atproto-labs/fetch-node`, which is a **production** dependency of
   `apps/web`. Verified present in the deployed artifact, not just the
   dependency graph: undici's implementation is webpack-bundled into
   `.next/standalone/.next/server/chunks/2425.js`. It performs handle
   resolution and PDS fetches against user-supplied Bluesky handles, so it
   processes attacker-influenced responses. Clears the three `<6.28.0`
   advisories (retry-interceptor response desync, CRLF injection via blob body
   `type`, cookie attribute injection).
3. **`next` 15.5.19 → 15.5.23.** Clears all eight of Next's own advisories,
   including the two cache-confusion issues on request bodies
   (`GHSA-68g3-v927-f742`, `GHSA-4633-3j49-mh5q`) and the rewrite SSRF
   (`GHSA-p9j2-gv94-2wf4`).

`websocket-driver` 0.7.4 → 0.7.5 (critical) and `tar` 7.5.16 → 7.5.22
(critical) were both taken as well, though neither is meaningfully exploitable
here — see their rows.

**The one deferred item that is genuinely reachable** is `sharp` 0.34.5 in
`apps/web`. It is in the deployed standalone output and Next's Image
Optimization API runs it at request time against remote images. It needs
Next 16, and is filed in [`docs/tech-debt.md`](../tech-debt.md) accordingly.

#### What "production dependency" does not mean

`npm audit --omit=dev` reports 42 rather than 51. That number is noise: npm
counts `expo`, `react-native`, `metro`, `@expo/*` and `xcode` as production
dependencies of `apps/mobile`, which is the Phase-0 greenfield scaffold from
PR #748 and is **not deployed anywhere** — no store listing, no EAS build, no
hosted surface. 21 of the 51 findings are in that tree. They are recorded
below for completeness and otherwise ignored.

Likewise `wrangler`, `miniflare`, `firebase-tools`, `concurrently`, `esbuild`
and `@expo/cli` are developer-machine and CI tooling. `apps/public` and
`apps/embed` deploy a `workerd` bundle to Cloudflare; the `wrangler`/`miniflare`
stack builds and locally emulates that bundle but is not part of it.

---

### Method

Each finding was taken through three questions, stopping at the first "no":

1. **Does it reach a deployed artifact?** Where the dependency graph was
   ambiguous, this was resolved against the **built output**, not
   `package.json`:
   - `apps/web` — `npm run build -w @vox-pop/web`, then inspection of
     `.next/standalone/node_modules/` and `.next/standalone/.next/server/`.
   - `apps/vox-pop-api` — `npm run build`, then inspection of the esbuild
     bundle `dist/index.js`. Per `esbuild.config.mjs`, everything except
     `firebase-admin`, `pino` and `pino-pretty` is inlined; those three are
     installed into the image by the `npm ci` in the root `Dockerfile`.
2. **Is the vulnerable path reachable by untrusted input?** Most of this set is
   DoS-class (`brace-expansion`, `js-yaml`, `shell-quote`, `tar`, `nanoid`) in
   code that only ever parses our own committed files during a build.
3. **Is there an in-range fix?** Taken from `fixAvailable` in
   `npm audit --json`.

`npm audit fix --force` was **not** run. It would have pushed simultaneous
semver-major bumps across `astro`, `expo`, `react-native` and `wrangler`.

---

### Fixed in this change (13)

All in-range. No `overrides` were added; every bump is a resolution move within
existing declared ranges, plus three declared floors raised so the fixes cannot
silently regress.

| Package | Sev | Move | Deployed artifact | Verdict |
|---|---|---|---|---|
| `hono` | moderate | 4.12.26 → 4.13.1 | **BFF, telephony** (esbuild-bundled) | **Reachable pre-auth.** CORS-middleware ReDoS via `Access-Control-Request-Headers`; `cors()` is mounted on both services. Also clears the `memo()`/`hono/jsx` cross-request disclosure advisories (we render no JSX server-side, so those were inert). Floor raised to `^4.12.34`. |
| `undici` | high | 6.27.0 → 6.28.0 | **apps/web** (bundled into server chunks) | **Reachable.** `@atproto/oauth-client-node` fetches user-supplied handles/PDS hosts. Clears all three `<6.28.0` advisories. |
| `next` | high | 15.5.19 → 15.5.23 | **apps/web** | **Reachable.** Cache confusion on request bodies, rewrite SSRF, Server Action DoS. Floor raised to `^15.5.21`. |
| `websocket-driver` | **critical** | 0.7.4 → 0.7.5 | **BFF, functions** (via `firebase-admin` → `@firebase/database` → `faye-websocket`) | Not reachable — we use it as a *client* against Firebase's own RTDB endpoints, and the flaw is in server-side frame parsing. Taken anyway: one-line, critical, zero blast radius. |
| `tar` | **critical** | 7.5.16 → 7.5.22 | dev-only (`firebase-tools`, `node-gyp`) | Not reachable — only ever extracts archives npm and the Firebase CLI fetch from their own registries. Taken because it is free. |
| `brace-expansion` | high | 1.1.15 → 1.1.18, 2.1.1 → 2.1.4, 5.0.7 → 5.0.9 | build tooling (`minimatch` under eslint, glob, depcheck, `@expo/*`) | Not reachable — expands glob patterns we author in config files. Taken because it is free. |
| `js-yaml` | high | 3.14.2 → 3.15.1, 4.2.0/4.3.0 → 4.3.1 | dev-only (`depcheck`, `@istanbuljs/load-nyc-config`, `firebase-tools`, `@eslint/eslintrc`) | Not reachable — quadratic merge-key/`!!omap` blowup, and the only YAML parsed is our own committed config. |
| `nanoid` | high | 3.3.16 → 3.3.18 | build-time (under `postcss`) | Not reachable — infinite loop only when a custom generator is called with `size === 0`; postcss calls it with a fixed size for source-map IDs. |
| `shell-quote` | high | 1.8.4 → 1.9.0 | dev-only (`concurrently`) | Not reachable — `parse()` sees only the command strings written in `package.json` scripts. |
| `concurrently` | high | 9.2.3 → 9.2.4 | dev-only (root devDependency) | Same as above; this is the bump that pulls the patched `shell-quote`. |
| `ip-address` | high | 10.2.0 → 10.4.0 | dev-only (`firebase-tools` → `socks`; and `express-rate-limit` under `@modelcontextprotocol/sdk`) | Not reachable. The octal-octet SSRF matters where the parsed address gates a trust boundary; here it is the Firebase CLI's SOCKS proxy client. **Note:** `@google/genai` declares `@modelcontextprotocol/sdk` as an *optional peer*, so that arm is never installed as production. |
| `fast-uri` | high | 3.1.2 → 3.1.5 | dev-only (`ajv`) | Not reachable — host confusion in URI parsing, used by ajv for `$ref`/`$id` resolution in schemas we author. |
| `protobufjs` | moderate | 7.6.4 → 7.6.5 | **BFF, functions** (via `firebase-admin` → `@google-cloud/firestore` → `google-gax`) | Not reachable — the infinite loop is in `.proto` *option parsing*, and the only `.proto` files parsed ship inside the Google client libraries. Taken because it is in a deployed artifact and the bump is free. |
| `re2` | moderate | 1.25.0 → 1.26.1 | dev-only, optional (`firebase-tools` → `superstatic`) | Not reachable — the Firebase CLI's local static-hosting emulator. |
| `body-parser` | low | 1.20.5 → 1.20.6 | **functions** (via `firebase-functions` → `express`) | Not reachable — size enforcement is silently disabled only when the app passes an *invalid* `limit`; we never configure one, and Cloud Functions caps request size upstream. |

Incidental transitives moved by the above, all dev/optional:
`install-artifact-from-github` 1.6.0 → 1.7.0, `nan` 2.27.0 → 2.28.0,
`node-gyp` 13.0.0 → 13.0.1, and a new `node-gyp/node_modules/undici@8.10.0`.
All four are pulled in by the `re2` rebuild.

---

### Deferred — deployed, but no in-range fix (5)

These are the only deferred findings that touch something we actually ship.
Both `apps/web` items are resolved by the same upgrade.

| Package | Sev | Artifact | Verdict | Why deferred |
|---|---|---|---|---|
| `sharp` 0.34.5 | high | **apps/web** | **Reachable — the one to watch.** Present at `.next/standalone/node_modules/sharp`. `next/image` is used (`AppHeader`, `AppSidebar`, `ProfileSettings`, `AccountSettings`) with `remotePatterns` allowing `firebasestorage.googleapis.com`, so a user-uploaded avatar is decoded by libvips at request time. `GHSA-f88m-g3jw-g9cj` is four inherited libvips memory-safety CVEs. Mitigating factors: `remotePatterns` is a two-host allowlist, and the optimizer is not reachable with an arbitrary URL. | Needs `sharp ^0.35.3`, which is out of range for `next@^0.34.3`, `astro@^0.34.0` and `miniflare@^0.34.5`. Forcing it via `overrides` swaps the native libvips binary under three consumers with no test that exercises image optimization — a runtime break the build would not catch. **→ `docs/tech-debt.md`, Next 15 → 16.** |
| `postcss` 8.4.31 | high | **apps/web** | Not reachable. Traced into `.next/standalone/node_modules/next/node_modules/postcss`, but Next only runs postcss during `next build`; at request time the CSS is static. The advisories are `sourceMappingURL` path traversal reading arbitrary `.map` files from CSS *source*, which we author. Our Tailwind pipeline uses the root `postcss@8.5.25`, which is not in the affected range. | Next pins `postcss` to exactly `8.4.31` in every 15.5.x. First release with a fixed pin is `next@16.3.0` (`postcss 8.5.23`). **→ same tech-debt entry.** |
| `next` | high | **apps/web** | Next's own eight advisories are **fixed** (15.5.23). It still appears in `npm audit` solely as a carrier for the two rows above. | See above. |
| `@google-cloud/storage`, `retry-request`, `teeny-request`, `uuid` | moderate | **BFF, functions** | Not reachable. `uuid`'s `GHSA-w5hq-g745-h8pq` is a missing bounds check in v3/v5/v6 **only when a caller passes `buf`**; the Google libraries call `v4()` with no buffer. `retry-request`/`teeny-request` are flagged only as carriers of that same `uuid`. | Fix is `firebase-admin@14` / `@google-cloud/storage@5.18.3` (a *downgrade* npm proposes), both semver-major across the whole Firebase Admin surface in the BFF and `functions/`. Not worth it for an unreachable bounds check. |
| `@google-cloud/firestore`, `google-gax` | moderate | **BFF, functions** | Not reachable — carriers for the `uuid` and `retry-request` rows above. | Same: `firebase-admin@14`. |

### Deferred — deployed artifact, unreachable feature (2)

| Package | Sev | Artifact | Verdict | Why deferred |
|---|---|---|---|---|
| `@hono/node-server` 1.19.14 | moderate | **BFF, telephony** | Not reachable, twice over. `GHSA-frvp-7c67-39w9` is path traversal in `serveStatic` **on Windows** via encoded backslash. Neither service imports `serveStatic` — confirmed absent from the built bundle (`grep -c serveStatic apps/vox-pop-api/dist/index.js` → 0) — and both run `node:22-slim` Linux containers on Cloud Run. | Fix is `@hono/node-server@2.1.0`, semver-major. No reason to take the risk for a Windows-only flaw in an unused export. |
| `astro` 5.18.2, `@astrojs/cloudflare` | high | **apps/public, apps/embed** (Astro SSR runtime ships in the workerd bundle) | Mostly not reachable — checked feature by feature against `apps/public/src`, which is the one attacker-reachable surface in the set. No `define:vars` (GHSA-j687), no spread props in any `.astro` file (GHSA-jrpj, GHSA-f48w), no `transition:*` directives or `ClientRouter` (GHSA-4g3v, GHSA-7pw4), and the only named slot is a static `<slot name="head" />` in `RootLayout.astro:72` (GHSA-8hv8). **The exception:** `GHSA-2pvr-wf23-7pc7`, Host-header SSRF in the prerendered error-page fetch — `src/pages/404.astro` sets `prerender = true` under an SSR adapter, so the shape matches. Not demonstrated against our deployment. | Fix is `astro@7`, two majors up from 5.18.2, plus `@astrojs/cloudflare@14`. **→ `docs/tech-debt.md`.** |

### Deferred — dev-only / CI tooling (10)

Not an attack surface for our users. None of these run in a deployed artifact.

| Package | Sev | Where | Verdict |
|---|---|---|---|
| `wrangler`, `miniflare` | high | `apps/public`, `apps/embed` devDependencies | Local Workers emulator and deploy CLI. The deployed artifact is the `workerd` bundle they produce, not the tools themselves. Fix is `@astrojs/cloudflare@14`, semver-major. |
| `undici` 7.14.0 / 7.28.0 | high | under `miniflare` (dev) | Distinct nodes from the fixed root `undici@6.28.0`. Part of the local Workers emulator's fetch stack; never runs in production, where `workerd` provides `fetch` natively. |
| `ws` 8.18.0 | high | under `miniflare` (dev) | Same — local emulator only. |
| `esbuild` 0.27.7 | low | under `astro`, `tsup` | `GHSA-g7r4-m6w7-qqqr` is arbitrary file read **from the dev server, on Windows**. We build on macOS and Linux; the dev server is never exposed. |
| `firebase-tools` | moderate | root + `apps/web` devDependency | The CLI. Carrier for `@google-cloud/pubsub` / `gaxios` below. |
| `@google-cloud/pubsub`, `@opentelemetry/core` | moderate | under `firebase-tools` | `GHSA-8988-4f7v-96qf` is unbounded memory allocation in W3C Baggage propagation — reached only by a service *receiving* traced requests. The Firebase CLI receives none. |
| `gaxios` | moderate | under `firebase-tools` | Carrier for the `uuid` row; same v4-only reasoning. |
| `@modelcontextprotocol/sdk` | moderate | under `firebase-tools` (dev) | Carrier for `@hono/node-server`. In-range fix exists but requires the semver-major `@hono/node-server@2.x` beneath it; not worth an `override` for a Windows-only static-file flaw in a CLI. Note `@google/genai` declares this package as an **optional peer**, so it is never installed on the production side despite `@google/genai` being a BFF and `functions/` dependency. |
| `firebase-admin` (as a direct root devDependency) | moderate | root devDependency, `apps/web` devDependency | Used by seed/test scripts. The deployed copies are covered in the "deployed" table above. |

### Deferred — `apps/mobile`, not deployed (21)

`apps/mobile` is the Phase-0 greenfield scaffold (PR #748). There is no build
of it in anyone's hands. All 21 are Expo/React Native **build tooling** —
Metro, the prebuild config plugins, the Xcode project writer — which run on a
developer machine, not on a device, and would not be an attack surface even if
the app shipped.

`expo` (high), `@expo/cli` (high), `@expo/metro` (high), `@expo/metro-config`
(high), `@expo/config` (moderate), `@expo/config-plugins` (moderate),
`@expo/local-build-cache-provider` (moderate), `@expo/prebuild-config`
(moderate), `react-native` (high), `@react-native/community-cli-plugin` (high),
`metro` (high), `metro-config` (high), `metro-transform-worker` (high),
`image-size` (high), `xcode` (moderate).

Two notes:

- `@expo/prebuild-config` has an in-range fix and was **left alone
  deliberately**. Touching the Expo tree risks disturbing the deliberate React
  pin (`apps/mobile` pins `react@19.2.0` against the root's 19.2.4, forced into
  a single copy by the `resolveRequest` hook in `metro.config.js`). That is
  documented as expected in the `Expo doctor (mobile)` step of
  `.github/workflows/ci.yml`, whose baseline is "18/19 checks passed". A
  security bump is not the change that should disturb it.
- `image-size`'s infinite-loop DoS (`GHSA-w3rx-r6r6-pgpr`) is reached by Metro
  when it measures image assets **in our own repo** at bundle time.

The remaining Expo-tree rows are transitive carriers of the above
(`brace-expansion` under `@expo/*` was fixed regardless, since it is shared
with the root).

---

### What was deliberately not done

- **`npm audit fix --force`.** Would have bumped `astro` 5 → 7, `expo`,
  `react-native` 0.83 → 0.72 (a *downgrade*), and `wrangler` in one commit.
- **No `overrides` block was added.** Every fix here is a resolution move
  inside an existing range, so the change is reviewable as a lockfile diff and
  reversible with `git revert`. The two candidates for an override —
  Next's pinned `postcss`, and `sharp` — were both rejected: the first because
  it is unreachable, the second because forcing a native binary under three
  consumers is exactly the kind of change a green build does not validate.
- **The duplicate React was not touched** (see the note in the mobile section).

---

### Verification

Run against the final state of the branch. These are the four CI runs, plus the
web build, plus a live stack check because the `hono` bump sits in the BFF's
request path.

| Command | Result |
|---|---|
| `npm run lint` | pass |
| `npm run typecheck` | pass |
| `npm run test` | pass — 1,869 tests across 12 workspace suites, 0 failures |
| `npm run openapi:check -w @vox-pop/api` | pass — no snapshot drift from `hono@4.13.1` |
| `npm run build -w @vox-pop/web` | pass on `next@15.5.23` |
| `npm run dev:stack` + `curl -X POST localhost:3000/api/auth/dev-login` | see § Live stack below |

Nothing was backed out. Every bump attempted is in the final diff.

#### Live stack

The `hono` bump changes the CORS middleware the BFF mounts on every route, and
the `undici` bump sits under `apps/web`'s atproto OAuth client, so tests alone
were not treated as sufficient. Run against `npm run dev:stack` (preflight
clean: Node 22.22.3, Java 25, ports free):

- `GET :8091/health` → `{"ok":true,...}`.
- **CORS preflight, the exact path `GHSA-8j4g-w8fx-2239` sits in** —
  `OPTIONS /api/v1/prompts` with `Origin: http://localhost:3000` and
  `Access-Control-Request-Headers: authorization,content-type` → `204`, with
  `access-control-allow-origin`, `-allow-credentials: true`, and
  `vary: Origin, Access-Control-Request-Headers` all correct. `hono@4.13.1`
  did not change the emitted preflight.
- `POST :3000/api/auth/dev-login` → `200`, minting the BFF-signed EdDSA
  `__session` JWT plus `vp_refresh` and `vp_browser_token`.
- `GET :3000/inbox` with that cookie → `200`, 124 KB of rendered dashboard.
- Dashboard driven in a browser: dev-login → inbox renders with sidebar and
  seeded prompt data. Cross-origin browser → BFF calls all succeed —
  `GET :8091/api/v1/users/me` → `200` (twice), `POST :8091/api/v1/users/badges/read`
  → `200`. The one console error is the pre-login `users/me` → `401` on the
  dev-login page, which is expected and precedes the successful calls.

---

### Residual

`npm audit` reports **38** after this change (0 critical, 19 high, 18 moderate,
1 low). That number will not reach zero without the two migrations filed in
[`docs/tech-debt.md`](../tech-debt.md), and even then `apps/mobile` keeps the
count in the twenties until the Expo tree moves. **Do not treat a non-zero
`npm audit` here as a regression signal** — re-triage against this document
instead. The rows to re-check when anything moves are the five in
§ Deferred — deployed, and `sharp` first among them.
