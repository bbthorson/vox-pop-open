import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import yaml from 'js-yaml';

export const getApiDocs = async () => {
    // Note: We removed next-swagger-doc in favor of Scalar.
    // Future work: Use @asteasolutions/zod-to-openapi to generate this spec from Zod schemas.

    // Try monorepo root first (cwd = repo root in dev), then fall back to
    // apps/web context (cwd = apps/web in standalone/emulator builds).
    const candidates = [
        join(process.cwd(), 'docs/openapi.yaml'),
        join(process.cwd(), '../../docs/openapi.yaml'),
    ];

    for (const candidate of candidates) {
        if (existsSync(candidate)) {
            const fileContents = readFileSync(candidate, 'utf8');
            return yaml.load(fileContents);
        }
    }

    console.error(
        '[swagger] openapi.yaml not found. Searched:',
        candidates.join(', ')
    );
    return { openapi: '3.0.0', info: { title: 'API', version: '0.0.0' }, paths: {} };
};
