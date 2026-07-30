import { describe, expect, it } from "vitest";
import { InvalidSourceError, parseSourceUrl } from "./audioRendition";

/**
 * `parseSourceUrl` is the trust boundary for a *public, unauthenticated*
 * endpoint, so these are security tests rather than parsing tests.
 */

const BUCKET = "antiphony-core.firebasestorage.app";
const CID = "bafkreiaizikxqimn4f6c2zc6ei65u5fhqgagtjsxt42i6iyzyit5vd6obm";
const VALID = `https://storage.googleapis.com/${BUCKET}/blobs/voxpop/${CID}?X-Goog-Signature=abc`;

describe("parseSourceUrl", () => {
    it("accepts a signed Antiphony blob URL and recovers the CID as the cache key", () => {
        const { cid } = parseSourceUrl(VALID);
        expect(cid).toBe(CID);
    });

    it("rejects a foreign bucket on the allowed host — the rendition cache-poisoning vector", () => {
        // The cache key is read off the source path, so without a bucket pin a
        // caller could host their own object named with someone else's CID and
        // have it written to that prompt's rendition, then served to callers.
        expect(() =>
            parseSourceUrl(`https://storage.googleapis.com/attacker-bucket/blobs/voxpop/${CID}`),
        ).toThrow(InvalidSourceError);
    });

    it("rejects a path outside blobs/ in the right bucket", () => {
        expect(() => parseSourceUrl(`https://storage.googleapis.com/${BUCKET}/renditions/telephony/${CID}`)).toThrow(
            InvalidSourceError,
        );
    });

    it("rejects a non-allowlisted host", () => {
        expect(() => parseSourceUrl(`https://evil.example.com/${BUCKET}/blobs/voxpop/${CID}`)).toThrow(
            InvalidSourceError,
        );
    });

    it("rejects the GCE metadata server", () => {
        expect(() => parseSourceUrl("http://169.254.169.254/computeMetadata/v1/instance/serviceaccounts")).toThrow(
            InvalidSourceError,
        );
    });

    it("rejects non-https", () => {
        expect(() => parseSourceUrl(`http://storage.googleapis.com/${BUCKET}/blobs/voxpop/${CID}`)).toThrow(
            InvalidSourceError,
        );
    });

    it("rejects a trailing segment that is not a content address", () => {
        expect(() => parseSourceUrl(`https://storage.googleapis.com/${BUCKET}/blobs/voxpop/../../etc/passwd`)).toThrow(
            InvalidSourceError,
        );
    });

    it("rejects a malformed URL", () => {
        expect(() => parseSourceUrl("not-a-url")).toThrow(InvalidSourceError);
    });
});
