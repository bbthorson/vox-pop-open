import 'server-only';
import { getAdminDb } from '@/lib/firebase/admin';
import { ReplyRecordSchema } from 'shared/types';
import type { ReplyView, ReplyRecord, ProfileView } from 'shared/types';
import { NotFoundError, ForbiddenError } from 'shared/errors';
import { firestore } from 'firebase-admin';
import logger from '@/lib/logger';

import { hydrationService } from "./hydration";
import { userService } from './users';
import { promptService } from './prompts';



export class ReplyService {
  private db: FirebaseFirestore.Firestore;

  constructor(db?: FirebaseFirestore.Firestore) {
    this.db = db || getAdminDb();
  }

  // ...

  async getRepliesForPrompt(userId: string, prompt: { id: string; authorId: string; status?: string }, recipient: ProfileView | null, options?: { includeArchived?: boolean }): Promise<ReplyView[]> {
    logger.info(`[ReplyService] Fetching replies for prompt: ${prompt.id}`);

    // Check if the requester is the author
    const isAuthor = prompt.authorId === userId;

    if (prompt.status && prompt.status !== 'live' && !isAuthor) {
      logger.info(`[ReplyService] Prompt ${prompt.id} is ${prompt.status}. Hiding replies from non-author.`);
      return [];
    }

    // Fetch Prompt Author (Recipient)
    const authorId = prompt.authorId;
    if (!authorId) return [];

    if (!recipient || recipient.id !== authorId) {
      logger.error(`[ReplyService] Recipient provided does not match prompt author or is missing.`);
      // In a non-circular world we might fetch it here, but to break the cycle we rely on the caller.
      // If we really needed to fetch it, we'd need a lighter-weight way or to inject the service.
      // For now, assuming caller provides correct recipient as per refactor plan.
      return [];
    }

    const repliesRef = this.db.collection('replies');
    const q = repliesRef.where('promptId', '==', prompt.id).orderBy('createdAt', 'desc');
    const querySnapshot = await q.get();

    const records: ReplyRecord[] = [];

    for (const doc of querySnapshot.docs) {
      const replyData = doc.data();

      // Always skip deleted replies
      if (replyData.status === 'deleted') continue;
      // Skip archived unless explicitly included
      if (replyData.status === 'archived' && !options?.includeArchived) continue;
      // Skip non-live for legacy data without status field
      if (!replyData.status && replyData.visibility && replyData.visibility !== 'public') continue;

      const result = ReplyRecordSchema.safeParse({ id: doc.id, ...replyData });
      if (result.success) {
        records.push(result.data);
      } else {
        logger.error(`[ReplyService] Schema validation failed for reply ${doc.id}:`, JSON.stringify(result.error.format(), null, 2));
      }
    }

    const validReplies = await hydrationService.hydrateRepliesWithRecipient(records, recipient, { includePrivateData: isAuthor });
    logger.info(`[ReplyService] Found ${validReplies.length} replies for prompt: ${prompt.id}`);
    return validReplies;
  }

  /**
   * Batch fetch replies for multiple prompts.
   * Useful for aggregated views (e.g. People/CRM) to avoid N+1 queries.
   */
  async getRepliesForPrompts(promptIds: string[], recipient: ProfileView, options?: { includeArchived?: boolean }): Promise<Map<string, ReplyView[]>> {
    if (promptIds.length === 0) return new Map();

    // Chunking for 'in' query (limit 30)
    const chunks = [];
    for (let i = 0; i < promptIds.length; i += 30) {
      chunks.push(promptIds.slice(i, i + 30));
    }

    const allRecords: ReplyRecord[] = [];

    // Parallel Fetch
    await Promise.all(chunks.map(async (chunk) => {
      // Query without orderBy to avoid requiring new composite indexes for 'promptId IN ... + createdAt'
      // We will sort in memory.
      const q = this.db.collection('replies').where('promptId', 'in', chunk);
      const snap = await q.get();

      snap.docs.forEach(doc => {
        const data = doc.data();

        // Filter logic (mirroring getRepliesForPrompt)
        if (data.status === 'deleted') return;
        if (data.status === 'archived' && !options?.includeArchived) return;
        if (!data.status && data.visibility && data.visibility !== 'public') return;

        const result = ReplyRecordSchema.safeParse({ id: doc.id, ...data });
        if (result.success) {
          allRecords.push(result.data);
        }
      });
    }));

    // Hydrate All
    // In CRM context, the recipient IS the author of these prompts, so we include private data.
    const hydrated = await hydrationService.hydrateRepliesWithRecipient(allRecords, recipient, { includePrivateData: true });

    // Group by PromptId
    const map = new Map<string, ReplyView[]>();
    hydrated.forEach(reply => {
      const pid = reply.record.promptId;
      if (!map.has(pid)) map.set(pid, []);
      map.get(pid)?.push(reply);
    });

    // Sort each group by createdAt
    map.forEach(replies => {
      replies.sort((a, b) => b.record.createdAt.getTime() - a.record.createdAt.getTime());
    });

    return map;
  }

