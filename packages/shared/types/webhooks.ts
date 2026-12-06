/**
 * Antiphony's webhook payloads — **re-exported from `@antiphony/shared`**
 * (0.14.0+), plus the signature check that has to run before any of them is
 * parsed.
 *
 * Antiphony POSTs signed JSON to one URL per tenant; the BFF's receiver is
 * `apps/vox-pop-api/src/adapters/inbound/rest/antiphony-webhook.ts`. Upstream's
 * `specs/enrichment-webhooks.md` is authoritative for the events, and its rule
 * is the one the receiver is built around: a webhook is a hint that something
 * changed, never a second source of truth, so a handler re-reads the post
 * rather than trusting an event's `status`.
 *
 * `verifyWebhookSignature` is upstream's `utils/` export, carried here rather
 * than through this package's own `utils/` because it is meaningless apart
 * from these payloads, and so one import names the whole contract.
 *
 * A Vox Pop module rather than direct imports for the reason `types/blob.ts`
 * gives: `shared/*` resolves to source through a tsconfig alias, while
 * `@antiphony/shared` resolves to built `dist/`. Named, not `export *`, for the
 * esbuild reason given there too. **Nothing Vox Pop-specific belongs here**;
 * `types/audio.contract.test.ts` fails when this list stops covering what
 * upstream publishes.
 */
export {
    WEBHOOK_SIGNATURE_HEADER,
    WEBHOOK_ISSUER_HEADER,
    WEBHOOK_TIMESTAMP_HEADER,
    WEBHOOK_EVENT_ID_HEADER,
    WEBHOOK_EVENT_TYPES,
    StageSettledWebhookSchema,
    PostDeletedWebhookSchema,
    RemoteGoneWebhookSchema,
    RemoteChangedWebhookSchema,
    RemoteRecheckRequestedWebhookSchema,
    WebhookEventSchema,
    type StageSettledWebhook,
    type PostDeletedWebhook,
    type RemoteGoneWebhook,
    type RemoteChangedWebhook,
    type RemoteRecheckRequestedWebhook,
    type WebhookEvent,
    type WebhookEventType,
} from '@antiphony/shared/types/webhooks';
export {
    extractAtprotoMultikey,
    importP256Multikey,
    verifyWebhookSignature,
    type VerifyWebhookSignatureInput,
} from '@antiphony/shared/utils';
