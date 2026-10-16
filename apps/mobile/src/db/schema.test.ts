import { describe, it, expect } from 'vitest';
import { MIGRATIONS, SCHEMA_VERSION } from './schema';

/**
 * Structural invariants of the migration list.
 *
 * These exist because of a near-miss: the onboarding branch added an
 * `app-flags` migration as v4 while #849 independently shipped
 * `crm-mirror-display-name` as v4 to master. Git merges the two array entries
 * happily — they touch different lines — and the result type-checks, lints, and
 * passes every other test.
 *
 * It would also have been broken in the worst way. `runMigrations` reads
 * `PRAGMA user_version` **once** and then skips every `migration.version <=
 * current`, so the second v4 would apply on a fresh install (current = 0, both
 * are > 0) and be skipped forever on a device that had already run the first
 * one. Developers and CI install fresh; users upgrade. The bug would have been
 * invisible to exactly the people positioned to catch it.
 *
 * Two branches adding a migration at the same time is not an unusual event, so
 * the guard belongs here rather than in reviewers' heads.
 */
describe('MIGRATIONS', () => {
    it('numbers every migration uniquely', () => {
        const versions = MIGRATIONS.map((m) => m.version);
        expect(new Set(versions).size).toBe(versions.length);
    });

    it('is ordered, contiguous, and 1-based', () => {
        // Contiguity matters as much as ordering: `runMigrations` walks the
        // list applying anything above the stored version, so a gap would work
        // but would leave `user_version` describing a migration that does not
        // exist — which turns the next append into a guessing game.
        expect(MIGRATIONS.map((m) => m.version)).toEqual(
            MIGRATIONS.map((_, index) => index + 1),
        );
    });

    it('targets the highest version', () => {
        expect(SCHEMA_VERSION).toBe(MIGRATIONS.length);
        expect(SCHEMA_VERSION).toBe(Math.max(...MIGRATIONS.map((m) => m.version)));
    });

    it('gives every migration a distinct label and at least one statement', () => {
        // The label is what identifies a migration in logs; two the same makes
        // a partially-applied upgrade unreadable.
        const labels = MIGRATIONS.map((m) => m.label);
        expect(new Set(labels).size).toBe(labels.length);
        for (const migration of MIGRATIONS) {
            expect(migration.statements.length).toBeGreaterThan(0);
        }
    });
});
