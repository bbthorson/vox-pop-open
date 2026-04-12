import 'server-only';
import { cache } from 'react';
import { type Replier, type EnrichedReplier, type PromptWithReplies, type ProfileViewBasic, ProfileView, type PromptView, type OrganizationView } from 'shared/types';
import { promptService, PromptService } from '@/services/prompts';
import { userService, UserService, getCachedUserByUid } from '@/services/users';
import { organizationService } from '@/services/organizations';
import { rssService, type RssSummary } from '@/services/rss';
import { replyService } from '@/services/replies';
import logger from '@/lib/logger';

/** Result of resolving a handle — either a user or an organization */
export type HandleResolution =
    | { type: 'user'; profile: ProfileView }
    | { type: 'org'; org: OrganizationView };

export class FeedService {
    private promptService: PromptService;
    private userService: UserService;

    constructor(
        pService?: PromptService,
        uService?: UserService
    ) {
        this.promptService = pService || promptService;
        this.userService = uService || userService;
    }

    calculateRepliersFromPrompts(promptsWithReplies: PromptWithReplies[]): Replier[] {
        logger.info(`[FeedService] Calculating repliers from ${promptsWithReplies.length} prompts.`);
        try {
            const repliersMap = new Map<string, { handle: string; lastReplyDate: Date; firstReplyAt: Date; totalReplies: number }>();

            for (const prompt of promptsWithReplies) {
                for (const reply of prompt.replies) {
                    // Use reply.author.handle
                    const senderHandle = reply.author?.handle;

                    if (senderHandle) {
                        const replyDate = new Date(reply.record.createdAt);
                        const existingReplier = repliersMap.get(senderHandle);

                        if (existingReplier) {
                            existingReplier.totalReplies += 1;
                            if (replyDate > existingReplier.lastReplyDate) {
                                existingReplier.lastReplyDate = replyDate;
                            }
                            if (replyDate < existingReplier.firstReplyAt) {
                                existingReplier.firstReplyAt = replyDate;
                            }
                        } else {
                            repliersMap.set(senderHandle, {
                                handle: senderHandle,
                                lastReplyDate: replyDate,
                                firstReplyAt: replyDate,
                                totalReplies: 1,
                            });
                        }
                    }
                }
            }

            const repliersArray = Array.from(repliersMap.values()).sort((a, b) => b.lastReplyDate.getTime() - a.lastReplyDate.getTime());

            const serializableRepliers = repliersArray.map(replier => ({
                ...replier,
                lastReplyDate: replier.lastReplyDate.toISOString(),
                firstReplyAt: replier.firstReplyAt.toISOString(),
            }));

            return serializableRepliers;
        } catch (error) {
            logger.error(`[FeedService] Error calculating repliers:`, error);
            throw error;
        }
    }

    /**
     * Fetches a paginated feed for a user, including prompts and replies.
     * Handles visibility (public vs private) based on the viewer.
     */
    async getUserFeed(
        targetUserOrId: string | ProfileView,
        viewerId: string | null,
        limit: number = 20,
        lastPromptId?: string
    ) {
        let targetUser: ProfileView | null;
        if (typeof targetUserOrId === 'string') {
            targetUser = await getCachedUserByUid(targetUserOrId);
        } else {
            targetUser = targetUserOrId;
        }

        if (!targetUser) return null;

        const isOwner = viewerId === targetUser.id;
        const publicOnly = !isOwner;

        const prompts = await this.promptService.getPromptsForUser(targetUser.id, limit, lastPromptId, publicOnly);

        // Refactored to avoid N+1 queries. Replies are now fetched by the client on demand.
        // We maintain the `promptsWithReplies` structure with empty replies for backward compatibility.
        const promptsWithReplies = prompts.map((prompt) => {
            return { ...prompt, replies: [] };
        });

        // Repliers calculation is now disabled/empty because we don't fetch replies eagerly.
        // The `calculateRepliersFromPrompts` logic relies on fetched replies.
        const repliers: Replier[] = [];

        return {
            user: targetUser,
            promptsWithReplies,
            repliers,
            lastDocId: prompts.length > 0 ? prompts[prompts.length - 1].record.id : null
        };
    }

    async getUserProfileData(handle: string) {
        if (!handle || typeof handle !== 'string' || handle.length < 1) {
            logger.error(`[FeedService] Invalid handle parameter: ${handle}`);
            return null;
        }

        const profileUser = await this.userService.getUserData(handle);
        if (!profileUser) {
            return null;
        }

        // Use getUserFeed for consistency, assuming public viewer (null)
        const feedData = await this.getUserFeed(profileUser.id, null, 100); // Default to 100 for now
        if (!feedData) return null;

        return {
            profileUser: feedData.user,
            allPromptsWithReplies: feedData.promptsWithReplies,
            repliers: feedData.repliers,
        };
    }

