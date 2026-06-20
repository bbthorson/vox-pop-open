import { initializeApp, getApps, getApp, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  type Auth,
  type AuthCredential,
  onAuthStateChanged,
  onIdTokenChanged,
  signOut,
  type User,
  signInWithPhoneNumber,
  linkWithPhoneNumber,
  RecaptchaVerifier,
  linkWithCredential,
  PhoneAuthProvider,
  type ConfirmationResult,
  signInWithCustomToken,
  connectAuthEmulator,
  initializeRecaptchaConfig
} from 'firebase/auth';
import {
  getFirestore,
  type Firestore,
  doc,
  updateDoc,
  arrayUnion,
  getDoc,
  query,
  collection,
  where,
  orderBy,
  limit,
  getDocs,
  onSnapshot,
  serverTimestamp,
  setDoc,
  addDoc,
  arrayRemove,
  connectFirestoreEmulator,
  type DocumentSnapshot,
  type FirestoreError
} from 'firebase/firestore';
import {
  getStorage,
  type FirebaseStorage,
  ref,
  uploadBytes,
  getDownloadURL,
  connectStorageEmulator
} from 'firebase/storage';
import { getFunctions, httpsCallable, connectFunctionsEmulator, type Functions } from 'firebase/functions';
import { getMessaging, type Messaging, getToken, onMessage, isSupported as isFcmSupported } from 'firebase/messaging';
import { getAnalytics, isSupported as isAnalyticsSupported, type Analytics } from 'firebase/analytics';

export const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
};

let app: FirebaseApp = undefined as unknown as FirebaseApp;
let auth: Auth = undefined as unknown as Auth;
let db: Firestore = undefined as unknown as Firestore;
let storage: FirebaseStorage = undefined as unknown as FirebaseStorage;
let functions: Functions = undefined as unknown as Functions;
let messaging: Messaging | undefined;
let analytics: Analytics | undefined;

/**
 * Outcome of `initializeRecaptchaConfig` (reCAPTCHA Enterprise activation for
 * phone auth). `null` while pending / not attempted (e.g. emulator or SSR),
 * `true` once Enterprise is active, `false` if activation FAILED — in which
 * case the SDK silently falls back to legacy reCAPTCHA v2 and the Enterprise
 * key configured in the console never generates assessments.
 *
 * Exposed via the `getRecaptchaEnterpriseReady` getter (NOT a bare exported
 * `let`): the flag flips asynchronously after module load, and Next.js
 * bundling can snapshot a re-exported primitive at import time — so importers
 * would be stuck on the initial `null`. A getter closes over the module-local
 * binding and always returns the live value.
 *
 * Read by the phone-OTP send path so a "Send code resolves but no SMS arrives"
 * report can be triaged: a `false` here means the Enterprise key is
 * misconfigured for this origin (see specs/auth-architecture.md + the OTP
 * delivery checklist), which is a leading cause of silent non-delivery.
 */
let recaptchaEnterpriseReady: boolean | null = null;
export const getRecaptchaEnterpriseReady = (): boolean | null =>
  recaptchaEnterpriseReady;

declare global {
  interface Window {
    EMULATORS_STARTED?: boolean;
  }
}

