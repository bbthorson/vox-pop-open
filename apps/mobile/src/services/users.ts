import { apiClient } from '../lib/api-client';
import type { ProfileViewBasic, ProfileViewDetailed } from '@vox-pop/shared';

interface UsersResponse {
    users: ProfileViewBasic[];
    nextCursor?: string;
}

interface UserHandleResponse {
    success: boolean;
    user: ProfileViewDetailed;
    viewType: string;
}

export const userService = {
    /** Fetch the authenticated user's own profile. Throws on network/server errors. */
    async getMyProfile(): Promise<ProfileViewDetailed | null> {
        return apiClient.get<ProfileViewDetailed>('/users/me');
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

    /** Fetch a list of public profiles for discovery. Throws on network/server errors. */
    async getPublicProfiles(limit = 20): Promise<ProfileViewBasic[]> {
        const res = await apiClient.get<UsersResponse>(`/users?limit=${limit}`);
        return res.users;
    },
};
