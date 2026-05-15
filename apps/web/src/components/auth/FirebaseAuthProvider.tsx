'use client';

// This component provides a Firebase authentication context to the entire application.
// It handles user authentication state and provides access to Firebase services.

import React, { createContext, useContext, useEffect, useState, useMemo, useCallback } from 'react';
import {
  app,
  auth as firebaseAuth,
  db as firebaseDb,
  storage as firebaseStorage,
  onIdTokenChanged,
  type User,
  type Auth,
  type FirebaseApp,
  type Firestore,
  type FirebaseStorage,
} from '@/lib/firebase/client';
import { api } from '@/lib/api/client';
import { createAuthenticatedApi, type AuthenticatedApi } from '@/lib/api/authenticated-client';

// // Initialize App Check
// initializeAppCheckIfNeeded(app);
import { FirebaseAuthService, type AuthService } from '@/services/auth-service';

// Define the shape of the authentication context.
interface FirebaseAuthContextType {
  user: User | null; // The currently authenticated user, or null if not logged in.
  loading: boolean; // True while the authentication state is being determined.
  app: FirebaseApp; // The Firebase app instance.
  auth: Auth; // The Firebase auth instance.
  authService: AuthService | null; // The auth service instance.
  /** Authenticated API client — auto-attaches Bearer token and retries on 401. */
  authenticatedApi: AuthenticatedApi;
  db: Firestore; // The Firestore database instance.
  storage: FirebaseStorage; // The Firebase storage instance.
  logout: () => Promise<void>; // Function to sign the user out.
  loginWithToken: (token: string) => Promise<void>; // Function to sign the user in with a custom token.
}

/**
 * Stub context value used when `useAuth()` is called outside of a mounted
 * `FirebaseAuthProvider` — e.g. on public-profile pages which deliberately
 * skip the auth provider to avoid loading the full Firebase SDK on
 * anonymous routes.
 *
 * Read accesses for the simple sentinels (`user`, `loading`) return values
 * that match the "not signed in, not loading" state. The heavy Firebase
 * SDK handles (`app`, `auth`, `db`, `storage`) are throwing proxies — any
 * property access produces a clear, named error message instead of a
 * silent `TypeError: Cannot read properties of null`. Method calls
 * (`logout`, `loginWithToken`) throw too. If you see one of these errors,
 * a component that needs auth is rendered under a route group that
 * intentionally doesn't provide it — wrap the route in
 * `<AuthenticatedProviders>` (see `components/layout/AuthenticatedProviders.tsx`)
 * or move the component to an auth-providing route.
 */

function throwingHandle<T>(name: string): T {
  return new Proxy({}, {
    get(_, prop) {
      throw new Error(
        `useAuth().${name}.${String(prop)} accessed but no <FirebaseAuthProvider> is mounted on this route. ` +
          `Wrap the route in <AuthenticatedProviders> (see components/layout/AuthenticatedProviders.tsx) ` +
          `or move the consumer to an auth-providing route.`,
      );
    },
  }) as T;
}

const stubAuthenticatedApi: AuthenticatedApi = createAuthenticatedApi({
  // Always returning null means `getTokenOrThrow` throws a clear ApiError
  // on every call — no other behavior needed.
  getToken: async () => null,
});

const stubContextValue: FirebaseAuthContextType = {
  user: null,
  loading: false,
  app: throwingHandle<FirebaseApp>('app'),
  auth: throwingHandle<Auth>('auth'),
  authService: null,
  authenticatedApi: stubAuthenticatedApi,
  db: throwingHandle<Firestore>('db'),
  storage: throwingHandle<FirebaseStorage>('storage'),
  logout: async () => {
    throw new Error(
      'useAuth().logout() called but no <FirebaseAuthProvider> is mounted on this route — wrap in <AuthenticatedProviders>.',
    );
  },
  loginWithToken: async () => {
    throw new Error(
      'useAuth().loginWithToken() called but no <FirebaseAuthProvider> is mounted on this route — wrap in <AuthenticatedProviders>.',
    );
  },
};

// Create the React context for Firebase authentication. Defaulting to the
// stub (rather than `undefined`) means `useAuth()` works even on routes that
// deliberately skip the heavy provider — the stub returns "not signed in"
// state and throws clear errors only if a consumer actually tries to make
// authenticated calls. See the `stubContextValue` doc above.
const FirebaseAuthContext = createContext<FirebaseAuthContextType>(stubContextValue);

