import { Storage } from '@google-cloud/storage';

/**
 * Where built renditions are cached.
 *
 * A port with one binding, for the same reason `lib/ports/` exists in the BFF:
 * the choice of backend is *stated* in one place rather than implied by whoever
 * imported what, and swapping it is an edit to `renditionCache` below rather
 * than a rewrite of the transcoder.
 *
 * That swap is scheduled. `specs/future/cloudflare-migration.md` § 8.2 moves
 * this cache to R2, and § 9 notes what it buys: these two methods are the ONLY
 * reason this service talks to Google Cloud storage APIs at all, so an R2
 * binding leaves a container whose sole remaining tie to GCP is that it happens
 * to run on Cloud Run.
 *
 * Objects are content-addressed and immutable — a CID's bytes never change — so
 * an implementation needs no invalidation, no TTL, and no write-conflict story.
 * Concurrent writers of the same key write identical bytes.
 */
export interface RenditionCache {
    /** The cached mp3 for a CID, or null when it has not been built yet. */
    read(cid: string): Promise<Buffer | null>;
    /** Store the mp3 for a CID. Overwriting with identical bytes is expected. */
    write(cid: string, mp3: Buffer): Promise<void>;
}

/**
 * Object prefix. Keeps its original spelling — the objects already built under
 * `renditions/telephony/` when this ran as a Firebase Function stay cache hits
 * rather than being orphaned by a rename. The creator-download path shares them;
 * the prefix is historical, not a scope.
 */
const RENDITION_PREFIX = 'renditions/telephony';

/**
 * The bucket holding the cache.
 *
 * Named EXPLICITLY, unlike the Firebase Function this replaces. That version
 * called `admin.storage().bucket()` with no argument and got Firebase's default
 * bucket for the project — convenient, and invisible: nothing in the source said
 * which bucket it meant. Since this service no longer initializes a Firebase app
 * there is no default to resolve, and making it an env var is the honest form.
 *
 * The value below is that same default bucket, so behaviour is unchanged.
 *
 * ⚠️ Note it is in `vox-pop-simple`, while the SOURCE blobs are in
 * `antiphony-core` — two projects. § 8.2 of the migration spec depends on that
 * distinction; do not collapse the two names.
 */
const RENDITION_BUCKET = process.env.RENDITION_BUCKET ?? 'vox-pop-simple.firebasestorage.app';

/**
 * Lazily constructed so importing this module never touches credentials —
 * which is what lets the unit tests import the transcoder without a GCP
 * environment.
 */
let storage: Storage | null = null;
function bucket() {
    storage ??= new Storage();
    return storage.bucket(RENDITION_BUCKET);
}

/** Google Cloud Storage binding. Replaced by an R2 one at § 8.2. */
export const gcsRenditionCache: RenditionCache = {
    async read(cid) {
        const file = bucket().file(`${RENDITION_PREFIX}/${cid}.mp3`);
        const [exists] = await file.exists();
        if (!exists) return null;
        const [buf] = await file.download();
        return buf;
    },

    async write(cid, mp3) {
        const file = bucket().file(`${RENDITION_PREFIX}/${cid}.mp3`);
        await file.save(mp3, { contentType: 'audio/mpeg', resumable: false });
    },
};

/** The binding in use. This is the line § 8.2 edits. */
export const renditionCache: RenditionCache = gcsRenditionCache;
