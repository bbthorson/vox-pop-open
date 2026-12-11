---
status: active
last_validated: 2026-12-11
---

# Mobile ↔ web parity checklist

**Bar:** the mobile app (`apps/mobile`) offers at least three web-dashboard
capabilities. Today it clears that bar on breadth (inbox, prompt authoring and
sharing, CRM, settings). This doc is about *depth*: what each tab and each
detail view is **for**, and where mobile falls short of web.

Web reference: `apps/web/src/components/features/dashboard/`. Mobile:
`apps/mobile/app/`.

## What each tab is for

| Tab | List | Detail | The question it answers |
|---|---|---|---|
| **Prompts** | Your prompts | **Performance** of that prompt | *Is this prompt getting interaction?* |
| **Replies** | Every reply (voicemail) | The reply: playback, transcript, scores, actions | *What did people say?* |
| **Relationships** | People, as an opinionated CRM | The person: notes, tags, label, activity, merge | *Who are these people to me?* |

Replies is the join: each reply belongs to a prompt (Prompts) and comes from a
person (Relationships), so the reply detail links out to both.

### Prompts — list and performance detail

- **List:** title, live/archived state, reply count, and the row actions
  (share, archive/activate).
- **Detail = performance.** Web's `PromptDetailPanel` shows, top to bottom:
  1. **Reach** — views, listens (once counted: the beacon and counters accept
     `listen`, but no client sends one yet, so the tile stays hidden), reply
     rate (replies ÷ views).
     Tells distribution problems (low views → reshare) from prompt problems
     (high views, low reply rate → rewrite). Spec: `specs/prompt-reach-analytics.md`.
  2. **Summary metrics** — reply count, average engagement score.
  3. **Sentiment** — positive / neutral / negative stacked bar with counts.
  4. **Replies** to this prompt.
  5. Lifecycle (archive/activate) and share.
- Reach numbers are advisory only (public beacon) — never gate, bill or rank on
  them.

### Replies — list and detail

- **List:** newest first; filter by live/archived and by prompt; search.
- **Detail:** audio playback, download, transcript, AI scores (sentiment,
  energy, engagement), archive/restore, next/previous within the filter, plus
  **which prompt** it answers and **who** sent it, each tappable. No new reply
  gets a written summary since 2026-10-07 (Clef cannot write text); mobile
  still renders a legacy `summary` when one exists, web does not.

### Relationships — an opinionated contacts CRM

- Not an address book. It is the *audience rollup*: who replied, how often,
  when, with your own label, notes and tags on top, plus identity merge.
- Person detail: activity timeline of their replies, notes, tags, label, merge.
- The raw device address book (`app/contacts/`) is a separate surface for
  screening/allowlist, deliberately not the CRM.

## Gap checklist

Legend: ✅ parity · 🟡 partial · ❌ missing · ➖ intentionally web-only.

### Prompts
- ✅ List prompts with reply counts
- ✅ Create prompt (`app/prompts/new.tsx`)
- ✅ Share sheet (link, copy, embed snippet)
- ✅ **Prompt detail route** — `apps/mobile/app/prompts/[id].tsx`, pushed from a Prompts-tab row.
- ✅ Reach section (views, listens, reply rate) — rendered from the shared view-model, `describePromptPerformance` in `packages/shared/types/prompt-performance.ts`, which web's `PromptDetailPanel` also uses
- ✅ Avg engagement + sentiment breakdown
- ✅ Replies-for-this-prompt list inside the detail (rows open `/replies/[id]`)
- ✅ Archive/restore and share from the detail
- ✅ Share actions — audited 2026-10-12. Web's `PromptActionMenu` is only a Share
  trigger (it stopped being a dropdown when the distribute step landed); what it
  opens is `SharePromptDialog`. Mobile's `SharePromptSheet` matches it on share
  link, copy link and copy embed code, and both read the same strings and URL
  builders from `@vox-pop/shared/types/prompt-share`.
- ✅ No-handle state: mobile says why there is no Share button and links to
  `/settings/profile` (`ShareNeedsHandleNotice`), as web's dialog does.
- ➖ "Download share video" (`enrichment.social-video`) — web only. It draws on a
  canvas and encodes with WebCodecs + Mediabunny in the browser, which has no
  React Native equivalent; a mobile version would be a separate design (native
  encoder, or a server render), not a port.
- ➖ The dialog's one-line description ("Anyone with the link can listen and record
  a reply…") is not on the sheet; add it if the sheet gains a subtitle slot.

### Replies
- ✅ Feed, live/archived/all filter, per-prompt filter, search
- ✅ Playback, download, transcript, archive/restore, pager
- ✅ AI scores on the reply detail — sentiment, energy and engagement chips under
  "Insights", with web's labels (cached as `inbox_cache` columns, migration v8)
