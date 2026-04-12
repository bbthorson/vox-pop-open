// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';

describe('Environment Variables', () => {
    it('should have FIREBASE_MASTER_ACCOUNT_UID defined', async () => {
        // Stub all required envs to avoid validation error from createEnv
        vi.stubEnv('GCLOUD_PROJECT', 'test-project');
        vi.stubEnv('FIREBASE_DATABASE_URL', 'http://localhost:9000');
        vi.stubEnv('FIREBASE_CLIENT_EMAIL', 'test@example.com');
        vi.stubEnv('FIREBASE_PRIVATE_KEY', 'some-key');
        vi.stubEnv('NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID', '123');
        vi.stubEnv('NEXT_PUBLIC_FIREBASE_APP_ID', 'app-id');
        vi.stubEnv('NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID', 'measure-id');
        vi.stubEnv('NEXT_PUBLIC_FIREBASE_API_KEY', 'api-key');
        vi.stubEnv('NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN', 'auth-domain');
        vi.stubEnv('NEXT_PUBLIC_FIREBASE_PROJECT_ID', 'project-id');
        vi.stubEnv('NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET', 'bucket');
        
        // Also stub the new one so it passes validation when we add it
        vi.stubEnv('FIREBASE_MASTER_ACCOUNT_UID', 'test-master-uid');

        // Dynamically import to pick up the stubbed envs
        const { env } = await import('./env');
        expect(env).toHaveProperty('FIREBASE_MASTER_ACCOUNT_UID');
    });
});
