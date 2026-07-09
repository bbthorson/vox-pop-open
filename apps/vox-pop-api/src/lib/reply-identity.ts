import type { ProfileView } from 'shared/types/views';
import { loadUserProfiles } from '../adapters/outbound/firebase/user-profile-read.js';

/**
 * Resolve reply authors (Antiphony's opaque `authorId`) to Vox Pop identities
 * for the composed reply reads (Stream 4 F4 identity hydration).
 *
 * Repliers auth through the OTP gate → a Firebase phone-auth user, so an
 * `authorId` **is** a Firebase uid and hydrates straight from `users/{uid}`
 * (batched). `phoneNumber` rides on the `ProfileView`; the compose step gates
 * it to the thread-root (prompt) owner.
 *
 * This is the single seam for future identity linking: when a phone-MFA
 * prompt-poster later replies, the People CRM's `PersonEnrichmentRecord.aliases`
 * (`tel:+…`) will declare the link, and collapsing a phone author into that
 * linked profile happens *here* — every composed read already routes through
 * this function, so no read site changes when that lands.
 */
export async function resolveReplierIdentities(authorIds: string[]): Promise<Map<string, ProfileView>> {
    return loadUserProfiles(authorIds);
}
