import { apiClient } from '../lib/api-client';
import type { ProfileViewDetailed } from '@vox-pop/shared';

interface UserHandleResponse {
    success: boolean;
    user: ProfileViewDetailed;
    viewType: string;
}

export const userService = {
    /** Fetch the authenticated user's own profile. Throws on network/server errors.
     *  Endpoint returns `{ success: true, data: ProfileViewDetailed }` post envelope-Phase-2. */
    async getMyProfile(): Promise<ProfileViewDetailed | null> {
        return apiClient.getData<ProfileViewDetailed>('/users/me');
    },

    /** Fetch a user's profile by handle. Returns null for 404, throws on other errors. */
    async getUserByHandle(handle: string): Promise<ProfileViewDetailed | null> {
        try {
            const res = await apiClient.get<UserHandleResponse>(`/users/${encodeURIComponent(handle)}`);
            return res.user;
        } catch (err: unknown) {
            // 404 = user doesn't exist, return null
            if (err instanceof Error && 'status' in err && (err as { status: number }).status === 404) {
                return null;
            }
            throw err;
        }
    },
};
