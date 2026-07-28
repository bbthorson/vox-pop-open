import { ValidationError } from 'shared/errors';
import type {
    PersonEnrichmentsDependencies,
    PersonEnrichmentUpdate,
} from '../ports/person-enrichments-dependencies';

/** Hydrated CRM state returned to callers (empty defaults on miss). */
export interface PersonNotes {
    notes: string;
    tags: string[];
    /** The viewer's own label for this person; '' when unset. */
    displayName: string;
}

/**
 * Composite doc id for a (viewer, target) pair — Option D in
 * `specs/people-enrichment-split.md`. Immutable across handle renames and
 * per-viewer scoped.
 */
export function personEnrichmentId(viewerUid: string, targetUid: string): string {
    return `${viewerUid}_${targetUid}`;
}

/**
 * Inverse of {@link personEnrichmentId}. Strips the known `viewerUid_` prefix
 * to recover `targetUid` — robust even if a uid contained underscores
 * (Firebase uids don't, but slicing by known prefix length avoids the
 * assumption).
 */
export function targetUidFromId(viewerUid: string, id: string): string {
    const prefix = `${viewerUid}_`;
    return id.startsWith(prefix) ? id.slice(prefix.length) : id;
}

/** Scheme prefix for a Firebase-uid alias in {@link PersonEnrichmentRecord.aliases}. */
export const UID_ALIAS_PREFIX = 'uid:';

/** Encode a replier uid as a `uid:`-scheme alias. */
export function uidAlias(uid: string): string {
    return `${UID_ALIAS_PREFIX}${uid}`;
}

/**
 * Per-viewer CRM/identity enrichment over canonical people. Storage-agnostic:
 * all Firestore access goes through {@link PersonEnrichmentsDependencies}.
 * Lives in the closed `@vox-pop/hosted` tier (NOT `packages/core`) because
 * CRM + identity-merge are proprietary, hosted-only concerns. Consumed by the
 * BFF's `/api/v1/people` routes, which absorbed the standalone
 * `apps/relationships` deployable. See `specs/archive/people-enrichment-split.md`.
 */
export class PersonEnrichmentsService {
    constructor(private readonly deps: PersonEnrichmentsDependencies) {}

    /**
     * The viewer's notes/tags about `targetUid`. Returns empty defaults
     * (`{ notes: '', tags: [] }`) when no entry exists — the UI relies on
     * this rather than treating 404 as "no notes".
     */
    async getNotes(viewerUid: string, targetUid: string): Promise<PersonNotes> {
        const rec = await this.deps.getEnrichment(viewerUid, targetUid);
        return {
            notes: rec?.notes ?? '',
            tags: rec?.tags ?? [],
            displayName: rec?.displayName ?? '',
        };
    }

    /**
     * Every label this viewer has assigned, as `targetUid → displayName`, for
     * the People list composition.
     *
     * One prefix query for the whole roster — the same read `getMergeMap`
     * makes — rather than a per-person enrichment fetch, which would be the
     * N+1 the People rework exists to avoid. Blank labels are omitted so
     * callers can treat a miss and a cleared field identically.
     */
    async getDisplayNames(viewerUid: string): Promise<Record<string, string>> {
        const all = await this.deps.listViewerEnrichments(viewerUid);
        const labels: Record<string, string> = {};
        for (const rec of all) {
            if (rec.displayName) {
                labels[targetUidFromId(viewerUid, rec.id)] = rec.displayName;
            }
        }
        return labels;
    }

    /** Merge-write the viewer's notes/tags/label about `targetUid` (partial). */
    async setNotes(
        viewerUid: string,
        targetUid: string,
        update: PersonEnrichmentUpdate,
    ): Promise<void> {
        await this.deps.setEnrichment(viewerUid, targetUid, update);
    }

    /**
     * Declare `alternateUid` to be the same person as `primaryUid` (for this
     * viewer). The People read-path collapses the alternate into the primary.
     */
    async merge(viewerUid: string, primaryUid: string, alternateUid: string): Promise<void> {
        if (primaryUid === alternateUid) {
            throw new ValidationError('Cannot merge a person into themselves');
        }
        await this.deps.appendAlias(viewerUid, primaryUid, uidAlias(alternateUid));
    }

    /**
     * Map of `primaryUid → aliases[]` (scheme-prefixed identifiers) for every
     * person this viewer has merged. The client applies the collapse over the
     * (un-merged) people list core-api returns — core-api stays ignorant of
     * this tier-2 state (tier-1 must not depend on tier-2), matching `uid:<replierUid>`
     * entries to fold alternates into their primary.
     */
    async getMergeMap(viewerUid: string): Promise<Record<string, string[]>> {
        const all = await this.deps.listViewerEnrichments(viewerUid);
        const map: Record<string, string[]> = {};
        for (const rec of all) {
            if (rec.aliases && rec.aliases.length > 0) {
                map[targetUidFromId(viewerUid, rec.id)] = rec.aliases;
            }
        }
        return map;
    }
}
