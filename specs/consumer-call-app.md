# Spec: Consumer Call App → moved

> **This spec has been merged into [`mobile-app.md`](./mobile-app.md)** (2026-06), the unified
> single source of truth for the mobile app. The mobile redesign reframed the product as a
> **"phone + contacts replacement"** (Android-first), folding the call-killer strategy together with
> the contacts/CRM half. Everything that used to live here now lives there:

| Was here | Now in `mobile-app.md` |
|---|---|
| Thesis / positioning ("two products, one backend") | § 1 |
| What we reuse (telephony, reply pipeline, inbox) | § 1, § 3 |
| Capture model — phased (missed-call rewrite; capture-all design-only) | § 2 |
| Screening — allowlist + time-boxed exceptions (`ScreeningRuleRecord`) | § 6 |
| Contact sync (import, privacy posture, RPCs) | § 7 |
| Escape hatch — scheduled callbacks (summary) | § 8 → deep design in [`callback-scheduling.md`](./callback-scheduling.md) |
| Codebase & hosting (stays `apps/mobile/`, brand = config layer) | § 9 |
| Phase-1 build slice + feature gates | § 10 |
| Spam directory (research-only) + north star | § 11 |
| Decision log + open questions | § 12, § 13 |

The **discovery directory** (opt-in hashed `phone→uid` resolution) and the **hybrid local-first /
backend-canonical data split** are new in the unified doc — see `mobile-app.md` § 3 and § 7.

> **Decision-log dates preserved** (originals, now consolidated into `mobile-app.md` § 12):
> 2026-06 — mobile = consumer call-killer, separate brand, shared backend; Phase-1 gate = missed
> calls only; screening = allowlist + time-boxed exceptions (build model now, wire behavior at
> capture-all); callback scheduling + capture-all design-only; spam directory research-only; mobile
> stays in `apps/mobile/` (brand is a config layer).
