---
status: draft
last_validated: 2026-10-28
---

# Partner readiness

> **Status:** plan, written 2026-10-18; decisions recorded 2026-10-20 (§ 8).
> Phase 0 is done: 0.1–0.3 on 2026-10-19, 0.4 on 2026-10-20 (#1092). 2.1, the
> subprocessor page, is built and waiting on Brad's checks before it's linked
> from anything a partner signs (see 2.1). 2.3 shipped in Antiphony (contract
> 0.10.0, bbthorson/antiphony#220) and 2.4 is built on it (2026-10-28).
> Nothing else later is built.
> **Owner:** Brad. Items marked **(lawyer)** need legal review before they ship.
> **Partner** means a station, network or brand that airs or reuses listener
> audio collected through Vox Pop, as opposed to a single podcaster using it
> for their own show.

## 1. Where things stand

Each gap was checked against the tree on 2026-10-18.

| # | Gap | Risk if a partner signs today | Effort | Phase |
| --- | --- | --- | --- | --- |
| 1 | The public pages promise deletion that doesn't exist | Inaccurate claims about personal data | small | 0 |
| 2 | The security contact is a work address on another domain | Reports go to the wrong place | small | 0 |
| 3 | No release to air or reuse a listener's audio, on any channel | Broadcasting audio without a usable licence; recording notices on the phone line | small–medium | 1 |
| 4 | No subprocessor list, no DPA, no real erasure | Can't answer a partner's data questionnaire; can't honour an erasure request | medium–large | 2 |
| 5 | Dedicated hotline numbers are switched off | A partner can't have its own number | small–medium | 3 |
| 6 | No embed or white-label branding | The widget can't match a partner's brand | medium | 4 |
| 7 | Organizations scope nothing | A partner's team can't share prompts and replies | large | 5 |

**Facts behind the table:**

- **Licence (gap 3).** `apps/public/src/pages/terms.astro` says "By submitting a
  reply, you grant the creator a license to use your recording in their content
  (podcasts, videos, social media)". It has no scope, duration, edit right or
  sublicence, and it never names a partner or station.
- **Consent on each channel (gap 3):**
  - **Web:** the only legal text at submission is the phone-verification line in
    `apps/public/src/components/public/AuthGate.tsx`, which is consent to be
    *contacted*.
  - **Embed:** shows no Terms or consent text at all.
  - **Phone:** `apps/telephony/src/lib/ivr-service.ts` plays the prompt and then
    records, with no notice that the call is recorded or how the audio will be
    used.
- **Deletion (gaps 1 and 4):**
  - `POST /api/v1/me/delete` (`apps/vox-pop-api/src/adapters/inbound/rest/users-me.ts`)
    is described as "deactivate, not erase". It frees the handle and revokes
    sessions; prompts, replies, stored audio and Antiphony posts stay.
  - A listener can't delete their own reply at all. The only `DELETE` on a reply
    is `markReplyUnread`.
  - Yet the Terms say "You can delete your replies at any time" and the privacy
    page promises deletion of "your account and associated data".
- **Antiphony has no delete operation** for posts or blobs (its live OpenAPI
  document has no `DELETE`). Real erasure starts upstream.
- **Security contact (gap 2).** `docs/SECURITY.md` and
  `apps/public/public/.well-known/security.txt` both named a work address on
  another domain. Fixed 2026-10-19: both now say security@voxpop.audio.
- **Dedicated numbers (gap 5).**
  - Off on both switches: `DEDICATED_NUMBERS_ENABLED` in
    `packages/shared/types/channels.ts`, and `TELEPHONY_DEDICATED_NUMBERS_ENABLED`
    on telephony.
  - The tier side is solved: `scripts/grant-tier.mjs` grants `creator_pro`
    through the system route. `docs/features/telephony-dedicated-numbers.md`
    said nothing writes the tier; that line was stale and is corrected
    alongside this plan.
- **Branding (gap 6).** `EmbedPrompt` in `packages/brand-ui` takes no theme,
  colour or logo, and its theme is hard-coded. The phone line ends with "This
  voicemail is powered by Vox Pop."
- **Organizations (gap 7).** The org container ships. Phases 1–4 and 6 of
  [`../organizations.md`](../organizations.md) aren't built, and phase 5 is only
  built for personal prompts.

## 2. Phase 0: make what we say true (now)

Small, no legal review needed, because these only remove claims that aren't true.

**0.1 Correct the deletion wording.** In `apps/public/src/pages/terms.astro` and
`apps/public/src/pages/privacy.astro`:
- Say that deleting an account deactivates it: the profile and handle go, and
  sign-in stops working.
- Say that full erasure of recordings is available by request, and how to make
  one (an email address). Name a response time we can actually meet, such as
  30 days.
- Drop "You can delete your replies at any time through your account settings"
  until 2.4 builds it, and point to the same erasure request instead.

Done when no sentence on either page describes behaviour the code doesn't have.

**0.2 Move the security contact.**
- **Brad:** create `security@voxpop.audio` with Cloudflare Email Routing,
  forwarding to a personal inbox.
- **Claude:** update `docs/SECURITY.md` and
  `apps/public/public/.well-known/security.txt`, keeping the file's `Expires`
  under a year out.

Done when the old address appears nowhere in the repo or on the live site.

**0.3 Correct the dedicated-numbers doc.** Done in the same change as this plan.

**0.4 Deactivation archives everything** (decision 3). Today deactivating
leaves a creator's prompts public, "unlinked from a profile". Brad's decision is
that a deactivated account has no live connections. So `POST /api/v1/me/delete`
also:
- archives every prompt the user owns. An archived prompt is already a 404 to
  the public read, the embed and `upload-pending`, and closed to new replies;
- turns off anything that still routes to the account: call forwarding, a
  dedicated number, connectors and push tokens. Check each one in the code;
  don't assume.

It does not erase anything (decision 3), so this is reversible by an operator.
In the same change, update:
- the privacy and Terms wording from 0.1, which now says prompts stay
  available;
- the settings control's description in
  `apps/web/src/components/features/user/settings/AccountSettings.tsx`;
- the route's OpenAPI description, regenerating `openapi.json`.

## 3. Phase 1: consent and release (before any partner airs audio)

This is the gap that turns into exposure the moment a reply is broadcast, so it
comes before any partner work.

**1.1 The release (lawyer).** One release, used on every channel. What to bring
to the lawyer:
- **Licensee (decided, decision 1):** the creator, plus anyone the creator
  distributes through, such as their network, a station or a sponsor. The
  lawyer sets the exact scope and wording.
- **Uses:** broadcast, podcast, social, advertising? Excerpting and editing?
- **Terms:** perpetual and worldwide, no payment, attribution by first name or
  handle or none, and what happens when the listener later asks for erasure
  (2.4): pulled from future use, not from what has already aired.
- **Recording notice for the phone line:** wording that works in all-party
  consent states.
- **Minors:** an age floor for submitting.

The output is a rewritten "Your Content" section in the Terms, and a one-line
summary of the release to show at submission.

**1.2 Web and embed.** Show the one-line release, with a link to the Terms, next
to the send button in `packages/brand-ui`'s `ReplyDot`. That one component
covers the public prompt page and the embed. The embed opens the Terms on
voxpop.audio in a new tab.

Done when no reply can be sent without the line being on screen.

**1.3 Phone.** In `apps/telephony/src/lib/ivr-service.ts`, speak the recording
notice and the short release after the prompt and before the beep. Keep it
short; callers hang up on long preambles.

Done when every recorded call has heard the notice.

**1.4 Record which release each reply agreed to.** Store the release version,
the channel (web, embed, phone) and the time on each reply.
- **Where it lives:** Postgres, beside the other per-reply app state. It's a
  fact about the listener's agreement, not about the audio bytes, so it's Vox
  Pop's to store, not Antiphony's (CLAUDE.md § What belongs to Antiphony).
- **Writers:** reply creation and the pending-upload bind on web and embed, and
  the voicemail path on phone.
- **Readers:** show it to the creator on the reply and include it in
  `GET /api/v1/exports/replies`. A partner's legal team will ask for it.
- **Catalog:** add a `docs/features.yaml` entry for it.

**1.5 The org consent line** ("your reply goes to Acme's team",
[`../organizations.md`](../organizations.md) open question 7). It belongs with
phase 5; it's listed here so the release copy is written with it in mind.

## 4. Phase 2: data rights (when a partner is signed)

**2.1 Subprocessor list.** Built 2026-10-20:
`apps/public/src/pages/subprocessors.astro`, linked from the privacy page and
the footer. No third-party analytics are live (decision 5), so none are
listed. The inventory came from the code and the live config, and it found
more than the first draft did:
- Cloudflare: Workers, R2 (all buckets `ENAM`), Workers AI;
- Neon: Postgres;
- Twilio: Verify, voice and recordings, Lookup, and the caller-invite SMS.
  Nothing deletes Twilio's copy of a recording;
- Google: FCM for push. The old Firebase Storage bucket, which held
  pre-August audio and avatars, was listed here until Brad deleted it on
  2026-10-28. Google
  Fonts was on every voxpop.audio page until the fonts were self-hosted in the
  follow-up to this page;
- jsDelivr, for the API reference page's viewer;
- Antiphony, our own platform, plus what it uses: Cloudflare (including Workers
  AI for transcription), Neon, ElevenLabs for noise removal, Google Cloud Run
  for trim, waveform and MP3, and its own legacy GCS bucket.

Open before the DPA cites it: Brad confirms the Neon regions, that ElevenLabs is
live on Antiphony, and where `support@` mail is delivered (that inbox receives
erasure requests, so its provider belongs on the list). Vox Pop's own Google
Cloud Storage row came off on 2026-10-28 with the bucket; moving Antiphony's
legacy GCS files would remove the last one.

**2.2 DPA (lawyer).** A standard data processing agreement a partner can sign,
referencing 2.1.

**2.3 Erasure in Antiphony** (`bbthorson/antiphony`; protocol work belongs
there). Add tenant-scoped delete operations:
- for a post;
- for its audio blob and everything derived from it: the transcript, renditions
  and waveform.

Antiphony's spec decides whether that's a hard delete or an atproto-style
tombstone with the bytes removed. Either way it must be idempotent, so the Vox
Pop job in 2.4 can retry it.

**2.4 Erasure in Vox Pop**, after 2.3:
- **A listener deletes their own reply:** a route plus a control on their
  apps/public account page. It removes the reply's app state and asks
  Antiphony to delete the post and audio.
- **Account erasure, on request only** (decision 3): no automatic erasure after
  deactivation. When someone asks, by the email route from 0.1, an operator
  runs an erasure job, which retries until it finishes. It removes:
  - the user's replies and prompts;
  - the replies to those prompts, **except** a reply whose listener has linked
    an AT Protocol identity (the reply's `authorDid` facet). That reply is
    kept and loses its link to the prompt (decision 2). How it survives is
    Antiphony's to design in 2.3, because the reply lives in the prompt's
    reply space: either the space stays, closed and holding only those
    replies, or the reply is moved out to a standalone post;
  - avatars in R2;
  - every Postgres row keyed to the user: people and CRM entries,
    notifications, push tokens, API keys, connectors, enrichment;
  - the matching Antiphony posts and audio.

  It writes an audit record that keeps no personal data.
- **Pages:** once both ship, rewrite the 0.1 wording to describe the real
  behaviour.
- **Catalog:** add `docs/features.yaml` entries for both.

**As built (2026-10-28):**
- **Reply deletion:** `DELETE /api/v1/replies/{replyId}` and
  `GET /api/v1/replies/mine`, behind a new listener page,
  `apps/public/src/pages/account.astro`. There was no account page before;
  listeners sign in on it with the same phone OTP they replied with. Only the
  replier may delete (`apps/vox-pop-api/src/lib/reply-deletion.ts`).
- **Account erasure:** `apps/vox-pop-api/scripts/erase-account.ts` runs
  `apps/vox-pop-api/src/lib/account-erasure.ts`. Antiphony keeps a kept reply
  in its reply space (it can't move: its URI is sealed into the replies below
  it), so the space stays and Vox Pop drops the erased creator's enrichment of
  it. The audit row is an `admin_audit` entry with URIs and counts.
- **Reads:** the Antiphony client maps `410 POST_DELETED` to a `404` for every
  caller (`apps/vox-pop-api/src/lib/antiphony-client.ts`).
- **Not reached yet**, and said so on the privacy page: Twilio's copy of a
  phone recording, and uploads never posted, which wait for Antiphony's orphan
  sweep. (The legacy Firebase Storage bucket held pre-August audio and avatars;
  Brad deleted it on 2026-10-28, so nothing is left there to erase.)

## 5. Phase 3: partner operations

**3.1 Dedicated hotline numbers:**
1. Test buying, using and releasing a Twilio number end to end on a test
   account, with both switches on.
2. Add a cost alarm: each number is a recurring Twilio charge.
3. Turn on both switches in production, and grant the partner `creator_pro`
   with `scripts/grant-tier.mjs`.
4. Move `telephony.dedicated-numbers` back to `shipped` in `docs/features.yaml`.

**3.2 Stand in for organizations.** Until phase 5, a partner works from one
shared creator account. That's acceptable for a first partner, as long as the
contract says so.

## 6. Phase 4: embed and white-label branding

- **Settings:** a creator sets an accent colour, a background and a logo URL,
  stored in Postgres and returned with the prompt. That adds optional fields
  to the public `PromptView`, so it's a patch bump of the public API with a
  changelog entry (`docs/api-versioning.md`).
- **Rendering:** `EmbedPrompt` applies them as CSS variable overrides on its
  editorial theme. No arbitrary CSS, for the same reason as the design-token
  lint rules.
- **No gate on colours and logo.** *Changed 2026-12-22*
  ([`../open-core-placement.md`](../open-core-placement.md), decision 5):
  they are free on every plan (`capture.embed-branding`), because they cost
  nothing to serve.
- **Removing the "powered by Vox Pop" sign-off** (widget and phone line) is
  org white-label, a proprietary feature on the organization plans, and lands
  as an `org-tier` gate per `docs/feature-gates.md` § Two tracks.

## 7. Phase 5: organizations

Follow [`../organizations.md`](../organizations.md) phases 1–4, then the rest of
5 and 6. Nothing here duplicates that plan. Two things to add when it's picked
up:
- the consent line (1.5);
- an org-level release, if the lawyer's answer in 1.1 makes the partner, not
  the creator, the licensee.

## 8. Decisions (recorded 2026-10-20)

1. **Who the release licenses** (1.1): **the creator and their distribution
   partners**, such as their network, a station or a sponsor. The lawyer sets
   the exact scope.
2. **Listeners' replies when a creator's account is erased** (2.4): **erased
   with the prompts**, unless the listener has linked an AT Protocol identity.
   Then the reply is kept and loses its link to the prompt.
3. **Erasure timing** (0.4, 2.4): **no automatic erasure.** Deactivation
   instead archives everything, so nothing stays live (0.4). Erasure happens
   only on request, within the 30 days the privacy page promises.
4. **A first partner on a shared creator account** (3.2): **yes**, until
   organizations land. The contract should say so.
5. **Analytics:** **none are live.** Checked 2026-10-20: voxpop.audio, the
   inbox and the embed load no Google Tag Manager, Google Analytics,
   Plausible or Cloudflare beacon. The only usage counting is Vox Pop's own
   reach beacon. The inbox's security policy no longer allows Google Tag
   Manager, Google Analytics, the Cloudflare beacon or reCAPTCHA (narrowed
   with 2.1).

## 9. Order of work

| Step | What | Who | Blocked by |
| --- | --- | --- | --- |
| 1 | ~~0.1 deletion wording, 0.3 doc fix~~ (done) | Claude | — |
| 2 | ~~0.2 security contact~~ (done) | Brad (alias), then Claude | — |
| 2a | ~~0.4 deactivation archives everything~~ (done, #1092) | Claude | — |
| 3 | 1.1 release wording | Brad + lawyer | nothing (decision 1 made) |
| 4 | 1.2–1.4 release on web, embed and phone, and the per-reply record | Claude | step 3 |
| 5 | 2.1 subprocessor page (built; Brad's checks in 2.1 open) | Claude, Brad checks | nothing (decision 5 made) |
| 6 | 2.2 DPA | Brad + lawyer | step 5 |
| 7 | ~~2.3 Antiphony delete operations~~ (done, bbthorson/antiphony#220) | Claude, in `bbthorson/antiphony` | — |
| 8 | ~~2.4 reply and account erasure~~ (built 2026-10-28) | Claude | — |
| 9 | 3.1 dedicated numbers | Claude, Brad runs the Twilio test | a signed partner |
| 10 | Phase 4 branding | Claude | a partner who needs it |
| 11 | Phase 5 organizations | Claude | after a first partner (decision 4) |

Steps 5 and 7 can start now, and step 3 can go to the lawyer. Step 4 is the
one that matters most and waits only on the lawyer.
