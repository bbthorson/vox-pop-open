import 'server-only';
import { makeStorageService } from '@vox-pop/core/services/storage';
import { firebaseBlobStore } from './storage-dependencies';

/**
 * Firebase-wired `StorageService` — matches the const-object call shape
 * that consumers already use (`StorageService.uploadFile(...)`, etc.).
 * The factory function lives in `packages/core/services/storage.ts`;
 * this file supplies the Firebase blob-store binding.
 *
 * Unlike the four peer-service shims, no `lazySingleton` needed —
 * `StorageService` is not part of `CoreServices`, so it doesn't participate
 * in the module-load cycle with `core-services-firebase`. Callers that
 * need the `StorageService` type can import it directly from
 * `@vox-pop/core/services/storage`.
 */
export const StorageService = makeStorageService(firebaseBlobStore);
