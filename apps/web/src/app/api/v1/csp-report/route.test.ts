// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createTestRequest, MOCK_RATE_LIMITS } from '@/test/api-helpers';

vi.mock('server-only', () => ({}));
vi.mock('@vox-pop/bff-client/rate-limit', () => ({
  rateLimit: vi.fn().mockResolvedValue(null),
  RATE_LIMITS: MOCK_RATE_LIMITS,
}));
vi.mock('@vox-pop/bff-client/logger', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }, correlationId: () => 'test-req-id' }));

import { POST } from './route';

describe('POST /api/v1/csp-report', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 204 for valid CSP report', async () => {
    const report = { 'csp-report': { 'blocked-uri': 'https://evil.com', 'violated-directive': 'script-src' } };
    const req = createTestRequest('/api/v1/csp-report', {
      method: 'POST',
      body: report,
      headers: { 'content-type': 'application/csp-report' },
    });
    const res = await POST(req);
    expect(res.status).toBe(204);
  });
});
