import { ReplyAppEnrichmentService } from '@vox-pop/hosted/services/reply-app-enrichment';
import { firebaseReplyAppEnrichmentDependencies } from './reply-app-enrichment-firebase.js';

/**
 * Firebase-wired `ReplyAppEnrichmentService` singleton for the Vox Pop BFF
 * (Stream 4 F4). Binds the storage-agnostic service from `@vox-pop/hosted` to
 * the Firebase binding in this directory. Consumed by the composed reply reads
 * (batched `getForThread`) and the app-action writers (notes/status/read).
 */
export const replyAppEnrichmentService = new ReplyAppEnrichmentService(firebaseReplyAppEnrichmentDependencies);
