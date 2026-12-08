// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { safeHref } from './safe-href';

// M7 — Stored XSS via javascript: URLs in public profile links.
// These tests cover the render-time defence for rows that may have been
// persisted before the write-path schema was tightened.

describe('safeHref', () => {
    it('returns https URLs unchanged', () => {
        expect(safeHref('https://example.com')).toBe('https://example.com');
    });

    it('returns http URLs unchanged (legacy sites)', () => {
        expect(safeHref('http://example.com')).toBe('http://example.com');
    });

    it('strips javascript: URLs (XSS vector)', () => {
        expect(safeHref('javascript:alert(1)')).toBeUndefined();
    });

    it('strips javascript: URLs with mixed case', () => {
        expect(safeHref('JavaScript:alert(1)')).toBeUndefined();
        expect(safeHref('JAVASCRIPT:alert(1)')).toBeUndefined();
    });

    it('strips data: URLs', () => {
        expect(safeHref('data:text/html,<script>alert(1)</script>')).toBeUndefined();
    });

    it('strips vbscript: URLs', () => {
        expect(safeHref('vbscript:msgbox(1)')).toBeUndefined();
    });

    it('returns undefined for null', () => {
        expect(safeHref(null)).toBeUndefined();
    });

    it('returns undefined for undefined', () => {
        expect(safeHref(undefined)).toBeUndefined();
    });

    it('returns undefined for empty string', () => {
        expect(safeHref('')).toBeUndefined();
    });

    it('trims surrounding whitespace and renders a legacy padded URL', () => {
        expect(safeHref('  https://example.com  ')).toBe('https://example.com');
    });

    it('still strips a javascript: URL that has leading whitespace', () => {
        expect(safeHref('  javascript:alert(1)')).toBeUndefined();
    });
});
