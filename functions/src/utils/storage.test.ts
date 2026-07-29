import { describe, it, expect, vi, beforeEach } from "vitest";

// `resolveStorageLocation` reaches for the default bucket name only on the
// storagePath branch; the URL branch takes the bucket out of the URL itself.
const bucketMock = vi.fn(() => ({ name: "default-bucket.appspot.com" }));

vi.mock("firebase-admin", () => ({
    storage: () => ({ bucket: bucketMock }),
}));

// Silence (and observe) the rejection logging.
const errorMock = vi.fn();
vi.mock("firebase-functions/logger", () => ({
    error: (...args: unknown[]) => errorMock(...args),
}));

import { resolveStorageLocation } from "./storage";

beforeEach(() => {
    bucketMock.mockClear();
    errorMock.mockClear();
});

/** Build a Firebase Storage download URL with an already-encoded object path. */
function downloadUrl(bucket: string, encodedPath: string): string {
    return `https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${encodedPath}?alt=media&token=abc-123`;
}

describe("resolveStorageLocation — storagePath branch", () => {
    it.each(["replies/", "prompts/", "audio/", "uploads/"])(
        "accepts a path under the allowed prefix %s",
        (prefix) => {
            const p = `${prefix}user-1/clip.webm`;
            expect(resolveStorageLocation(undefined, p)).toEqual({
                bucket: "default-bucket.appspot.com",
                path: p,
            });
        },
    );

    it("rejects a path that escapes the storage root", () => {
        expect(resolveStorageLocation(undefined, "../../etc/passwd")).toBeNull();
        expect(errorMock).toHaveBeenCalled();
    });

    it("rejects traversal that starts inside an allowed prefix but climbs out", () => {
        // Normalizes to "../../etc/passwd" — the prefix is a decoy.
        expect(
            resolveStorageLocation(undefined, "replies/../../../etc/passwd"),
        ).toBeNull();
    });

    it("rejects absolute paths", () => {
        expect(resolveStorageLocation(undefined, "/replies/user-1/clip.webm")).toBeNull();
    });

    it("rejects paths outside every allowed prefix", () => {
        expect(resolveStorageLocation(undefined, "videos/user-1/out.mp4")).toBeNull();
        expect(resolveStorageLocation(undefined, "secrets/keys.json")).toBeNull();
    });

    it("does not treat a prefix as a bare string match", () => {
        // "repliesX/" must not satisfy the "replies/" prefix — the trailing
        // slash in ALLOWED_PREFIXES is what makes this safe.
        expect(resolveStorageLocation(undefined, "repliesX/clip.webm")).toBeNull();
        expect(resolveStorageLocation(undefined, "uploadsevil/clip.webm")).toBeNull();
    });

    it("allows traversal that stays within an allowed prefix after normalization", () => {
        // Normalizes to "uploads/clip.webm", which is in-bounds. The returned
        // path is the caller's ORIGINAL string, not the normalized one — GCS
        // object names are opaque, so this addresses a distinct object rather
        // than escaping anywhere, but validated-form != returned-form.
        expect(
            resolveStorageLocation(undefined, "replies/../uploads/clip.webm"),
        ).toEqual({
            bucket: "default-bucket.appspot.com",
            path: "replies/../uploads/clip.webm",
        });
    });

    it("fails closed on an invalid storagePath instead of falling back to audioUrl", () => {
        // A caller supplying both must not be able to smuggle a bad
        // storagePath past validation by pairing it with a good URL.
        const result = resolveStorageLocation(
            downloadUrl("other-bucket", "replies%2Fuser-1%2Fclip.webm"),
            "../escape",
        );
        expect(result).toBeNull();
    });

    it("prefers storagePath over audioUrl when both are valid", () => {
        const result = resolveStorageLocation(
            downloadUrl("url-bucket", "prompts%2Fp1.webm"),
            "replies/r1.webm",
        );
        expect(result).toEqual({
            bucket: "default-bucket.appspot.com",
            path: "replies/r1.webm",
        });
    });
});

describe("resolveStorageLocation — audioUrl branch", () => {
    it("extracts bucket and decodes the object path", () => {
        expect(
            resolveStorageLocation(downloadUrl("my-bucket", "replies%2Fuser-1%2Fclip.webm")),
        ).toEqual({ bucket: "my-bucket", path: "replies/user-1/clip.webm" });
    });

    it("does not consult the default bucket for URL-derived locations", () => {
        resolveStorageLocation(downloadUrl("my-bucket", "audio%2Fclip.webm"));
        expect(bucketMock).not.toHaveBeenCalled();
    });

    it("rejects percent-encoded traversal — validation happens after decoding", () => {
        // Raw, the path looks harmless; only decoding reveals "../../etc/passwd".
        // Validating pre-decode would let this through.
        expect(
            resolveStorageLocation(downloadUrl("my-bucket", "%2E%2E%2F%2E%2E%2Fetc%2Fpasswd")),
        ).toBeNull();
        expect(errorMock).toHaveBeenCalled();
    });

    it("rejects a decoded path outside the allowed prefixes", () => {
        expect(
            resolveStorageLocation(downloadUrl("my-bucket", "videos%2Fout.mp4")),
        ).toBeNull();
    });

    it("returns null for a malformed percent-encoding rather than throwing", () => {
        // decodeURIComponent throws URIError on a truncated escape; the caller
        // is a Cloud Function, so an uncaught throw here would surface as a
        // 500 instead of a clean "unresolvable".
        expect(() =>
            resolveStorageLocation(downloadUrl("my-bucket", "replies%2")),
        ).not.toThrow();
        expect(resolveStorageLocation(downloadUrl("my-bucket", "replies%2"))).toBeNull();
    });

    it("returns null for a non-Firebase-Storage URL", () => {
        expect(
            resolveStorageLocation("https://evil.example.com/v0/b/my-bucket/o/replies%2Fx.webm"),
        ).toBeNull();
        expect(resolveStorageLocation("not-a-url-at-all")).toBeNull();
    });

    it("stops the object path at the query string", () => {
        const result = resolveStorageLocation(
            "https://firebasestorage.googleapis.com/v0/b/b1/o/uploads%2Fx.webm?alt=media&token=t",
        );
        expect(result).toEqual({ bucket: "b1", path: "uploads/x.webm" });
    });
});

describe("resolveStorageLocation — neither input", () => {
    it("returns null when given nothing", () => {
        expect(resolveStorageLocation()).toBeNull();
        expect(resolveStorageLocation(undefined, undefined)).toBeNull();
        expect(resolveStorageLocation("", "")).toBeNull();
    });
});
