import type { OrgGroupDialect } from '@vox-pop/shared/types/records';

/**
 * Atmosphere Groups host lexicon dialect adapter.
 *
 * The Atmosphere Groups standard (`https://www.atmospheregroups.org/spec/`,
 * commit `6bb0f3a`) defines its lexicons under `org.atgrp.*`. Alternative hosts
 * (such as `opensocial.fyi`) may publish parallel lexicons under a different
 * namespace (e.g. `fyi.opensocial.*`). Keeping every host-specific space type,
 * record `$type`, XRPC method NSID, and OAuth scope behind this single module
 * lets Vox Pop build cleanly to `org.atgrp.*` while staying ready for a
 * host-specific adapter without scattering namespace checks across the codebase.
 */

export const VOX_POP_REPLY_SPACE_TYPE = 'audio.voxpop.space.replies' as const;
export const ANTIPHONY_POST_COLLECTION = 'dev.antiphony.audio.post' as const;

export interface GroupHostDialect {
    readonly id: OrgGroupDialect;
    readonly spaces: {
        readonly meta: string;
        readonly members: string;
        readonly inbox: string;
        readonly replies: string;
    };
    readonly records: {
        readonly policy: string;
        readonly about: string;
        readonly config: string;
        readonly role: string;
        readonly membership: string;
        readonly confirmation: string;
        readonly invite: string;
        readonly post: string;
    };
    readonly methods: {
        readonly listJoinRequests: string;
        readonly denyJoinRequest: string;
        readonly requestJoin: string;
        readonly leaveGroup: string;
    };
    readonly defaultRoles: {
        readonly admin: string;
        readonly member: string;
    };
    /**
     * OAuth scope string requested for Vox Pop's shared group-account session.
     *
     * Covers:
     * - `atproto` base identity scope
     * - Public org prompts (`repo:dev.antiphony.audio.post`)
     * - Per-prompt private reply spaces (`space:audio.voxpop.space.replies?...`)
     * - Uploading the audio those records hold (`blob:`)
     */
    readonly groupSessionScope: string;
    /** Build the `org.atgrp.policy` body for an org prompt's reply space (Phase 6 M2). */
    buildReplySpacePolicy(options?: { approvingRole?: string; readerRole?: string }): Record<string, unknown>;
}

const REPLY_SPACE_WRITE_PERMISSION =
    `space:${VOX_POP_REPLY_SPACE_TYPE}?collection=${ANTIPHONY_POST_COLLECTION}` +
    '&action=create&action=update&action=delete';

const REPLY_SPACE_SESSION_SCOPE =
    `space:${VOX_POP_REPLY_SPACE_TYPE}?collection=${ANTIPHONY_POST_COLLECTION}` +
    '&action=read&action=create&action=update&action=delete&manage=create&manage=update&manage=delete';

/**
 * The audio a record may hold: a host refuses a record whose blob wasn't
 * uploaded to its account. The video types are what some browsers label an
 * audio-only recording. One scope per type, which is how `group-host` grants
 * them, so the granted scope can be compared with this one.
 */
const AUDIO_BLOB_SCOPES = ['blob:audio/*', 'blob:video/webm', 'blob:video/mp4'];

export const ATGRP_DIALECT: GroupHostDialect = {
    id: 'org.atgrp',
    spaces: {
        meta: 'org.atgrp.meta',
        members: 'org.atgrp.members',
        inbox: 'org.atgrp.inbox',
        replies: VOX_POP_REPLY_SPACE_TYPE,
    },
    records: {
        policy: 'org.atgrp.policy',
        about: 'org.atgrp.about',
        config: 'org.atgrp.config',
        role: 'org.atgrp.role',
        membership: 'org.atgrp.membership',
        confirmation: 'org.atgrp.confirmation',
        invite: 'org.atgrp.invite',
        post: ANTIPHONY_POST_COLLECTION,
    },
    methods: {
        listJoinRequests: 'org.atgrp.listJoinRequests',
        denyJoinRequest: 'org.atgrp.denyJoinRequest',
        requestJoin: 'org.atgrp.requestJoin',
        leaveGroup: 'org.atgrp.leaveGroup',
    },
    defaultRoles: {
        admin: 'admin',
        member: 'member',
    },
    groupSessionScope: [
        'atproto',
        `repo:${ANTIPHONY_POST_COLLECTION}`,
        REPLY_SPACE_SESSION_SCOPE,
        ...AUDIO_BLOB_SCOPES,
    ].join(' '),
    buildReplySpacePolicy(options = {}) {
        const approvingRole = options.approvingRole ?? 'admin';
        const readerRole = options.readerRole ?? 'member';
        const grants: Array<Record<string, unknown>> = [
            {
                role: approvingRole,
                read: true,
                write: false,
                permissions: [REPLY_SPACE_WRITE_PERMISSION],
            },
        ];
        if (readerRole !== approvingRole) {
            grants.push({
                role: readerRole,
                read: true,
                write: false,
            });
        }
        return {
            $type: 'org.atgrp.policy',
            unlisted: true,
            publicRead: false,
            grants,
        };
    },
};

export function getGroupHostDialect(dialect: OrgGroupDialect = 'org.atgrp'): GroupHostDialect {
    // Only `org.atgrp` is implemented in Phase 6 Milestone 1; keep the switch
    // here so a future `fyi.opensocial` adapter plugs in without touching callers.
    switch (dialect) {
        case 'org.atgrp':
            return ATGRP_DIALECT;
        case 'fyi.opensocial':
            throw new Error('The fyi.opensocial host dialect is not implemented yet; use an org.atgrp group host.');
    }
}
