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
organizational account), asserted via `apps/public/public/.well-known/atproto-did`. A domain cannot legibly be both an app DID and an account handle:
post URIs would read as though the account authored them when the *app* is the
repo owner and the author is a separate facet on the record.

Machine-facing identity lives here; the human-facing name stays on the apex.

## One-time Cloudflare setup

1. Create a Pages project named `vox-pop-did` (its `pages.dev` subdomain is `voxpop-did`; the project name is what `wrangler pages deploy` takes).
2. Add `did.voxpop.audio` as a custom domain on it (Cloudflare adds the CNAME).
3. Pushes to `master` touching `infra/did-web/**` deploy via
   `.github/workflows/deploy-did-cloudflare.yml` (reuses the existing
   `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` secrets).

## Changing the app DID again

Don't, if you can avoid it. The authority is embedded in every stored
`reply.parent.uri` / `reply.root.uri` StrongRef, so a change means a data
migration across every post. See `scripts/migrate-app-did-and-author.ts` for
the one that moved us off `did:web:voxpop.audio`.

## Antiphony is not a PDS, and this document no longer says it is

The `service` block declares:

```json
{ "id": "#atproto_space_host", "type": "AtprotoSpaceHost",
  "serviceEndpoint": "https://api.antiphony.dev" }
```

### What it used to say, and why that was wrong

Until 2026-08-21 the entry was `#atproto_pds` /
`AtprotoPersonalDataServer` — a promise to serve `com.atproto.repo.*` and
`com.atproto.sync.*` over signed MST commits, and to emit to the firehose.
Antiphony does none of that. Probed against the live service on 2026-08-20,
while it was up and serving its own namespace (`dev.antiphony.audio.getPost`
→ 401, i.e. present and demanding auth):

| | |
|---|---|
| `com.atproto.server.describeServer` | 404 |
| `com.atproto.repo.describeRepo` | 404 |
| `com.atproto.sync.getLatestCommit` | 404 |
| `com.atproto.sync.listRepos` | 404 |

That is consistent with the "unsigned-repo gap" in `atproto-authority-model.md`:
there are no signed commits to serve, so the sync surface could not be honoured
even if the routes existed.

The claim was false, and we could not drop it: Antiphony's own deploy gate
(`validate-pins.ts`, gated on `ANTIPHONY_PDS_HOST`) required every tenant to
name it as their PDS in order to deploy. The wrong claim was load-bearing for
reasons that had nothing to do with whether it was accurate — which is the
defect [antiphony#115](https://github.com/bbthorson/antiphony/issues/115)
reported.

### What replaced it

`#atproto_space_host` — from atproto's permissioned-data work ("spaces": alpha
since 2026-08-21, public beta from 2026-12-01) — names the host serving a space authority's repos. That describes what
Antiphony is: custody and processing, no public sync surface. Antiphony's custody
check now accepts it and *prefers* it, mirroring the protocol's own rule that
`#atproto_pds` is the fallback when no space host is published. See
`specs/tenant-onboarding.md` and the 2026-08-21 update in
`specs/atproto-authority-model.md`, both upstream.

Two things this deliberately is **not**:

- **Not, by itself, an adoption of atproto spaces.** The entry is a truthful name
  for a custody endpoint that already existed. Spaces were adopted separately
  (2026-10-11): each prompt's replies live in a space under the prompt's authority,
  this DID for personal prompts (`specs/organizations.md` § 5).
- **Not a bespoke type.** A vendor entry (`#antiphony_host`) was considered and
  rejected upstream: it would be repointable at nothing, narrowing the exit hatch
  from "any host that speaks a standard entry" to "any host implementing
  Antiphony's interface" — a set with one member — which guts the
  exit-sovereignty argument that chose `did:web` over `did:plc`. A standard entry
  keeps that argument intact.

**On the `type` string.** DID Core requires every service entry to carry one, but
the spaces proposal specifies this entry *by `id`* and pins no type — and
Antiphony matches on the `id` fragment for exactly that reason. `AtprotoSpaceHost`
is our analogue of `AtprotoPersonalDataServer`, chosen so the document stays
schema-valid; the `id` is the load-bearing half. Revisit it if atproto ever
standardises a value.

### Migrating this entry again

A document carrying both entries resolves to the space host, so the safe order is
always: publish the new entry alongside the old, deploy Antiphony, then remove
the old one. That is *not* what this change did — it swapped the entry outright,
which is only safe because the deployed Antiphony already accepts the space host.
A cutover in the other direction (or against an older deploy) fails
`validate-pins.ts` **closed** and takes the whole post plane down with it.

## The signing key (`verificationMethod`)

For most of its life this document was a *pointer*: a custody endpoint naming
Antiphony as custodian, and nothing else. `specs/admin-dashboard.md` put
it bluntly — "a pointer, not an identity you can hold." Publishing a
`verificationMethod` makes it an identity you can hold: a public key anyone can
resolve, whose private half only the BFF has.

Two things follow from that, in order:

