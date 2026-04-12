
import admin from 'firebase-admin';
import { credential } from 'firebase-admin';
import { getFirestore } from 'firebase-admin/firestore';


const appName = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || process.env.GCLOUD_PROJECT || 'vox-pop-default';

let adminApp: admin.app.App;

function getAdminApp(): admin.app.App {
    if (adminApp) {
        return adminApp;
    }

    const existingApp = admin.apps.find(app => app?.name === appName);
    if (existingApp) {
        adminApp = existingApp;
        return adminApp;
    }

    console.log(`[firebase-admin-script.ts] Initializing Firebase Admin SDK for app: ${appName}`);
    try {
        const useEmulators = process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATOR === 'true';

        if ((process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test') && useEmulators) {
            process.env.FIRESTORE_EMULATOR_HOST = 'localhost:8080';
            process.env.FIREBASE_AUTH_EMULATOR_HOST = 'localhost:9099';
            process.env.FIREBASE_STORAGE_EMULATOR_HOST = 'localhost:9199';
            adminApp = admin.initializeApp({
                projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
                storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET || `${process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID}.appspot.com`,
            }, appName);
            console.log('✅ Admin SDK connected to Firebase emulators');
            return adminApp;
        }

        let cred: admin.credential.Credential;
        if (process.env.ADMIN_SERVICE_ACCOUNT_JSON) {
            try {
                const serviceAccount = JSON.parse(process.env.ADMIN_SERVICE_ACCOUNT_JSON);
                cred = credential.cert(serviceAccount);
            } catch (e) {
                console.error('Failed to parse ADMIN_SERVICE_ACCOUNT_JSON:', e);
                cred = credential.applicationDefault();
            }
        } else {
            cred = credential.applicationDefault();
        }

        adminApp = admin.initializeApp({
            credential: cred,
            projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
            databaseURL: `https://${process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID}.firebaseio.com`,
            storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET || `${process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID}.appspot.com`,
        }, appName);

        console.log('📡 Admin SDK using production Firebase credentials');
        return adminApp;
    } catch (error) {
        console.error("Firebase admin initialization error:", error);
        throw error;
    }
}

let adminDb: FirebaseFirestore.Firestore;

export function getAdminDb() {
    if (adminDb) {
        return adminDb;
    }

    const db = getFirestore(getAdminApp());
    db.settings({ ignoreUndefinedProperties: true });
    adminDb = db;
    return db;
}
