import { useCallback, useState } from 'react';
import { AudioDot, MotionProvider } from '@vox-pop/brand-ui';
import { cn } from '@/lib/utils';
import { MetaLabel } from '@vox-pop/ui/components/ui/meta-label';
import { HERO_REPLIES_ARE_PLACEHOLDERS, heroPrompt, heroReplies } from '@/copy/heroReplies';

/**
 * The homepage hero's proof: three real replies, playable, in the brand's own
 * dots.
 *
 * The argument for opening the site with sound rather than a sentence is in
 * the "Hear It" proposal (2026-09-01): Vox Pop sells voices and the previous
 * hero — a table of names and durations — never played one. This component is
 * the same `AudioDot` (DotMark + ListenDot + HairlineRipple) that the capture
 * surface and the embed render, so by the time a visitor scrolls to the live
 * widget further down the page they already know what the circle does.
 *
 * ## Playback model
 *
 * `AudioDot` owns the `<audio>`; this component owns *which* clip and keeps
 * the transcript in step through `onProgress`. Choosing a name remounts the
 * dot on the new clip with `autoPlay` — allowed because the choice was a
 * gesture — and `onEnded` advances to the next reply so the three play as a
 * short set. The chain disarms after the last one so a reload never autoplays.
 *
 * ## Transcript reveal
 *
 * Word timings are not available for these clips, so the reveal is linear in
 * progress. The full transcript is always in the DOM (only opacity changes),
 * so nothing is hidden from assistive tech or from search.
 *
 * Peaks for a new clip (48 RMS buckets from 16-bit PCM) — see the docblock in
 * `copy/heroReplies.ts`; the one-off script lives in git history of the
 * PR that added this file.
 */
export default function HeroPlayer() {
    const [index, setIndex] = useState(0);
    // `armed` = a gesture has happened and the set is playing through. Drives
    // `autoPlay` on the freshly mounted dot when the clip changes.
    const [armed, setArmed] = useState(false);
    const [progress, setProgress] = useState(0);
    const [playing, setPlaying] = useState(false);

    const reply = heroReplies[index] ?? heroReplies[0];
    const words = reply.transcript.split(' ');
    // Idle before any gesture: show the whole transcript (it is content, not a
    // spoiler). Once the set is armed or a clip is playing, reveal with progress.
    // `armed` is what stops a freshly selected clip flashing every word before
    // its first progress tick arrives.
    const revealed = armed || playing || progress > 0 ? Math.floor(progress * words.length) : words.length;

    const select = useCallback((i: number) => {
        setIndex(i);
        setProgress(0);
        setArmed(true);
    }, []);

    const onProgress = useCallback((p: number, isPlaying: boolean) => {
        setProgress(p);
        setPlaying(isPlaying);
    }, []);

    const onEnded = useCallback(() => {
        if (index < heroReplies.length - 1) {
            select(index + 1);
        } else {
            setArmed(false);
            setPlaying(false);
        }
    }, [index, select]);

    return (
        <MotionProvider>
            <div className="flex flex-col gap-6 sm:grid sm:grid-cols-[auto_minmax(0,1fr)] sm:items-start sm:gap-7">
                {/* `key` remounts on clip change so ListenDot builds a fresh Audio and honours autoPlay. */}
                <div className="mx-auto sm:mx-0 sm:pt-1">
                    <AudioDot
                        key={reply.id}
                        audioUrl={reply.audioUrl}
                        peaks={reply.peaks}
                        subject={`the reply from ${reply.who}`}
                        size={168}
                        autoPlay={armed}
                        onProgress={onProgress}
                        onEnded={onEnded}
                    />
                </div>

                <div className="min-w-0">
                    <MetaLabel as="p" size="2xs" className="text-ink-subtle">
                        Three replies to “{heroPrompt}”
                    </MetaLabel>
                    <ul className="mt-2 border-t border-rule" role="list">
                        {heroReplies.map((r, i) => {
                            const active = i === index;
                            return (
                                <li key={r.id} className="border-b border-rule">
                                    <button
                                        type="button"
                                        onClick={() => select(i)}
                                        aria-pressed={active}
                                        aria-label={`Play the reply from ${r.who}, ${r.duration}`}
                                        className={cn(
                                            'grid w-full grid-cols-[10px_minmax(0,1fr)_auto] items-center gap-3 px-1 py-2.5 text-left text-sm transition-colors hover:bg-surface-sunken/70 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-warm',
                                            active ? 'text-foreground' : 'text-ink-muted',
                                        )}
                                    >
                                        <span
                                            aria-hidden="true"
                                            className={cn(
                                                'h-2.5 w-2.5 rounded-full border-2',
                                                active ? 'border-primary bg-primary' : 'border-accent-warm',
                                            )}
                                        />
                                        <span className="truncate">
                                            <span className="font-medium">{r.who}</span>
                                            <span className="text-ink-subtle"> · {r.source}</span>
                                        </span>
                                        <span className="font-mono text-xs tabular-nums text-ink-subtle">{r.duration}</span>
                                    </button>
                                </li>
                            );
                        })}
                    </ul>

                    <p className="mt-4 min-h-[5.5rem] text-base leading-relaxed text-foreground" aria-live="off">
                        {words.map((w, i) => (
                            <span
                                key={i}
                                className={cn('transition-opacity duration-150', i < revealed ? 'opacity-100' : 'opacity-25')}
                            >
                                {w}{' '}
                            </span>
                        ))}
                    </p>
                    <MetaLabel as="p" size="2xs" className="mt-2 text-ink-subtle">
                        {reply.who} · {reply.source} · {reply.duration} · transcribed on arrival
                        {HERO_REPLIES_ARE_PLACEHOLDERS && ' · sample, synthesized voice'}
                    </MetaLabel>
                </div>
            </div>
        </MotionProvider>
    );
}
