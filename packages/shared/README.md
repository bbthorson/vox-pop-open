# @vox-pop/shared

> Shared type definitions, Zod schemas, auth token codecs, and validation codecs shared across every tier in this monorepo — `apps/vox-pop-api`, `apps/web`, `apps/public`, `apps/mobile`, and `apps/telephony`.
>
> **License:** MIT. **Status:** Stable workspace contracts package.

---

## What lives here

### `types/records.ts`
Database document and storage schemas (users, channels, screening rules, organizations, connector configs, enrichments).

### `types/views.ts`
Hydrated client-facing presentation schemas. A `View` carries the underlying record plus author, stats, and viewer-scoped state.

### `types/audio.ts`
Antiphony post schemas (`AudioPostRecord`, `AudioPostView`, embeds, and transcripts) mirroring the platform contract.

### `api-codecs.ts`
Zod request and response codecs for API endpoints. Single source of truth for payload validation consumed by both server route handlers and client callers.

### `auth-tokens.ts`
Session policies, token claim schemas, audience definitions, and duration constants.

### `errors.ts`
Typed `ServiceError` subclasses (`NotFoundError`, `ForbiddenError`, `ConflictError`, `ValidationError`).

### `utils/`
Pure projection and utility functions (date helpers, phone formatters, sanitization). Zero I/O.

### Cross-client product decisions

A handful of modules under `types/` hold no schema at all. They are **product
decisions that more than one client has to agree on**, and they live here for
one reason: `apps/mobile` cannot import from `apps/web` (nor should it — that
inverts the dependency graph), while `@vox-pop/shared/types/*` is explicitly
importable under mobile's import firewall. Anything the two apps would
otherwise each decide for themselves ends up as two answers, and only one of
them stays right.

| Module | The decision |
|---|---|
| `types/settings.ts` | The settings IA — which sections exist, their order, their route segments, and the profile form's limits. |
| `types/replies.ts` | The inbox view filter, and its collapse onto the BFF's `status` × `readStatus` pair. |
| `types/people.ts` | Person label precedence and the Relationships sort options. |
| `types/voicemail.ts` | Which prompt telephony plays: pinned first, newest live as the fallback. |
| `types/prompt-share.ts` | The public capture link (`/@handle/promptId`), the embed snippet, and the share sheet's copy. |
| `types/envelope.ts` | Unwrapping the API response envelope, and what each malformed shape means. |
| `types/channels.ts` | The channel descriptor list the API and every client render from. |

**The pattern when you find a second copy of one of these.** Move it here,
leave a re-export behind at the old path so existing call sites keep working
(`apps/web/src/lib/person-label.ts` and `config/dashboard-controls.ts` are the
worked examples), and keep the *transport* with each client. The split runs
where the platforms genuinely differ: `prompt-share.ts` owns every string in a
share sheet and neither `navigator.share` nor React Native's `Share`;
`envelope.ts` owns the four failure modes and neither app's `ApiError`. Add new
entry points to `tsdown.config.ts` — a module that isn't listed there builds
nothing and fails at the consumer.

---

## Rules

1. **Zero Runtime Dependencies on Frameworks or Databases**: No dependencies on Next.js, Hono, React, or database drivers. Portable TypeScript + Zod only.
2. **Records vs. Views vs. Codecs Separation**: Stored records, hydrated response views, and wire codecs represent distinct contracts.
3. **Strict Schema Evolution**: Widening schemas with `.optional()` / `.default()` ensures forward compatibility across all clients.

---

## Relation to `@antiphony/shared`

- **`@antiphony/shared` (upstream on npm)**: The published open-core protocol and AT Protocol lexicon contracts defined in `bbthorson/antiphony`.
- **`@vox-pop/shared` (this package)**: Workspace-local contracts carrying app-layer schemas and view compositions on top of the platform protocol.
