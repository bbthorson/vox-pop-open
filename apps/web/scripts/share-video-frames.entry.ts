/**
 * Browser entry for `share-video-frames.mjs`. Bundled by esbuild as an IIFE and
 * injected into a Chromium page; exposes `window.shoot(scenario)`.
 *
 * This is the ONLY place that knows `drawShareVideoFrame`'s signature. If it
 * gains a format/layout argument, update the single `drawShareVideoFrame(...)`
 * call below. Every scenario is shot once per format (`format` in the scenario).
 */
import { drawShareVideoFrame, layoutCaptions } from '../src/lib/share-video/draw';
import { shareVideoFormat, type ShareVideoFormatId } from '../src/lib/share-video/format';
import { formatMetrics } from '../src/lib/share-video/layout';
import { SHARE_VIDEO, amplitudeFromWaveform, waveformBars } from '../src/lib/share-video/timeline';

interface Segment {
    startMs: number;
    endMs: number;
    text: string;
}

interface Scenario {
    t: number;
    audioSeconds: number;
    handle: string;
    title: string;
    link: string;
    segments: Segment[];
    avatar: boolean;
    peaks: number[];
    fonts: { heading: string; body: string };
    format: ShareVideoFormatId;
}

declare global {
    interface Window {
        shoot: (s: Scenario) => { width: number; height: number };
    }
}

window.shoot = (s) => {
    const { width, height } = shareVideoFormat(s.format);
    const canvas = document.getElementById('c') as HTMLCanvasElement;
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no 2d context');

    let avatar: CanvasImageSource | null = null;
    let avatarSize: { width: number; height: number } | null = null;
    if (s.avatar) {
        // Non-square on purpose, so the square-crop path is exercised too.
        const w = 300;
        const h = 240;
        const off = document.createElement('canvas');
        off.width = w;
        off.height = h;
        const octx = off.getContext('2d');
        if (!octx) throw new Error('no 2d context');
        const g = octx.createLinearGradient(0, 0, w, h);
        g.addColorStop(0, '#f5b942');
        g.addColorStop(0.5, '#3aa6b9');
        g.addColorStop(1, '#4b2e83');
        octx.fillStyle = g;
        octx.fillRect(0, 0, w, h);
        avatar = off;
        avatarSize = { width: w, height: h };
    }

    const segments = layoutCaptions(ctx, s.segments, s.fonts, s.format);
    const amps = amplitudeFromWaveform(s.peaks, s.audioSeconds);
    const frame = Math.min(amps.length - 1, Math.floor(s.t * SHARE_VIDEO.fps));
    const amp = frame >= 0 ? amps[frame] : 0;

    drawShareVideoFrame(ctx, s.t, s.audioSeconds, amp, {
        handle: s.handle,
        title: s.title,
        avatar,
        avatarSize,
        segments,
        link: s.link,
        fonts: s.fonts,
        format: s.format,
        waveform: waveformBars(amps, formatMetrics(s.format).waveformBars),
    });
    return { width, height };
};
