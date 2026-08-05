import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * videoService shells out to ffprobe/ffmpeg and talks to GCS, so every
 * boundary is faked here. The ffmpeg argument builder and its text-escaping
 * helpers are module-private; rather than widen the module's exports purely
 * for tests, they are asserted through the arguments captured by the `spawn`
 * fake — which is the real call path.
 */

// ---------------------------------------------------------------------------
// child_process
// ---------------------------------------------------------------------------

interface FakeProcSpec {
    stdout?: string;
    stderr?: string;
    code?: number;
    spawnError?: Error;
}

/** Queue of responses, consumed in spawn order (ffprobe first, then ffmpeg). */
let procQueue: FakeProcSpec[] = [];
const spawnCalls: Array<{ cmd: string; args: string[] }> = [];

function makeProc(spec: FakeProcSpec) {
    const { stdout = "", stderr = "", code = 0, spawnError } = spec;
    return {
        stdout: {
            on: (event: string, cb: (chunk: Buffer) => void) => {
                if (event === "data" && stdout) queueMicrotask(() => cb(Buffer.from(stdout)));
            },
        },
        stderr: {
            on: (event: string, cb: (chunk: Buffer) => void) => {
                if (event === "data" && stderr) queueMicrotask(() => cb(Buffer.from(stderr)));
            },
        },
        // Data arrives as microtasks; close/error as macrotasks, so the
        // handler always sees the full output before the exit fires.
        on: (event: string, cb: (arg?: unknown) => void) => {
            if (event === "close" && !spawnError) setTimeout(() => cb(code), 0);
            if (event === "error" && spawnError) setTimeout(() => cb(spawnError), 0);
        },
    };
}

vi.mock("child_process", () => ({
    spawn: (cmd: string, args: string[]) => {
        spawnCalls.push({ cmd, args });
        return makeProc(procQueue.shift() ?? {});
    },
}));

// ---------------------------------------------------------------------------
// fs / os / crypto
// ---------------------------------------------------------------------------

let existingFiles = new Set<string>();
const unlinked: string[] = [];
let unlinkThrows = false;

vi.mock("fs", () => ({
    existsSync: (p: string) => existingFiles.has(p),
    statSync: () => ({ size: 4096 }),
    unlinkSync: (p: string) => {
        if (unlinkThrows) throw new Error("EBUSY");
        unlinked.push(p);
        existingFiles.delete(p);
    },
}));

vi.mock("os", () => ({ tmpdir: () => "/tmp-test" }));
vi.mock("crypto", () => ({ randomUUID: () => "uuid-1" }));

// ---------------------------------------------------------------------------
// firebase-admin storage
// ---------------------------------------------------------------------------

const download = vi.fn(async ({ destination }: { destination: string }) => {
    // Mimic a successful download materialising the file.
    existingFiles.add(destination);
});
const upload = vi.fn().mockResolvedValue(undefined);
const makePublic = vi.fn().mockResolvedValue(undefined);
const bucketSpy = vi.fn();

vi.mock("firebase-admin", () => ({
    storage: () => ({
        bucket: (name?: string) => {
            bucketSpy(name);
            return {
                name: name ?? "default-bucket",
                file: () => ({ download, makePublic }),
                upload,
            };
        },
    }),
}));

vi.mock("firebase-functions/logger", () => ({
    log: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
}));

import { generateWaveformVideo, buildFfmpegArgsFallback } from "./videoService";

const TMP_AUDIO = "/tmp-test/uuid-1.audio";
const TMP_OUTPUT = "/tmp-test/uuid-1.mp4";

/** ffprobe succeeds with `seconds`, then ffmpeg exits cleanly. */
function queueHappyPath(seconds = "12.5") {
    procQueue = [{ stdout: `${seconds}\n` }, { code: 0 }];
}

/** Pull the value of a flag out of the captured ffmpeg argv. */
function ffmpegArg(flag: string): string {
    const call = spawnCalls.find((c) => c.cmd === "ffmpeg");
    if (!call) throw new Error("ffmpeg was never spawned");
    const i = call.args.indexOf(flag);
    if (i === -1) throw new Error(`ffmpeg args missing ${flag}`);
    return call.args[i + 1];
}

const baseOptions = {
    storagePath: "replies/user-1/clip.webm",
    title: "My Prompt",
    handle: "brad",
};

beforeEach(() => {
    procQueue = [];
    spawnCalls.length = 0;
    existingFiles = new Set();
    unlinked.length = 0;
    unlinkThrows = false;
    download.mockClear();
    upload.mockClear();
    makePublic.mockClear();
    bucketSpy.mockClear();
    // ffmpeg's output only exists once ffmpeg has "run"; tests that need the
    // missing-output branch simply don't add it.
    existingFiles.add(TMP_OUTPUT);
});

