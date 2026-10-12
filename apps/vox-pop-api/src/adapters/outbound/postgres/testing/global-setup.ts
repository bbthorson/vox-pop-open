import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import type { TestProject } from 'vitest/node';
import { loadMigrations } from '../../../../../migrations/load.js';

/**
 * Migrate one PGlite database per run and hand every test file a snapshot of it.
 *
 * ## Why
 *
 * Booting PGlite runs `initdb`, which costs ~2.5s of CPU; the migrations on top
 * of it cost ~0.1s. With 30-odd adapter files each calling `createPgHarness()`,
 * that was over a minute of every BFF run spent creating the same empty
 * cluster — and under a loaded runner it was slow enough to time tests out.
 * Loading a dumped data directory takes ~0.4s.
 *
 * ## What it does not weaken
 *
 * The snapshot is built from `migrations/*.sql` read off disk at the start of
 * *this* run, so the harness still runs against exactly the DDL in the tree;
 * nothing is cached between runs. `migrations.test.ts` still boots empty
 * clusters on purpose, because applying to an empty database is its subject.
 */
export default async function setup(project: TestProject): Promise<() => void> {
    const db = new PGlite();
    for (const migration of loadMigrations()) {
        await db.exec(migration.sql);
    }
    const dump = await db.dumpDataDir('none');
    await db.close();

    const dir = mkdtempSync(path.join(tmpdir(), 'vox-pop-pglite-'));
    const file = path.join(dir, 'migrated.tar');
    writeFileSync(file, Buffer.from(await dump.arrayBuffer()));
    project.provide('pgSnapshotPath', file);

    return () => rmSync(dir, { recursive: true, force: true });
}

declare module 'vitest' {
    export interface ProvidedContext {
        /** A dumped, fully migrated PGlite data directory. See `global-setup.ts`. */
        pgSnapshotPath: string;
    }
}
