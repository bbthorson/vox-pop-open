// src/lib/firebase/admin.ts
import 'server-only';
import admin from 'firebase-admin';
import { credential } from 'firebase-admin';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { getStorage } from 'firebase-admin/storage';

/**
 * This module provides easy access to Firebase Admin services.
 * It uses a lazy-loading pattern, where the admin app is initialized
 * only when a service is first requested. This is crucial for compatibility
 * with Next.js build and serverless environments.
 */

// Define the app name using the project ID from environment variables for consistency.
const appName = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || process.env.GCLOUD_PROJECT || 'vox-pop-default';

// A variable to hold the singleton instance of the Firebase Admin App.
let adminApp: admin.app.App;

/**
 * Provides a singleton instance of the Firebase Admin App.
 * This function ensures that the Firebase Admin SDK is initialized only once.
 * It includes checks to prevent initialization on the client-side and to handle
 * module re-loading in different environments.
 *
 * @returns {admin.app.App} The initialized Firebase Admin App instance.
 * @throws {Error} If initialization is attempted on the client-side or if credentials are not set.
 */
function getAdminApp(): admin.app.App {
  // This check ensures that the Firebase Admin SDK is not initialized in the browser.
  // The Admin SDK is intended for server-side use only.
  if (typeof window !== 'undefined') {
    throw new Error('Firebase Admin SDK can only be initialized on the server.');
  }

  // If the app is already initialized, return the existing instance.
  if (adminApp) {
    return adminApp;
  }

  // Check if an app with the same name is already initialized.
  // This can happen in environments where modules are re-loaded, such as during development.
  const existingApp = admin.apps.find(app => app?.name === appName);
  if (existingApp) {
    adminApp = existingApp;
    return adminApp;
  }

  console.log(`[firebase-admin.ts] Initializing Firebase Admin SDK for app: ${appName}`);
  try {
    // Only use emulators if explicitly enabled via environment variable
    // This matches the client SDK behavior to prevent token verification mismatches
    const useEmulators = process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATOR === 'true';

    if ((process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test') && useEmulators) {
      process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
      process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099';
      process.env.FIREBASE_STORAGE_EMULATOR_HOST = '127.0.0.1:9199';
      // projectId must match .firebaserc (emulator project) to avoid session cookie aud mismatch
      const emulatorProjectId = process.env.GCLOUD_PROJECT || process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || 'vox-pop-simple';
      adminApp = admin.initializeApp({
        projectId: emulatorProjectId,
        storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET || `${emulatorProjectId}.appspot.com`,
      }, appName);
      console.log('✅ Admin SDK connected to Firebase emulators');
      return adminApp;
    }

    // In production, prioritize the service account from the environment variable.
    // This is for App Hosting compatibility.
    let cred: admin.credential.Credential;
    if (process.env.ADMIN_SERVICE_ACCOUNT_JSON) {
      try {
        const serviceAccount = JSON.parse(process.env.ADMIN_SERVICE_ACCOUNT_JSON);
        cred = credential.cert(serviceAccount);
      } catch (e) {
        console.error('Failed to parse ADMIN_SERVICE_ACCOUNT_JSON:', e);
        // Fallback to Application Default Credentials if parsing fails
        cred = credential.applicationDefault();
      }
    } else {
      // Use Application Default Credentials (ADC) if the env var is not set.
      // This is the recommended approach for most Google Cloud environments.
      cred = credential.applicationDefault();
    }

    adminApp = admin.initializeApp({
      credential: cred,
      databaseURL: `https://${process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID}.firebaseio.com`,
      storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET || `${process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID}.appspot.com`,
    }, appName);

    console.log('📡 Admin SDK using production Firebase credentials');
    return adminApp;
  } catch (error) {
    console.error("Firebase admin initialization error:", error);
    // Re-throw the error to ensure that failures in initialization are not silent.
    // This helps in debugging issues related to service account credentials or configuration.
    throw error;
  }
}


// Singleton instance for Firestore
let adminDb: FirebaseFirestore.Firestore;

/**
 * Gets the Firestore admin instance.
 * @returns The Firestore admin instance.
 */
export function getAdminDb() {
  if (adminDb) {
    return adminDb;
  }

  const db = getFirestore(getAdminApp());
  try {
    db.settings({ ignoreUndefinedProperties: true });
  } catch (error: unknown) {
    // Ignore error if settings are already applied (e.g. during hot reload or if already initialized)
    // The error message might vary slightly, so we check for the key phrase or code if available.
    const e = error as { code?: string; message?: string };
    if (e.code === 'FAILED_PRECONDITION' || (e.message && e.message.includes('already been initialized'))) {
      // Settings already applied, which is fine.
    } else {
      throw error;
    }
  }
  adminDb = db;
  return db;
}

/**
 * Gets the Storage admin instance.
 * @returns The Storage admin instance.
 */
export function getAdminStorage() {
  return getStorage(getAdminApp());
}

/**
 * Gets the Auth admin instance.
 * @returns The Auth admin instance.
 */
export function getAdminAuth() {
  return getAuth(getAdminApp());
}

/**
 * Whether the Firebase Auth Emulator is in use.
 * When true, revocation checks in verifySessionCookie/verifyIdToken
 * should be skipped as the emulator doesn't fully support them.
 */
export function isUsingEmulator(): boolean {
  return process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATOR === 'true';
}

/**
 * Gets the main Firebase admin namespace.
 * This function also ensures the admin app is initialized.
 * @returns The Firebase admin namespace.
 */
export function getAdmin() {
  getAdminApp(); // Ensures the app is initialized before returning the namespace.
  return admin;
}
