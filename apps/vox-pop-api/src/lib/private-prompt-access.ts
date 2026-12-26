import type { ProfileView } from 'shared/types/views';
import {
    getAccountBlock,
    getLinkedDid,
    getPrivatePrompt,
    getPrivatePromptByToken,
    isPrivatePromptSenderBlocked,
    loadUserProfile,
    type PrivatePrompt,
} from './ports/bindings.js';

/**
 * Who may see a private prompt (`docs/decisions/private-prompts.md`). Every
 * route under `/api/v1/private-prompts` asks one of the functions here, on every
 * request, and nothing else decides it.
 *
 * - **The author**, by account.
 * - **The recipient**: whoever is signed in to the account whose linked AT
 *   Protocol DID the prompt names. Not their handle, which can change hands.
 *
 * Each answers null for every refusal and never says which: no such prompt,
 * taken back, run out, someone else's, blocked, or the sender's account is
 * closed. Routes turn null into one 404, so a stranger with a real link learns
 * nothing that a made-up link would not have told them.
 */

/** A prompt is only as reachable as its author: a closed account reaches nobody. */
async function activeAuthor(prompt: PrivatePrompt): Promise<ProfileView | null> {
    const [profile, block] = await Promise.all([
        loadUserProfile(prompt.authorUid),
        getAccountBlock(prompt.authorUid),
    ]);
    return block ? null : profile;
}

/** Nobody opened it in time. The hourly sweep deletes it; until then it is already gone. */
function hasExpired(prompt: PrivatePrompt): boolean {
    return prompt.openedAt === null && prompt.expiresAt.getTime() <= Date.now();
}

/** The prompt, if `uid` sent it. */
export async function findSentPrompt(uid: string, postId: string): Promise<PrivatePrompt | null> {
    const prompt = await getPrivatePrompt(postId);
    return prompt?.authorUid === uid ? prompt : null;
}

export interface LinkedPrompt {
    prompt: PrivatePrompt;
    author: ProfileView;
}

/**
 * The prompt behind a link, for someone who has not said who they are. Callers
 * may tell them who it is from and nothing else.
 */
export async function findPromptByLink(token: string): Promise<LinkedPrompt | null> {
    const prompt = await getPrivatePromptByToken(token);
    if (!prompt || hasExpired(prompt)) return null;
    const author = await activeAuthor(prompt);
    return author ? { prompt, author } : null;
}

/** The prompt behind a link, if it was sent to the account `uid` is signed in to. */
export async function findReceivedPrompt(uid: string, token: string): Promise<LinkedPrompt | null> {
    const [found, viewerDid] = await Promise.all([findPromptByLink(token), getLinkedDid(uid)]);
    if (!found || !viewerDid || viewerDid !== found.prompt.recipientDid) return null;
    if (await isPrivatePromptSenderBlocked(viewerDid, found.prompt.authorUid)) return null;
    return found;
}