describe("generateWaveformVideo — resolution failure", () => {
    it("throws when the audio location cannot be resolved", async () => {
        await expect(
            generateWaveformVideo({ title: "t", handle: "h" }),
        ).rejects.toThrow("Could not resolve audio storage location");
    });

    it("does not spawn anything or download when the location is unresolvable", async () => {
        await generateWaveformVideo({
            title: "t",
            handle: "h",
            storagePath: "../escape",
        }).catch(() => {});

        expect(spawnCalls).toHaveLength(0);
        expect(download).not.toHaveBeenCalled();
    });
});

describe("generateWaveformVideo — happy path", () => {
    it("downloads, probes, renders, uploads, and returns the public URL", async () => {
        queueHappyPath();

        const result = await generateWaveformVideo(baseOptions);

        expect(download).toHaveBeenCalledWith({ destination: TMP_AUDIO });
        expect(spawnCalls.map((c) => c.cmd)).toEqual(["ffprobe", "ffmpeg"]);
        expect(makePublic).toHaveBeenCalledTimes(1);
        expect(result).toEqual({
            videoUrl:
                "https://storage.googleapis.com/default-bucket/videos/replies/uuid-1/9x16.mp4",
            storagePath: "videos/replies/uuid-1/9x16.mp4",
        });
    });

    it("probes the downloaded temp file, not the remote object", async () => {
        queueHappyPath();
        await generateWaveformVideo(baseOptions);

        const probe = spawnCalls.find((c) => c.cmd === "ffprobe")!;
        expect(probe.args).toContain(TMP_AUDIO);
    });

    it("uploads with the video content type and source metadata", async () => {
        queueHappyPath();
        await generateWaveformVideo({ ...baseOptions, aspectRatio: "16:9" });

        expect(upload).toHaveBeenCalledWith(
            TMP_OUTPUT,
            expect.objectContaining({
                destination: "videos/replies/uuid-1/16x9.mp4",
                metadata: expect.objectContaining({
                    contentType: "video/mp4",
                    cacheControl: "public, max-age=31536000",
                    metadata: expect.objectContaining({
                        sourceAudio: "replies/user-1/clip.webm",
                        aspectRatio: "16:9",
                    }),
                }),
            }),
        );
    });

    it.each([
        ["9:16", "9x16", 1080, 1920],
        ["1:1", "1x1", 1080, 1080],
        ["16:9", "16x9", 1920, 1080],
    ] as const)(
        "renders %s at %sx%s and slugs the destination",
        async (aspectRatio, slug, width, height) => {
            queueHappyPath();
            const result = await generateWaveformVideo({ ...baseOptions, aspectRatio });

            expect(result.storagePath).toBe(`videos/replies/uuid-1/${slug}.mp4`);
            expect(ffmpegArg("-filter_complex")).toContain(`s=${width}x${height}`);
        },
    );

    it("downloads from the bucket named in a Firebase Storage URL", async () => {
        queueHappyPath();
        await generateWaveformVideo({
            audioUrl:
                "https://firebasestorage.googleapis.com/v0/b/other-bucket/o/prompts%2Fp1.webm?alt=media",
            title: "t",
            handle: "h",
        });

        // Source bucket comes from the URL; the upload target is the default.
        expect(bucketSpy).toHaveBeenCalledWith("other-bucket");
        expect(bucketSpy).toHaveBeenCalledWith(undefined);
    });

    it("passes the probed duration into the background colour source", async () => {
        queueHappyPath("7.25");
        await generateWaveformVideo(baseOptions);
        expect(ffmpegArg("-filter_complex")).toContain("d=7.25");
    });
});

