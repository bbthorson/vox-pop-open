import 'server-only';
import { cache } from 'react';
import { getAdminDb } from '@/lib/firebase/admin';
import { PromptRecordSchema } from 'shared/types';
import { hydrationService } from './hydration';
import { PromptView, PromptRecord } from 'shared/types';
import { PromptDocumentSchema } from 'shared/types/storage';
import { firestore } from 'firebase-admin';
import { z } from 'zod';
import logger from '@/lib/logger';

const CreatePromptSchema = z.object({
  title: z.string().min(3, 'Title must be at least 3 characters long.'),
  description: z.string().optional(),
  audioUrl: z.string().url('Invalid audio URL.'),
  authorId: z.string().min(1, 'Author ID is required'),
  /** Organization context (null = personal) */
  orgId: z.string().nullable().optional(),
  /** User who created this prompt (legacy field, kept for backward compatibility) */
  createdBy: z.string().optional(),
});

export type CreatePromptInput = z.infer<typeof CreatePromptSchema>;

export class PromptService {
  private _db?: FirebaseFirestore.Firestore;

  constructor(db?: FirebaseFirestore.Firestore) {
    if (db) {
      this._db = db;
    }
  }

  private get db(): FirebaseFirestore.Firestore {
    if (!this._db) {
      this._db = getAdminDb();
    }
    return this._db;
  }

  /**
   * Fetches all prompts created by a specific user.
   * @param userId - The ID of the user whose prompts to fetch.
   * @returns A promise that resolves to an array of the user's prompts.
   */
  async getAllUserPrompts(userId: string): Promise<PromptView[]> {
    return this.getPromptsForUser(userId, 100); // Default to 100 for backward compatibility
  }

  /**
   * Fetches prompts for a user with pagination.
   * @param userId - The ID of the user.
   * @param limit - The maximum number of prompts to return.
   * @param lastPromptId - The ID of the last prompt from the previous page (for cursor).
   * @param publicOnly - If true, only fetch public/live prompts.
   * @returns A promise that resolves to an array of prompts.
   */
  async getPromptsForUser(userId: string, limit: number = 20, lastPromptId?: string, publicOnly: boolean = false): Promise<PromptView[]> {
    logger.info(`[PromptService] Fetching prompts for user: ${userId}, limit: ${limit}, lastPromptId: ${lastPromptId}, publicOnly: ${publicOnly}`);
    try {
      const promptsRef = this.db.collection('prompts');
      let q = promptsRef.where('authorId', '==', userId);

      if (publicOnly) {
        q = q.where('status', '==', 'live');
      } else {
        // Exclude deleted prompts by default
        q = q.where('status', 'in', ['live', 'archived']);
      }

      q = q.orderBy('createdAt', 'desc').limit(limit);

      if (lastPromptId) {
        const lastDocSnap = await promptsRef.doc(lastPromptId).get();
        if (lastDocSnap.exists) {
          q = q.startAfter(lastDocSnap);
        }
      }

      const querySnapshot = await q.get();

      // Optimize: Fetch author profile once and pass it to hydrator
      const { userService } = await import('@/services/users');
      const authorProfile = await userService.getUserDataByUid(userId);

      const prompts = await Promise.all(
        querySnapshot.docs.map(async (doc) => {
          const promptData = doc.data();
          // Use PromptDocumentSchema for validation of stored documents (AppView)
          const result = PromptDocumentSchema.safeParse({ id: doc.id, ...promptData });

          if (!result.success) {
            logger.error(`[PromptService] Schema validation failed for prompt ${doc.id}:`, JSON.stringify(result.error.format(), null, 2));
            return null;
          }

          try {
            return await hydrationService.hydratePrompt(result.data, authorProfile || undefined);
          } catch (error) {
            logger.error(`[PromptService] Failed to hydrate prompt ${doc.id}:`, error);
            return null;
          }
        })
      ).then(results => results.filter((p): p is PromptView => p !== null));

      logger.info(`[PromptService] Found ${prompts.length} prompts for user: ${userId}`);
      return prompts;
    } catch (error) {
      logger.error(`[PromptService] Error fetching prompts for user ${userId}:`, error);
      throw error;
    }
  }

  /**
   * Fetches prompts belonging to an organization context.
   * Each prompt may have a different author, so we don't pre-fetch a single author profile.
   * Instead, we rely on DataLoader batching in the hydration service for efficient author lookups.
   */
  async getPromptsForOrgContext(orgId: string, limit: number = 20, lastPromptId?: string, publicOnly: boolean = false): Promise<PromptView[]> {
    logger.info(`[PromptService] Fetching prompts for org context: ${orgId}, limit: ${limit}`);
    try {
      const promptsRef = this.db.collection('prompts');
      let q = promptsRef.where('orgId', '==', orgId);

      if (publicOnly) {
        q = q.where('status', '==', 'live');
      } else {
        q = q.where('status', 'in', ['live', 'archived']);
      }

      q = q.orderBy('createdAt', 'desc').limit(limit);

      if (lastPromptId) {
        const lastDocSnap = await promptsRef.doc(lastPromptId).get();
        if (lastDocSnap.exists) {
          q = q.startAfter(lastDocSnap);
        }
      }

      const querySnapshot = await q.get();

      // Don't pre-fetch a single author — each prompt may have a different author.
      // DataLoader in hydrationService batches the author lookups efficiently.
      const prompts = await Promise.all(
        querySnapshot.docs.map(async (doc) => {
          const promptData = doc.data();
          const result = PromptDocumentSchema.safeParse({ id: doc.id, ...promptData });

          if (!result.success) {
            logger.error(`[PromptService] Schema validation failed for prompt ${doc.id}:`, JSON.stringify(result.error.format(), null, 2));
            return null;
          }

          try {
            return await hydrationService.hydratePrompt(result.data);
          } catch (error) {
            logger.error(`[PromptService] Failed to hydrate prompt ${doc.id}:`, error);
            return null;
          }
        })
      ).then(results => results.filter((p): p is PromptView => p !== null));

      logger.info(`[PromptService] Found ${prompts.length} prompts for org: ${orgId}`);
      return prompts;
    } catch (error) {
      logger.error(`[PromptService] Error fetching prompts for org ${orgId}:`, error);
      throw error;
    }
  }

