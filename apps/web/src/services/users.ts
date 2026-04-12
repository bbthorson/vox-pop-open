import 'server-only';
import { cache } from 'react';
import { getAdminDb, getAdminAuth } from '@/lib/firebase/admin';
import { UserRecordSchema, ProfileViewSchema } from 'shared/types';
import { UserRecord, ProfileView } from 'shared/types';
import { ConflictError, NotFoundError } from 'shared/errors';
import { promptService } from '@/services/prompts';
import { firestore } from 'firebase-admin';
import { Auth } from 'firebase-admin/auth';
import logger from '@/lib/logger';

const DEFAULT_SYSTEM_GREETING_URL = "https://storage.googleapis.com/voxpop-public/defaults/inbox-greeting.mp3";

export interface UpdateProfileDto {
  handle?: string;
  bio?: string;
  avatarUrl?: string | null;
  // phoneNumber?: string | null; // Removed for PII security
  updatedAt?: Date;
  id?: string;
  createdAt?: Date;
}

export class UserService {
  private db: FirebaseFirestore.Firestore;
  private auth: Auth;
  constructor(
    db?: FirebaseFirestore.Firestore,
    auth?: Auth,
  ) {
    this.db = db || getAdminDb();
    this.auth = auth || getAdminAuth();
  }

  async getUserData(handle: string): Promise<ProfileView | null> {
    // Sanitize input
    const sanitizedHandle = handle ? handle.toLowerCase().trim() : '';
    logger.info(`[UserService] Fetching user data for handle: ${sanitizedHandle}`);

    try {
      // 1. Check `handles` collection first (Source of Truth)
      const handleRef = this.db.collection('handles').doc(sanitizedHandle);
      const handleSnap = await handleRef.get();

      if (handleSnap.exists) {
        const handleData = handleSnap.data();
        if (handleData?.uid) {
          logger.info(`[UserService] Resolved handle ${sanitizedHandle} to UID ${handleData.uid}`);
          return this.getUserDataByUid(handleData.uid);
        }
      }

      // 2. Fallback: Query `users` collection directly (Legacy/Sync issues)
      logger.info(`[UserService] Handle ${sanitizedHandle} not found in 'handles' collection, trying legacy query...`);
      const usersRef = this.db.collection('users');
      let q = usersRef.where('handle', '==', sanitizedHandle).limit(1);
      let querySnapshot = await q.get();

      if (querySnapshot.empty) {
        logger.info(`[UserService] No user found with handle: ${sanitizedHandle}, trying username fallback`);
        q = usersRef.where('username', '==', sanitizedHandle).limit(1);
        querySnapshot = await q.get();
      }

      if (querySnapshot.empty) {
        // 3. Final fallback: try direct UID lookup (handles URLs built with userId instead of handle)
        logger.info(`[UserService] No user found with handle/username: ${sanitizedHandle}, trying UID lookup`);
        const uidProfile = await this.getUserDataByUid(sanitizedHandle);
        if (uidProfile) return uidProfile;
        return null;
      }
      const userDoc = querySnapshot.docs[0];
      const userData = userDoc.data();

      // Skip deactivated accounts in public lookups
      if (userData.status === 'deactivated') {
        logger.info(`[UserService] User ${sanitizedHandle} is deactivated`);
        return null;
      }

      const result = ProfileViewSchema.safeParse({ ...userData, id: userDoc.id });

      if (!result.success) {
        logger.error(`[UserService] Schema validation failed for handle ${handle}:`, result.error);
        return {
          ...userData,
          id: userDoc.id,
          handle: userData.handle || handle,
          stats: userData.stats || { followers: 0, following: 0, prompts: 0 },
          unreadReplyCount: userData.unreadReplyCount || 0,
          newReplierCount: userData.newReplierCount || 0,
        } as unknown as ProfileView;
      }

      return result.data;
    } catch (error) {
      logger.error(`[UserService] Error fetching user data for ${handle}:`, error);
      throw error;
    }
  }