if (typeof window !== 'undefined') {
  // Validate config
  if (!firebaseConfig.apiKey) {
    console.error('Firebase API Key is missing. Make sure to set NEXT_PUBLIC_FIREBASE_API_KEY in your .env file.');
  }

  // If apiKey is missing, we can't initialize Firebase correctly.
  // We'll initialize it with dummy values if missing to prevent crash,
  // but auth/db operations will likely fail if attempted.
  // However, for static pages that don't immediately use auth, this allows rendering.
  try {
    app = !getApps().length ? initializeApp(firebaseConfig) : getApp();
  } catch (e) {
    console.error("Failed to initialize Firebase app:", e);
    // Fallback or re-throw depending on desired behavior.
    // If we are in an environment without keys, we might want to skip initialization.
  }

  if (app) {
    try {
      auth = getAuth(app);
      db = getFirestore(app);
      storage = getStorage(app);
      functions = getFunctions(app);
    } catch (e) {
      console.error("Failed to initialize Firebase services:", e);
    }

    // Only connect to emulators if explicitly enabled via environment variable.
    // This prevents auth/network-request-failed errors when emulators aren't running.
    const useEmulators =
      process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATOR === 'true' &&
      (process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test');

    // CRITICAL ORDERING: `connectAuthEmulator` must run before ANY other auth
    // use, or Firebase throws `auth/emulator-config-failed`. The reCAPTCHA init
    // below "uses" auth, so the emulator connect has to come first — otherwise
    // local client-side auth never connects and every client-authenticated
    // request (e.g. the Replies search) silently fails with no token.
    if (auth && useEmulators && !window.EMULATORS_STARTED) {
      try {
        // `auth` is guaranteed by the guard above; the others may be undefined
        // if their getter threw during init — guard each so one failure doesn't
        // abort the rest of the emulator wiring with a TypeError.
        connectAuthEmulator(auth, 'http://localhost:9099');
        if (db) connectFirestoreEmulator(db, 'localhost', 8080);
        if (storage) connectStorageEmulator(storage, 'localhost', 9199);
        if (functions) connectFunctionsEmulator(functions, 'localhost', 5001);
        window.EMULATORS_STARTED = true;
        console.log('✅ Connected to Firebase emulators');
      } catch (e) {
        console.error("Failed to connect to emulators:", e);
      }
    }

    // Activate reCAPTCHA Enterprise for phone auth. Without this, SDK v12 falls
    // back to legacy reCAPTCHA v2 and the Enterprise key configured in the
    // Firebase console never generates assessments. Skipped under the emulator:
    // it doesn't validate reCAPTCHA, and initializing it would trip the
    // connectAuthEmulator guard above.
    if (auth && !useEmulators) {
      initializeRecaptchaConfig(auth)
        .then(() => {
          recaptchaEnterpriseReady = true;
        })
        .catch((err) => {
          // Non-fatal for app boot, but NOT silent: a failed Enterprise
          // activation degrades phone auth to legacy v2 (or breaks SMS
          // delivery if the project enforces Enterprise), and that has read
          // as "Send code succeeds but no SMS arrives" in prod. Record the
          // outcome + log the Firebase error code so the send path and
          // browser logs can attribute the failure instead of swallowing it.
          recaptchaEnterpriseReady = false;
          const code =
            err && typeof err === 'object' && 'code' in err
              ? (err as { code?: string }).code
              : undefined;
          console.error(
            '[firebase] reCAPTCHA Enterprise activation failed — phone-OTP may not deliver SMS.',
            { code, error: err },
          );
        });
    } else if (auth && process.env.NODE_ENV === 'development') {
      console.log('📡 Using production Firebase (emulators not enabled)');
    }
  }

  isFcmSupported().then((supported) => {
    if (supported) {
      messaging = getMessaging(app);
    }
  });

  isAnalyticsSupported().then((supported) => {
    if (supported) {
      analytics = getAnalytics(app);
    }
  });
}

export {
  app,
  auth,
  db,
  storage,
  functions,
  messaging,
  analytics,
  // functions
  httpsCallable,
  // firestore
  doc,
  updateDoc,
  arrayUnion,
  getDoc,
  query,
  collection,
  where,
  orderBy,
  limit,
  getDocs,
  onSnapshot,
  serverTimestamp,
  setDoc,
  addDoc,
  arrayRemove,
  // storage
  ref,
  uploadBytes,
  getDownloadURL,
  // auth
  onAuthStateChanged,
  onIdTokenChanged,
  signOut,
  signInWithPhoneNumber,
  linkWithPhoneNumber,
  RecaptchaVerifier,
  linkWithCredential,
  PhoneAuthProvider,
  signInWithCustomToken,
  // messaging
  getMessaging,
  getToken,
  onMessage,
  isFcmSupported
};
export type { User, Auth, AuthCredential, FirebaseApp, Firestore, FirebaseStorage, Functions, ConfirmationResult, DocumentSnapshot, FirestoreError };
