import { z } from 'zod';

/**
 * The product feature catalog contract.
 *
 * ## Why this exists
 *
 * Until 2026-08 the answer to "what features exist, where do they live, which
 * ones are paid" was prose: a markdown table in `docs/feature-gates.md` and a
 * second one in `docs/FEATURES.md`. Prose cannot be checked, and it drifted —
 * three separate branches independently rewrote those tables in August 2026,
 * and one of them marked telephony gating **In place** at a point when nothing
 * in the tree read `UserRecord.tier` at all. Nothing caught it, because there
 * was nothing that *could*.
 *
 * The catalog moves that data into `docs/features.yaml` and this schema, and
 * `features.test.ts` asserts the two agree with the tree: cited paths exist,
 * every gated feature has a doc, and — the assertion that would have failed
 * that branch — anything claiming to be a **shipped paid** feature has a real
 * tier check at the file it names as its enforcement point.
 *
 * ## The split, and why the YAML isn't loaded at runtime
 *
 * `docs/features.yaml` is the source of truth and is hand-edited. This module
 * holds only the *contract* — no YAML parsing, no `fs`. That keeps a YAML
 * parser out of every runtime bundle that imports `@vox-pop/shared`; the
 * parsing happens in the test, which is the only place that needs it.
 *
 * `FeatureIdSchema` is deliberately **narrower than the catalog**: it lists the
 * gated features only, because those are the ones code has to name (see
 * `TierRequiredErrorSchema`). Ungated catalog rows have no code consumer and
 * stay YAML-only. The test asserts this enum and the catalog's `paid: true`
 * rows are exactly the same set, in both directions.
 */

/**
 * Every feature that is (or will be) gated behind a paid tier.
 *
 * Adding a member here without a matching `paid: true` entry in
 * `docs/features.yaml` fails `features.test.ts`, and vice versa. Ids are
 * `<area>.<feature>` and are stable — they appear in 403 bodies, so renaming
 * one is a client-visible change.
 */
export const FeatureIdSchema = z.enum([
    'telephony.call-forwarding',
    'telephony.dedicated-numbers',
    'enrichment.ai-metadata',
    'audio.voice-isolation',
    'organizations.create',
    'mobile.capture-all-calling',
    'mobile.scheduled-callbacks',
]);
export type FeatureId = z.infer<typeof FeatureIdSchema>;

/**
 * The plans a *person* can hold — `UserRecord.tier`. Not an org's plan, and not
 * a forwarding number's kind: "tier" means three different things in this repo
 * (CLAUDE.md § Paid Features), and this is the user-plan one.
 */
export const UserPlanSchema = z.enum(['free', 'creator_pro']);
export type UserPlan = z.infer<typeof UserPlanSchema>;

/** A plan a gated feature can require: any user plan but the free one. */
export type RequiredPlan = Exclude<UserPlan, 'free'>;

/**
 * Which plan unlocks each gated feature, as runtime data.
 *
 * `docs/features.yaml` holds the same fact as `tier:`, but the YAML is never
 * loaded at runtime (see the top of this file), so a client that wants to say
 * "Creator Pro" over a locked settings row had nowhere to read it and wrote it
 * by hand instead. This is that place. `features.test.ts` asserts it agrees
 * with the catalog, entry for entry, so the two cannot drift.
 *
 * Keyed by `FeatureId`, so a new gated feature without a plan is a type error.
 */
export const FEATURE_REQUIRED_PLAN: Record<FeatureId, RequiredPlan> = {
    'telephony.call-forwarding': 'creator_pro',
    'telephony.dedicated-numbers': 'creator_pro',
    'enrichment.ai-metadata': 'creator_pro',
    'audio.voice-isolation': 'creator_pro',
    'organizations.create': 'creator_pro',
    'mobile.capture-all-calling': 'creator_pro',
    'mobile.scheduled-callbacks': 'creator_pro',
};

/** How a plan is named to the person who doesn't have it. */
export const PLAN_LABELS: Record<RequiredPlan, string> = {
    creator_pro: 'Creator Pro',
};

const PLAN_RANK: Record<UserPlan, number> = { free: 0, creator_pro: 1 };

/** Whether someone on `plan` has what `required` asks for. */
export function hasPlan(plan: UserPlan, required: RequiredPlan): boolean {
    return PLAN_RANK[plan] >= PLAN_RANK[required];
}

/** The plan a feature needs, or `null` for a feature anyone can use. */
export function requiredPlanFor(featureId: string): RequiredPlan | null {
    const parsed = FeatureIdSchema.safeParse(featureId);
    return parsed.success ? FEATURE_REQUIRED_PLAN[parsed.data] : null;
}