  async getUserDataByUid(uid: string): Promise<ProfileView | null> {
    logger.info(`[UserService] Fetching user data for UID: ${uid}`);
    try {
      const userRef = this.db.collection('users').doc(uid);
      const rssRef = userRef.collection('enrichment').doc('rss');

      // Parallel Fetch: User Record + RSS Enrichment
      const [docSnap, rssSnap] = await Promise.all([
        userRef.get(),
        rssRef.get()
      ]);

      if (!docSnap.exists) {
        logger.info(`[UserService] No user found with UID: ${uid}`);
        return null;
      }
      const userData = docSnap.data();

      // Skip deactivated accounts
      if (userData?.status === 'deactivated') {
        logger.info(`[UserService] User ${uid} is deactivated`);
        return null;
      }
      if (!userData) {
        return null;
      }

      // Merge RSS data if available
      const rssSummary = rssSnap.exists ? rssSnap.data() : undefined;
      const combinedData = { ...userData, id: docSnap.id, rssSummary };

      const result = ProfileViewSchema.safeParse(combinedData);

      if (!result.success) {
        logger.error(`[UserService] Schema validation failed for UID ${uid}:`, JSON.stringify(result.error.format(), null, 2));
        const fallbackUser = {
          ...userData,
          id: docSnap.id,
          stats: userData.stats || { followers: 0, following: 0, prompts: 0 },
          rssSummary, // Include RSS even in fallback
        } as unknown as ProfileView;
        return fallbackUser;
      }

      return result.data;
    } catch (error) {
      logger.error(`[UserService] Error fetching user data for UID ${uid}:`, error);
      throw error;
    }
  }

  async getUsersByIds(uids: string[], options: { includePrivateData?: boolean } = {}): Promise<ProfileView[]> {
    if (!uids.length) return [];

    // Deduplicate UIDs
    const uniqueUids = Array.from(new Set(uids));
    // Create DocumentReferences for each unique UID
    const refs = uniqueUids.map(uid => this.db.collection('users').doc(uid));

    const profiles: ProfileView[] = [];
    // Map to store UIDs that need phone number lookup (anonymous users)
    const anonymousUserIds: string[] = [];

    try {
      const snapshots = await this.db.getAll(...refs);

      for (const doc of snapshots) {
        if (!doc.exists) continue;

        const userData = doc.data();
        if (!userData) continue;

        const result = ProfileViewSchema.safeParse({ ...userData, id: doc.id });

        if (result.success) {
          const profile = result.data;
          profiles.push(profile);

          // If fetching private data and handle is missing/empty, mark for phone number lookup
          if (options.includePrivateData && !profile.handle) {
            anonymousUserIds.push(profile.id);
          }
        } else {
          logger.error(`[UserService] Schema validation failed for UID ${doc.id}:`, result.error);
          // Push fallback or skip? Let's push fallback to avoid missing data holes
          const fallbackProfile = {
            ...userData,
            id: doc.id,
            stats: userData.stats || { followers: 0, following: 0, prompts: 0 },
          } as unknown as ProfileView;
          profiles.push(fallbackProfile);

          // Fallback usually has no handle, so check that too
          if (options.includePrivateData && !fallbackProfile.handle) {
            anonymousUserIds.push(fallbackProfile.id);
          }
        }
      }
    } catch (error) {
      logger.error(`[UserService] Error fetching batch users:`, error);
      // return empty or partial? in original code (loop) it could partially succeed. 
      // with getAll it's all or nothing usually for the call, though partial failures in getAll are rare (usually returns error objects in array?). 
      // Firestore Nodes SDK getAll throws on error.
      // We will propagate error or return empty? Original code caught error per chunk and continued. 
      // If getAll fails, it's a bigger issue (db down?), so returning empty or throwing is acceptable.
      // Let's rethrow or return what we have? The surrounding code might expect array.
      // Original code returned accumulated profiles so far if catch block hit. 
      // But getAll is one shot. If it fails, we have nothing.
      throw error;
    }

    // If we need to fetch private data for anonymous users
    if (options.includePrivateData && anonymousUserIds.length > 0) {
      try {
        // Firebase Admin fetchUsers (batch) - supports up to 100
        // We might need to chunk this if > 100, but unlikely for a single page render usually. 
        // But for safety, let's chunk it.
        const authChunks = [];
        for (let i = 0; i < anonymousUserIds.length; i += 100) {
          authChunks.push(anonymousUserIds.slice(i, i + 100));
        }

        const phoneMap = new Map<string, string>();

        for (const authChunk of authChunks) {
          const authResult = await this.auth.getUsers(authChunk.map(uid => ({ uid })));
          authResult.users.forEach(userRecord => {
            if (userRecord.phoneNumber) {
              phoneMap.set(userRecord.uid, userRecord.phoneNumber);
            }
          });
        }

        // Hydrate profiles with phone numbers
        for (const profile of profiles) {
          if (anonymousUserIds.includes(profile.id)) {
            const phone = phoneMap.get(profile.id);
            if (phone) {
              profile.phoneNumber = phone;
            }
          }
        }

      } catch (error) {
        logger.error('[UserService] Error fetching users from Auth:', error);
        // Fail silently, return profiles without phone numbers
      }
    }

    return profiles;
  }