    async getUserProfileDataByUid(uid: string) {
        // Use getUserFeed for consistency, assuming public viewer (null)
        const feedData = await this.getUserFeed(uid, null, 100);
        if (!feedData) return null;

        return {
            profileUser: feedData.user,
            allPromptsWithReplies: feedData.promptsWithReplies,
            repliers: feedData.repliers,
        };
    }

    async getDashboardData(userOrId: string | ProfileView, limit: number = 20, lastPromptId?: string) {
        let userId: string;
        if (typeof userOrId === 'string') {
            userId = userOrId;
        } else {
            userId = userOrId.id;
        }

        if (!userId) {
            logger.error('[FeedService] userId is required');
            return null;
        }

        try {
            // Use getUserFeed with viewerId = userId (owner)
            const feedData = await this.getUserFeed(userOrId, userId, limit, lastPromptId);
            if (!feedData) return null;

            return {
                user: feedData.user,
                promptsWithReplies: feedData.promptsWithReplies,
                repliers: feedData.repliers,
                lastDocId: feedData.lastDocId
            };
        } catch (error) {
            logger.error(`[FeedService] Error fetching dashboard data for userId ${userId}:`, error);
            throw error;
        }
    }

    /**
     * Calculates enriched repliers with full profile data from reply authors.
     */
    calculateEnrichedRepliersFromPrompts(promptsWithReplies: PromptWithReplies[]): EnrichedReplier[] {
        const repliersMap = new Map<string, { profile: ProfileViewBasic; phoneNumber?: string; lastReplyDate: Date; firstReplyAt: Date; totalReplies: number }>();

        for (const prompt of promptsWithReplies) {
            for (const reply of prompt.replies) {
                const authorId = reply.author?.id;
                if (!authorId) continue;

                const replyDate = new Date(reply.record.createdAt);
                const existing = repliersMap.get(authorId);

                if (existing) {
                    existing.totalReplies += 1;
                    if (replyDate > existing.lastReplyDate) existing.lastReplyDate = replyDate;
                    if (replyDate < existing.firstReplyAt) existing.firstReplyAt = replyDate;
                } else {
                    // Extract phone number from author profile (hydrated for anonymous users via includePrivateData)
                    const authorWithPhone = reply.author as ProfileViewBasic & { phoneNumber?: string };
                    repliersMap.set(authorId, {
                        profile: {
                            id: reply.author.id,
                            handle: reply.author.handle,
                            displayName: reply.author.displayName,
                            avatarUrl: reply.author.avatarUrl,
                            bio: reply.author.bio,
                            createdAt: reply.author.createdAt,
                        },
                        phoneNumber: authorWithPhone.phoneNumber || undefined,
                        lastReplyDate: replyDate,
                        firstReplyAt: replyDate,
                        totalReplies: 1,
                    });
                }
            }
        }

        return Array.from(repliersMap.values())
            .sort((a, b) => b.lastReplyDate.getTime() - a.lastReplyDate.getTime())
            .map(r => ({
                profile: r.profile,
                totalReplies: r.totalReplies,
                lastReplyDate: r.lastReplyDate.toISOString(),
                firstReplyAt: r.firstReplyAt.toISOString(),
                phoneNumber: r.phoneNumber,
            }));
    }

    /**
     * Lightweight people list: returns only enriched repliers (no full reply/prompt payloads).
     * Used by the people list panel for fast initial load.
     * @param orgId - If provided, scopes to prompts in this org context.
     */
    async getPeopleList(userId: string, orgId?: string | null): Promise<EnrichedReplier[]> {
        // Fetch prompts based on context: org-scoped or personal
        const [user, prompts] = await Promise.all([
            getCachedUserByUid(userId),
            orgId
                ? this.promptService.getPromptsForOrgContext(orgId, 100, undefined, false)
                : this.promptService.getPromptsForUser(userId, 100, undefined, false),
        ]);
        if (!user) return [];

        const promptIds = prompts.map(p => p.record.id);
        const repliesMap = await replyService.getRepliesForPrompts(promptIds, user);

        const promptsWithReplies: PromptWithReplies[] = prompts.map((prompt) => {
            const replies = repliesMap.get(prompt.record.id) || [];
            return { ...prompt, replies };
        });

        return this.calculateEnrichedRepliersFromPrompts(promptsWithReplies);
    }