describe("generateWaveformVideo — ffmpeg argument construction", () => {
    it("overlays the handle prefixed with @", async () => {
        queueHappyPath();
        await generateWaveformVideo(baseOptions);
        expect(ffmpegArg("-filter_complex")).toContain("@brad");
    });

    it("truncates an over-long title to 40 characters with an ellipsis", async () => {
        queueHappyPath();
        const title = "x".repeat(60);
        await generateWaveformVideo({ ...baseOptions, title });

        const filter = ffmpegArg("-filter_complex");
        expect(filter).toContain(`${"x".repeat(39)}…`);
        expect(filter).not.toContain("x".repeat(41));
    });

    it("leaves a title of exactly the limit untouched", async () => {
        queueHappyPath();
        const title = "y".repeat(40);
        await generateWaveformVideo({ ...baseOptions, title });

        expect(ffmpegArg("-filter_complex")).toContain(title);
        expect(ffmpegArg("-filter_complex")).not.toContain("…");
    });

    it("escapes colons and semicolons so a title cannot open a new filter", async () => {
        // Titles are user-authored. `:` separates filter options and `;`
        // separates filter-graph links, so both must survive as literal text.
        queueHappyPath();
        await generateWaveformVideo({ ...baseOptions, title: "Evil: drop; table" });

        const filter = ffmpegArg("-filter_complex");
        expect(filter).toContain(String.raw`Evil\\: drop\\; table`);
        expect(filter).not.toContain("Evil: drop; table");
    });

    it("escapes single quotes so a title cannot close the drawtext literal", async () => {
        queueHappyPath();
        await generateWaveformVideo({ ...baseOptions, title: "Brad's show" });

        const filter = ffmpegArg("-filter_complex");
        expect(filter).not.toContain("Brad's show");
        // The shell-style `'\''` idiom, with the backslashes doubled again for
        // ffmpeg's own filter-graph unescaping pass.
        expect(filter).toContain(String.raw`Brad'\\\''s show`);
    });

    it("escapes backslashes before the characters that introduce them", async () => {
        // Order matters: escaping `\` after `:` would double-escape the
        // backslashes that the colon rule just added.
        queueHappyPath();
        await generateWaveformVideo({ ...baseOptions, title: String.raw`a\b` });

        expect(ffmpegArg("-filter_complex")).toContain(String.raw`a\\\\b`);
    });

    it("always maps both the rendered video and the source audio", async () => {
        queueHappyPath();
        await generateWaveformVideo(baseOptions);

        const args = spawnCalls.find((c) => c.cmd === "ffmpeg")!.args;
        expect(args).toEqual(expect.arrayContaining(["-map", "[out]", "-map", "0:a"]));
        expect(args).toEqual(expect.arrayContaining(["-movflags", "+faststart"]));
        expect(args[args.length - 1]).toBe(TMP_OUTPUT);
    });
});

describe("generateWaveformVideo — failure paths", () => {
    it("rejects when ffprobe exits non-zero, surfacing its stderr", async () => {
        procQueue = [{ code: 1, stderr: "moov atom not found" }];

        await expect(generateWaveformVideo(baseOptions)).rejects.toThrow(
            /ffprobe exited with code 1: moov atom not found/,
        );
    });

    it.each(["", "N/A\n", "0\n", "-3\n"])(
        "rejects an unusable duration %o from ffprobe",
        async (stdout) => {
            procQueue = [{ stdout }];
            await expect(generateWaveformVideo(baseOptions)).rejects.toThrow(
                /Invalid duration from ffprobe/,
            );
        },
    );

    it("rejects when ffmpeg exits non-zero", async () => {
        procQueue = [{ stdout: "10\n" }, { code: 1, stderr: "Invalid filter graph" }];

        await expect(generateWaveformVideo(baseOptions)).rejects.toThrow(
            /ffmpeg exited with code 1: Invalid filter graph/,
        );
    });

    it("rejects when the binary is missing entirely", async () => {
        procQueue = [{ spawnError: new Error("spawn ffprobe ENOENT") }];

        await expect(generateWaveformVideo(baseOptions)).rejects.toThrow(
            "spawn ffprobe ENOENT",
        );
    });

    it("rejects when ffmpeg succeeds but produces no output file", async () => {
        queueHappyPath();
        existingFiles.delete(TMP_OUTPUT);

        await expect(generateWaveformVideo(baseOptions)).rejects.toThrow(
            "FFmpeg completed but output file is missing",
        );
        expect(upload).not.toHaveBeenCalled();
    });
});

