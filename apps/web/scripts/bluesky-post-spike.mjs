#!/usr/bin/env node
/**
 * Bluesky posting spike (`specs/future/bluesky-posting.md` § 6, P0). Not
 * product code: run by hand, against a test account, to answer the two
 * questions only a real account can.
 *
 *   1. Does an audiogram posted with a plain `uploadBlob` to the PDS play in
 *      Bluesky, or does it have to go through the video service?
 *   2. Does either path work on a PDS that isn't Bluesky's?
 *
 * It signs in with an app password, not OAuth. The permissions question is
 * answered separately (the spec's § 2.1 strings were checked against
 * `@atproto/oauth-scopes`); this checks what the network does with the post.
 *
 * Usage, with a share video downloaded from the dashboard's share dialog:
 *
 *   BSKY_HANDLE=you.bsky.social BSKY_APP_PASSWORD=xxxx-xxxx-xxxx-xxxx \
 *     node apps/web/scripts/bluesky-post-spike.mjs post video.mp4 \
 *       --mode direct|service --link https://voxpop.audio/@you/abc \
 *       [--title "The question"] [--vtt captions.vtt] [--alt "Alt text"] [--vertical]
 *
 *   ... bluesky-post-spike.mjs delete at://did:plc:…/app.bsky.feed.post/…  [more URIs]
 *
 * BSKY_SERVICE is where to sign in (default https://bsky.social); for another
 * PDS, set it to that PDS. The script then talks to the PDS named in the
 * account's DID document.
 */
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';

const VIDEO_SERVICE = 'https://video.bsky.app';

function arg(name) {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 ? process.argv[i + 1] : undefined;
}

