import { Hono } from 'hono';
import { PersonNotesUpdateSchema, PersonMergeRequestSchema } from 'shared/api-codecs';
import { requireAuth } from '../../../middleware/auth.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { personEnrichmentsService } from '../../outbound/firebase/core-services.js';

/**
 * People-enrichment routes (root-mounted at `/people`, this service's own
 * origin — not under `/api/v1/`, matching the apps/telephony tier-2 pattern).
 *
 *   GET  /people/merge-map          — viewer's primaryUid → aliases[] map
 *   GET  /people/:targetUid/notes   — viewer's notes/tags about a person
 *   POST /people/:targetUid/notes   — merge-write notes/tags
 *   POST /people/:targetUid/merge   — declare another uid the same person
 *
 * All require an authenticated viewer. Per-viewer data: notes/merges are
 * private to the authenticated user. Notes reads return empty defaults
 * (`{ notes: '', tags: [] }`) rather than 404 when no entry exists.
 */

const app = new Hono();

// `/merge-map` is registered before the `/:targetUid/*` routes. They don't
// actually collide (merge-map is a single segment; the others are two), but
// registering the static route first is the defensive ordering pattern.
app.get('/merge-map', requireAuth(), async (c) => {
    const viewerUid = c.get('viewerUid')!;
    const mergeMap = await personEnrichmentsService.getMergeMap(viewerUid);
    return c.json({ success: true, data: mergeMap });
});

app.get('/:targetUid/notes', requireAuth(), async (c) => {
    const viewerUid = c.get('viewerUid')!;
    const targetUid = c.req.param('targetUid');
    const notes = await personEnrichmentsService.getNotes(viewerUid, targetUid);
    return c.json({ success: true, data: notes });
});

app.post('/:targetUid/notes', requireAuth(), async (c) => {
    const viewerUid = c.get('viewerUid')!;
    const targetUid = c.req.param('targetUid');

    let body: unknown;
    try {
        body = await c.req.json();
    } catch {
        return c.json(errorEnvelope(c, 'Invalid JSON body'), 400);
    }

    const parsed = PersonNotesUpdateSchema.safeParse(body);
    if (!parsed.success) {
        return c.json(errorEnvelope(c, 'Invalid request body', { issues: parsed.error.issues }), 400);
    }

    await personEnrichmentsService.setNotes(viewerUid, targetUid, parsed.data);
    return c.json({ success: true, data: null });
});

app.post('/:targetUid/merge', requireAuth(), async (c) => {
    const viewerUid = c.get('viewerUid')!;
    const primaryUid = c.req.param('targetUid');

    let body: unknown;
    try {
        body = await c.req.json();
    } catch {
        return c.json(errorEnvelope(c, 'Invalid JSON body'), 400);
    }

    const parsed = PersonMergeRequestSchema.safeParse(body);
    if (!parsed.success) {
        return c.json(errorEnvelope(c, 'Invalid request body', { issues: parsed.error.issues }), 400);
    }

    // Self-merge throws ValidationError (→ 400 via the error handler).
    await personEnrichmentsService.merge(viewerUid, primaryUid, parsed.data.alternateUid);
    return c.json({ success: true, data: null });
});

export { app as peopleRoute };
