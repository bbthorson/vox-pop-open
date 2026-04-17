import 'server-only';
import { cache } from 'react';
import type { UserRecord, ProfileView } from 'shared/types';
import { NotFoundError } from 'shared/errors';
import { promptService as modulePromptService } from '@/services/prompts';
import logger from '@/lib/logger';
import {
    UpdateProfileDto,
    UserDependencies,
    firebaseUserDependencies,
} from './users-dependencies';

export type { UpdateProfileDto } from './users-dependencies';

const DEFAULT_SYSTEM_GREETING_URL = 'https://storage.googleapis.com/voxpop-public/defaults/inbox-greeting.mp3';

/**
 * Narrow view of PromptService that UserService depends on. Kept explicit so
 * the circular dep between users and prompts travels through a minimal
 * interface rather than the full service surface.
 */
interface PromptServiceLike {
    getPromptRecord(promptId: string): Promise<unknown | null>;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    createPrompt(input: any): Promise<unknown>;
}

/**
 * UserService is the business-logic layer for users: handle resolution,
 * profile hydration, onboarding, and handle-swap orchestration. Data access
 * is delegated to an injected `UserDependencies` binding (defaulting to
 * Firestore + Firebase Auth backed).
 *
 * This service has zero Firebase imports — coupling to the store lives in
 * `users-dependencies.ts`. See `specs/decoupling-migration.md`.
 *
 * Circular dependency: users → prompts → users (via `ensureUserExists`
 * creating a General Inbox prompt). Resolved via a lazy getter that reads
 * `modulePromptService` at method-call time rather than as a constructor
 * default value — the latter triggers a TDZ bug during module load. See
 * the "Module-load pitfall" section of the migration spec.
 */
export class UserService {
    private readonly _prompts?: PromptServiceLike;

    constructor(
        private readonly deps: UserDependencies = firebaseUserDependencies,
        promptServiceOverride?: PromptServiceLike,
    ) {
        this._prompts = promptServiceOverride;
    }

    /**
     * Lazy accessor for PromptService — see class doc for why this MUST NOT
     * appear as a default parameter value.
     */
    private get prompts(): PromptServiceLike {
        return this._prompts ?? modulePromptService;
    }

    async getUserData(handle: string): Promise<ProfileView | null> {
        const sanitizedHandle = handle ? handle.toLowerCase().trim() : '';
        logger.info(`[UserService] Fetching user data for handle: ${sanitizedHandle}`);

        try {
            // 1. Check `handles` collection first (source of truth).
            const uid = await this.deps.resolveHandle(sanitizedHandle);
            if (uid) {
                logger.info(`[UserService] Resolved handle ${sanitizedHandle} to UID ${uid}`);
                return this.getUserDataByUid(uid);
            }

            // 2. Legacy fallback: query `users` collection by handle/username field.
            logger.info(`[UserService] Handle ${sanitizedHandle} not found in 'handles' collection, trying legacy query...`);
            const byHandle = await this.deps.findProfileByHandleField(sanitizedHandle);
            if (byHandle) return byHandle;

            logger.info(`[UserService] No user found with handle: ${sanitizedHandle}, trying username fallback`);
            const byUsername = await this.deps.findProfileByUsernameField(sanitizedHandle);
            if (byUsername) return byUsername;

            // 3. Final fallback: direct UID lookup (handles URLs built with userId).
            logger.info(`[UserService] No user found with handle/username: ${sanitizedHandle}, trying UID lookup`);
            return await this.getUserDataByUid(sanitizedHandle);
        } catch (error) {
            logger.error(`[UserService] Error fetching user data for ${handle}:`, error);
            throw error;
        }
    }

    async getUserDataByUid(uid: string): Promise<ProfileView | null> {
        logger.info(`[UserService] Fetching user data for UID: ${uid}`);
        try {
            return await this.deps.getProfileByUid(uid);
        } catch (error) {
            logger.error(`[UserService] Error fetching user data for UID ${uid}:`, error);
            throw error;
        }
    }

    async getUsersByIds(uids: string[], options: { includePrivateData?: boolean } = {}): Promise<ProfileView[]> {
        if (!uids.length) return [];

        const profiles = await this.deps.getProfilesByIds(uids);

        // Phone-number enrichment: only for lite users (no handle) when
        // private data is requested. Best-effort — failures degrade silently.
        if (options.includePrivateData) {
            const liteUserIds = profiles.filter(p => !p.handle).map(p => p.id);
            if (liteUserIds.length > 0) {
                const phoneMap = await this.deps.getPhoneNumbersForUids(liteUserIds);
                for (const profile of profiles) {
                    const phone = phoneMap.get(profile.id);
                    if (phone) profile.phoneNumber = phone;
                }
            }
        }

        return profiles;
    }

    async getUserRecordByUid(uid: string): Promise<UserRecord | null> {
        try {
            return await this.deps.getUserRecordByUid(uid);
        } catch (error) {
            logger.error(`[UserService] Error fetching user record for UID ${uid}:`, error);
            throw error;
        }
    }

    /**
     * Ensures a user document exists — creates a stub if missing, then
     * creates the General Inbox prompt (also only if missing).
     *
     * Order matters: user is written BEFORE the prompt, because prompt
     * creation references the user as author.
     */
    async ensureUserExists(uid: string): Promise<void> {
        let created: boolean;
        try {
            created = await this.deps.ensureUserStub(uid);
        } catch (error) {
            logger.error('[UserService] Error creating stub user:', error);
            throw new NotFoundError('Failed to create user profile');
        }

        if (!created) return;
        logger.info(`[UserService] Created Stub User for ${uid}`);

        try {
            const inboxId = `inbox_${uid}`;
            const inboxPrompt = await this.prompts.getPromptRecord(inboxId);
            if (!inboxPrompt) {
                await this.prompts.createPrompt({
                    id: inboxId,
                    title: 'General Inbox',
                    description: 'System prompt for SIP voicemails',
                    status: 'archived',
                    audioUrl: DEFAULT_SYSTEM_GREETING_URL,
                    authorId: uid,
                    createdAt: this.deps.now(),
                });
                logger.info(`[UserService] Created General Inbox for ${uid}`);
            }
        } catch (error) {
            logger.error('[UserService] Error creating General Inbox prompt:', error);
            throw new NotFoundError('Failed to create user profile');
        }
    }

    /**
     * Atomically updates a user profile. Handle changes trigger a handle-swap
     * transaction inside the deps layer (claim + release + ConflictError
     * on collision).
     */
    async updateUserProfile(uid: string, updates: UpdateProfileDto): Promise<void> {
        const normalized: UpdateProfileDto = { ...updates };
        if (normalized.handle) {
            normalized.handle = normalized.handle.toLowerCase();
        }
        await this.deps.updateUserProfile(uid, normalized);
    }

    async getAllPublicHandles(): Promise<string[]> {
        return this.deps.listAllHandles();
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
