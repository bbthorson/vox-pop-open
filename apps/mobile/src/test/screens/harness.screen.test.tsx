import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as lucideStub from '../lucide';

/** Guards the stubs in `src/test/` against drifting from what the app imports. */

const root = path.resolve(__dirname, '../../..');

function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) return name === 'test' ? [] : sources(full);
        return /\.tsx?$/.test(name) && !name.includes('.test.') ? [full] : [];
    });
}

describe('screen-test stubs', () => {
    it('lucide stub exports every icon the app imports', () => {
        const used = new Set<string>();
        for (const file of [...sources(path.join(root, 'app')), ...sources(path.join(root, 'src'))]) {
            const text = readFileSync(file, 'utf8');
            for (const match of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*'lucide-react-native'/g)) {
                for (const part of match[1]!.split(',')) {
                    const entry = part.trim();
                    if (entry.startsWith('type ')) continue; // erased at compile time
                    const name = entry.split(/\s+as\s+/)[0];
                    if (name) used.add(name);
                }
            }
        }
        const missing = [...used].filter((name) => !(name in lucideStub));
        expect(missing).toEqual([]);
    });
});
