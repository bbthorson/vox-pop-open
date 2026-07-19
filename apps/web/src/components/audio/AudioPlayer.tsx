'use client';

import React, { useRef, useEffect, useState, useMemo, memo } from 'react';
import { Button } from '@vox-pop/ui/components/ui/button';
import { Play, Pause, Loader2, AlertCircle, VolumeX } from 'lucide-react';
import type WaveSurfer from 'wavesurfer.js';
import { cn, formatDuration } from '@vox-pop/ui/lib/utils';
import { toast } from 'sonner';

export type AudioPlayerVariant = 'default' | 'bubble' | 'minimal';

export interface AudioPlayerMediaSession {
  title: string;
  artist?: string;
  album?: string;
  artwork?: MediaImage[];
}

interface AudioPlayerProps {
  audioUrl?: string;
  audioBlob?: Blob;
  /** Pre-computed waveform peaks (normalized 0–1) for instant rendering */
  peaks?: number[];
  /** Audio duration in seconds (used with pre-computed peaks) */
  audioDuration?: number;
  className?: string;
  variant?: AudioPlayerVariant;
  height?: number;
  waveColor?: string;
  progressColor?: string;
  /** When set, this player claims the browser's MediaSession on play —
   *  enables lockscreen controls, hardware media keys, and audio survival
   *  through screen lock. Only one player can own MediaSession at a time. */
  mediaSession?: AudioPlayerMediaSession;
}

// Module-scope singleton: identity of the AudioPlayer currently driving the
// browser's MediaSession. Each instance compares its own token against this
// to decide whether to mirror playback state.
let currentMediaSessionOwner: object | null = null;

const MEDIA_SESSION_ACTIONS: MediaSessionAction[] = [
  'play', 'pause', 'seekbackward', 'seekforward', 'seekto',
];

function clearGlobalMediaSession() {
  if (!('mediaSession' in navigator)) return;
  navigator.mediaSession.playbackState = 'none';
  navigator.mediaSession.metadata = null;
  for (const action of MEDIA_SESSION_ACTIONS) {
    try { navigator.mediaSession.setActionHandler(action, null); } catch { /* unsupported action — ignore */ }
  }
}

/**
 * Optimized: Wrapped in React.memo to prevent unnecessary re-renders during parent updates.
 * This is crucial for list views where parent state changes (like selection) would otherwise
 * trigger a re-render of every audio player. While useEffect protects the expensive WaveSurfer
 * initialization, memoization saves the cost of the React render phase (VDOM diffing).
 */
