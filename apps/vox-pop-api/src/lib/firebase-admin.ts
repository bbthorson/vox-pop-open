import admin from 'firebase-admin';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';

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
 * verification). It does not touch Storage.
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

        const emulatorProjectId = process.env.GCLOUD_PROJECT || process.env.FIREBASE_PROJECT_ID || 'vox-pop-simple';
        adminApp = admin.initializeApp({ projectId: emulatorProjectId }, appName);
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
        },
        appName,
    );
    console.log(`[firebase-admin] initialized production app: ${appName}`);
    return adminApp;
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

export function isUsingEmulator(): boolean {
    return process.env.VOXPOP_USE_EMULATOR === 'true';
}

/** Access to the `admin` namespace for `admin.firestore.FieldValue` etc. */
export function getAdmin() {
    getAdminApp();
    return admin;
}