async function xrpc(base, method, { token, query, json, body, contentType } = {}) {
    const url = new URL(`/xrpc/${method}`, base);
    for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, String(v));
    const headers = {};
    if (token) headers.authorization = `Bearer ${token}`;
    if (json !== undefined) headers['content-type'] = 'application/json';
    if (contentType) headers['content-type'] = contentType;
    const res = await fetch(url, {
        method: json !== undefined || body !== undefined ? 'POST' : 'GET',
        headers,
        body: json !== undefined ? JSON.stringify(json) : body,
        redirect: 'manual',
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : {};
    if (!res.ok) {
        const err = new Error(`${method} → ${res.status} ${data.error ?? ''} ${data.message ?? ''}`.trim());
        err.status = res.status;
        err.data = data;
        throw err;
    }
    return data;
}

async function signIn() {
    const identifier = process.env.BSKY_HANDLE;
    const password = process.env.BSKY_APP_PASSWORD;
    if (!identifier || !password) throw new Error('Set BSKY_HANDLE and BSKY_APP_PASSWORD (an app password, not your password).');
    const entry = process.env.BSKY_SERVICE ?? 'https://bsky.social';
    const session = await xrpc(entry, 'com.atproto.server.createSession', { json: { identifier, password } });
    const pds = session.didDoc?.service?.find((s) => s.id === '#atproto_pds')?.serviceEndpoint ?? entry;
    console.log(`signed in as ${session.handle} (${session.did}) on ${pds}`);
    return { did: session.did, token: session.accessJwt, pds };
}

/** A link facet over the URL's bytes in `text`. Facets index UTF-8 bytes, not characters. */
function linkFacet(text, url) {
    const enc = new TextEncoder();
    const start = text.indexOf(url);
    const byteStart = enc.encode(text.slice(0, start)).length;
    return {
        index: { byteStart, byteEnd: byteStart + enc.encode(url).length },
        features: [{ $type: 'app.bsky.richtext.facet#link', uri: url }],
    };
}

/** Path 1: the mp4 straight to the PDS, as any blob. */
async function uploadDirect(session, mp4) {
    const { blob } = await xrpc(session.pds, 'com.atproto.repo.uploadBlob', {
        token: session.token,
        body: mp4,
        contentType: 'video/mp4',
    });
    return blob;
}

/**
 * Path 2: through Bluesky's video service, which processes the video and then
 * stores it on the PDS itself. It needs a service-auth token from the PDS,
 * scoped to `uploadBlob` on that PDS: under OAuth that is the
 * `rpc:com.atproto.repo.uploadBlob?aud=*` permission.
 */
async function uploadViaService(session, mp4, name) {
    const pdsDid = `did:web:${new URL(session.pds).hostname}`;
    const { token } = await xrpc(session.pds, 'com.atproto.server.getServiceAuth', {
        token: session.token,
        query: { aud: pdsDid, lxm: 'com.atproto.repo.uploadBlob', exp: Math.floor(Date.now() / 1000) + 30 * 60 },
    });
    let jobId;
    try {
        const res = await xrpc(VIDEO_SERVICE, 'app.bsky.video.uploadVideo', {
            token,
            query: { did: session.did, name },
            body: mp4,
            contentType: 'video/mp4',
        });
        jobId = res.jobStatus?.jobId ?? res.jobId;
    } catch (err) {
        // The same bytes uploaded before answer 409 with the existing job.
        if (err.status !== 409 || !err.data?.jobId) throw err;
        jobId = err.data.jobId;
    }
    console.log(`video service job ${jobId}`);
    for (let i = 0; i < 120; i++) {
        const { jobStatus } = await xrpc(VIDEO_SERVICE, 'app.bsky.video.getJobStatus', { query: { jobId } });
        if (jobStatus.blob) return jobStatus.blob;
        if (jobStatus.state === 'JOB_STATE_FAILED') throw new Error(`video processing failed: ${jobStatus.error ?? jobStatus.message ?? ''}`);
        process.stdout.write(`  ${jobStatus.state} ${jobStatus.progress ?? ''}\r`);
        await new Promise((r) => setTimeout(r, 2000));
    }
    throw new Error('video processing did not finish in four minutes');
}

async function createPost(session, record) {
    return xrpc(session.pds, 'com.atproto.repo.createRecord', {
        token: session.token,
        json: { repo: session.did, collection: 'app.bsky.feed.post', record: { $type: 'app.bsky.feed.post', ...record } },
    });
}

function webUrl(handleOrDid, uri) {
    return `https://bsky.app/profile/${handleOrDid}/post/${uri.split('/').pop()}`;
}

async function post() {
    const file = process.argv[3];
    const mode = arg('mode');
    const link = arg('link');
    if (!file || !['direct', 'service'].includes(mode ?? '') || !link) {
        throw new Error('post <video.mp4> --mode direct|service --link <prompt url> [--title …] [--vtt …] [--alt …]');
    }
    const title = arg('title') ?? 'Spike: a Vox Pop prompt';
    const session = await signIn();
    const mp4 = await readFile(file);
    console.log(`uploading ${basename(file)} (${(mp4.length / 1e6).toFixed(1)} MB), ${mode}`);
    const started = Date.now();
    const video = mode === 'direct' ? await uploadDirect(session, mp4) : await uploadViaService(session, mp4, basename(file));
    console.log(`\nuploaded in ${((Date.now() - started) / 1000).toFixed(1)}s`);

    const captions = [];
    const vttPath = arg('vtt');
    if (vttPath) {
        const vtt = await readFile(vttPath);
        const { blob } = await xrpc(session.pds, 'com.atproto.repo.uploadBlob', { token: session.token, body: vtt, contentType: 'text/vtt' });
        captions.push({ lang: 'en', file: blob });
    }

    const text = `${title}\n\nReply with your voice: ${link}`;
    const first = await createPost(session, {
        text,
        facets: [linkFacet(text, link)],
        langs: ['en'],
        createdAt: new Date().toISOString(),
        embed: {
            $type: 'app.bsky.embed.video',
            video,
            ...(captions.length ? { captions } : {}),
            ...(arg('alt') ? { alt: arg('alt') } : {}),
            aspectRatio: arg('vertical') !== undefined || process.argv.includes('--vertical')
                ? { width: 720, height: 1280 }
                : { width: 720, height: 720 },
        },
    });
    const ref = { uri: first.uri, cid: first.cid };
    const second = await createPost(session, {
        text: 'Answer it on Vox Pop:',
        langs: ['en'],
        createdAt: new Date().toISOString(),
        reply: { root: ref, parent: ref },
        embed: {
            $type: 'app.bsky.embed.external',
            external: { uri: link, title, description: 'Reply with your voice.' },
        },
    });

    console.log(`\npost 1: ${first.uri}\n        ${webUrl(session.did, first.uri)}`);
    console.log(`post 2: ${second.uri}\n        ${webUrl(session.did, second.uri)}`);
    console.log('\nOpen post 1 in the Bluesky app and on bsky.app: does the video play, with sound, and the captions?');
    console.log(`To remove both: node apps/web/scripts/bluesky-post-spike.mjs delete ${second.uri} ${first.uri}`);
}

async function remove() {
    const uris = process.argv.slice(3);
    if (uris.length === 0) throw new Error('delete <at-uri> [more]');
    const session = await signIn();
    for (const uri of uris) {
        const [, , repo, collection, rkey] = uri.split('/');
        await xrpc(session.pds, 'com.atproto.repo.deleteRecord', { token: session.token, json: { repo, collection, rkey } });
        console.log(`deleted ${uri}`);
    }
}

const command = process.argv[2];
(command === 'post' ? post() : command === 'delete' ? remove() : Promise.reject(new Error('post | delete')))
    .catch((err) => {
        console.error(String(err.message ?? err));
        process.exit(1);
    });
