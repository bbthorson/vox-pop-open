/**
 * Shared test utilities for API route tests.
 * Provides reusable mock factories and assertion helpers.
 */
import { NextRequest, NextResponse } from 'next/server';

// ─── Standard Mock Definitions ──────────────────────────────────────
// Call these via vi.mock() at the top of each test file.

export const MOCK_RATE_LIMITS = {
  write: { limit: 10, windowMs: 15 * 60 * 1000 },
  read: { limit: 60, windowMs: 60 * 1000 },
  auth: { limit: 5, windowMs: 60 * 1000 },
  hourly: { limit: 20, windowMs: 60 * 60 * 1000 },
  sensitive: { limit: 5, windowMs: 60 * 60 * 1000 },
  burst: { limit: 20, windowMs: 60 * 1000 },
  standard: { limit: 10, windowMs: 60 * 1000 },
};

// ─── Request Helpers ────────────────────────────────────────────────

/** Create a NextRequest for testing API routes */
export function createTestRequest(
  url: string,
  options?: {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
    formData?: FormData;
  },
): NextRequest {
  const { method = 'GET', body, headers = {}, formData } = options ?? {};
  const fullUrl = url.startsWith('http') ? url : `http://localhost${url}`;

  // For state-changing methods, include Origin to pass CSRF checks
  const defaultHeaders: Record<string, string> = {};
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    defaultHeaders['origin'] = 'http://localhost';
  }

  if (formData) {
    return new NextRequest(fullUrl, {
      method,
      body: formData,
      headers: { ...defaultHeaders, ...headers },
    });
  }

  return new NextRequest(fullUrl, {
    method,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    headers: {
      ...defaultHeaders,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
  });
}

/** Create a params object matching Next.js App Router's async params pattern */
export function createParams<T extends Record<string, string>>(params: T): { params: Promise<T> } {
  return { params: Promise.resolve(params) };
}

// ─── Response Helpers ───────────────────────────────────────────────

/** Parse a JSON response and return both the data and status */
// Takes the WHATWG `Response`, not `NextResponse`: only `.status` and `.json()`
// are used, and route handlers legitimately return either.
export async function parseResponse<T = unknown>(res: Response): Promise<{ status: number; data: T }> {
  const data = await res.json() as T;
  return { status: res.status, data };
}
