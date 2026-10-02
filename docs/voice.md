---
status: active
last_validated: 2026-10-02
---

# Voice

> **Rewritten 2026-10-02.** The earlier version of this doc asked for a flat,
> aphoristic register: "state the situation, state how it should be, stop",
> with paired declaratives and concede-then-rank sentences. In practice that
> produced copy that read as machine-written. Its rules on honesty (§ 5), plain
> nouns (§ 3) and banned hype (§ 6) carry over. The register does not. The
> argument for the old register is in git history if it is ever needed.

How Vox Pop's marketing copy sounds. Scope: everything under `apps/public`
marketing (`/`, `/pricing`, `/growth`, `/mvno`, `/help*`), mostly the copy in
[`copy/landingCopy.ts`](../apps/public/src/copy/landingCopy.ts) and
[`copy/helpCopy.ts`](../apps/public/src/copy/helpCopy.ts). Product UI
microcopy in `apps/web` is a different job and is not governed here.

Pairs with [`design-system-public.md`](../specs/design-system-public.md) (how
the marketing surface looks) and [`positioning.md`](../specs/positioning.md)
(what each page argues and to whom).

---

## 1. The bar

**Write it the way you'd explain Vox Pop to a friend who runs a podcast.**

Say what the product does, in plain words, in sentences of normal length. If
the friend would have to ask "so what does it actually do?", the copy failed.
If they'd raise an eyebrow at how it's phrased, it also failed.

Two checks:

- **Read it out loud.** If it sounds like a person talking, keep it. If it
  sounds like a tagline, a TED talk or a fortune cookie, rewrite it.
- **The eleven-o'clock test.** Would a tired podcaster, at 11pm, understand
  what this is and why they'd want it within five seconds? A headline may be
  plain before it is clever.

---

## 2. Who is speaking

Vox Pop can be the subject of a sentence, and the reader can be in it. Use
`you` freely when talking to the podcaster. `We` is fine for plain facts about
the company ("We don't sell listener phone numbers").

What stays out is the company's inner life: `we believe`, `we're on a
mission`, `we built this because`, `we're passionate about`. And any `your`
that is there to flatter rather than to point ("Your listeners are waiting").

Buttons and form labels use the imperative: `Ask your first question`,
`Your handle`.

---

## 3. Nouns, not abstractions

Prefer things you could point at or count: a reply, a transcript, a phone
number, an MP3, forty seconds, a link in the show notes.

Avoid words that sound meaningful but aren't: connection, engagement (outside a
page for ad sellers), community, conversation (as a mass noun), journey,
ecosystem, solution, experience, storytelling, the creator economy.

Terms of art are fine on the page for the people who use them: `reach`,
`eCPM`, `churn`, `ARPU` on `/growth`; `attestation`, `E911` on `/mvno`.

**`creators` is not a word for people.** It is a market-segment label. Say
*podcasters*, *producers*, *hosts*, or name what the person does.

Numbers beat adjectives. "Forty seconds" is better than "quick."

---

## 4. Sentence habits

### Write like a person

- Vary sentence length. Mostly medium sentences, joined with `and`, `but` and
  `so` the way people talk.
- Contractions are fine and usually better: `don't`, `it's`, `you'll`.
- One idea can take two sentences. It doesn't need to be compressed into a
  slogan.
- Section headings can be plain labels ("How it works", "What you get back",
  "Pricing"). They don't each need to be a thesis.

### Patterns that read as machine-written

These are the tells. None is wrong once; a page full of them is the problem.

| Pattern | Example | Instead |
| --- | --- | --- |
| Two-beat aphorism | "Downloads say how many. Voices say who." | Say the thing once, plainly. |
| `not X, but Y` / `X, not Y` contrasts | "a person with a history, not a download count" | State what it is. Skip what it isn't. |
| Em-dash asides | "from a link — or a phone line —" | Commas, parentheses, or a new sentence. |
| Lists of three for rhythm | "Searchable, shareable, and answerable" | Only list what you need. |
| Closing kicker lines | "It is already being paid for." | End when the information ends. |
| Fake candour | "Worth stating plainly:", "Here's the thing:" | Just state it. |
| Over-formal grammar | "It is", "does not", "rather than" everywhere | Contractions, normal phrasing. |
| Faux-profound openers | "Voice carries more than text and asks less than video." | Say what the product does. |

### Still out

- **Adjective stacks.** If a sentence needs *powerful*, *seamless* or
  *studio-quality* to work, the fact underneath is missing.
- **Superlatives and `the only`.** Claims about competitors date badly.
- **Rhetorical-question headlines.** "Tired of missing calls?"
- **Pain agitation.** Mention the problem once and move on.

---

## 5. Mark what isn't built

A lot of what these pages describe isn't built yet. Never let a sentence imply
otherwise.

**Every claim about something unbuilt carries a status mark, set in the mono
meta layer** (`font-mono`, small caps, `text-ink-subtle`), not hedged inline in
the prose.

| Mark | Means |
| --- | --- |
| `IN PRODUCTION` | A user can do this today. |
| `IN BETA` | Shipped, limited access. |
| `IN DESIGN` | Specced, not built. No date. |
| `NOT YET AVAILABLE` | Suffix for anything that cannot be bought or used. |

Two standing rules:

- **Creator Pro stays future-tense everywhere** until it is purchasable.
- **A roadmap item never appears in a headline.** Headlines travel without
  their marks: in search results, link unfurls and cards.

Prose that is plainly about the future ("Bulk export is planned for Creator
Pro") doesn't also need a mark. The mark is for sentences that would otherwise
read as present-tense fact.

---

## 6. Banned outright

`unlock` · `supercharge` · `leverage` · `empower` · `revolutionize` ·
`transform` · `seamless` · `effortless` · `frictionless` · `game-changing` ·
`best-in-class` · `next-generation` · `studio-quality` ·
`the only platform that…` · `join thousands of…` · `trusted by…` (without
naming who) · `stop X-ing, start Y-ing` · `it's never been easier to…` ·
`we're on a mission to…` · `whales` (or any gambling-industry word for an
audience member)

---

## 7. Don't assume what the reader does with replies

Some podcasters air listener replies. Many don't: they use them to learn who's
listening, to pick topics, or to follow up with someone. Copy that says "your
next episode is already half written" quietly narrows the product to call-in
shows.

Say what the product does, then, if it helps, give one example of use as an
example ("download the MP3 when one belongs in an episode"), not as the
outcome everyone gets.

---

## 8. Examples

From the 2026-10-02 rewrite.

**Homepage headline**

> ~~Ask your listeners a question. Hear them answer.~~
>
> Get voice messages from your listeners.

The old line is fine on its own, but it's the two-beat shape every other
heading on the page also had.

**"What comes back" body**

> ~~Everyone who replies verified a phone number to do it — so each regular is
> a person with a history, not a download count.~~
>
> Listeners confirm their phone number before sending, so each reply is from a
> real person, and you can see everything they've sent you before.

Drops the em-dash and the "not X" contrast, and says what you actually get.

**Networks page headline**

> ~~Downloads say how many. Voices say who.~~
>
> Find out who's actually listening across your shows.

The original is a slogan. The rewrite says what a network gets.
