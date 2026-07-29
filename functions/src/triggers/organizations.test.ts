import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * `onDocumentWritten` is replaced with a pass-through that hands back the
 * handler, so the exported trigger IS the async function under test.
 */
vi.mock("firebase-functions/v2/firestore", () => ({
    onDocumentWritten: (_path: string, handler: unknown) => handler,
}));

const loggerError = vi.fn();
vi.mock("firebase-functions/logger", () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: (...args: unknown[]) => loggerError(...args),
}));

const collectionGroupGet = vi.fn();
const userDocGet = vi.fn();
const userDocUpdate = vi.fn().mockResolvedValue(undefined);

vi.mock("../admin", () => ({
    db: {
        collectionGroup: vi.fn(() => ({
            where: vi.fn(() => ({ get: collectionGroupGet })),
        })),
        collection: vi.fn((name: string) => {
            if (name !== "users") throw new Error(`Unexpected collection: ${name}`);
            return {
                doc: vi.fn(() => ({ get: userDocGet, update: userDocUpdate })),
            };
        }),
    },
}));

const getUser = vi.fn();
const setCustomUserClaims = vi.fn().mockResolvedValue(undefined);
vi.mock("firebase-admin", () => ({
    auth: () => ({ getUser, setCustomUserClaims }),
}));

import { onOrgMembershipChanged } from "./organizations";

/** The trigger, unwrapped by the mock above. */
const handler = onOrgMembershipChanged as unknown as (
    event: { params: { orgId: string; userId: string } },
) => Promise<void>;

/**
 * A membership doc as the collectionGroup query returns it.
 *
 * `pathOrgId` is the authoritative id (derived from the document path);
 * `body` is the client-writable document data. Keeping them separate is the
 * whole point of several tests below.
 */
function membershipDoc(opts: {
    pathOrgId: string | undefined;
    body: Record<string, unknown>;
    grandparentCollection?: string | null;
}) {
    const { pathOrgId, body, grandparentCollection = "organizations" } = opts;
    const orgDoc =
        pathOrgId === undefined
            ? null
            : { id: pathOrgId, parent: { id: grandparentCollection } };
    return {
        data: () => body,
        ref: { parent: { parent: orgDoc } },
    };
}

function event(userId = "user-1") {
    return { params: { orgId: "org-1", userId } };
}

beforeEach(() => {
    collectionGroupGet.mockReset();
    userDocGet.mockReset();
    userDocUpdate.mockClear();
    getUser.mockReset();
    setCustomUserClaims.mockClear();
    loggerError.mockClear();

    // Happy-path defaults; individual tests override.
    userDocGet.mockResolvedValue({ exists: true });
    getUser.mockResolvedValue({ customClaims: {} });
    collectionGroupGet.mockResolvedValue({ docs: [] });
});

describe("onOrgMembershipChanged — membership map", () => {
    it("rebuilds the map from every membership and mirrors it into custom claims", async () => {
        collectionGroupGet.mockResolvedValue({
            docs: [
                membershipDoc({ pathOrgId: "org-a", body: { role: "owner" } }),
                membershipDoc({ pathOrgId: "org-b", body: { role: "viewer" } }),
            ],
        });

        await handler(event());

        expect(userDocUpdate).toHaveBeenCalledWith({
            orgMemberships: { "org-a": "owner", "org-b": "viewer" },
        });
        expect(setCustomUserClaims).toHaveBeenCalledWith("user-1", {
            currentOrg: null,
            orgs: { "org-a": "owner", "org-b": "viewer" },
        });
    });

    it.each(["owner", "admin", "member", "viewer"])(
        "accepts the known role %s",
        async (role) => {
            collectionGroupGet.mockResolvedValue({
                docs: [membershipDoc({ pathOrgId: "org-a", body: { role } })],
            });
            await handler(event());
            expect(userDocUpdate).toHaveBeenCalledWith({
                orgMemberships: { "org-a": role },
            });
        },
    );

    it("drops memberships carrying a role outside the allow-list", async () => {
        // A client that can write its own member doc must not be able to
        // invent a privileged role and have it mirrored into auth claims.
        collectionGroupGet.mockResolvedValue({
            docs: [
                membershipDoc({ pathOrgId: "org-a", body: { role: "superadmin" } }),
                membershipDoc({ pathOrgId: "org-b", body: { role: "OWNER" } }),
                membershipDoc({ pathOrgId: "org-c", body: { role: "member" } }),
            ],
        });

        await handler(event());

        expect(userDocUpdate).toHaveBeenCalledWith({
            orgMemberships: { "org-c": "member" },
        });
    });

    it("drops memberships with a missing or empty role", async () => {
        collectionGroupGet.mockResolvedValue({
            docs: [
                membershipDoc({ pathOrgId: "org-a", body: {} }),
                membershipDoc({ pathOrgId: "org-b", body: { role: "" } }),
            ],
        });
        await handler(event());
        expect(userDocUpdate).toHaveBeenCalledWith({ orgMemberships: {} });
    });
});

