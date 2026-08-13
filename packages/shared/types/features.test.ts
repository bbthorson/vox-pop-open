import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, resolve, basename } from 'node:path';
import { load } from 'js-yaml';
import {
    FeatureCatalogSchema,
    FeatureIdSchema,
    TierRequiredErrorSchema,
    type CatalogEntry,
} from './features';

/**
 * The catalog's teeth.
 *
 * `docs/features.yaml` is only worth more than the markdown table it replaced if
 * something checks it against the tree. In August 2026 a branch marked telephony
 * gating "In place" while nothing in the repo read `UserRecord.tier`; the
 * enforcement assertion below is the one that would have caught it, and the
 * lockstep test in `packages/design-tokens/tokens.lockstep.test.mjs` is the
 * precedent — its docblock is a post-mortem on trusting a convention.
 *
 * Path existence is checked here rather than by `scripts/check-markdown-links.mjs`
 * because that script only understands markdown links. Moving feature paths into
 * YAML would otherwise have *lost* a guarantee `docs/` already had, so this
 * replaces it (same `existsSync` posture, same CI run via `npm run test`).
 */

/**
 * Walk up from the cwd until we find the tree that owns the catalog.
 *
 * Deliberately not `import.meta.url`: this package typechecks under
 * `module: commonjs` (see `tsconfig.json`), where `import.meta` is a compile
 * error, even though vitest runs the file as ESM. Walking up works under both
 * and also survives being run from the repo root or the package dir, which the
 * two are inconsistent about.
 */
const REPO_ROOT = (() => {
    let dir = process.cwd();
    for (;;) {
        if (existsSync(resolve(dir, 'docs/features.yaml'))) return dir;
        const parent = dirname(dir);
        if (parent === dir) throw new Error('could not locate repo root from ' + process.cwd());
        dir = parent;
    }
})();

function repoPath(...parts: string[]): string {
    return resolve(REPO_ROOT, ...parts);
}

const catalog: CatalogEntry[] = (() => {
    const raw = load(readFileSync(repoPath('docs/features.yaml'), 'utf8'));
    return FeatureCatalogSchema.parse(raw);
})();

describe('feature catalog', () => {
    it('parses against the schema with at least one entry', () => {
        expect(catalog.length).toBeGreaterThan(0);
    });

    it('has unique ids', () => {
        const ids = catalog.map((e) => e.id);
        expect(new Set(ids).size).toBe(ids.length);
    });

    // Replaces the guarantee check-markdown-links.mjs gives docs/ for free.
    it('every cited surface exists on disk', () => {
        const missing = catalog.flatMap((entry) =>
            entry.surfaces
                .filter((p) => !existsSync(repoPath(p)))
                .map((p) => `${entry.id} → ${p}`),
        );
        expect(missing).toEqual([]);
    });

    it('every enforced_at path exists on disk', () => {
        const missing = catalog
            .filter((e) => e.enforced_at && !existsSync(repoPath(e.enforced_at)))
            .map((e) => `${e.id} → ${e.enforced_at}`);
        expect(missing).toEqual([]);
    });

    it('every ties_into id resolves to another entry', () => {
        const ids = new Set(catalog.map((e) => e.id));
        const dangling = catalog.flatMap((entry) =>
            entry.ties_into.filter((t) => !ids.has(t)).map((t) => `${entry.id} → ${t}`),
        );
        expect(dangling).toEqual([]);
    });

    it('no entry ties into itself', () => {
        const selfRefs = catalog.filter((e) => e.ties_into.includes(e.id)).map((e) => e.id);
        expect(selfRefs).toEqual([]);
    });
});

describe('catalog ⇄ FeatureIdSchema lockstep', () => {
    const paidIds = catalog.filter((e) => e.paid).map((e) => e.id).sort();
    const enumIds = [...FeatureIdSchema.options].sort();

    // Both directions on purpose. One direction alone lets the pair drift the
    // other way — an enum member with no catalog row is just as broken as a
    // paid row code cannot name.
    it('every paid feature is in the enum', () => {
        expect(paidIds.filter((id) => !enumIds.includes(id as never))).toEqual([]);
    });

    it('every enum member is a paid feature in the catalog', () => {
        expect(enumIds.filter((id) => !paidIds.includes(id))).toEqual([]);
    });
});

/**
 * Shipped paid rows whose gate has NOT landed — they run ungated pending the
 * consolidation pass. Removing an id from here MUST mean the gate actually
 * exists, because the enforcement assertion below starts checking it.
 *
 * Kept as an explicit list rather than inferred: an exemption you have to type
 * out is visible in review, whereas an assertion that quietly finds nothing to
 * check is not.
 */
