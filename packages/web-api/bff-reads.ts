import type { PromptView, ReplyView } from 'shared/types/views';
import {
    PromptSummaryWireSchema,
    ComposedReplyViewWireSchema,
    promptSummaryToPromptView,
    antiphonyReplyToReplyView,
} from './antiphony-view-adapter';

/**
 * Browser-side read adapters for the Vox Pop BFF (Stream 4 F7 H).
 *
 * **Why this file exists.** The BFF returns Antiphony's *composed* shapes
 * (`uri`/`cid`/`record.text`/`embed.url`), not the legacy `PromptView` /
 * `ReplyView` the dashboard components render. `serverProxy` has always mapped
 * between the two on the RSC path — but the BROWSER's React Query hooks never
 * did, because until H they were talking to core-api, which spoke the legacy
 * shapes natively.
 *
 * Flip the browser's base URL to the BFF without this, and every dashboard read
 * quietly returns objects with no `record.id` and no `record.audioUrl`: the
 * players go silent, the rows go blank, and nothing throws. Worse, the
 * staleTime-driven refetch would *stomp* the correctly-shaped SSR seed with the
 * wire shape a few seconds after the page settled, so it would look like it
 * worked and then rot.
 *
 * So the hooks read through here, and the cache holds exactly one shape —
 * whether it was seeded by RSC or fetched by the browser.
 *
 * ## `viewerUid` is deliberately `''`
 *
 * `antiphonyReplyToReplyView` fills the legacy `recipient` slot from a viewer
 * uid. The RSC feed seed (`server-proxy-http.ts`) passes `''` there, and the
 * cached object must be byte-identical whichever side produced it — a differing
 * `recipient` would make the SSR seed and the client refetch two different
 * objects for one cache key. Nothing in the dashboard reads `recipient`: the
 * viewer IS the recipient of everything in their own inbox, which is the whole
 * premise of the query.
 */

/** One page of a cursor-paginated BFF list, before adaptation. */
interface WirePage {
    items: unknown[];
    nextCursor: string | null;
}

export interface PromptPage {
    items: PromptView[];
    nextCursor: string | null;
}

export interface ReplyPage {
    items: ReplyView[];
    nextCursor: string | null;
}

/**
 * Parse-and-map a list page. A single malformed item is DROPPED rather than
 * failing the page — the same posture `serverProxy` takes. One bad record
 * (say, a post whose embed never finished processing) should cost you that row,
 * not the whole inbox.
 */
function adaptPage<T>(page: WirePage | undefined, adapt: (item: unknown) => T | null): {
    items: T[];
    nextCursor: string | null;
} {
    const items: T[] = [];
    for (const raw of page?.items ?? []) {
        const view = adapt(raw);
        if (view) items.push(view);
    }
    return { items, nextCursor: page?.nextCursor ?? null };
}

export function adaptPrompt(raw: unknown): PromptView | null {
    const parsed = PromptSummaryWireSchema.safeParse(raw);
    return parsed.success ? promptSummaryToPromptView(parsed.data) : null;
}

export function adaptReply(raw: unknown): ReplyView | null {
    const parsed = ComposedReplyViewWireSchema.safeParse(raw);
    return parsed.success ? antiphonyReplyToReplyView(parsed.data, '') : null;
}

export function adaptPromptPage(page: WirePage | undefined): PromptPage {
    return adaptPage(page, adaptPrompt);
}

export function adaptReplyPage(page: WirePage | undefined): ReplyPage {
    return adaptPage(page, adaptReply);
}