describe("onOrgMembershipChanged — the orgId must come from the path", () => {
    it("keys the map by the document path, ignoring a conflicting orgId in the body", async () => {
        // The body is client-writable; the path is enforced by Firestore rules.
        // Trusting `data.orgId` would let a member of org-a grant itself a
        // role in org-victim just by writing that string into its own doc.
        collectionGroupGet.mockResolvedValue({
            docs: [
                membershipDoc({
                    pathOrgId: "org-a",
                    body: { role: "owner", orgId: "org-victim" },
                }),
            ],
        });

        await handler(event());

        expect(userDocUpdate).toHaveBeenCalledWith({
            orgMemberships: { "org-a": "owner" },
        });
        const claims = setCustomUserClaims.mock.calls[0][1];
        expect(claims.orgs).not.toHaveProperty("org-victim");
    });

    it("ignores a `members` subcollection that does not hang off `organizations`", async () => {
        // The collectionGroup query matches EVERY collection named "members"
        // in the database, so an unrelated `teams/{id}/members/{uid}` doc
        // would otherwise pollute the org map.
        collectionGroupGet.mockResolvedValue({
            docs: [
                membershipDoc({
                    pathOrgId: "team-1",
                    body: { role: "owner" },
                    grandparentCollection: "teams",
                }),
                membershipDoc({ pathOrgId: "org-a", body: { role: "member" } }),
            ],
        });

        await handler(event());

        expect(userDocUpdate).toHaveBeenCalledWith({
            orgMemberships: { "org-a": "member" },
        });
    });

    it("survives a root-level `members` collection with no parent document", async () => {
        collectionGroupGet.mockResolvedValue({
            docs: [membershipDoc({ pathOrgId: undefined, body: { role: "owner" } })],
        });

        await handler(event());

        expect(userDocUpdate).toHaveBeenCalledWith({ orgMemberships: {} });
        expect(loggerError).not.toHaveBeenCalled();
    });
});

describe("onOrgMembershipChanged — custom claims", () => {
    it("keeps currentOrg when the user is still a member of it", async () => {
        collectionGroupGet.mockResolvedValue({
            docs: [membershipDoc({ pathOrgId: "org-a", body: { role: "admin" } })],
        });
        getUser.mockResolvedValue({ customClaims: { currentOrg: "org-a" } });

        await handler(event());

        expect(setCustomUserClaims).toHaveBeenCalledWith("user-1", {
            currentOrg: "org-a",
            orgs: { "org-a": "admin" },
        });
    });

    it("clears currentOrg once that membership is gone", async () => {
        // Removal path: the user was booted from org-a, so the stale
        // currentOrg pointer must not survive in their claims.
        collectionGroupGet.mockResolvedValue({
            docs: [membershipDoc({ pathOrgId: "org-b", body: { role: "member" } })],
        });
        getUser.mockResolvedValue({ customClaims: { currentOrg: "org-a" } });

        await handler(event());

        expect(setCustomUserClaims).toHaveBeenCalledWith("user-1", {
            currentOrg: null,
            orgs: { "org-b": "member" },
        });
    });

    it("preserves unrelated claims already on the user", async () => {
        collectionGroupGet.mockResolvedValue({
            docs: [membershipDoc({ pathOrgId: "org-a", body: { role: "owner" } })],
        });
        getUser.mockResolvedValue({
            customClaims: { currentOrg: "org-a", stripeRole: "pro" },
        });

        await handler(event());

        expect(setCustomUserClaims).toHaveBeenCalledWith("user-1", {
            stripeRole: "pro",
            currentOrg: "org-a",
            orgs: { "org-a": "owner" },
        });
    });

    it("still syncs claims when the user's Firestore doc is missing", async () => {
        userDocGet.mockResolvedValue({ exists: false });
        collectionGroupGet.mockResolvedValue({
            docs: [membershipDoc({ pathOrgId: "org-a", body: { role: "owner" } })],
        });

        await handler(event());

        expect(userDocUpdate).not.toHaveBeenCalled();
        expect(setCustomUserClaims).toHaveBeenCalledTimes(1);
    });

    it("skips the claims write when there is no auth user", async () => {
        getUser.mockRejectedValue(new Error("no such user"));
        collectionGroupGet.mockResolvedValue({
            docs: [membershipDoc({ pathOrgId: "org-a", body: { role: "owner" } })],
        });

        await handler(event());

        expect(userDocUpdate).toHaveBeenCalledTimes(1);
        expect(setCustomUserClaims).not.toHaveBeenCalled();
    });
});

describe("onOrgMembershipChanged — failure handling", () => {
    it("logs and swallows a query failure instead of rejecting", async () => {
        // A rejected trigger is retried by the platform; this handler
        // deliberately absorbs failures rather than looping.
        collectionGroupGet.mockRejectedValue(new Error("firestore unavailable"));

        await expect(handler(event())).resolves.toBeUndefined();
        expect(loggerError).toHaveBeenCalled();
    });

    it("logs and swallows a claims-write failure", async () => {
        collectionGroupGet.mockResolvedValue({
            docs: [membershipDoc({ pathOrgId: "org-a", body: { role: "owner" } })],
        });
        setCustomUserClaims.mockRejectedValueOnce(new Error("auth unavailable"));

        await expect(handler(event())).resolves.toBeUndefined();
        expect(loggerError).toHaveBeenCalled();
    });
});