  /**
   * Updates the status of a reply. Only the prompt author can change reply status.
   */
  async updateReplyStatus(replyId: string, status: 'live' | 'archived' | 'deleted', authenticatedUid: string): Promise<void> {
    const reply = await this.getReplyRecord(replyId);
    if (!reply) throw new NotFoundError(`Reply ${replyId} not found.`);

    const prompt = await promptService.getPromptRecord(reply.promptId);
    if (!prompt) throw new NotFoundError(`Parent prompt not found.`);
    if (prompt.authorId !== authenticatedUid) throw new ForbiddenError('You do not own the prompt for this reply.');

    await this.db.collection('replies').doc(replyId).update({ status });
    logger.info(`[ReplyService] Updated reply ${replyId} status to ${status}`);
  }

  /**
   * Bulk update status for multiple replies. Verifies ownership for all.
   */
  async bulkUpdateStatus(replyIds: string[], status: 'live' | 'archived' | 'deleted', authenticatedUid: string): Promise<void> {
    // Batch-fetch all replies
    const replies = await Promise.all(replyIds.map(id => this.getReplyRecord(id)));
    const validReplies = replies.filter((r): r is ReplyRecord => r !== null);
    if (validReplies.length !== replyIds.length) {
      throw new NotFoundError('One or more replies not found.');
    }

    // Verify ownership: group by promptId, check each prompt once
    const promptIds = [...new Set(validReplies.map(r => r.promptId))];
    const prompts = await Promise.all(promptIds.map(id => promptService.getPromptRecord(id)));
    for (const prompt of prompts) {
      if (!prompt) throw new NotFoundError('Parent prompt not found.');
      if (prompt.authorId !== authenticatedUid) throw new ForbiddenError('You do not own all prompts for these replies.');
    }

    // Batched write
    const batch = this.db.batch();
    for (const id of replyIds) {
      batch.update(this.db.collection('replies').doc(id), { status });
    }
    await batch.commit();
    logger.info(`[ReplyService] Bulk updated ${replyIds.length} replies to status ${status}`);
  }

  /**
   * Bulk mark replies as read by adding uid to readBy array.
   */
  async bulkMarkRead(replyIds: string[], authenticatedUid: string): Promise<void> {
    const replies = await Promise.all(replyIds.map(id => this.getReplyRecord(id)));
    const validReplies = replies.filter((r): r is ReplyRecord => r !== null);
    if (validReplies.length !== replyIds.length) {
      throw new NotFoundError('One or more replies not found.');
    }

    // Verify ownership
    const promptIds = [...new Set(validReplies.map(r => r.promptId))];
    const prompts = await Promise.all(promptIds.map(id => promptService.getPromptRecord(id)));
    for (const prompt of prompts) {
      if (!prompt) throw new NotFoundError('Parent prompt not found.');
      if (prompt.authorId !== authenticatedUid) throw new ForbiddenError('You do not own all prompts for these replies.');
    }

    const batch = this.db.batch();
    for (const id of replyIds) {
      batch.update(this.db.collection('replies').doc(id), {
        readBy: firestore.FieldValue.arrayUnion(authenticatedUid)
      });
    }
    await batch.commit();
    logger.info(`[ReplyService] Bulk marked ${replyIds.length} replies as read`);
  }