  async getUserRecordByUid(uid: string): Promise<UserRecord | null> {
    try {
      const userRef = this.db.collection('users').doc(uid);
      const docSnap = await userRef.get();

      if (!docSnap.exists) {
        return null;
      }
      const userData = docSnap.data();
      if (!userData) {
        return null;
      }
      return UserRecordSchema.parse({ id: docSnap.id, ...userData });
    } catch (error) {
      logger.error(`[UserService] Error fetching user record for UID ${uid}:`, error);
      throw error;
    }
  }

  async ensureUserExists(uid: string): Promise<void> {
    const userRef = this.db.collection('users').doc(uid);
    const docSnap = await userRef.get();

    if (!docSnap.exists) {
      try {
        // const authUser = await this.auth.getUser(uid); // No longer needed for phoneNumber
        await userRef.set({
          id: uid,
          handle: "", // Set empty string as per application convention for un-onboarded users
          // phoneNumber: authUser.phoneNumber || null, // STOPPED storing PII
          createdAt: firestore.Timestamp.now(),
          stats: { followers: 0, following: 0, prompts: 0 }
        });
        logger.info(`[UserService] Created Stub User for ${uid}`);

        // Ensure General Inbox prompt exists
        const inboxId = `inbox_${uid}`;
        // Verify via DB or promptService if it exists
        const inboxPrompt = await promptService.getPromptRecord(inboxId);
        if (!inboxPrompt) {
          await promptService.createPrompt({
            id: inboxId,
            title: "General Inbox",
            description: "System prompt for SIP voicemails",
            status: "archived",
            audioUrl: DEFAULT_SYSTEM_GREETING_URL,
            authorId: uid,
            createdAt: new Date(),
          });
          logger.info(`[UserService] Created General Inbox for ${uid}`);
        }
      } catch (error) {
        logger.error('[UserService] Error creating stub user:', error);
        throw new NotFoundError('Failed to create user profile');
      }
    }
  }

  async updateUserProfile(uid: string, updates: UpdateProfileDto): Promise<void> {
    // Enforce lowercase handle if present
    if (updates.handle) {
      updates.handle = updates.handle.toLowerCase();
    }

    await this.db.runTransaction(async (t) => {
      const userRef = this.db.collection('users').doc(uid);
      const userDoc = await t.get(userRef);
      const currentData = userDoc.data() || {};

      // Handle Handle Change Logic
      if (updates.handle && updates.handle !== currentData.handle) {
        const newHandleRef = this.db.collection('handles').doc(updates.handle);
        const newHandleDoc = await t.get(newHandleRef);

        // Atomic Check
        if (newHandleDoc.exists && newHandleDoc.data()?.uid !== uid) {
          throw new ConflictError('Handle is already taken');
        }

        // Claim New
        t.set(newHandleRef, { uid });

        // Release Old (only if it was set)
        if (currentData.handle) {
          const oldHandleRef = this.db.collection('handles').doc(currentData.handle);
          t.delete(oldHandleRef);
        }
      }

      const finalUpdates: UpdateProfileDto = { ...updates, updatedAt: new Date() };

      // If it's a new user or missing createdAt, set initialization fields
      if (!currentData.createdAt) {
        finalUpdates.id = uid;
        finalUpdates.createdAt = new Date();
      }

      // Apply User Updates
      t.set(userRef, finalUpdates, { merge: true });
    });
  }

  async getAllPublicHandles(): Promise<string[]> {
    const handlesSnap = await this.db.collection('handles').get();
    return handlesSnap.docs.map(doc => doc.id);
  }
}

export const userService = new UserService();

/**
 * React cache()-wrapped version of getUserDataByUid.
 * Deduplicates Firestore reads within the same RSC render pass
 * (e.g., layout fetches user for auth check, page fetches again for data).
 */
export const getCachedUserByUid = cache((uid: string) => userService.getUserDataByUid(uid));

/**
 * React cache()-wrapped version of getUserData (by handle).
 * Deduplicates Firestore reads within the same RSC render pass
 * (e.g., generateMetadata and the page component both resolve the same handle).
 */
export const getCachedUserData = cache((handle: string) => userService.getUserData(handle));
