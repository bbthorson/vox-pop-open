# Identity roadmap — deferred items

> **Status:** The settled parts of this roadmap have **shipped** and now live
> in [`specs/auth-architecture.md`](../auth-architecture.md):
> - **Magic-link removal** (phone-OTP-only) — done 2026-06.
> - **Phase I — log in with an existing Bluesky DID** (`DidAuthAdapter`) —
>   shipped PR #552 (2026-06-02). See auth-architecture.md § "Future Work →
>   `DidAuthAdapter`".
>
> This draft is trimmed to the **deferred** design only: Phase II
> (`@x.voxpop.audio` handles) and the org-identity question. No code on
> either until a product trigger fires; also tracked in
> `docs/tech-debt.md` § Deferred Features.

## Phase II — Vox-pop *issues* `@x.voxpop.audio` handles (long-term, infra-heavy)

Being the authority for `*.voxpop.audio` handles is a bigger commitment,
itself with two depths:

- **Handle aliasing only:** publish per-user AT-Proto handle verification
  (DNS `_atproto.<user>.voxpop.audio` TXT, or
  `https://<user>.voxpop.audio/.well-known/atproto-did`) for users who
  already have a DID elsewhere. Gives the branded handle without hosting
  identity.
- **Identity hosting:** vox-pop creates + hosts DIDs (a PDS, or at least
  `did:plc`/`did:web` issuance + somewhere the repo lives). This is
  "vox-pop becomes an identity provider" — the real infrastructure play
  (account migration, key management, availability).

**Key architectural point:** both depths still land on the same shipped
**`DidAuthAdapter`** seam — the identity is a DID; whether the handle ends in
`.bsky.social` or `.voxpop.audio` is a resolution detail. So **Phase I is
forward-compatible** with Phase II; you don't have to choose the endgame to
start.

## Organization identity — decided 2026-10-11

**Decided: an org is an AT Protocol entity.** It gets a `did:plc` minted by Antiphony
and owns the prompts posted from the org account; the creator stays the author
([`organizations.md`](../organizations.md) § 5). Members still authenticate as
themselves; nobody logs in *as* the org. Publishing as the org needs no delegated
auth, because Antiphony is the org DID's custody host and Vox Pop writes there on
the member's behalf. **(Wrong since 2026-11-02, corrected 2026-11-11:** the org's
group host mints the DID and holds its records, Antiphony holds neither, and Vox
Pop writes there as the org with a session the group host hands over, which *is*
delegated auth. See `organizations.md` § 5.**)** A Bluesky handle for the org (posting to the network from it)
would need a PDS account and stays deferred.

The options as they were weighed (kept for the record). Today orgs are a *grouping*, not an
identity: a creator's membership lives in `orgs: { orgId: role }` custom
claims; the org doesn't authenticate as itself. If/when orgs need their own
identity, the options are:

- **Org as an AT-Proto entity** — its own DID/handle (`@acme.voxpop.audio`);
  clean if orgs should *publish* as themselves. Aligns with the DID direction.
- **Org via email login** — a shareable, non-personal account authenticated
  by **email** (plausibly where the email path dropped in the magic-link
  removal re-earns its place — orgs are exactly the "not tied to one person's
  phone/Bluesky" case).
- **Status quo** — pure grouping; members authenticate individually, no org
  login.

Resolved by the decision above: the org has its own identity, but nobody
authenticates as it.

**Channels-layer corollary (decided 2026-06-22).** The settings/channels work
([`specs/channels.md`](../channels.md)) made the matching call for its own scope:
**channels are per-user for day 1; org-owned channels are deferred.** The
membership layer and the `ConnectorConfigRecord.ownerId`-as-orgId hook already
exist, so the cut is deliberate, not blocked on a primitive. The real blocker is
*publishing as the org*: AT Protocol has no delegated auth, so org-as-publisher
would require either someone logging into the org's AT Proto identity directly or
operating an org app-password service account — revisit when AT Protocol adds
delegation. This is the concrete first instance of the "Org as an AT-Proto
entity" option above.