- 🟡 Web's "Insights isn't in your plan" upsell (`aiStatus: 'gated'`) is not on mobile;
  a gated reply just shows no chips
- ➖ Summary: nothing writes one any more; mobile shows a legacy one, web never does
- ✅ Prompt context line links to the prompt detail (web: `?tab=prompts&promptId=`)
- ✅ "View in Relationships" link to the sender's person page, shown when the sender is in the audience rollup (web: same, for handle accounts)
- ❌ Bulk export (`inbox.bulk-export`) — ➖ acceptable web-only
- ➖ Bulk export is API-first even on web (an API key from Developer settings, which is a web-only section)
- 🟡 Reply spaces (`inbox.reply-spaces`, status: building) — server-side, so both clients get it; track with web

### Relationships
- ✅ Audience rollup list, person detail, notes/tags/label (offline via outbox)
- ✅ Identity merge
- ✅ Activity timeline
- ✅ List sort/filter — audited 2026-10-15. Web's `PeopleListPanel` and mobile's
  tab both sort with `comparePeopleBy`, filter with `matchesPersonQuery` and offer
  `PEOPLE_SORT_OPTIONS`, all from `@vox-pop/shared/types/people`, so the rules
  cannot drift. Differences, all deliberate or cosmetic: mobile's label also
  falls back to the address-book name (the device half of a person); mobile
  keeps search and sort visible on an empty roster; the empty-state copy differs
  ("Your audience lives here" on web, "Your people live here" on mobile).
- ✅ Person activity → reply: each row opens `/replies/[id]` (web links to the inbox
  with the prompt and reply selected). Covered by `person-detail.screen.test.tsx`.
  Mobile's timeline reads the on-device cache, so it can be shorter than the
  rollup's all-time count; the screen says so rather than claiming nothing happened.

### Settings / account
- ✅ Profile, account, notifications, Phone & voicemail — same groups and order on both apps, from `SETTINGS_SECTIONS` / `settingsGroupsFor` in `packages/shared/types/settings.ts`
- ➖ Web & embed, inbound webhooks and Developers (API keys) — web only, by the registry's `platforms`; the screening allowlist and "Answer in the app" are mobile only
- ➖ Email: removed on both (2026-10-28). Sign-in is AT Protocol only
- ✅ Organizations: its own section on both apps since 2026-12-04, listed only to a member, read-only. Org management is the org's own settings on neither yet
- 🟡 Bluesky disconnect: mobile only (web's Account shows the identity read-only)
- ❌ Analytics beyond the Prompts detail — none planned separately
- ➖ Admin console

### Capabilities counted toward the "at least three" bar
1. Create and share prompts
2. Triage replies (play, transcript, archive, filter)
3. CRM relationships (notes, tags, merge)
4. Call routing / screening setup

Prompt performance is the fifth (Prompts detail).

## Test gaps (parity of *confidence*, not features)

Web has component tests for every panel above
(`PromptDetailPanel.test.tsx`, `ReplyDetailPanel.test.tsx`,
`PersonDetailPanel.test.tsx`, …) plus Playwright. Mobile has 54 test files, 11 of them screen tests (10 under
`apps/mobile/src/test/screens/`, plus `AudioDot.screen.test.tsx`).

- ✅ Screen-test harness in `apps/mobile` (vitest + react-native-web; see the README § Testing)
- 🟡 Screen tests: the three tabs, prompt detail, person detail, the reply detail's links and score chips, the settings hub and the profile section are covered; still to do: reply detail playback/actions, the composer (`app/prompts/new.tsx`), and the other settings sections
- 🟡 Maestro flows (`apps/mobile/.maestro/`): sign in → record → play → archive, and Relationships, wired into `.github/workflows/mobile-e2e.yml` (opt-in, not a required check). All three passed locally (API 34 emulator, Maestro 2.0.0, 2026-10-19). CI has **never** been green: the last real runs (manual dispatch, 2026-10-16 to 2026-10-18) all failed, and since then it runs only on a PR labelled `mobile-e2e`, so every run since has been skipped. Getting there fixed a blank New prompt screen, a crash on publishing a prompt, and an empty People rollup in the dev seed

## Suggested order

1. ~~Pure `prompt-reach` port + wire fields + tests~~ — done: moved to `packages/shared`, used by web and mobile.
2. ~~`app/prompts/[id].tsx` showing Reach, summary, sentiment, replies.~~ — done.
3. ~~Link prompt and sender from the reply detail.~~ — done.
4. ~~Screen-test harness~~ and ~~tab tests~~ — done; remaining details next.
5. ~~Maestro smoke flow~~ — written, wired into CI (`mobile-e2e.yml`) and passing locally; the first green CI run is pending (none since the October failures).
6. ~~Sentiment / energy / engagement on the mobile reply detail~~ — done; the gated-plan upsell is the remaining 🟡.
