---
status: active
last_validated: 2026-08-23
---

# Voice

> **Revised 2026-09-01 ("Hear It").** The flat, narrator-less register below
> killed hype and also killed clarity: a visitor could read the whole homepage
> and not learn what Vox Pop is. Two sections changed as a result — § 2 no
> longer bans the product or the reader from a sentence, and § 9 allows one
> concrete example of use. A new test (§ 1) breaks ties. Everything that kills
> hype (§ 3, § 4, § 5, § 6, § 10) is unchanged.

How Vox Pop's marketing copy sounds, and the rules that keep it sounding that
way. Scope: everything under `apps/public` marketing (`/`, `/pricing`,
`/growth`, `/mvno`, `/help*`) — the copy in
[`content/landingCopy.ts`](../apps/public/src/content/landingCopy.ts) and
[`content/helpCopy.ts`](../apps/public/src/content/helpCopy.ts). Product UI
microcopy in `apps/web` is a different job and is not governed here.

Pairs with [`design-system-public.md`](../specs/design-system-public.md), which
governs how the marketing surface *looks*, and with
[`positioning.md`](../specs/positioning.md), which decides what each page
argues and to whom. That doc is the internal model and deliberately not the
site IA — take the argument from it and the vocabulary from § 3 here. The two were decided together: the
dense, ruled, artefact-shaped treatments there and the flat declarative register
here are the same argument made twice.

---

## 1. The register

**State the situation. State how it should be. Stop.**

The gap between those two sentences is the persuasion. Nothing else needs to do
persuasive work — not adjectives, not enthusiasm, not a closing line that
explains what the reader should now feel.

```
A phone rings from a number nobody recognises, so nobody answers.
It turns out to have mattered.

Every call should go somewhere. Almost none of them should ring.
```

That is the whole shape. Two beats: what is true now, what should be true. It
works because the second sentence is a claim someone could disagree with — and
almost nobody does.

### The deadpan test

**Read it aloud, flatly, with no enthusiasm at all. If it stops working, it was
never the words doing the work.**

This is the single most useful check for this register, because it catches the
failure the register is most prone to: a sentence that is really just tone. A
plain observation survives being read like a weather report. A slogan does not.

### The eleven-o'clock test

**Would a tired podcaster, at 11pm, understand what this is and why they'd
want it within five seconds?**

The deadpan test filters slogans; this one filters riddles, which is the
failure the deadpan test cannot see. *"A show reaches thousands of people and
comes back as a number"* passes deadpan and fails eleven-o'clock — it is true,
flat, and tells the reader nothing about the product. **When the two tests
disagree, eleven-o'clock wins.** A headline may be plain before it is clever.

---

## 2. Who is speaking

**Revised 2026-09-01.** The original rule here — no narrator, no `you` — was
built to keep a seller out of the sentence. It worked, and it also kept the
product and the reader out, which is how the site ended up describing a
voice-reply inbox without ever saying so.

The rule now: **Vox Pop may be the subject of a plain sentence, and the
reader may be in it.** *"Vox Pop collects voice replies from your audience"*
is allowed. What stays banned is the company's interior life — `we believe`,
`we think`, `we're on a mission`, `we built this because` — and any `your`
that exists to flatter rather than to point (*"Your listeners are waiting"*).
The test for `your` below still applies; it is just no longer the only door.

### The collective `we` is a different word

*"We collectively decided every phone call could be an emergency, and scammers
were the first to notice."*

That `we` means **everyone, the reader included** — not the company. It carries
no commercial interest, so it triggers none of the scepticism the rule above
exists to prevent. It is a plain observation about the world that happens to
put the reader inside it, which is often warmer and truer than the same
sentence written at arm's length.

The test: **could a journalist write this sentence?** If yes, the `we` is
collective and allowed. If the sentence only makes sense coming from the people
selling the thing, it is corporate and banned.

Default to third person and definite articles: *the caller*, *the greeting*,
*a listener*, *the number*.

### The two carve-outs

Strict pronoun elimination produces stilted copy, so two exceptions, both
narrow:

1. **Controls may use the imperative.** A button says `Build your first
   rundown`, a field label says `Your handle`. Signage addresses people; that
   is not a narrator. Imperatives are allowed on anything clickable and on form
   labels.
