import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { Lexicons, type LexiconDoc } from '@atproto/lexicon';
import type { OAuthSession } from '@bbthorson/atproto-cf-auth/server';
import { z } from 'zod';

/**
 * A group host that refuses what a real one refuses.
 *
 * The first version of the group write path passed its tests against fakes that
 * accepted any request, and could not have worked: it sent `type` for
 * `spaceType`, and records whose audio the host had never been given. This one
 * checks every body against the released lexicons (`lexicons/`), and keeps the
 * rules of `group-host` 0.16.0 that our writes depend on: a record may name
 * only blobs uploaded to the account, a space must exist to be written to, and
 * `createRecord` refuses a taken key.
 */

const LEXICON_DIR = new URL('./lexicons/', import.meta.url);

function loadLexicons(): Lexicons {
    const lexicons = new Lexicons();
    for (const file of readdirSync(LEXICON_DIR).filter((f) => f.endsWith('.json'))) {
        // `space-ref` is newer than the published validator; checked as a plain string.
        const json = readFileSync(new URL(file, LEXICON_DIR), 'utf8').replace(/,\s*"format":\s*"space-ref"/g, '');
        lexicons.add(JSON.parse(json) as LexiconDoc);
    }
    return lexicons;
}

const lexicons = loadLexicons();

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

/** The CID atproto gives a blob: CIDv1, raw codec, sha2-256. */
export function blobCid(bytes: Uint8Array): string {
    const cid = Buffer.concat([Buffer.from([0x01, 0x55, 0x12, 0x20]), createHash('sha256').update(bytes).digest()]);
    let bits = '';
    for (const byte of cid) bits += byte.toString(2).padStart(8, '0');
    let out = 'b';
    for (let i = 0; i < bits.length; i += 5) out += BASE32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)];
    return out;
}

const BodySchema = z.object({
    space: z.string().optional(),
    spaceType: z.string().optional(),
    skey: z.string().optional(),
    collection: z.string().optional(),
    rkey: z.string().optional(),
    record: z.record(z.string(), z.unknown()).optional(),
});

export class FakeGroupHost {
    readonly blobs = new Set<string>();
    readonly spaces = new Set<string>();
    /** Every record's URI and body. */
    readonly records = new Map<string, unknown>();
    readonly calls: string[] = [];
    /** Answer the next call to a method with this instead. Used once. */
    readonly failNext = new Map<string, { status: number; error: string; message: string }>();
    /** Runs before each call: for something that happens while a write is under way. */
    onCall: ((method: string) => Promise<void>) | null = null;

    constructor(readonly groupDid: string) {}

    get session(): OAuthSession {
        return { fetchHandler: (path: string, init?: RequestInit) => this.handle(path, init) } as unknown as OAuthSession;
    }

    recordKeys(): string[] {
        return [...this.records.keys()].map((uri) => uri.slice(uri.lastIndexOf('/') + 1));
    }

    private async handle(path: string, init?: RequestInit): Promise<Response> {
        const method = path.replace('/xrpc/', '');
        this.calls.push(method);
        await this.onCall?.(method);

        const refuse = (error: string, message: string, status = 400) => Response.json({ error, message }, { status });
        const failure = this.failNext.get(method);
        if (failure) {
            this.failNext.delete(method);
            return refuse(failure.error, failure.message, failure.status);
        }

        if (method === 'com.atproto.repo.uploadBlob') {
            const bytes = new Uint8Array(await new Response(init?.body).arrayBuffer());
            const mimeType = new Headers(init?.headers).get('content-type');
            const cid = blobCid(bytes);
            this.blobs.add(cid);
            return Response.json({ blob: { $type: 'blob', ref: { $link: cid }, mimeType, size: bytes.length } });
        }

        const json: unknown = JSON.parse(String(init?.body));
        try {
            lexicons.assertValidXrpcInput(method, json);
        } catch (err) {
            return refuse('InvalidRequest', err instanceof Error ? err.message : 'invalid');
        }
        const body = BodySchema.parse(json);

        if (method === 'com.atproto.space.createSpace') {
            const space = `at:space/${this.groupDid}/${body.spaceType}/${body.skey}`;
            if (this.spaces.has(space)) return refuse('SpaceAlreadyExists', `${space} exists`);
            this.spaces.add(space);
            return Response.json({ space });
        }
        if (body.space !== undefined && !this.spaces.has(body.space)) {
            return refuse('SpaceNotFound', 'the group has no such space');
        }
        if (method === 'com.atproto.space.deleteSpace') {
            for (const uri of this.records.keys()) if (uri.startsWith(`${body.space}/`)) this.records.delete(uri);
            this.spaces.delete(body.space!);
            return new Response(null, { status: 200 });
        }

        const rkey = body.rkey ?? `3generated${this.records.size}`;
        const uri = body.space
            ? `${body.space}/${this.groupDid}/${body.collection}/${rkey}`
            : `at://${this.groupDid}/${body.collection}/${rkey}`;
        if (method.endsWith('.deleteRecord')) {
            if (body.space && !this.records.has(uri)) return refuse('RecordNotFound', `there is no record at ${uri}`);
            this.records.delete(uri);
            return Response.json({});
        }
        if (method.endsWith('.createRecord') && this.records.has(uri)) {
            return refuse('RecordAlreadyExists', `there is a record already at ${uri}`);
        }
        const named = /"\$link":"([^"]+)"/.exec(JSON.stringify(body.record ?? {}))?.[1];
        if (named && !this.blobs.has(named)) {
            return refuse('InvalidRequest', `blob ${named} was not uploaded to ${this.groupDid}`);
        }
        this.records.set(uri, body.record);
        const cid = `bafyrei${createHash('sha256').update(JSON.stringify(body.record)).digest('hex').slice(0, 40)}`;
        return Response.json({ uri, cid });
    }
}
