import { NextRequest } from 'next/server';
import { feedService } from '@/services/feeds';
import { promptService } from '@/services/prompts';
import { APP_CONFIG } from '@/config/app';
import type { PromptView } from 'shared/types';

export const revalidate = 60;

/**
 * GET /feeds/@handle/rss
 *
 * Generates an RSS 2.0 feed of prompts for a user or organization.
 * This allows feed readers and platforms like Surf.Social to ingest
 * Vox Pop prompts as a content source.
 */
export async function GET(
    _req: NextRequest,
    { params }: { params: Promise<{ handle: string }> }
) {
    const { handle: rawHandle } = await params;
    const handle = decodeURIComponent(rawHandle).toLowerCase().replace(/^@/, '');

    const resolution = await feedService.resolveHandle(handle);
    if (!resolution) {
        return new Response('Not Found', { status: 404 });
    }

    let name: string;
    let description: string;
    let avatarUrl: string | undefined;
    let prompts: PromptView[];

    if (resolution.type === 'user') {
        const { profile } = resolution;
        name = profile.displayName || profile.handle || handle;
        description = profile.bio || `Audio prompts from ${name}`;
        avatarUrl = profile.avatarUrl || undefined;
        prompts = await promptService.getPromptsForUser(profile.id, 50, undefined, true);
    } else {
        const { org } = resolution;
        name = org.record.name;
        description = org.record.description || `Audio prompts from ${name}`;
        avatarUrl = org.record.avatarUrl || undefined;
        prompts = await promptService.getPromptsForOrgContext(org.record.id, 50, undefined, true);
    }

    const feedUrl = `${APP_CONFIG.BASE_URL}/feeds/@${handle}/rss`;
    const profileUrl = `${APP_CONFIG.BASE_URL}/@${handle}`;

    const xml = generateRss({
        title: `${name}'s Prompts on Vox Pop`,
        link: profileUrl,
        description,
        feedUrl,
        imageUrl: avatarUrl,
        handle,
        prompts,
    });

    return new Response(xml, {
        headers: {
            'Content-Type': 'application/rss+xml; charset=utf-8',
            'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=300',
        },
    });
}

// --- RSS XML generation ---

function escapeXml(str: string): string {
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function toRfc2822(date: Date | string): string {
    const d = typeof date === 'string' ? new Date(date) : date;
    return d.toUTCString();
}

interface RssOptions {
    title: string;
    link: string;
    description: string;
    feedUrl: string;
    imageUrl?: string;
    handle: string;
    prompts: PromptView[];
}

function generateRss(opts: RssOptions): string {
    const items = opts.prompts.map((p) => {
        const itemLink = `${APP_CONFIG.BASE_URL}/@${opts.handle}/${p.record.id}`;
        const itemDescription = p.record.description || p.record.aiSummary || '';
        const pubDate = toRfc2822(p.record.createdAt);

        let enclosure = '';
        if (p.record.audioUrl) {
            enclosure = `<enclosure url="${escapeXml(p.record.audioUrl)}" type="audio/mpeg" length="0" />`;
        }

        return `    <item>
      <title>${escapeXml(p.record.title)}</title>
      <description>${escapeXml(itemDescription)}</description>
      <link>${escapeXml(itemLink)}</link>
      <guid isPermaLink="true">${escapeXml(itemLink)}</guid>
      <pubDate>${pubDate}</pubDate>
      ${enclosure}
    </item>`;
    });

    const imageBlock = opts.imageUrl
        ? `    <image>
      <url>${escapeXml(opts.imageUrl)}</url>
      <title>${escapeXml(opts.title)}</title>
      <link>${escapeXml(opts.link)}</link>
    </image>`
        : '';

    return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(opts.title)}</title>
    <link>${escapeXml(opts.link)}</link>
    <description>${escapeXml(opts.description)}</description>
    <language>en</language>
    <atom:link href="${escapeXml(opts.feedUrl)}" rel="self" type="application/rss+xml" />
${imageBlock}
${items.join('\n')}
  </channel>
</rss>`;
}
