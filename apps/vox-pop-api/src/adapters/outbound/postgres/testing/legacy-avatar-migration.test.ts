import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { loadMigrations } from '../../../../../migrations/load.js';
import { createPgHarness } from './harness.js';

/**
 * Migration 0016 clears avatar URLs naming the deleted `vox-pop-simple`
 * bucket, and nothing else. Re-applied by hand here because the harness
 * database is migrated empty, so the rows have to exist first.
 */

const harness = await createPgHarness();
const migration = loadMigrations().find((m) => m.filename.startsWith('0016_'));

beforeEach(() => harness.reset());
afterAll(() => harness.close());

describe('0016_clear_legacy_bucket_avatars', () => {
    it('nulls only avatars on the deleted bucket, for users and organizations', async () => {
        const urls = {
            firebase: 'https://firebasestorage.googleapis.com/v0/b/vox-pop-simple.appspot.com/o/avatars%2Fu1.png?alt=media',
            gcs: 'https://storage.googleapis.com/vox-pop-simple.firebasestorage.app/avatars/u2.png',
            r2: 'https://avatars.voxpop.audio/avatars/u3_1.png',
            antiphony: 'https://storage.googleapis.com/antiphony-core.firebasestorage.app/x.png',
        };
        for (const [uid, url] of Object.entries(urls)) {
            await harness.db.query('INSERT INTO users (uid, avatar_url) VALUES ($1, $2)', [uid, url]);
        }
        await harness.db.query(
            `INSERT INTO organizations (id, name, slug, owner_id, avatar_url, created_at)
             VALUES ('o1', 'Org', 'org', 'firebase', $1, now())`,
            [urls.firebase],
        );

        await harness.db.exec(migration!.sql);

        const { rows } = await harness.db.query<{ uid: string; avatar_url: string | null }>(
            'SELECT uid, avatar_url FROM users ORDER BY uid',
        );
        expect(Object.fromEntries(rows.map((r) => [r.uid, r.avatar_url]))).toEqual({
            antiphony: urls.antiphony,
            firebase: null,
            gcs: null,
            r2: urls.r2,
        });
        const org = await harness.db.query<{ avatar_url: string | null }>('SELECT avatar_url FROM organizations');
        expect(org.rows[0]?.avatar_url).toBeNull();
    });
});