1. **Signed service auth to Antiphony.** Today the BFF authenticates with
   `ANTIPHONY_SERVICE_TOKEN`, a static secret that exists in full on both sides
   — so rotation is a two-service dance, and their compromise is ours. A JWT
   signed by this key replaces it, leaving Antiphony with only the public half.
   Signer: `apps/vox-pop-api/src/lib/antiphony-service-auth.ts`.
2. **Repo-level attestation, later.** The "unsigned-repo gap" deferred in
   `atproto-authority-model.md` (`bbthorson/antiphony`) closes by signing commits
   with this same key. Publishing the key now does not commit us to that.

The cheap part is that Antiphony's pinning layer **already resolves and
snapshots** each tenant's DID document at deploy time (`validate-pins.ts`, gated
on `ANTIPHONY_PDS_HOST`). That snapshot is a keystore it didn't have to build,
and verification reads it — so this adds no network I/O to Antiphony's request
path, and no runtime dependency on this Pages project.

### Minting it

```bash
node scripts/generate-app-did-key.mjs --write --secret-only \
    | npx wrangler secret put APP_DID_SIGNING_KEY --name vox-pop-api
```

Patches `public/.well-known/did.json` with the public half — that is the part
you commit — and sends the private JWK down the pipe. `--secret-only` puts the
key alone on stdout and everything human on stderr, so it is never displayed:
run it the plain way (`--write`, no pipe) and the production signing key is in
your scrollback, in any screen share, and in the context of any agent reading
that terminal, with rotation as the only remedy.

The secret lives in the **Worker**, not Secret Manager — the BFF has been a
Cloudflare Worker since Phase D (`apps/vox-pop-api/wrangler.jsonc` lists the
others). Check `npx wrangler whoami` first: the pipe means a downstream failure
loses the key with nothing to recover, though re-running is safe, since
`--write` replaces the entry with the same `id` rather than appending a second.

It is never written to disk. The script's header carries the full rationale for P-256
(short version: an AT Protocol DID document admits only secp256k1 and P-256, and
P-256 is what Cloudflare Workers' WebCrypto does natively — which is where
Antiphony verifies).

### Rollout is additive

Antiphony can't verify anything until its side ships, so the signed token rides
**alongside** the bearer in `X-Antiphony-Service-Auth`. An Antiphony that
doesn't know the header ignores it. Once it verifies, flip the credential to the
JWT and retire `ANTIPHONY_SERVICE_TOKEN`. At no point do both sides have to
deploy together — that's the whole reason for the extra header rather than
overloading `Authorization` from day one.

What Antiphony needs, on its side:

- Accept `X-Antiphony-Service-Auth`; decode the header's `kid` and the payload's
  `iss`.
- Resolve `iss` to a tenant through the **existing** `ANTIPHONY_APP_DIDS` pin —
  which preserves the `service-auth.md` invariant that `originAppId` comes from
  the credential and never from the request. It arguably tightens it: the pin is
  already the tenant registry.
- Select the `verificationMethod` by `kid` from the snapshotted document, decode
  the multibase (`z` → base58btc → drop the 2-byte `p256-pub` multicodec prefix
  → 33-byte compressed point), and verify ES256.
- Check `aud` matches **its own DID** (`did:web:api.antiphony.dev`), not its
  origin URL. An audience naming an address rather than an identity binds the
  token to wherever traffic happens to point, which is the thing the claim
  exists to prevent.
- Check the operation claim. Exactly one of two is present, and which one is not
  cosmetic:
  - `lxm` — an NSID, on XRPC calls only. This is atproto's claim, holding what
    atproto defines it to hold.
  - `op` — `"<METHOD> <path>"`, on our REST calls, which have no NSID. It is
    deliberately *not* `lxm`: a spec-aware reader would parse `"POST /api/v1/posts"`
    as a lexicon method and be wrong. The path is the **endpoint only** — no
    query string. `op` binds what is being called, not what it is being called
    with, and a cursor in the claim would make every page of a list a distinct
    operation that no verifier could match.

Note that this scheme is atproto-*shaped* but is not AT Protocol service auth,
and shouldn't be implemented from that spec. It is ours, between two services we
both operate; the shape is borrowed because it is a good one, not because
anything downstream will interoperate with it.

### Rotation

Antiphony treats any observed change to the resolved document as an explicit
re-keying event that must be acknowledged, never silently absorbed (the
pinning-layer contract in `atproto-authority-model.md`). So: publish the new
`verificationMethod` alongside the old, acknowledge the drift upstream, flip the
signer, then drop the old entry. `verificationMethod` is an array and the signer
stamps `kid` precisely so that window is resolvable.

**Do not drop the `service` block to make room for any of this.** It is what
Antiphony's deploy gate checks, and boot is fail-closed — a document with no
custody endpoint takes the service down. See "Antiphony is not a PDS" above for
what the entry says now and how to change it safely. The `did:web` identifier
itself is separate and stays regardless: it is the exit-sovereignty mechanism
that justified `did:web` over `did:plc` in the first place.