const UNGATED_PENDING_CONSOLIDATION = new Set([
    'enrichment.ai-metadata',
    'dashboard.prompt-analytics',
]);

describe('paid features', () => {
    const paid = catalog.filter((e) => e.paid);

    it('each has a doc that exists', () => {
        const missing = paid
            .filter((e) => !e.doc || !existsSync(repoPath(e.doc)))
            .map((e) => `${e.id} → ${e.doc ?? '(none)'}`);
        expect(missing).toEqual([]);
    });

    /**
     * THE assertion. A feature that claims to be shipped AND paid must have a
     * real tier check at the file it names — not a comment, not an intention.
     *
     * `creator_pro` as the probe is deliberate: it is the tier vocabulary from
     * `UserRecordSchema`, so a file mentioning it is at minimum reasoning about
     * account tier. A row whose gate is still pending records that in `note`
     * and the exemption below keeps it honest — an exemption is visible in a
     * way a silently-passing assertion is not.
     */
    it('every shipped paid feature has a real tier check where it says it does', () => {
        const unenforced = paid
            .filter((e) => e.status === 'shipped' && !UNGATED_PENDING_CONSOLIDATION.has(e.id))
            .filter((e) => {
                const source = readFileSync(repoPath(e.enforced_at as string), 'utf8');
                return !source.includes('creator_pro');
            })
            .map((e) => `${e.id} → ${e.enforced_at}`);

        expect(unenforced).toEqual([]);
    });

    // An exemption without a stated reason is just an untested feature. This
    // does NOT apply to properly gated rows — telephony.call-forwarding needs no
    // note, because there is nothing to excuse.
    it('every exempted row explains itself in a note', () => {
        const unexplained = paid
            .filter((e) => UNGATED_PENDING_CONSOLIDATION.has(e.id))
            .filter((e) => !e.note || e.note.trim().length === 0)
            .map((e) => e.id);
        expect(unexplained).toEqual([]);
    });

    // Guards the exemption list itself: an id that no longer matches a shipped
    // paid row is stale, and would silently exempt nothing.
    it('has no stale exemptions', () => {
        const shippedPaid = new Set(
            paid.filter((e) => e.status === 'shipped').map((e) => e.id),
        );
        const stale = [...UNGATED_PENDING_CONSOLIDATION].filter((id) => !shippedPaid.has(id));
        expect(stale).toEqual([]);
    });
});

describe('per-feature docs', () => {
    const docDir = repoPath('docs/features');

    it('is 1:1 with the catalog ids that declare a doc', () => {
        const onDisk = readdirSync(docDir)
            .filter((f) => f.endsWith('.md'))
            .map((f) => basename(f, '.md'))
            .sort();
        // `telephony.call-forwarding` ⇄ `telephony-call-forwarding.md`
        const declared = catalog
            .filter((e) => e.doc)
            .map((e) => e.id.replace('.', '-'))
            .sort();

        expect(onDisk).toEqual(declared);
    });

    it('each carries the house frontmatter and nothing else', () => {
        // Two keys, in this order — the convention across 38 of 52 docs. A third
        // key here would make these the first files outside docs/archive/ to
        // invent one.
        const bad = readdirSync(docDir)
            .filter((f) => f.endsWith('.md'))
            .filter((f) => {
                const head = readFileSync(resolve(docDir, f), 'utf8').split('\n', 4);
                return !(
                    head[0] === '---' &&
                    head[1]?.startsWith('status: ') &&
                    /^last_validated: \d{4}-\d{2}-\d{2}$/.test(head[2] ?? '') &&
                    head[3] === '---'
                );
            });
        expect(bad).toEqual([]);
    });
});

describe('TierRequiredErrorSchema', () => {
    it('accepts a well-formed gate rejection', () => {
        const parsed = TierRequiredErrorSchema.parse({
            code: 'TIER_REQUIRED',
            feature: 'telephony.call-forwarding',
            requiredTier: 'creator_pro',
        });
        expect(parsed.feature).toBe('telephony.call-forwarding');
    });

    it('rejects a feature id that is not a real gate', () => {
        expect(() =>
            TierRequiredErrorSchema.parse({
                code: 'TIER_REQUIRED',
                feature: 'capture.web-recording',
                requiredTier: 'creator_pro',
            }),
        ).toThrow();
    });
});
