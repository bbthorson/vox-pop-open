---
status: active
last_validated: 2026-12-18
---

# Public API versioning and stability

How the public Vox Pop API is versioned, what counts as a breaking change, and
what CI enforces. It adopts Antiphony's
[API versioning policy](https://github.com/bbthorson/antiphony/blob/master/specs/api-versioning.md)
nearly verbatim, so a partner who uses both meets the
same rules. The reasoning is in `specs/drafts/public-api-spec.md`
§ Versioning and stability policy.

## What is versioned

**Only the public document.** `apps/vox-pop-api/openapi.public.json` is the
contract. It is filtered from the full document by
`apps/vox-pop-api/src/lib/public-openapi.ts`: the operations that accept the
`api` audience, plus operations that admit anonymous callers and are flagged
`x-voxpop-public`. Those are the key exchange, the export's download link, the
inbound webhook ingest (`ingestInboundWebhookAudio`, which authenticates with
its own webhook token rather than a bearer), and the three calls the embed
widget makes (`getPrompt`, `getPublicProfile`, `uploadPendingAudio`). For a flagged `optionalAuth()` route only the anonymous
call is covered; its first-party bearer branch is not part of the contract.

The open-source embed (`apps/embed`, with `packages/brand-ui`, published as the
one-way mirror [bbthorson/vox-pop-embed](https://github.com/bbthorson/vox-pop-embed);
see `specs/drafts/embed-open-source-mirror.md`) may name only covered paths. `apps/vox-pop-api/src/embed-public-surface.test.ts` fails the
build if its source names any other `/api/v1/` path.

Outside readers see this policy at `/developers/versioning` on apps/public
(`apps/public/src/pages/developers/versioning.astro`), because this repo is
private. Change the two together.

**The internal `apps/vox-pop-api/openapi.json` carries no stability promise.**
Its own description says so. A change to an operation outside the public
document never bumps the public version. A change inside it always gets
classified.

## Two axes, three numbers

1. **URL major (`/api/v1`).** Changes only for a break that cannot be staged in
   place. No change so far has needed it.
2. **Contract version.** `info.version` of `openapi.public.json`, in semver. It
   is defined once, as `PUBLIC_OPENAPI_INFO.version` in
   `apps/vox-pop-api/src/lib/public-openapi.ts`, and nowhere else.

Two other numbers exist and are **not** the contract version:

- `OPENAPI_INFO.info.version` in `apps/vox-pop-api/src/app.ts` versions the
  internal document. The root `GET /` service-info route returns it by import,
  not as a second literal.
- `package.json` versions track package releases.

They may differ from the contract version. Do not "fix" that.

## Classifying a change (pre-1.0)

| Change | Bump |
| :--- | :--- |
| Operation or field removed or renamed, type tightened, new required input | **minor** (breaking) |
| Same shape, different meaning (a field now reports a different value) | **minor** (breaking) |
| Operation dropped from the public document (unflagged, or `api` removed from its audiences) | **minor** (breaking) |
| New operation, new optional field, new optional input | patch |
| Operation added to the public document (flagged, or `api` added) | patch |
| Description, example or error-text clarification | patch |

A meaning-only change is the dangerous one, because it looks additive in a
diff. Antiphony's `0.4.0` is the precedent: the post view's `durationMs` began
reporting the processed audio's duration. No field moved, and it was still a
minor bump.

`0.1.1` is the worked additive case: it published the embed's three
operations and changed none that were already public, so it was a patch.
`0.2.0` is the worked narrowing: it removed fields from the published
`getPrompt` and `getPublicProfile` responses, so it was a minor bump even
though first-party callers saw no change.

**An undocumented field is not a promise.** A public response may carry fields
its published schema leaves out (`x-voxpop-public-response`,
`apps/vox-pop-api/src/lib/public-views.ts`). Removing one of those is not a
contract change. Adding one to the published schema is a patch. Outside
readers are told the same on `/developers/versioning`.

At `1.0` the contract moves to strict semver: breaking → major, with a `/v2`
path if the break cannot be staged in place.

## Stability tiers

Every operation starts as **preview**: it may break on any minor version while
the contract is `0.x`. An operation becomes **stable** only through a
deliberate decision recorded in `apps/vox-pop-api/CHANGELOG.public.md`.

## Deprecation

Mark the operation or field `deprecated: true`, send `Deprecation` and `Sunset`
headers from the route, and remove it no sooner than the next minor. Once there
are named external consumers, also wait at least 90 days. Before then, the `0.x`
rule above applies.

## Checklist for a public contract change

1. Change the route or schema.
2. Bump `PUBLIC_OPENAPI_INFO.version` per the table above.
3. Run `npm run openapi -w @vox-pop/api` and commit both regenerated documents.
4. Add an entry to `apps/vox-pop-api/CHANGELOG.public.md`, with breaking items
   marked **BREAKING**.

Raising the exact `@antiphony/shared` pin can change the public document too.
Classify that diff the same way.

## What CI enforces

The `build` job in `.github/workflows/ci.yml` runs two checks, one after the
other:

- **Check OpenAPI snapshot is current** (`npm run openapi:check`): both
  committed documents match what the code generates.
- **Check public API version was bumped** (`npm run openapi:version-check`,
  `apps/vox-pop-api/scripts/check-public-api-version.mjs`): if
  `openapi.public.json` differs from `master`'s copy, `info.version` must have
  increased and `CHANGELOG.public.md` must have an entry for it.

Run the second one locally against your fetched `origin/master`:

```bash
npm run openapi:version-check -w @vox-pop/api
```