2. **`your` is allowed where ownership is the actual claim.** "Your audience,
   your audio, no lock-in" is not reader-flattery — possession is the
   substance of the sentence. What does not pass is `your` used to make the
   reader feel addressed: "Your listeners are waiting", "Everything you need
   to grow your show."

   Narrower than it looks, and not a licence for a `your`-shaped headline.
   "Your next episode is already half written" was the apex hero for exactly
   one commit: it passed this test on the pronoun and failed on the claim.
   See § 9.

The test for carve-out 2: **swap `your` for `the`. If the sentence loses
meaning, keep `your`. If it only loses warmth, drop it.**

> **Note on the two source picks.** The chosen register (plain observation) and
> the chosen narrator (none) pulled against each other in the samples they were
> chosen from — the plain-observation sample was written in second person. The
> resolution above is deliberate: plain observation supplies the *structure*
> (situation, then how it should be, no adjectives), narrator-lessness supplies
> the *pronoun discipline*. Where they conflict, structure wins on rhythm and
> pronoun discipline wins on wording.

---

## 3. Nouns, not abstractions

**Every claim lands on something you could photograph, count, or point at.**

A call. A greeting. A rundown. Forty seconds. A phone number. A transcript.
Six segments. An RSS feed. A run sheet taped to a desk.

Never: connection, engagement, community, conversation (as a mass noun),
journey, ecosystem, solution, experience, storytelling, the creator economy.
These are the words a page reaches for when it has nothing specific to say, and
they are interchangeable between competitors, which makes them worthless.

### Terms of art are not abstractions

`reach`, `engagement`, `eCPM`, `sell-through`, `churn`, `ARPU`, `attestation`,
`KYC`. These are precise words with agreed meanings inside a particular trade,
and they are the words the reader already thinks in. They are exempt from the
ban above.

What is banned is the *undefined* abstraction — `connection`, `journey`,
`community`, `experience` — which sounds like a term of art and means nothing
in particular. The difference is whether two practitioners would agree on what
it denotes.

Use the buyer's vocabulary on the buyer's page. `Engagement depth` belongs on a
page read by someone who sells advertising. It does not belong on a page read
by someone deciding whether to answer their phone.

**`creators` is not a word for people.** It is a market-segment label, and
using it tells the reader they are being addressed as a segment. Say
*podcasters*, *producers*, *hosts*, or name what the person actually does.

Numbers beat adjectives every time. "Forty seconds" is stronger than "quick."
"Six segments, 6:03" is stronger than "a full episode."

---

## 4. Sentence rules

- **Short declaratives.** Assert; do not argue toward. If a sentence has a
  "because" clause defending it, the assertion was too weak to stand alone.
- **No adjective stacks.** If a sentence needs *powerful*, *seamless*,
  *effortless* or *studio-quality* to work, the fact underneath is missing.
  Find the fact.
- **No superlatives and no `only`.** "The only platform that…" is a claim about
  competitors, not about the product, and it dates badly.
- **Present tense for what exists. The normative mood for the world.**
  *Calls are routed before they ring* (true today) versus *every call should go
  somewhere* (how it should be). Never future tense dressed as present — see
  § 5.
- **No rhetorical questions as headlines.** "Tired of missing calls?" is pain
  agitation wearing a question mark.
- **No pain agitation at all.** The situation gets stated once, flatly, and
  then the copy moves on. Dwelling on the reader's frustration is the core
  sales move being rejected here.
- **No nostalgia.** "Remember when the phone was simple" is sitting right
  there and it is a trap: the routing model is *more* sophisticated than what
  it replaces, not a return to something. Never sell the past.

---

## 5. Say the world, mark the status

