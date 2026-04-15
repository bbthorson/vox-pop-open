import 'server-only';
import { ReplyRecord, ReplyView, ProfileView, PromptView, PromptRecordSchema } from 'shared/types';
import { OrganizationRecord, OrganizationMemberRecord, OrgInviteRecord } from 'shared/types/records';
import { OrganizationView, OrganizationMemberView, OrgInviteView } from 'shared/types/views';
import { PromptDocument } from 'shared/types/storage';
import { userService } from './users';
import { getAdminDb } from '@/lib/firebase/admin';
import { firestore } from 'firebase-admin';
import DataLoader from 'dataloader';
import { cache } from 'react';
import { NotFoundError } from 'shared/errors';

// --- Loaders ---

const getUserLoader = cache(() => new DataLoader<string, ProfileView | null>(async (ids) => {
    const users = await userService.getUsersByIds([...ids]);
    const map = new Map(users.map(u => [u.id, u]));
    return ids.map(id => map.get(id) || null);
}));

const getPromptLoader = cache(() => new DataLoader<string, PromptDocument | null>(async (ids) => {
    const db = getAdminDb();
    const uniqueIds = [...new Set(ids)];

    // Create DocumentReferences for each ID
    const refs = uniqueIds.map(id => db.collection('prompts').doc(id));

    // fetch all documents in parallel using getAll (direct key lookup)
    const snapshots = await db.getAll(...refs);

    const map = new Map<string, PromptDocument>();
    snapshots.forEach(snap => {
        if (snap.exists) {
            // Cast to PromptDocument because we are loading from DB which has computed fields
            map.set(snap.id, snap.data() as PromptDocument);
        }
    });

    return ids.map(id => map.get(id) || null);
}));

export class HydrationService {
    private db: FirebaseFirestore.Firestore;

    constructor() {
        this.db = getAdminDb();
    }

    // --- Prompt Hydration ---

    /**
     * Hydrates a PromptDocument into a PromptView.
     * Uses DataLoader for efficient batched author fetching.
     *
     * @param document - The PromptDocument to hydrate (includes computed fields like replyCount).
     * @param prefetchedAuthor - Optional pre-fetched author profile to avoid redundant lookups.
     */
    async hydratePrompt(document: PromptDocument, prefetchedAuthor?: ProfileView): Promise<PromptView> {
        let authorView: ProfileView;

        if (prefetchedAuthor && prefetchedAuthor.id === document.authorId) {
            authorView = prefetchedAuthor;
        } else {
            // Use DataLoader for batched fetching within the request
            const loaded = await getUserLoader().load(document.authorId);
            if (!loaded) {
                throw new NotFoundError(`Author not found for prompt: ${document.id}`);
            }
            authorView = loaded;
        }

        // Strip computed fields to get the pure Record
        const record = PromptRecordSchema.parse(document);

        return {
            record,
            author: authorView,
            replyCount: document.replyCount,
            lastReplyAt: document.lastReplyAt,
            likeCount: 0,
            visibility: record.status === 'live' ? 'public' : 'archived',
            // AI Enrichment Fields
            aiStatus: record.aiStatus,
            aiError: record.aiError,
            aiSummary: record.aiSummary,
            aiLabels: record.aiLabels,
            transcription: record.transcription,
        };
    }

    /**
     * Hydrates multiple PromptDocuments into PromptViews.
     * Batches author lookups via DataLoader for N+1 prevention.
     */
    async hydratePrompts(documents: PromptDocument[], prefetchedAuthor?: ProfileView): Promise<PromptView[]> {
        if (!documents.length) return [];
        return Promise.all(documents.map(doc => this.hydratePrompt(doc, prefetchedAuthor)));
    }

    // --- Reply Hydration ---

    /**
     * Hydrates a single ReplyRecord into a ReplyView using DataLoaders.
     */
    async hydrateReply(record: ReplyRecord, knownRecipient?: ProfileView, preloadedAuthor?: ProfileView): Promise<ReplyView | null> {
        let author: ProfileView | null | undefined = preloadedAuthor;
        if (!author) {
            author = await getUserLoader().load(record.authorId);
        }

        // Fallback for missing author
        const safeAuthor = author || {
            id: record.authorId,
            handle: 'Unknown User',
            username: 'unknown',
            displayName: 'Unknown User',
            photoUrl: null,
            bio: null,
            stats: { followers: 0, following: 0, prompts: 0 },
            unreadReplyCount: 0,
            newReplierCount: 0,
            createdAt: firestore.Timestamp.now().toDate(),
            updatedAt: firestore.Timestamp.now().toDate(),
        } as unknown as ProfileView;

        let recipient = knownRecipient;
        if (!recipient) {
            const prompt = await getPromptLoader().load(record.promptId);
            if (!prompt) return null; // Orphaned reply
            recipient = await getUserLoader().load(prompt.authorId) || undefined;
        }

        if (!recipient) return null; // Missing recipient

        return {
            record,
            author: safeAuthor,
            recipient,
            isRead: false,
            isDeleted: false,
            isVerified: false,
            readBy: [],
            // Audio duration (seconds) — populated by the transcribeAndScore trigger
            duration: record.audioDurationSec,
            // AI Enrichment — lift from record to view
            transcription: record.transcription,
            sentiment: record.sentiment,
            energyLevel: record.energyLevel,
            engagementScore: record.engagementScore,
            aiStatus: record.aiStatus,
            aiError: record.aiError,
            aiSummary: record.aiSummary,
            aiLabels: record.aiLabels,
        };
    }

