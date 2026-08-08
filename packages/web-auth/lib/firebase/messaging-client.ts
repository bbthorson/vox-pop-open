import { initializeApp, getApps, getApp, type FirebaseApp } from 'firebase/app';
import { getMessaging, getToken, onMessage, isSupported as isFcmSupported } from 'firebase/messaging';

/**
 * Firebase **messaging only** — `firebase/app` + `firebase/messaging`, nothing else.
 *
 * ## Why this exists separately from `client.ts`
 *
 * `client.ts` is a barrel that imports auth, firestore, storage, functions,
 * messaging and analytics, so importing *anything* from it pulls the whole SDK
 * into the bundle. After identity phase 1 apps/web's only remaining Firebase
 * need is FCM push (`use-notifications.ts`, `foreground-messages.ts`) — and FCM
 * never depended on Firebase Auth. Pointing those two at the barrel would have
 * kept ~200kB of auth/firestore/storage in the dashboard bundle to serve a
 * feature that uses none of it.
 *
 * So: import this from FCM code, and `client.ts` only from code that genuinely
 * needs the rest. Adding an auth/firestore/storage export here would defeat the
 * entire point — don't.
 *
 * ## No emulator wiring
 *
 * Deliberate. There is no FCM emulator; push always talks to the real service,
 * which is what `client.ts` effectively did for messaging too (its
 * `connect*Emulator` calls cover auth/firestore/storage/functions only).
 */

const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
};

let app: FirebaseApp = undefined as unknown as FirebaseApp;

if (typeof window !== 'undefined') {
  try {
    // `getApp()` when one already exists: `client.ts` may have initialized the
    // same default app, and calling `initializeApp` twice throws. Sharing one
    // app instance is also what lets both modules coexist during any period
    // where something still imports the barrel.
    app = !getApps().length ? initializeApp(firebaseConfig) : getApp();
  } catch (e) {
    console.error('Failed to initialize Firebase app (messaging):', e);
  }
}

export { app, getMessaging, getToken, onMessage, isFcmSupported };
