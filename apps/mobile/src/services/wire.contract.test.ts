import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { mirrorIssues } from '../../../../vitest-config/wire-contract';
import { OrganizationListSchema, OrgInviteListSchema } from './account-wire';
import { MergeMapSchema, PeopleListSchema, PersonNotesSchema } from './people-wire';
import { PromptListSchema, TranscribeResponseSchema } from './prompt-wire';
import { ReplyDownloadSchema, ReplyFeedSchema, ReplySearchSchema } from './reply-wire';
import { VoicemailDefaultSchema, VoicemailExtensionSchema, VoicemailRoutingSchema } from './voicemail-wire';

/**
 * Every mobile wire mirror against the response the BFF declares for it in the
 * committed `apps/vox-pop-api/openapi.json`.
 *
 * The mirrors are deliberately partial and cannot import the server's schemas
 * (see the header of `reply-wire.ts`), so before this the only link was a
 * comment asking to keep them honest. A field renamed, dropped or retyped
 * upstream now fails here instead of parsing to `undefined` on a phone.
 *
 * `call-forwarding-wire.ts` is not listed: it reads the telephony worker, which
 * publishes no OpenAPI document.
 */

const input = (schema: z.ZodType) => z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' });

const MIRRORS: Array<[name: string, schema: z.ZodType, method: string, route: string]> = [
    ['ReplyFeedSchema', ReplyFeedSchema, 'get', '/api/v1/replies/feed'],
    ['ReplySearchSchema', ReplySearchSchema, 'get', '/api/v1/replies/search'],
    ['ReplyDownloadSchema', ReplyDownloadSchema, 'get', '/api/v1/replies/{postId}/download'],
    ['PromptListSchema', PromptListSchema, 'get', '/api/v1/prompts'],
    ['TranscribeResponseSchema', TranscribeResponseSchema, 'post', '/api/v1/prompts/{postId}/transcribe'],
    ['PeopleListSchema', PeopleListSchema, 'get', '/api/v1/people'],
    ['MergeMapSchema', MergeMapSchema, 'get', '/api/v1/people/merge-map'],
    ['PersonNotesSchema', PersonNotesSchema, 'get', '/api/v1/people/{targetUid}/notes'],
    ['OrganizationListSchema', OrganizationListSchema, 'get', '/api/v1/organizations'],
    ['OrgInviteListSchema', OrgInviteListSchema, 'get', '/api/v1/organizations/invites/mine'],
    ['VoicemailRoutingSchema', VoicemailRoutingSchema, 'get', '/api/v1/users/me/voicemail'],
    ['VoicemailDefaultSchema', VoicemailDefaultSchema, 'put', '/api/v1/users/me/voicemail/default'],
    ['VoicemailExtensionSchema', VoicemailExtensionSchema, 'put', '/api/v1/users/me/voicemail/extension'],
];

describe('mobile wire mirrors match the BFF', () => {
    it.each(MIRRORS)('%s reads %s %s', (_name, schema, method, route) => {
        expect(mirrorIssues(input(schema), method, route)).toEqual([]);
    });
});
