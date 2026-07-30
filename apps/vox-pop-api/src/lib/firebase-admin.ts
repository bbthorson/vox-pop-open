import admin from 'firebase-admin';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { getStorage } from 'firebase-admin/storage';
import { getMessaging } from 'firebase-admin/messaging';

// firebase-admin is CommonJS. Node's ESM loader only exposes the default
// export; named imports fail at runtime. Destructure from the default.
const { credential } = admin;

/**
 * Firebase Admin SDK bootstrap for the Vox Pop BFF (`@vox-pop/api`). Mirrors
 * `apps/relationships/src/lib/firebase-admin.ts` (same emulator detection via
 * `VOXPOP_USE_EMULATOR`, same `ADMIN_SERVICE_ACCOUNT_JSON` → ADC credential
 * fallback, same lazy-init pattern). Differs only in the app name.
 *
 * The BFF owns Vox Pop app data (connector configs, organizations, screening,
 * notifications, channels, app-enrichment) and needs Firestore + Auth (bearer
 * verification), plus Storage for the one thing it stages bytes for — see
 * `getAdminStorage()` below.
 */

const appName = process.env.FIREBASE_PROJECT_ID || process.env.GCLOUD_PROJECT || 'vox-pop-api';

let adminApp: admin.app.App | undefined;

function getAdminApp(): admin.app.App {
    if (adminApp) return adminApp;

    const existing = admin.apps.find((a) => a?.name === appName);
    if (existing) {
        adminApp = existing;
        return adminApp;
    }

    const useEmulators = process.env.VOXPOP_USE_EMULATOR === 'true';

    if (useEmulators) {
        process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
        process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
        // Storage too — the BFF is now the ONLY service that writes to Storage
        // (`lib/pending-uploads.ts`, the anonymous embed-redirect staging area).
        // Without this the Admin SDK ignores the running storage emulator and
        // `getAdminStorage().bucket()` resolves to the REAL production bucket,
        // so a local `dev:stack` upload writes to prod. Port 9199 matches
        // `firebase.json` and apps/web's identical line in its own bootstrap.
        process.env.FIREBASE_STORAGE_EMULATOR_HOST =
            process.env.FIREBASE_STORAGE_EMULATOR_HOST || '127.0.0.1:9199';

        const emulatorProjectId = process.env.GCLOUD_PROJECT || process.env.FIREBASE_PROJECT_ID || 'vox-pop-simple';
        adminApp = admin.initializeApp(
            { projectId: emulatorProjectId, storageBucket: storageBucketFor(emulatorProjectId) },
            appName,
        );
        console.log('[firebase-admin] connected to emulators');
        return adminApp;
    }

    let cred: admin.credential.Credential;
    if (process.env.ADMIN_SERVICE_ACCOUNT_JSON) {
        try {
            const serviceAccount = JSON.parse(process.env.ADMIN_SERVICE_ACCOUNT_JSON);
            cred = credential.cert(serviceAccount);
        } catch (e) {
            console.error('[firebase-admin] failed to parse ADMIN_SERVICE_ACCOUNT_JSON, falling back to ADC', e);
            cred = credential.applicationDefault();
        }
    } else {
        cred = credential.applicationDefault();
    }

    const projectId = process.env.FIREBASE_PROJECT_ID || process.env.GCLOUD_PROJECT;
    adminApp = admin.initializeApp(
        {
            credential: cred,
            databaseURL: projectId ? `https://${projectId}.firebaseio.com` : undefined,
            storageBucket: storageBucketFor(projectId),
        },
        appName,
    );
    console.log(`[firebase-admin] initialized production app: ${appName}`);
    return adminApp;
}

/**
 * The bucket `getAdminStorage().bucket()` (no argument) resolves to. Without it
 * on the app options, that call throws `Bucket name not specified` — the SDK has
 * no default.
 *
 * The default is `<project>.firebasestorage.app`, NOT the `<project>.appspot.com`
 * that older Firebase projects (and core-api's copy of this bootstrap) assume:
 * vox-pop-simple has no `.appspot.com` bucket at all, so that spelling resolves
 * to a bucket that does not exist and fails at first use. Overridable via
 * `FIREBASE_STORAGE_BUCKET` if the project is ever re-provisioned.
 */
function storageBucketFor(projectId: string | undefined): string | undefined {
    if (process.env.FIREBASE_STORAGE_BUCKET) return process.env.FIREBASE_STORAGE_BUCKET;
    return projectId ? `${projectId}.firebasestorage.app` : undefined;
}

let adminDb: FirebaseFirestore.Firestore | undefined;

export function getAdminDb(): FirebaseFirestore.Firestore {
    if (adminDb) return adminDb;
    const db = getFirestore(getAdminApp());
    try {
        db.settings({ ignoreUndefinedProperties: true });
    } catch (error: unknown) {
        const e = error as { code?: string; message?: string };
        if (e.code !== 'FAILED_PRECONDITION' && !(e.message && e.message.includes('already been initialized'))) {
            throw error;
        }
    }
    adminDb = db;
    return db;
}

export function getAdminAuth() {
    return getAuth(getAdminApp());
}

/**
 * Firebase Storage, for the ONE thing the BFF stores bytes for: the anonymous
 * pending-upload holding area (`lib/pending-uploads.ts`).
 *
 * The BFF does not own audio. Canonical audio bytes live in **Antiphony's**
 * bucket, content-addressed (F7 D) — the BFF only brokers the upload. The
 * pending area is a TTL-swept staging buffer for the embed-redirect flow, where
 * the recording exists before we know who's replying, and Antiphony's upload
 * requires an acting actor. Bytes are moved to Antiphony (and deleted here) the
 * moment the reply binds.
 */
export function getAdminStorage() {
    return getStorage(getAdminApp());
}

/**
 * FCM, for reply push notifications (`adapters/outbound/firebase/reply-notifications.ts`).
 *
 * This MUST exist rather than callers reaching for `getAdmin().messaging()`.
 * This bootstrap only ever creates a **named** app, never the default one, and
 * `admin.messaging()` resolves against the default — so it throws `app/no-app`
 * at runtime. `admin.firestore.FieldValue`/`.Timestamp` are static and do NOT
 * have this problem, which is exactly why the bug hid: the same `getAdmin()`
 * handle works for the Firestore statics on either side of the messaging call.
 */
export function getAdminMessaging() {
    return getMessaging(getAdminApp());
}

export function isUsingEmulator(): boolean {
    return process.env.VOXPOP_USE_EMULATOR === 'true';
}

/**
 * Access to the `admin` namespace for the Firestore **statics** —
 * `admin.firestore.FieldValue`, `admin.firestore.Timestamp`. Those resolve
 * without an app.
 *
 * Do NOT use this to reach a service getter (`admin.messaging()`,
 * `admin.storage()`, `admin.auth()`); those need the default app and will throw
 * `app/no-app`. Use `getAdminMessaging()` / `getAdminStorage()` / `getAdminAuth()`.
 */
export function getAdmin() {
    getAdminApp();
    return admin;
}