    /**
     * Fetches all replies from a specific person across the user's prompts.
     * Used when a person is selected in the People tab.
     * @param orgId - If provided, scopes to prompts in this org context.
     */
    async getPersonReplies(userId: string, personHandle: string, orgId?: string | null): Promise<{ replies: import('shared/types').ReplyView[], promptTitles: Record<string, string> }> {
        const [user, prompts] = await Promise.all([
            getCachedUserByUid(userId),
            orgId
                ? this.promptService.getPromptsForOrgContext(orgId, 100, undefined, false)
                : this.promptService.getPromptsForUser(userId, 100, undefined, false),
        ]);
        if (!user) return { replies: [], promptTitles: {} };
        const promptIds = prompts.map(p => p.record.id);
        const repliesMap = await replyService.getRepliesForPrompts(promptIds, user);

        const promptTitles: Record<string, string> = {};
        const personReplies: import('shared/types').ReplyView[] = [];

        for (const prompt of prompts) {
            const replies = repliesMap.get(prompt.record.id) || [];
            for (const reply of replies) {
                if (reply.author?.handle === personHandle) {
                    personReplies.push(reply);
                    promptTitles[prompt.record.id] = prompt.record.title;
                }
            }
        }

        personReplies.sort((a, b) =>
            new Date(b.record.createdAt).getTime() - new Date(a.record.createdAt).getTime()
        );

        return { replies: personReplies, promptTitles };
    }

    /**
     * Fetches data for the People/CRM page.
     * Unlike getDashboardData, this eagerly fetches all replies to calculate repliers.
     * This intentionally accepts N+1 queries for the CRM use case.
     * @param orgId - If provided, scopes to prompts in this org context.
     */
    async getPeopleData(userId: string, orgId?: string | null) {
        const [user, prompts] = await Promise.all([
            getCachedUserByUid(userId),
            orgId
                ? this.promptService.getPromptsForOrgContext(orgId, 100, undefined, false)
                : this.promptService.getPromptsForUser(userId, 100, undefined, false),
        ]);
        if (!user) return null;

        // Batch fetch replies for all prompts
        const promptIds = prompts.map(p => p.record.id);
        const repliesMap = await replyService.getRepliesForPrompts(promptIds, user);

        const promptsWithReplies: PromptWithReplies[] = prompts.map((prompt) => {
            const replies = repliesMap.get(prompt.record.id) || [];
            return { ...prompt, replies };
        });

        // Calculate enriched repliers with full profile data
        const enrichedRepliers = this.calculateEnrichedRepliersFromPrompts(promptsWithReplies);
        // Keep legacy repliers for backward compatibility
        const repliers = this.calculateRepliersFromPrompts(promptsWithReplies);

        return {
            user,
            promptsWithReplies,
            repliers,
            enrichedRepliers,
        };
    }
    /**
     * Resolves a handle to either a user profile or an organization.
     * Tries users first (preserving existing behavior), then falls back to org slugs.
     */
    async resolveHandle(handle: string): Promise<HandleResolution | null> {
        // Try user handle first
        const user = await this.userService.getUserData(handle);
        if (user) {
            return { type: 'user', profile: user };
        }

        // Fall back to org slug
        const org = await organizationService.getOrganizationBySlug(handle);
        if (org) {
            return { type: 'org', org };
        }

        return null;
    }

    /**
     * Fetches public data for an organization profile page.
     * Includes org details, prompts in the org context, and RSS summary if available.
     */
    async getOrgProfileData(slug: string): Promise<{
        org: OrganizationView;
        prompts: PromptView[];
        rssSummary: RssSummary | null;
    } | null> {
        const org = await organizationService.getOrganizationBySlug(slug);
        if (!org) return null;

        // Fetch prompts and RSS in parallel
        const [prompts, rssSummary] = await Promise.all([
            this.promptService.getPromptsForOrgContext(org.record.id, 100, undefined, true),
            org.record.rssFeedUrl
                ? rssService.parseFeed(org.record.rssFeedUrl, 20)
                : Promise.resolve(null),
        ]);

        return { org, prompts, rssSummary };
    }
}

export const feedService = new FeedService();

/**
 * React cache()-wrapped version of getUserProfileData (by handle).
 * Deduplicates Firestore reads within the same RSC render pass
 * (e.g., generateMetadata and the page component both resolve the same handle).
 */
export const getCachedUserProfileData = cache((handle: string) => feedService.getUserProfileData(handle));

/** Cache-wrapped handle resolution for RSC deduplication. */
export const getCachedHandleResolution = cache((handle: string) => feedService.resolveHandle(handle));

/** Cache-wrapped org profile data for RSC deduplication. */
export const getCachedOrgProfileData = cache((slug: string) => feedService.getOrgProfileData(slug));