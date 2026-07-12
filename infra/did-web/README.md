# `did.voxpop.audio` — the Antiphony app DID document

This is a two-file static site whose only job is to serve

```
https://did.voxpop.audio/.well-known/did.json
```

which resolves **`did:web:did.voxpop.audio`** — the *app DID* for Antiphony's
`voxpop` tenant.

## Why this exists as its own deploy

Under Antiphony's app-as-repo-owner custody model, the app DID is the
**authority segment of every post URI**:

```
at://did:web:did.voxpop.audio/dev.antiphony.audio.post/{rkey}
```

Those URIs are permanent, citable addresses. If this document stops resolving,
every Vox Pop post URI becomes unresolvable — so it is load-bearing identity
infrastructure, and it is deliberately *not* coupled to the marketing site's
build. A broken marketing deploy must not be able to take down DID resolution.

## Why not the apex (`did:web:voxpop.audio`)?

It used to be. The apex is reserved for the **account** handle
(`voxpop.audio` → `did:plc:zp6xkzxo5uzgstgiy77iiz5j`, the "Vox Pop"
organizational account), asserted via `apps/marketing/public/.well-known/
atproto-did`. A domain cannot legibly be both an app DID and an account handle:
post URIs would read as though the account authored them when the *app* is the
repo owner and the author is a separate facet on the record.

Machine-facing identity lives here; the human-facing name stays on the apex.

## One-time Cloudflare setup

1. Create a Pages project named `voxpop-did`.
2. Add `did.voxpop.audio` as a custom domain on it (Cloudflare adds the CNAME).
3. Pushes to `master` touching `infra/did-web/**` deploy via
   `.github/workflows/deploy-did-cloudflare.yml` (reuses the existing
   `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` secrets).

## Changing the app DID again

Don't, if you can avoid it. The authority is embedded in every stored
`reply.parent.uri` / `reply.root.uri` StrongRef, so a change means a data
migration across every post. See `scripts/migrate-app-did-and-author.ts` for
the one that moved us off `did:web:voxpop.audio`.