describe("generateWaveformVideo — waveform-only fallback", () => {
    /** The nth ffmpeg invocation's `-filter_complex` value (0-indexed). */
    function ffmpegFilter(nth: number): string {
        const call = spawnCalls.filter((c) => c.cmd === "ffmpeg")[nth];
        if (!call) throw new Error(`ffmpeg was not spawned ${nth + 1} time(s)`);
        return call.args[call.args.indexOf("-filter_complex") + 1];
    }

    it("retries without text overlays when drawtext cannot load a font", async () => {
        // The failure mode this exists for: an ffmpeg build without libfreetype,
        // or the bundled TTFs not shipping with the deployed function.
        procQueue = [
            { stdout: "10\n" },
            { code: 1, stderr: "[Parsed_drawtext_2 @ 0x55] Cannot load default font file" },
            { code: 0 },
        ];

        const result = await generateWaveformVideo(baseOptions);

        expect(spawnCalls.map((c) => c.cmd)).toEqual(["ffprobe", "ffmpeg", "ffmpeg"]);
        expect(ffmpegFilter(0)).toContain("drawtext");
        expect(ffmpegFilter(1)).not.toContain("drawtext");
        // Still a real, uploaded video — just an unbranded one.
        expect(ffmpegFilter(1)).toContain("showwaves");
        expect(result.storagePath).toBe("videos/replies/uuid-1/9x16.mp4");
        expect(upload).toHaveBeenCalledTimes(1);
    });

    it.each([
        ["No such filter: 'drawtext'"],
        ["Could not load a valid font"],
        ["error initializing freetype"],
    ])("treats %o as a text failure and degrades", async (stderr) => {
        procQueue = [{ stdout: "10\n" }, { code: 1, stderr }, { code: 0 }];

        await expect(generateWaveformVideo(baseOptions)).resolves.toBeTruthy();
        expect(spawnCalls.filter((c) => c.cmd === "ffmpeg")).toHaveLength(2);
    });

    it("does not retry an ffmpeg failure unrelated to text", async () => {
        // Retrying a corrupt input would just burn a second render to fail the
        // same way, and would bury the real error behind the fallback's.
        procQueue = [
            { stdout: "10\n" },
            { code: 1, stderr: "Invalid data found when processing input" },
        ];

        await expect(generateWaveformVideo(baseOptions)).rejects.toThrow(
            /Invalid data found when processing input/,
        );
        expect(spawnCalls.filter((c) => c.cmd === "ffmpeg")).toHaveLength(1);
        expect(upload).not.toHaveBeenCalled();
    });

    it("surfaces the original error when the fallback fails too", async () => {
        // If the plain render fails as well, the problem was never the text —
        // the first error is the diagnostic one.
        procQueue = [
            { stdout: "10\n" },
            { code: 1, stderr: "No such filter: 'drawtext'" },
            { code: 1, stderr: "Encoder libx264 not found" },
        ];

        await expect(generateWaveformVideo(baseOptions)).rejects.toThrow(
            /No such filter: 'drawtext'/,
        );
    });

    it("cleans up both temp files after falling back", async () => {
        procQueue = [
            { stdout: "10\n" },
            { code: 1, stderr: "Cannot load default font file" },
            { code: 0 },
        ];

        await generateWaveformVideo(baseOptions);

        expect(unlinked).toEqual([TMP_AUDIO, TMP_OUTPUT]);
    });
});

describe("generateWaveformVideo — temp file cleanup", () => {
    it("removes both temp files after a successful render", async () => {
        queueHappyPath();
        await generateWaveformVideo(baseOptions);

        expect(unlinked).toEqual([TMP_AUDIO, TMP_OUTPUT]);
    });

    it("removes temp files even when ffmpeg fails", async () => {
        // Cloud Functions instances are reused; leaking a multi-MB temp file
        // per failed render eventually fills the tmpfs.
        procQueue = [{ stdout: "10\n" }, { code: 1, stderr: "boom" }];

        await generateWaveformVideo(baseOptions).catch(() => {});

        expect(unlinked).toEqual([TMP_AUDIO, TMP_OUTPUT]);
    });

    it("removes the downloaded audio even when the upload fails", async () => {
        queueHappyPath();
        upload.mockRejectedValueOnce(new Error("GCS unavailable"));

        await expect(generateWaveformVideo(baseOptions)).rejects.toThrow("GCS unavailable");
        expect(unlinked).toContain(TMP_AUDIO);
    });

    it("does not mask the original error when cleanup itself fails", async () => {
        procQueue = [{ stdout: "10\n" }, { code: 1, stderr: "boom" }];
        unlinkThrows = true;

        await expect(generateWaveformVideo(baseOptions)).rejects.toThrow(
            /ffmpeg exited with code 1/,
        );
    });
});

describe("buildFfmpegArgsFallback", () => {
    // The args used by the waveform-only retry in `renderWithTextFallback`.
    // Asserted directly as well as through the retry path below, because the
    // shape of the degraded render is what makes the fallback worth having.
    const opts = {
        inputPath: "/tmp/in.webm",
        outputPath: "/tmp/out.mp4",
        width: 1080,
        height: 1920,
        duration: 10,
        title: "ignored",
        handle: "ignored",
    };

    it("omits every drawtext overlay", () => {
        const args = buildFfmpegArgsFallback(opts);
        expect(args.join(" ")).not.toContain("drawtext");
    });

    it("keeps the waveform composite and output mapping", () => {
        const args = buildFfmpegArgsFallback(opts);
        const filter = args[args.indexOf("-filter_complex") + 1];

        expect(filter).toContain("showwaves=s=1080x480");
        expect(filter).toContain("[bg][waves] overlay=0:720 [out]");
        expect(args).toEqual(expect.arrayContaining(["-map", "[out]", "-map", "0:a"]));
    });

    it("renders for the full audio duration", () => {
        expect(buildFfmpegArgsFallback({ ...opts, duration: 42 }).join(" ")).toContain("d=42");
    });
});