  /**
   * Fetches a single prompt by its ID.
   * @param promptId - The ID of the prompt to fetch.
   * @returns A promise that resolves to the prompt data, or null if not found.
   */
  async getPromptData(promptId: string): Promise<PromptView | null> {
    try {
      const promptRef = this.db.collection('prompts').doc(promptId);
      const docSnap = await promptRef.get();

      if (!docSnap.exists) {
        logger.warn(`[PromptService] Prompt data not found at prompts/${promptId}`);
        return null;
      }
      const promptData = docSnap.data();
      if (!promptData) {
        logger.warn(`[PromptService] Prompt data is undefined for prompts/${promptId}`);
        return null;
      }
      // Use PromptDocumentSchema for parsing stored documents
      const promptDocument = PromptDocumentSchema.parse({ id: docSnap.id, ...promptData });
      return await hydrationService.hydratePrompt(promptDocument);
    } catch (error) {
      logger.error(`[PromptService] Error fetching prompt data for prompts/${promptId}:`, error);
      throw error;
    }
  }

  /**
   * Fetches a single prompt record by its ID.
   * @param promptId - The ID of the prompt to fetch.
   * @returns A promise that resolves to the prompt record, or null if not found.
   */
  async getPromptRecord(promptId: string): Promise<PromptRecord | null> {
    try {
      const promptRef = this.db.collection('prompts').doc(promptId);
      const promptDoc = await promptRef.get();

      if (!promptDoc.exists) {
        logger.warn(`[PromptService] Prompt record not found with id: ${promptId}`);
        return null;
      }
      const promptData = promptDoc.data();
      // Returns pure Record (no computed fields)
      return PromptRecordSchema.parse({ id: promptDoc.id, ...promptData });
    } catch (error) {
      logger.error(`[PromptService] Error fetching prompt record for id ${promptId}:`, error);
      throw error;
    }
  }

  /**
   * Validates input and creates a new prompt.
   * Business logic moved from API route to Service.
   */
  async validateAndCreatePrompt(input: CreatePromptInput) {
    const validation = CreatePromptSchema.safeParse(input);

    if (!validation.success) {
      // Throw a structured error that can be caught by the API handler
      // For simplicity in this refactor, we serialize the error
      const errorMap = validation.error.flatten().fieldErrors;
      throw new Error(`Validation failed: ${JSON.stringify(errorMap)}`);
    }

    return this.createPrompt(validation.data);
  }

  async createPrompt(promptData: Partial<PromptRecord>) {
    const promptsRef = this.db.collection('prompts');
    const docRef = promptData.id ? promptsRef.doc(promptData.id) : promptsRef.doc();
    const now = firestore.Timestamp.now();

    const finalData = {
      ...promptData,
      id: docRef.id,
      createdAt: promptData.createdAt || now,
      status: promptData.status || 'live',
      replyCount: 0,
    };

    await docRef.set(finalData);

    // Create Activity
    if (finalData.authorId) {
      const activityRef = this.db.collection('activities').doc();
      const activity = {
        id: activityRef.id,
        type: 'Create',
        actor: finalData.authorId,
        object: { ...finalData, id: docRef.id },
        createdAt: now,
      };
      await activityRef.set(activity);
    }

    return finalData;
  }

  /**
   * Updates the status of a prompt (e.g., 'live' -> 'archived').
   * @param promptId - The ID of the prompt to update.
   * @param status - The new status.
   */
  async updatePromptStatus(promptId: string, status: 'live' | 'archived') {
    const promptRef = this.db.collection('prompts').doc(promptId);

    // Check if exists first? Or just update and let it fail if not found (though update won't throw on missing doc usually, set w/ merge might create?)
    // Firestore `update` fails if doc doesn't exist.
    await promptRef.update({ status });
  }

  /**
   * Updates a prompt with partial data.
   * @param promptId - The ID of the prompt to update.
   * @param updates - The fields to update.
   */
  async updatePrompt(promptId: string, updates: Partial<PromptRecord>) {
    const promptRef = this.db.collection('prompts').doc(promptId);
    await promptRef.update(updates);
  }

  /**
   * Permanently deletes a prompt from Firestore.
   * @param promptId - The ID of the prompt to delete.
   */
  async deletePrompt(promptId: string) {
    const promptRef = this.db.collection('prompts').doc(promptId);
    await promptRef.update({ status: 'deleted' });
  }
}

export const promptService = new PromptService();

/**
 * React cache()-wrapped version of getPromptData.
 * Deduplicates Firestore reads within the same RSC render pass
 * (e.g., generateMetadata and the page component both fetch the same prompt).
 */
export const getCachedPromptData = cache((promptId: string) => promptService.getPromptData(promptId));
