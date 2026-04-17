import 'server-only';
import { cache } from 'react';
import { PromptView, PromptRecord } from 'shared/types';
import { hydrationService } from './hydration';
import { PromptDependencies, firebasePromptDependencies, PromptQueryOptions } from './prompts-dependencies';
import type { CoreServices } from '@vox-pop/core/services/core-services';
import { firebaseCoreServices } from './core-services-firebase';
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

/**
 * PromptService is the business-logic layer for prompts: validation, hydration,
 * activity logging, cursor pagination. Data access is delegated to an injected
 * `PromptDependencies` binding (defaulting to Firestore-backed).
 *
 * This service has zero Firebase imports — coupling to the store lives in
 * `prompts-dependencies.ts`. See `specs/decoupling-migration.md`.
 */
export class PromptService {
  private readonly _services?: CoreServices;

  constructor(
    private readonly deps: PromptDependencies = firebasePromptDependencies,
    services?: CoreServices,
  ) {
    this._services = services;
  }

  /**
   * Lazy accessor for CoreServices. PromptService participates in a module
   * cycle via `core-services-firebase.ts` (which imports `promptService` to
   * build the `CoreServices.prompts` binding). Reading `firebaseCoreServices`
   * as a default parameter expression would evaluate at constructor-call
   * time — i.e., when `promptService = new PromptService()` runs at module
   * load, while core-services-firebase is still mid-loading → TDZ. The
   * getter defers the read until method-call time, by which point every
   * module has finished loading. See the "Module-load pitfall" section in
   * specs/decoupling-migration.md.
   */
  private get services(): CoreServices {
    return this._services ?? firebaseCoreServices;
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
      const options: PromptQueryOptions = {
        status: publicOnly ? 'live' : 'live-or-archived',
        limit,
        cursorPromptId: lastPromptId,
      };
      const documents = await this.deps.queryByAuthor(userId, options);

      // Fetch the author profile once and pass it to the hydrator.
      // The users/prompts/hydration cycle is now broken by the CoreServices
      // indirection — see core-services.ts and the "Module-load pitfall"
      // section in specs/decoupling-migration.md.
      const authorProfile = await this.services.users.getUserDataByUid(userId);

      const prompts = await Promise.all(
        documents.map(async (doc) => {
          try {
            return await hydrationService.hydratePrompt(doc, authorProfile || undefined);
          } catch (error) {
            logger.error(`[PromptService] Failed to hydrate prompt ${doc.id}:`, error);
            return null;
          }
        }),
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
      const options: PromptQueryOptions = {
        status: publicOnly ? 'live' : 'live-or-archived',
        limit,
        cursorPromptId: lastPromptId,
      };
      const documents = await this.deps.queryByOrg(orgId, options);

      // Don't pre-fetch a single author — each prompt may have a different author.
      // DataLoader in hydrationService batches the author lookups efficiently.
      const prompts = await Promise.all(
        documents.map(async (doc) => {
          try {
            return await hydrationService.hydratePrompt(doc);
          } catch (error) {
            logger.error(`[PromptService] Failed to hydrate prompt ${doc.id}:`, error);
            return null;
          }
        }),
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
      const document = await this.deps.getDocumentById(promptId);
      if (!document) {
        logger.warn(`[PromptService] Prompt data not found at prompts/${promptId}`);
        return null;
      }
      return await hydrationService.hydratePrompt(document);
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
      const record = await this.deps.getRecordById(promptId);
      if (!record) {
        logger.warn(`[PromptService] Prompt record not found with id: ${promptId}`);
        return null;
      }
      return record;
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
      // Throw a structured error that can be caught by the API handler.
      // For simplicity in this refactor, we serialize the error.
      const errorMap = validation.error.flatten().fieldErrors;
      throw new Error(`Validation failed: ${JSON.stringify(errorMap)}`);
    }

    return this.createPrompt(validation.data);
  }

  async createPrompt(promptData: Partial<PromptRecord>) {
    const id = promptData.id || this.deps.newPromptId();
    const now = this.deps.now();

    const finalData = {
      ...promptData,
      id,
      createdAt: promptData.createdAt || now,
      status: promptData.status || 'live',
      replyCount: 0,
    } as PromptRecord & { replyCount: number };

    await this.deps.savePrompt(finalData);

    // Log activity alongside prompt creation. Keeping this as separate
    // persistence calls (rather than a shared transaction) matches the
    // current behavior and keeps the dep interface minimal.
    if (finalData.authorId) {
      await this.deps.saveActivity({
        id: this.deps.newActivityId(),
        type: 'Create',
        actor: finalData.authorId,
        object: finalData,
        createdAt: now,
      });
    }

    return finalData;
  }

  /**
   * Updates the status of a prompt (e.g., 'live' -> 'archived').
   * @param promptId - The ID of the prompt to update.
   * @param status - The new status.
   */
  async updatePromptStatus(promptId: string, status: 'live' | 'archived') {
    await this.deps.updatePrompt(promptId, { status });
  }

  /**
   * Updates a prompt with partial data.
   * @param promptId - The ID of the prompt to update.
   * @param updates - The fields to update.
   */
  async updatePrompt(promptId: string, updates: Partial<PromptRecord>) {
    await this.deps.updatePrompt(promptId, updates);
  }

  /**
   * Soft-deletes a prompt (status -> 'deleted').
   * @param promptId - The ID of the prompt to delete.
   */
  async deletePrompt(promptId: string) {
    await this.deps.updatePrompt(promptId, { status: 'deleted' as PromptRecord['status'] });
  }
}

export const promptService = new PromptService();

/**
 * React cache()-wrapped version of getPromptData.
 * Deduplicates Firestore reads within the same RSC render pass
 * (e.g., generateMetadata and the page component both fetch the same prompt).
 */
export const getCachedPromptData = cache((promptId: string) => promptService.getPromptData(promptId));