const AudioPlayer = memo(({
  audioUrl,
  audioBlob,
  peaks,
  audioDuration,
  className,
  variant = 'default',
  height = 48,
  waveColor = 'hsl(var(--border))',
  progressColor = 'hsl(var(--primary))',
  mediaSession,
}: AudioPlayerProps) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const wavesurferRef = useRef<WaveSurfer | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [hasError, setHasError] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(audioDuration ?? 0);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [isActivated, setIsActivated] = useState(false);
  const isMountedRef = useRef(true);
  // Stable identity used to determine if this instance currently owns the global MediaSession.
  const mediaSessionTokenRef = useRef<object>({});
  // Latest mediaSession prop captured in a ref so the long-lived ws event handlers
  // installed below always see the current value without re-subscribing.
  const mediaSessionRef = useRef(mediaSession);
  mediaSessionRef.current = mediaSession;

  // Determine the source to play
  const source = useMemo(() => {
    if (audioBlob) return URL.createObjectURL(audioBlob);
    return audioUrl;
  }, [audioBlob, audioUrl]);

  // Track whether the user clicked play before WaveSurfer was ready
  const autoPlayOnReady = useRef(false);

  // Lazy initialization — only loads WaveSurfer when user interacts (hover/click)
  const activatePlayer = React.useCallback(() => {
    if (isActivated || !source) return;
    setIsActivated(true);
  }, [isActivated, source]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => { isMountedRef.current = false; };
  }, []);

  useEffect(() => {
    if (!isActivated || !source || !containerRef.current) return;

    setHasError(false);
    setIsLoading(true);

    let isMounted = true;

    const initWaveSurfer = async () => {
      try {
        const WaveSurferModule = (await import('wavesurfer.js')).default;

        if (!isMounted || !containerRef.current) return;

        const ws = WaveSurferModule.create({
          container: containerRef.current,
          waveColor: waveColor,
          progressColor: progressColor,
          cursorColor: 'transparent',
          barWidth: 2,
          barGap: 2,
          height: height,
          barRadius: 3,
          normalize: true,
          url: source,
          // Use pre-computed peaks for instant waveform rendering
          ...(peaks?.length ? { peaks: [peaks], duration: audioDuration } : {}),
          plugins: variant === 'default' ? [] : [],
        });

        wavesurferRef.current = ws;

        ws.on('ready', () => {
          if (!isMounted) return;
          setIsLoading(false);
          setDuration(ws.getDuration());
          ws.setPlaybackRate(playbackRate);
          // If the user clicked play while WaveSurfer was loading, auto-play now
          if (autoPlayOnReady.current) {
            autoPlayOnReady.current = false;
            ws.play();
          }
        });

        const isOwner = () => currentMediaSessionOwner === mediaSessionTokenRef.current;

        ws.on('play', () => {
          if (!isMounted) return;
          setIsPlaying(true);
          const meta = mediaSessionRef.current;
          if (!meta || !('mediaSession' in navigator)) return;
          // Claim global MediaSession ownership; the previous owner stops mirroring
          // its state because its isOwner() check now returns false.
          currentMediaSessionOwner = mediaSessionTokenRef.current;
          try {
            navigator.mediaSession.metadata = new MediaMetadata({
              title: meta.title,
              artist: meta.artist ?? '',
              album: meta.album ?? '',
              artwork: meta.artwork ?? [],
            });
          } catch { /* MediaMetadata construction can throw on invalid artwork URLs — ignore */ }
          navigator.mediaSession.setActionHandler('play', () => ws.play());
          navigator.mediaSession.setActionHandler('pause', () => ws.pause());
          navigator.mediaSession.setActionHandler('seekbackward', (d) => ws.skip(-(d.seekOffset ?? 15)));
          navigator.mediaSession.setActionHandler('seekforward', (d) => ws.skip(d.seekOffset ?? 15));
          try {
            navigator.mediaSession.setActionHandler('seekto', (d) => {
              if (typeof d.seekTime === 'number') ws.setTime(d.seekTime);
            });
          } catch { /* 'seekto' unsupported on some platforms — ignore */ }
          navigator.mediaSession.playbackState = 'playing';
        });
        ws.on('pause', () => {
          if (!isMounted) return;
          setIsPlaying(false);
          if (isOwner() && 'mediaSession' in navigator) {
            navigator.mediaSession.playbackState = 'paused';
          }
        });
        ws.on('finish', () => {
          if (!isMounted) return;
          setIsPlaying(false);
          if (isOwner() && 'mediaSession' in navigator) {
            navigator.mediaSession.playbackState = 'none';
          }
        });
        ws.on('timeupdate', (time) => {
          if (!isMounted) return;
          setCurrentTime(time);
          if (isOwner() && 'mediaSession' in navigator && navigator.mediaSession.setPositionState) {
            try {
              navigator.mediaSession.setPositionState({
                duration: ws.getDuration() || 0,
                position: time,
                playbackRate: ws.getPlaybackRate(),
              });
            } catch { /* setPositionState throws if duration/position invalid — ignore */ }
          }
        });
        ws.on('decode', (d) => { if (isMounted) setDuration(d); });

        ws.on('error', (err) => {
          if (!isMounted) return;
          console.error("WaveSurfer error:", err);
          setIsLoading(false);
          setHasError(true);
          toast.error("Failed to load audio");
        });
      } catch (e) {
        if (!isMounted) return;
        console.error("Error initializing WaveSurfer:", e);
        setIsLoading(false);
        setHasError(true);
      }
    };

    initWaveSurfer();

    // Capture this instance's ownership token at SETUP. The ref is never
    // reassigned (it's a per-instance identity created once at mount), so this
    // is equivalent today — but it states the intent the cleanup actually has:
    // release the global MediaSession only if the owner is still the token this
    // effect claimed with, not whatever the ref happens to hold at teardown.
    const ownershipToken = mediaSessionTokenRef.current;

    return () => {
      isMounted = false;
      if (currentMediaSessionOwner === ownershipToken) {
        clearGlobalMediaSession();
        currentMediaSessionOwner = null;
      }
      if (wavesurferRef.current) {
        wavesurferRef.current.destroy();
        wavesurferRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActivated, source, height, waveColor, progressColor, variant]);

  // Clean up Blob URL if created locally
  useEffect(() => {
    return () => {
      if (audioBlob && source) {
        URL.revokeObjectURL(source);
      }
    };
  }, [audioBlob, source]);

  // Update playback rate when state changes
  useEffect(() => {
    if (wavesurferRef.current) {
      wavesurferRef.current.setPlaybackRate(playbackRate);
    }
  }, [playbackRate]);

  const togglePlayPause = () => {
    if (hasError || !source) return;
    wavesurferRef.current?.playPause();
  };

  const cyclePlaybackRate = () => {
    const rates = [0.5, 1, 1.25, 1.5, 2];
    const nextRate = rates[(rates.indexOf(playbackRate) + 1) % rates.length];
    setPlaybackRate(nextRate);
  };


  // If no source is available (legacy prompt with empty audioUrl)
  if (!source && !isLoading) {
    return (
      <div className={cn("flex items-center gap-3 w-full bg-card/50 rounded-xl border border-border/50 p-2 text-muted-foreground text-sm", className)}>
        <VolumeX className="h-5 w-5 ml-2" />
        <span>No audio available</span>
      </div>
    );
  }

  return (
    <div
      className={cn("flex items-center gap-3 w-full bg-card/50 rounded-xl border border-border/50 p-2", className)}
      onMouseEnter={activatePlayer}
    >
      <Button
        onClick={() => {
          if (!wavesurferRef.current) {
            // WaveSurfer not ready yet — activate and queue autoplay
            autoPlayOnReady.current = true;
            activatePlayer();
          } else {
            togglePlayPause();
          }
        }}
        variant="ghost"
        size="icon"
        className="h-10 w-10 shrink-0 rounded-full hover:bg-secondary"
        disabled={isLoading || hasError}
        aria-label={isPlaying ? "Pause audio" : "Play audio"}
        title={isPlaying ? "Pause" : "Play"}
      >
        {isLoading ? (
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        ) : hasError ? (
          <AlertCircle className="h-5 w-5 text-destructive" />
        ) : isPlaying ? (
          <Pause className="h-5 w-5 text-primary fill-current" />
        ) : (
          <Play className="h-5 w-5 text-primary fill-current ml-0.5" />
        )}
      </Button>

      <div className="flex-1 min-w-0 flex flex-col justify-center h-full relative">
        {/* Waveform Container */}
        <div
          ref={containerRef}
          className="w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:rounded-md"
          tabIndex={isLoading || hasError ? -1 : 0}
          role="slider"
          aria-label="Seek audio"
          aria-valuemin={0}
          aria-valuemax={duration}
          aria-valuenow={currentTime}
          aria-valuetext={`${formatDuration(currentTime, { floor: true })} of ${formatDuration(duration, { floor: true })}`}
          onKeyDown={(e) => {
            if (!wavesurferRef.current || isLoading || hasError) return;

            if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
              e.preventDefault();
              wavesurferRef.current.skip(5);
            } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
              e.preventDefault();
              wavesurferRef.current.skip(-5);
            } else if (e.key === ' ' || e.key === 'Enter') {
              e.preventDefault();
              togglePlayPause();
            } else if (e.key === 'Home') {
              e.preventDefault();
              wavesurferRef.current.seekTo(0);
            } else if (e.key === 'End') {
              e.preventDefault();
              wavesurferRef.current.seekTo(1);
            }
          }}
        />

        {/* Idle Placeholder — shown before WaveSurfer is activated */}
        {!isActivated && !isLoading && !hasError && source && (
          <div className="absolute inset-0 flex items-center justify-center rounded cursor-pointer">
            <div className="flex items-center gap-[2px] opacity-40">
              {Array.from({ length: 40 }).map((_, i) => (
                <div
                  key={i}
                  className="rounded-full bg-border"
                  style={{ width: 2, height: Math.max(4, Math.sin(i * 0.3) * height * 0.4 + height * 0.2) }}
                />
              ))}
            </div>
          </div>
        )}

        {/* Loading Overlay */}
        {isLoading && (
          <div className="absolute inset-0 flex items-center justify-center bg-background/10 backdrop-blur-[1px] rounded">
            <span className="text-xs text-muted-foreground">Loading audio...</span>
          </div>
        )}

        {/* Error Overlay */}
        {hasError && (
          <div className="absolute inset-0 flex items-center justify-center bg-background/50 rounded gap-2">
            <span className="text-xs text-destructive font-medium">Unable to play audio</span>
            <Button
              variant="outline"
              size="sm"
              className="h-6 px-2 text-xs"
              onClick={() => {
                setHasError(false);
                setIsLoading(true);
                // Re-trigger wavesurfer init by destroying and re-setting source
                if (wavesurferRef.current) {
                  wavesurferRef.current.destroy();
                  wavesurferRef.current = null;
                }
                // Force re-mount by toggling a key isn't possible here,
                // so we re-load directly
                if (source && containerRef.current) {
                  import('wavesurfer.js').then((mod) => {
                    if (!containerRef.current) return;
                    const ws = mod.default.create({
                      container: containerRef.current,
                      waveColor, progressColor,
                      cursorColor: 'transparent',
                      barWidth: 2, barGap: 2, height,
                      barRadius: 3, normalize: true,
                      url: source,
                      ...(peaks?.length ? { peaks: [peaks], duration: audioDuration } : {}),
                    });
                    wavesurferRef.current = ws;
                    ws.on('ready', () => { setIsLoading(false); setDuration(ws.getDuration()); ws.setPlaybackRate(playbackRate); });
                    ws.on('play', () => setIsPlaying(true));
                    ws.on('pause', () => setIsPlaying(false));
                    ws.on('finish', () => setIsPlaying(false));
                    ws.on('timeupdate', (time) => setCurrentTime(time));
                    ws.on('decode', (d) => setDuration(d));
                    ws.on('error', () => { setIsLoading(false); setHasError(true); });
                  }).catch(() => { setIsLoading(false); setHasError(true); });
                }
              }}
            >
              Retry
            </Button>
          </div>
        )}
      </div>

      <div className="flex items-center gap-2">
        <Button
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-xs font-mono text-muted-foreground hover:bg-secondary hover:text-foreground"
          onClick={cyclePlaybackRate}
          title="Playback Speed"
          aria-label={`Playback speed: ${playbackRate}x`}
        >
          {playbackRate}x
        </Button>

        <div className="text-xs font-mono text-muted-foreground min-w-[60px] text-right shrink-0">
          {isLoading ? (
            <span className="text-muted-foreground/50">-:-- / -:--</span>
          ) : (
            <>{formatDuration(currentTime, { floor: true })} / {formatDuration(duration, { floor: true })}</>
          )}
        </div>
      </div>
    </div>
  );
});

AudioPlayer.displayName = 'AudioPlayer';

export default AudioPlayer;