  /**
   * Search replies by transcription text across all user's prompts.
   */
  async searchReplies(userId: string, query: string, filters?: {
    promptId?: string;
    status?: 'live' | 'archived' | 'all';
    dateFrom?: Date;
    dateTo?: Date;
    readStatus?: 'read' | 'unread' | 'all';
  }): Promise<ReplyView[]> {
    const user = await userService.getUserDataByUid(userId);
    if (!user) throw new NotFoundError('User not found.');

    // Fetch user's prompts
    const { getPromptsForUser } = await import('./prompts').then(m => ({ getPromptsForUser: m.promptService.getPromptsForUser.bind(m.promptService) }));
    const prompts = await getPromptsForUser(userId, 100, undefined, false);
    let promptIds = prompts.map(p => p.record.id);

    if (filters?.promptId) {
      promptIds = promptIds.filter(id => id === filters.promptId);
    }

    if (promptIds.length === 0) return [];

    const includeArchived = filters?.status === 'archived' || filters?.status === 'all';
    const repliesMap = await this.getRepliesForPrompts(promptIds, user, { includeArchived });
    let allReplies = Array.from(repliesMap.values()).flat();

    // Filter by status
    if (filters?.status === 'archived') {
      allReplies = allReplies.filter(r => r.record.status === 'archived');
    }

    // Filter by transcription text (case-insensitive substring)
    const lowerQuery = query.toLowerCase();
    allReplies = allReplies.filter(r =>
      r.transcription?.toLowerCase().includes(lowerQuery) ||
      r.record.transcription?.toLowerCase().includes(lowerQuery)
    );

    // Filter by date range
    if (filters?.dateFrom) {
      allReplies = allReplies.filter(r => r.record.createdAt >= filters.dateFrom!);
    }
    if (filters?.dateTo) {
      allReplies = allReplies.filter(r => r.record.createdAt <= filters.dateTo!);
    }

    // Filter by read status
    if (filters?.readStatus === 'read') {
      allReplies = allReplies.filter(r => r.isRead);
    } else if (filters?.readStatus === 'unread') {
      allReplies = allReplies.filter(r => !r.isRead);
    }

    // Sort by date descending
    allReplies.sort((a, b) => b.record.createdAt.getTime() - a.record.createdAt.getTime());

    return allReplies;
  }

  getNewId(): string {
    return this.db.collection('replies').doc().id;
  }

  /**
   * Orchestrates the creation of a reply, including validation and hydration.
   */
  async createReplyTransaction(userId: string, input: { promptId: string; audioUrl: string }) {
    // 1. Ensure User Profile Exists
    // If the user doesn't exist (e.g. phone auth in widget), create a stub user.
    await userService.ensureUserExists(userId);

    // 2. Construct Candidate ReplyRecord
    const replyId = this.getNewId();
    const candidateRecord = {
      id: replyId,
      promptId: input.promptId,
      authorId: userId,
      audioUrl: input.audioUrl,
      createdAt: new Date(), // FirestoreTimestampSchema accepts Date
      status: 'live',
    };

    // 3. Validate Candidate against ReplyRecordSchema
    // Using ReplyRecordCodec.schema or direct schema if available.
    // route.ts used ReplyRecordSchema from shared/types. We imported it.
    const recordValidation = ReplyRecordSchema.safeParse(candidateRecord);

    if (!recordValidation.success) {
      const errorMap = recordValidation.error.flatten().fieldErrors;
      throw new Error(`Internal Validation Error: Invalid ReplyRecord constructed. ${JSON.stringify(errorMap)}`);
    }

    const validRecord = recordValidation.data as ReplyRecord;

    // 4. Run Transaction: Save Record + Increment Prompt Count
    await this.db.runTransaction(async (t) => {
      const promptRef = this.db.collection('prompts').doc(validRecord.promptId);
      const replyRef = this.db.collection('replies').doc(validRecord.id);

      // Verify prompt exists (optional, but good practice in transaction)
      const promptDoc = await t.get(promptRef);
      if (!promptDoc.exists) {
        throw new NotFoundError(`Prompt ${validRecord.promptId} does not exist.`);
      }

      // Create Reply
      t.set(replyRef, validRecord);

      // Increment Reply Count & Update Timestamp on Prompt
      t.update(promptRef, {
        replyCount: firestore.FieldValue.increment(1),
        lastReplyAt: firestore.FieldValue.serverTimestamp(),
      });

      // Create Activity
      if (validRecord.authorId) {
        const activityRef = this.db.collection('activities').doc();
        const activity = {
          id: activityRef.id,
          type: 'Reply',
          actor: validRecord.authorId,
          object: validRecord,
          createdAt: validRecord.createdAt,
        };
        t.set(activityRef, activity);
      }
    });

    // 5. Trigger AI Enrichment (Background)
    // DEPRECATED: Enrichment is now handled by Cloud Functions to ensure a single source of truth.
    /*
    this.enrichReply(validRecord.id).catch(err => {
      logger.error(`[ReplyService] Enrichment failed for ${validRecord.id}:`, err);
    });
    */

    return hydrationService.hydrateReply(validRecord);
  }

  async getReplyRecord(replyId: string): Promise<ReplyRecord | null> {
    const doc = await this.db.collection('replies').doc(replyId).get();
    if (!doc.exists) return null;
    const data = doc.data();
    const result = ReplyRecordSchema.safeParse({ id: doc.id, ...data });
    return result.success ? result.data : null;
  }

  /**
   * Updates the private notes for a reply.
   */
  async updateReplyNotes(replyId: string, notes: string) {
    await this.db.collection('replies').doc(replyId).update({
      notes: notes
    });
  }
}

export const replyService = new ReplyService();
