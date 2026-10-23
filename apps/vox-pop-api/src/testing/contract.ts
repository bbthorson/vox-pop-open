import { readFileSync } from 'node:fs';
import { expect } from 'vitest';

/**
 * Assert that a response carries no field its declared schema does not.
 *
 * Route response schemas are documentation: nothing in the BFF parses a handler's
 * output against them, and TypeScript's structural typing lets a spread of a
 * wider object satisfy a narrower response type. That is how a full profile once
 * reached the prompt owner with every check green. This closes the gap in the
 * route tests, where it is cheap: it walks the body alongside the operation's
 * declared 200 schema in the committed `openapi.json` (which `openapi:check`
 * keeps equal to the code) and reports every key the schema does not declare.
 *
 * ```typescript
 * expectNoUndeclaredFields(body, 'get', '/api/v1/people');
 * ```
 *
 * What it does NOT do: check types or required keys (TypeScript already does),
 * or catch a field the schema *does* declare but should not (that is a schema
 * mistake, not a drift). Over-wide schemas are fixed by narrowing the schema.
 */

interface JsonSchema {
    $ref?: string;
    type?: string | string[];
    properties?: Record<string, JsonSchema>;
    additionalProperties?: boolean | JsonSchema;
    items?: JsonSchema;
    anyOf?: JsonSchema[];
    oneOf?: JsonSchema[];
    allOf?: JsonSchema[];
}

interface OpenApiDoc {
    paths: Record<string, Record<string, { responses?: Record<string, { content?: Record<string, { schema?: JsonSchema }> }> }>>;
    components?: { schemas?: Record<string, JsonSchema> };
}

let cached: OpenApiDoc | undefined;
function doc(): OpenApiDoc {
    cached ??= JSON.parse(readFileSync(new URL('../../openapi.json', import.meta.url), 'utf8')) as OpenApiDoc;
    return cached;
}

function resolve(schema: JsonSchema): JsonSchema {
    if (!schema.$ref) return schema;
    const name = schema.$ref.replace('#/components/schemas/', '');
    const target = doc().components?.schemas?.[name];
    if (!target) throw new Error(`openapi.json has no component schema ${name}`);
    return resolve(target);
}

/** Every schema a value may be described by at this position (flattening composition). */
function variants(schema: JsonSchema): JsonSchema[] {
    const s = resolve(schema);
    const parts = [...(s.anyOf ?? []), ...(s.oneOf ?? []), ...(s.allOf ?? [])];
    return parts.length > 0 ? [s, ...parts.flatMap(variants)] : [s];
}

function undeclared(value: unknown, schema: JsonSchema, path: string, out: string[]): void {
    const options = variants(schema);
    if (Array.isArray(value)) {
        for (const [i, item] of value.entries()) {
            const itemSchemas = options.map((o) => o.items).filter((s): s is JsonSchema => !!s);
            for (const s of itemSchemas.length > 0 ? itemSchemas : []) undeclared(item, s, `${path}[${i}]`, out);
        }
        return;
    }
    if (value === null || typeof value !== 'object') return;
    const declared = options.flatMap((o) => Object.keys(o.properties ?? {}));
    // An object that declares `additionalProperties` (or no properties at all, as
    // for a free-form record) is open by design; skip it.
    const open = options.some((o) => o.additionalProperties !== undefined && o.additionalProperties !== false);
    if (open || declared.length === 0) return;
    for (const [key, child] of Object.entries(value)) {
        if (!declared.includes(key)) {
            out.push(`${path}.${key}`);
            continue;
        }
        const childSchemas = options.map((o) => o.properties?.[key]).filter((s): s is JsonSchema => !!s);
        for (const s of childSchemas) undeclared(child, s, `${path}.${key}`, out);
    }
}

/** Keys present in `body` that the operation's declared `status` response does not declare. */
export function undeclaredFields(body: unknown, method: string, path: string, status = '200'): string[] {
    const response = doc().paths[path]?.[method.toLowerCase()]?.responses?.[status];
    const schema = response?.content?.['application/json']?.schema;
    if (!schema) throw new Error(`openapi.json declares no JSON ${status} response for ${method} ${path}`);
    const out: string[] = [];
    undeclared(body, schema, '$', out);
    return out;
}

export function expectNoUndeclaredFields(body: unknown, method: string, path: string, status = '200'): void {
    expect(undeclaredFields(body, method, path, status), `fields not declared by ${method} ${path} ${status}`).toEqual([]);
}
