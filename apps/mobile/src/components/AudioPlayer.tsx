import { AudioDot, type AudioDotProps } from './AudioDot';

export type AudioPlayerProps = AudioDotProps;

/**
 * Voicemail and prompt playback — renders the brand `AudioDot`.
 *
 * Kept as a thin wrapper so existing screen imports (`@/components/AudioPlayer`)
 * keep working seamlessly while mobile transitions to the Dot family.
 */
export function AudioPlayer(props: AudioPlayerProps) {
    return <AudioDot {...props} />;
}
