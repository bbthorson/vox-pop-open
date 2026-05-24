import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect } from 'vitest';

// @vitest-environment node

// Resolve paths from this file's location (`apps/web/src/test/`) rather
// than `process.cwd()`, which varies by how vitest is invoked — running
// from the repo root vs. from `apps/web/` previously produced different
// results, and the test silently broke after the monorepo restructure.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const API_DIR = path.resolve(__dirname, '../app/api');
const OPENAPI_FILE = path.resolve(__dirname, '../../../../docs/openapi.yaml');
const INTERNAL_DOCS_FILE = path.resolve(__dirname, '../../../../docs/API.md');

// Normalize Next.js [param] brackets to OpenAPI {param} braces
function normalizePath(p: string): string {
    return p.replace(/\[([^\]]+)\]/g, '{$1}');
}

function getApiEndpoints(dir: string, baseRoute: string = '/api'): string[] {
    let endpoints: string[] = [];
    const files = fs.readdirSync(dir);

    for (const file of files) {
        const fullPath = path.join(dir, file);
        const stat = fs.statSync(fullPath);

        if (stat.isDirectory()) {
            endpoints = endpoints.concat(getApiEndpoints(fullPath, `${baseRoute}/${file}`));
        } else if (file === 'route.ts') {
            const content = fs.readFileSync(fullPath, 'utf-8');
            const methods = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'];

            methods.forEach(method => {
                if (content.includes(`export async function ${method}`) || content.includes(`export const ${method}`)) {
                    endpoints.push(`${method} ${normalizePath(baseRoute)}`);
                }
            });
        }
    }
    return endpoints;
}

describe('Documentation Coverage', () => {
    it('should document all API endpoints in openapi.yaml or API.md', () => {
        const endpoints = getApiEndpoints(API_DIR);
        const openapiContent = fs.readFileSync(OPENAPI_FILE, 'utf-8');
        const internalDocsContent = fs.readFileSync(INTERNAL_DOCS_FILE, 'utf-8');
        const docsContent = openapiContent + '\n' + internalDocsContent;

        const missingEndpoints: string[] = [];

        // Endpoints intentionally not documented (meta/infra only)
        const IGNORED_ENDPOINTS = [
            'GET /api/docs/spec',                     // Serves the OpenAPI spec itself
            'GET /api/v1/audio',                      // Signed URL proxy (infra, not user-facing)
            'POST /api/v1/csp-report',                // CSP violation reporting endpoint (browser-only)
        ];

        endpoints.forEach(endpoint => {
            if (IGNORED_ENDPOINTS.includes(endpoint)) return;

            const pathStr = endpoint.split(' ')[1];

            // Build regex: replace {param} with a pattern that matches any {param} in docs
            const regexStr = pathStr
                .split('/')
                .map(seg => {
                    if (seg.startsWith('{') && seg.endsWith('}')) {
                        // Match any param name in braces, or a wildcard
                        return '[^/]+';
                    }
                    // Escape literal segment
                    return seg.replace(/[.*+?^$|\\]/g, '\\$&');
                })
                .join('/');

            const pathRegex = new RegExp(regexStr);

            if (!pathRegex.test(docsContent)) {
                missingEndpoints.push(endpoint);
            }
        });

        if (missingEndpoints.length > 0) {
            console.error('Missing documentation for the following endpoints:', missingEndpoints);
        }

        expect(missingEndpoints).toEqual([]);
    });
});