/**
 * Provides the Firebase authentication context to its children.
 * @param children - The child components to render.
 */
export const FirebaseAuthProvider = ({ children }: { children: React.ReactNode }) => {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  // Initialize the auth service.
  const authService = useMemo(() => {
    if (firebaseAuth) {
      return new FirebaseAuthService(firebaseAuth);
    }
    return null;
  }, []);

  // Create authenticated API client — uses authService.currentUser (live SDK reference)
  // rather than React state `user` to avoid stale closures in async paths.
  const authenticatedApi = useMemo(() => createAuthenticatedApi({
    getToken: async (forceRefresh) => {
      const currentUser = authService?.currentUser;
      if (!currentUser) return null;
      return currentUser.getIdToken(forceRefresh);
    },
  }), [authService]);

  useEffect(() => {
    if (!authService) {
      console.warn('Firebase Auth is not initialized. Skipping auth state listener.');
      setLoading(false);
      return;
    }

    const unsubscribe = authService.onAuthStateChanged(async (currentUser) => {
      console.log('[FirebaseAuthProvider] Auth state changed. User:', currentUser?.uid);
      setUser(currentUser);
      setLoading(false);
    });
    return () => unsubscribe();
  }, [authService]);

  // Keep the __session cookie alive by syncing whenever Firebase refreshes the ID token.
  // Note: LoginWidget also calls POST /auth/session explicitly when an already-logged-in
  // user lands on /login (to ensure the cookie exists before redirecting to a protected route).
  // Both calls are idempotent — the server just creates/refreshes the same cookie.
  useEffect(() => {
    if (!firebaseAuth) return;
    const unsubscribe = onIdTokenChanged(firebaseAuth, async (currentUser) => {
      if (currentUser) {
        try {
          await authenticatedApi.post('/auth/session');
        } catch (err) {
          console.warn('[FirebaseAuthProvider] Session sync failed:', err);
        }
      }
    });
    return () => unsubscribe();
  }, [authenticatedApi]);

  // Define the logout function.
  const logout = useCallback(async () => {
    console.log('[FirebaseAuthProvider] Logging out user.');
    try {
      // Delete the httpOnly session cookie on the server first.
      // Wrapped separately so a network failure doesn't block client sign-out.
      try {
        await api.delete('/auth/session');
      } catch (err) {
        console.warn('[FirebaseAuthProvider] Session cookie deletion failed:', err);
      }

      if (authService) {
        await authService.signOut();
      }
    } catch (error) {
      console.error("Error signing out: ", error);
      throw error;
    }
  }, [authService]);

  const loginWithToken = useCallback(async (token: string) => {
    try {
      if (authService) {
        await authService.signInWithCustomToken(token);
      }
    } catch (error) {
      console.error("Error signing in with custom token: ", error);
      throw error;
    }
  }, [authService]);

  // Memoize the context value to prevent unnecessary re-renders.
  const value = useMemo(() => ({
    user,
    loading,
    app,
    auth: firebaseAuth, // Keep exposing raw auth for now to avoid breaking changes, but consumers should prefer service
    authService, // Expose the service
    authenticatedApi,
    db: firebaseDb,
    storage: firebaseStorage,
    logout,
    loginWithToken,
  }), [user, loading, authService, authenticatedApi, logout, loginWithToken]);

  // Render children immediately — the server layout already validates the session cookie.
  // Auth state hydrates silently in the background; no global UI blocking permitted.
  return (
    <FirebaseAuthContext.Provider value={value}>
      {children}
    </FirebaseAuthContext.Provider>
  );
};

/**
 * Custom hook to access the Firebase authentication context.
 *
 * Safe to call from any route — when no `FirebaseAuthProvider` is mounted
 * above the caller, returns a stub value with `user: null`, `loading: false`,
 * and methods/api that throw informative errors if invoked. This lets the
 * always-mounted shell components (e.g., `AppLayout`) read auth state on
 * routes that intentionally skip the heavy provider (anonymous public
 * profile pages) without crashing — the dashboard-gated buttons that
 * actually call `authenticatedApi.*` never render on those routes.
 *
 * @returns The Firebase authentication context (real or stub).
 */
export const useAuth = () => {
  return useContext(FirebaseAuthContext);
};