Most of what these pages describe is not built yet. The register makes that
easy to paper over — the normative mood ("a call should arrive somewhere and
wait") reads as a description of a working product if nothing contradicts it.

**So every normative claim about something unbuilt carries an explicit status
mark, and the mark lives in the mono meta layer, never inline in the prose.**

```
Urgent calls should not put anyone on hold. The caller proposes
a time; the system rings them first, confirms, and only then
brings in the person being called.

                                    IN DESIGN · NOT YET AVAILABLE
```

Marks are set in `font-mono`, small caps, `text-ink-subtle` — the same meta
layer the rundown's timings and the directory's tier flags use. That is what
the third face is for: prose makes claims, the meta layer states facts about
them.

The vocabulary, and nothing else:

| Mark | Means |
| --- | --- |
| `IN PRODUCTION` | A user can do this today. |
| `IN BETA` | Shipped, limited access. |
| `IN DESIGN` | Specced, not built. No date. |
| `NOT YET AVAILABLE` | Suffix for anything that cannot be bought or used. |

Two standing rules that fall out of this:

- **Creator Pro stays future-tense everywhere** until it is purchasable.
- **A roadmap item never appears in a headline.** A headline is read without
  its meta layer — in search results, in an unfurl, on a card — where the mark
  does not travel with it.

### The headline is about the world, not the product

The rule above looks like it forbids leading with the big idea. It does not,
and the distinction is the most useful thing in this document:

**A headline makes a claim about how the world is. Claims about the product
live below it, where the meta layer can mark them.**

> Everyone needs a phone plan. Everyone needs someone to vouch for who they
> are. Those have been the same company all along.

Nothing there is a product claim, so nothing needs marking, so it is safe in a
headline that travels alone — and it is still the biggest idea on the page. The
product claims arrive one scroll down, each carrying its own mark. This is how
a sales-led page opens on the idea that gets the meeting while staying honest
about what exists, and it is why the register and the status discipline were
decided together rather than separately.

Being the company that marks its own vapour is worth more than the extra claim.
The audiences that matter most here can smell it either way.

---

## 6. Banned outright

Not a style preference — these fail the deadpan test by construction:

`unlock` · `supercharge` · `leverage` · `empower` · `revolutionize` ·
`transform` · `seamless` · `effortless` · `frictionless` · `game-changing` ·
`best-in-class` · `next-generation` · `the only platform that…` ·
`join thousands of…` · `trusted by…` (without naming who) · `stop X-ing, start
Y-ing` · `it's never been easier to…` · `we're on a mission to…` ·
`whales` (or any gambling-industry word for an audience member)

---

## 7. Three questions before a sentence ships

1. **Could a competitor put their name on this sentence?** If yes, it is not
   saying anything. Rewrite until it is only true of this product.
2. **Is there a fact in it, or only a feeling?** At least one noun that can be
   counted, pointed at, or checked.
3. **Does it survive being read flatly?** § 1.

---

## 8. Worked examples

From copy that shipped in `landingCopy.ts` (the "needs work" originals were
retired in the 2026-09-01 pass and are kept here as calibration). Note that
several current lines already pass, and rewriting those would be churn, not
improvement.

### Passes as written

> **Every MVNO resells the same network. Voicemail is yours to change.**

Situation, then how it should be. No adjectives. `yours` earns its carve-out
because ownership is the literal claim. Leave it alone.

> **Every voice reply arrives timed, transcribed and sourced.**

Three concrete facts, no persuasion, present tense for something that is true.

### Needs work

> ~~Turn passive downloads into an active conversation. Collect studio-quality
> voice messages from your fans — no apps, no logins, no stress.~~

`Turn X into Y` is a sales construction, `active conversation` is an
abstraction, `studio-quality` is an adjective standing in for a fact, and
`no stress` is filler.

> A download records that someone pressed play. A voice reply records who they
> are and what they thought of it. Leaving one takes forty seconds and no
> account.

---

> ~~Everything you need to own your audience. Stop renting attention on other
> platforms.~~

`Everything you need to` is the SaaS default, and `Stop renting` is pain
agitation with an imperative on it.

> An RSS feed reports a number. It does not report a person.

---

> ~~People who care enough to leave a voice message aren't just listeners — 
> they're your whales.~~

`whales` is gambling-industry language for a person, on a page arguing that the
audience is worth knowing. It contradicts its own claim. This is the first fix
of any copy pass.

> Someone who records a message has done the most expensive thing an audience
> member can do. That is a different fact from a download, not a bigger one.

---

> ~~Your listeners have a lot to say. Let them.~~

Borderline, and the page's `<title>` for a long time. The structure is right
and it is mercifully short, but `Let them` is a slogan — it exists to sound
like something rather than to state anything. The title is also the one place
a plain benefit line genuinely outperforms, so it stood as a considered
exception with a note to revisit if the title was ever reworked.

It was, in the 2026-09-01 branding pass, when the whole title/description pair
was retired together (the description was the "Turn passive downloads…" example
above, still shipping as the live meta). The pair now reads:

> Voice replies from the people who listen
>
> A prompt collects voice replies from an audience. Every reply arrives timed,
> transcribed and sourced — an audio file, and a person who can be reached
> again. Free for one person running one show.

A plain benefit line in the one slot that earns one, and a description built
from sentences that already passed.

---

## 9. Never assume what the reader does with it

The apex hero shipped as a broadcast run sheet — segments, in-points, a running
total, and the line *"Your next episode is already half written."*

Every rule above passed. Short, concrete, adjective-free, deadpan-proof,
present-tense, and `your` earned its carve-out. It was still wrong, because it
asserted something nobody had checked: that the replies go into the show.

That describes a call-in format, which is one use of the product. A producer is
usually after an enhancement to a show that already works, plus a way to know
who is out there — and plenty of good questions get asked with no intention of
publishing any of the answers. The copy had quietly narrowed the audience to the
subset whose show *is* the replies.

**State what the product does. Then, if it helps, give one concrete example
of use — offered as an example, never as the outcome.** (Revised 2026-09-01;
the original rule banned examples outright, which left the copy with no
picture of the product in anyone's hands.) *"Play the ones worth airing; skim
the rest"* is an example. *"Your next episode is already half written"* is an
outcome, and still wrong.

| Assumes an outcome | States what happens |
| --- | --- |
| Your next episode is already half written | A show reaches thousands of people and comes back as a number |
| Pick the ones worth airing | Some get dragged into the edit. Some get filed. |
| Turn listeners into content | Every reply is an audio file, and a person who can be reached again |

The check, alongside the deadpan test in § 1: **name the narrowest reader this
sentence is true for.** If that reader is a subset of the audience — call-in
shows rather than podcasters, networks that sell direct rather than networks —
the sentence has picked a segment without meaning to.

Where a range of outcomes is the point, put the range in the artefact rather
than the headline. The hero's `Use` column lists `aired` next to `filed` for
exactly that reason: it shows that not publishing is a first-class ending,
which saves any sentence from having to claim it.

---

## 10. Two registers, not one

The first nine sections describe a single flat declarative voice. That is right
for three of the four audiences and wrong for the fourth, and shipping one
setting everywhere would make the page about calling your mother sound like the
carrier deck.

**Warm** and **cool** are the same voice at different temperatures. Both still
state the situation, then how it should be. Both still ban adjective stacks,
superlatives and pain agitation. What changes is who is in the sentence.

| | Cool | Warm |
| --- | --- | --- |
| **Pages** | carrier (`/mvno`) | podcaster (`/`), pricing, networks (`/growth`), the individual |
| **Pronouns** | none | collective `we`, direct `you` |
| **Antagonist** | none named | named plainly (scammers) |
| **Stakes** | professional — a number, a rate card, a subscriber base | personal — the people someone actually wants to hear from |
| **Verbs** | describe, arrive, resolve | guard, answer, take back |
| **Vocabulary** | the trade's terms of art | plain words only |

Cool, on the producer page:

> Downloads demonstrate reach. A voice reply proves depth, and arrives with a
> verified person attached.

Warm, on the individual page:

> We all agreed a phone call might be an emergency. Scammers noticed first.
> The most intimate line anyone has should not be the one they dread.

Same structure, same discipline, different temperature. The warm register is
not permission to be soft: "Scammers noticed first" is drier than anything on
the cool pages. It is permission to have people in the sentence.

### Concede before you rank

Across both registers, and the most transferable pattern in this document:

> ~~A download says a file was fetched. It does not say a person listened.~~
>
> Downloads demonstrate reach. A voice reply proves depth.

The first wins by negation and reads as a gotcha. It tells someone whose whole
business is priced on downloads that their number is worthless, which is both
untrue and a bad way to open. The second **grants the incumbent its real value**
— reach is a genuine thing downloads measure — and then names what it cannot
reach. The ranking does the persuading, and the reader does not have to be
wrong to agree.

Two parallel positive assertions beat one assertion plus a denial. Watch the
verbs: *demonstrate* and *prove* are a deliberate ladder, and the sentence
would collapse if both were the same word.
