/**
 * Private prompts (`docs/decisions/private-prompts.md`). One adapter, re-exported
 * so callers keep reaching storage through `lib/ports/bindings.ts`.
 */
export {
    attachPrivatePromptReply,
    blockPrivatePromptSender,
    deletePrivatePromptRow,
    detachPrivatePromptReply,
    getPrivatePrompt,
    getPrivatePromptByToken,
    insertPrivatePrompt,
    isPrivatePromptSenderBlocked,
    listExpiredPrivatePrompts,
    listPrivatePromptsByAuthor,
    listPrivatePromptsInvolving,
    markPrivatePromptOpened,
    markPrivatePromptPlayed,
} from '../../adapters/outbound/postgres/private-prompts.js';
export type { PrivatePrompt, PrivatePromptCursor } from '../../adapters/outbound/postgres/private-prompts.js';
