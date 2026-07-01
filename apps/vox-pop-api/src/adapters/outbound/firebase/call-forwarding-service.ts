import { CallForwardingService } from '@vox-pop/hosted/services/call-forwarding';
import { firebaseCallForwardingDependencies } from './call-forwarding-dependencies.js';

/**
 * Firebase-wired `CallForwardingService` singleton for the Vox Pop BFF — the
 * SIP-routing reverse-index behind `/api/v1/call-forwarding` (system-auth,
 * hit by apps/telephony's SIP webhook).
 *
 * Per-family wiring module (matches connector-config-service.ts): each A3
 * family gets its own small `*-service.ts` here rather than a shared
 * `core-services-firebase.ts` aggregate. Binds the storage-agnostic
 * `CallForwardingService` from `@vox-pop/hosted` to the Firebase binding in
 * this directory.
 */
export const callForwardingService = new CallForwardingService(firebaseCallForwardingDependencies);
