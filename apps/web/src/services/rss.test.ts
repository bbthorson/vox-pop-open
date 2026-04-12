import { describe, it, expect, vi, beforeEach } from 'vitest';
import { RssService } from './rss';

// Mock rss-parser
const { mockParseURL } = vi.hoisted(() => {
    return { mockParseURL: vi.fn() };
});

vi.mock('rss-parser', () => {
    return {
        default: class {
            parseURL = mockParseURL;
        },
    };
});

describe('RssService', () => {
    beforeEach(() => {
        mockParseURL.mockClear();
    });

    it('should parse a valid RSS feed', async () => {
        const service = new RssService();
        const mockFeed = {
            title: 'Test Feed',
            description: 'A test feed',
            items: [
                {
                    title: 'Post 1',
                    link: 'https://example.com/1',
                    contentSnippet: 'Content 1',
                    pubDate: '2023-01-01',
                },
            ],
        };

        mockParseURL.mockResolvedValue(mockFeed);

        const result = await service.parseFeed('https://example.com/feed.xml');

        expect(result).toEqual({
            title: 'Test Feed',
            description: 'A test feed',
            image: undefined,
            link: undefined,
            items: [
                {
                    title: 'Post 1',
                    link: 'https://example.com/1',
                    content: 'Content 1',
                    pubDate: '2023-01-01',
                },
            ],
            lastFetchedAt: expect.any(Date),
        });
    });

    it('should return null on error', async () => {
        const service = new RssService();
        mockParseURL.mockRejectedValue(new Error('Network error'));

        const result = await service.parseFeed('https://example.com/feed.xml');

        expect(result).toBeNull();
    });

    it('should block localhost URLs', async () => {
        const service = new RssService();
        const result = await service.parseFeed('http://localhost:3000/feed');

        expect(result).toBeNull();
        expect(mockParseURL).not.toHaveBeenCalled();
    });

    it('should block private IP URLs', async () => {
        const service = new RssService();
        const result = await service.parseFeed('http://192.168.1.1/feed');

        expect(result).toBeNull();
        expect(mockParseURL).not.toHaveBeenCalled();
    });
});