/**
 * Which of the three openness tiers serves a feature — the axis
 * `docs/FEATURES.md` is organized on (`specs/data-separation.md` § 1 defines
 * them). Carried here so that map stays derivable from the catalog rather than
 * being maintained as a second hand-written table.
 *
 * - `platform` — Tier 1, Antiphony. Open source, **separate repo**.
 * - `hosted`   — Tier 2, the BFF + hosted services. Commercial.
 * - `client`   — Tier 3, UI surfaces.
 */
export const FeatureLayerSchema = z.enum(['platform', 'hosted', 'client']);

/**
 * Lifecycle. `superseded` and `removed` rows are kept on purpose: the catalog
 * records dead ends, because "we decided not to do this, here is why" is the
 * thing that stops it being re-proposed (the one-live-prompt cap has now been
 * re-proposed twice).
 */
export const FeatureStatusSchema = z.enum([
    'planned',
    'building',
    'shipped',
    'superseded',
    'removed',
]);

/**
 * Why a feature is paid. This is the field with teeth: `recurring_cost` and
 * `compute_cost` survive a pricing rethink because there is a bill behind them,
 * whereas `willingness_to_pay` is a lever someone will move. Recording the
 * distinction is what let the one-live-prompt cap be identified as the weakest
 * gate in the set and dropped.
 */
export const GateRationaleSchema = z.enum([
    'recurring_cost',
    'compute_cost',
    'willingness_to_pay',
]);

/**
 * One catalog row. Mirrors an entry in `docs/features.yaml` exactly.
 *
 * Paths in `surfaces` / `enforced_at` are repo-relative and checked for
 * existence by the test — that check replaces the one `docs/` got for free from
 * `scripts/check-markdown-links.mjs`, which only validates markdown links and
 * so cannot see a bare YAML string.
 */
export const CatalogEntrySchema = z
    .object({
        id: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*\.[a-z0-9]+(-[a-z0-9]+)*$/, {
            message: 'id must be lower-kebab `<area>.<feature>`',
        }),
        name: z.string().min(1),
        /** User-facing, one sentence. This is product copy, not an implementation note. */
        description: z.string().min(1),
        layer: FeatureLayerSchema,
        /** Repo-relative paths where the feature lives. At least one. */
        surfaces: z.array(z.string().min(1)).min(1),
        status: FeatureStatusSchema,
        paid: z.boolean(),
        /** Required when `paid`. Which tier unlocks it. */
        tier: z.enum(['creator_pro', 'business', 'enterprise']).optional(),
        /** Required when `paid` and `shipped`. The file holding the actual check. */
        enforced_at: z.string().min(1).optional(),
        /** Required when `paid`. */
        rationale: GateRationaleSchema.optional(),
        /** Other catalog ids this depends on or composes with. */
        ties_into: z.array(z.string()).default([]),
        /** Repo-relative path to the long-form doc. Required when `paid`. */
        doc: z.string().min(1).optional(),
        /** Free-text: why superseded/removed, or what blocks it. */
        note: z.string().optional(),
    })
    .superRefine((entry, ctx) => {
        if (entry.paid) {
            for (const field of ['tier', 'rationale', 'doc'] as const) {
                if (!entry[field]) {
                    ctx.addIssue({
                        code: z.ZodIssueCode.custom,
                        path: [field],
                        message: `${field} is required for a paid feature`,
                    });
                }
            }
            // Enforcement is only demanded once the feature is actually shipped.
            // A `planned` gate has nothing to point at, and requiring one would
            // push people to invent a path — the exact failure this schema is
            // meant to catch.
            if (entry.status === 'shipped' && !entry.enforced_at) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ['enforced_at'],
                    message: 'a shipped paid feature must name where the gate is enforced',
                });
            }
        } else if (entry.tier || entry.enforced_at || entry.rationale) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message: 'tier / enforced_at / rationale only apply to a paid feature',
            });
        }
    });
export type CatalogEntry = z.infer<typeof CatalogEntrySchema>;

export const FeatureCatalogSchema = z.array(CatalogEntrySchema);

/**
 * The 403 body a tier gate returns.
 *
 * Carrying `feature` is the whole point: without it a client can only render
 * one generic upsell for every gate. `apps/telephony`'s `requireCreatorPro()`
 * is the first emitter; `apps/web` and `apps/mobile` branch on `code` to swap
 * the upsell copy instead of echoing the server's message verbatim.
 *
 * Kept here rather than in `api-codecs.ts` because it needs `FeatureIdSchema`,
 * and a gate's error shape belongs with the gate vocabulary that defines it.
 */
export const TIER_REQUIRED = 'TIER_REQUIRED' as const;

export const TierRequiredErrorSchema = z.object({
    code: z.literal(TIER_REQUIRED),
    feature: FeatureIdSchema,
    requiredTier: z.literal('creator_pro'),
});
export type TierRequiredError = z.infer<typeof TierRequiredErrorSchema>;
