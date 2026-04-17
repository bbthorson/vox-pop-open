import 'server-only';
import { ReplyService } from '@vox-pop/core/services/replies';
import { firebaseReplyDependencies } from './replies-dependencies';
import { firebaseCoreServices } from './core-services-firebase';
import { lazySingleton } from './_lazy-singleton';

// Re-export class for back-compat.
export { ReplyService } from '@vox-pop/core/services/replies';

/**
 * Firebase-wired `ReplyService` singleton. Constructed lazily because this
 * module participates in a cycle with `core-services-firebase`; see
 * `_lazy-singleton.ts`.
 */
export const replyService = lazySingleton(
    () => new ReplyService(firebaseReplyDependencies, firebaseCoreServices),
);