    /**
     * Hydrates a list of ReplyRecords into ReplyViews using DataLoaders.
     */
    async hydrateReplies(records: ReplyRecord[], options?: { includePrivateData?: boolean }): Promise<ReplyView[]> {
        if (!records.length) return [];

        let authorMap: Map<string, ProfileView> | undefined;
        if (options?.includePrivateData) {
            const authorIds = records.map(r => r.authorId);
            const profiles = await userService.getUsersByIds(authorIds, { includePrivateData: true });
            authorMap = new Map(profiles.map(p => [p.id, p]));
        }

        const views = await Promise.all(records.map(r => {
            const author = authorMap?.get(r.authorId);
            return this.hydrateReply(r, undefined, author);
        }));
        return views.filter((v): v is ReplyView => v !== null);
    }

    async hydrateRepliesWithRecipient(records: ReplyRecord[], recipient: ProfileView, options?: { includePrivateData?: boolean }): Promise<ReplyView[]> {
        if (!records.length) return [];

        let authorMap: Map<string, ProfileView> | undefined;
        if (options?.includePrivateData) {
            const authorIds = records.map(r => r.authorId);
            const profiles = await userService.getUsersByIds(authorIds, { includePrivateData: true });
            authorMap = new Map(profiles.map(p => [p.id, p]));
        }

        const views = await Promise.all(records.map(r => {
            const author = authorMap?.get(r.authorId);
            return this.hydrateReply(r, recipient, author);
        }));
        return views.filter((v): v is ReplyView => v !== null);
    }

    // --- Organization Hydration ---

    async hydrateOrganization(record: OrganizationRecord, currentUserRole?: 'owner' | 'admin' | 'member'): Promise<OrganizationView> {
        const snapshot = await this.db.collection(`organizations/${record.id}/members`).count().get();
        const memberCount = snapshot.data().count;

        return {
            record,
            memberCount,
            currentUserRole,
        };
    }

    async hydrateOrganizations(records: OrganizationRecord[], currentUserId?: string): Promise<OrganizationView[]> {
        if (!records.length) return [];
        return Promise.all(records.map(async (r) => {
            let role: 'owner' | 'admin' | 'member' | undefined = undefined;
            if (currentUserId) {
                const doc = await this.db.collection(`organizations/${r.id}/members`).doc(currentUserId).get();
                if (doc.exists) role = doc.data()?.role;
            }
            return this.hydrateOrganization(r, role);
        }));
    }

    // --- Member Hydration ---

    async hydrateMember(record: OrganizationMemberRecord): Promise<OrganizationMemberView> {
        const loaded = await getUserLoader().load(record.userId);
        if (!loaded) throw new NotFoundError(`User profile not found for member ${record.userId}`);

        return {
            record,
            profile: loaded,
        };
    }

    async hydrateMembers(records: OrganizationMemberRecord[]): Promise<OrganizationMemberView[]> {
        return Promise.all(records.map(r => this.hydrateMember(r)));
    }

    // --- Invite Hydration ---

    async hydrateInvite(record: OrgInviteRecord, prefetchedOrgName?: string): Promise<OrgInviteView> {
        const inviterProfile = await getUserLoader().load(record.invitedBy);
        
        let orgName: string = prefetchedOrgName || '';
        if (!orgName) {
            const orgDoc = await this.db.collection('organizations').doc(record.orgId).get();
            orgName = orgDoc.exists ? orgDoc.data()?.name || 'Unknown Organization' : 'Unknown Organization';
        }

        return {
            record,
            inviterName: inviterProfile?.displayName || inviterProfile?.handle || 'Unknown User',
            orgName,
        };
    }

    async hydrateInvites(records: OrgInviteRecord[], prefetchedOrgName?: string): Promise<OrgInviteView[]> {
        return Promise.all(records.map(r => this.hydrateInvite(r, prefetchedOrgName)));
    }
}

export const hydrationService = new HydrationService();

