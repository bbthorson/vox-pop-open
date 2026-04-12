import Parser from 'rss-parser';
import logger from '@/lib/logger';

export interface RssItem {
    title?: string;
    link?: string;
    content?: string;
    pubDate?: string;
}

export interface RssSummary {
    title?: string;
    description?: string;
    image?: string;
    link?: string;
    items?: RssItem[];
    lastFetchedAt?: Date;
}

export class RssService {
    private parser: Parser;

    constructor() {
        this.parser = new Parser();
    }

    private validateUrl(url: string): boolean {
        try {
            const parsedUrl = new URL(url);

            // 1. Protocol check
            if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
                logger.warn(`[RssService] Blocked unsafe protocol: ${parsedUrl.protocol}`);
                return false;
            }

            // 2. Hostname check
            const hostname = parsedUrl.hostname.toLowerCase();

            // Block localhost/loopback
            if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]') {
                logger.warn(`[RssService] Blocked loopback address: ${hostname}`);
                return false;
            }

            // Block Private IP ranges (basic regex check for IPv4)
            // 10.x.x.x
            if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)) return false;
            // 192.168.x.x
            if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(hostname)) return false;
            // 172.16.x.x - 172.31.x.x
            if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(hostname)) return false;

            return true;
        } catch (e) {
            logger.error(`[RssService] URL validation error:`, e);
            return false;
        }
    }

    async parseFeed(url: string, maxItems: number = 5): Promise<RssSummary | null> {
        if (!this.validateUrl(url)) {
            logger.error(`[RssService] Invalid or unsafe URL provided: ${url}`);
            return null;
        }

        try {
            const feed = await this.parser.parseURL(url);

            const items: RssItem[] = feed.items.slice(0, maxItems).map(item => ({
                title: item.title,
                link: item.link,
                content: item.contentSnippet || item.content,
                pubDate: item.pubDate,
            }));

            return {
                title: feed.title,
                description: feed.description,
                image: feed.image?.url || feed.itunes?.image,
                link: feed.link,
                items,
                lastFetchedAt: new Date(),
            };
        } catch (error) {
            logger.error(`[RssService] Error parsing feed ${url}:`, error);
            return null;
        }
    }
}

export const rssService = new RssService();
