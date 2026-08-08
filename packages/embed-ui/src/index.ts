/**
 * `@vox-pop/embed-ui` — public surface.
 *
 * Composed components used by BOTH apps/web's public pages AND the
 * standalone apps/embed Vite app. Framework-portable: no Next.js,
 * Firebase, or apps/web-specific imports.
 *
 * App-specific concerns (auth, audio storage, navigation, host URL)
 * arrive via the ports defined in `./ports`.
 */

// Components
export { ReplyDot } from './components/ReplyDot';
export { ListenDot } from './components/ListenDot';
export type { ListenDotMediaSession } from './components/ListenDot';
/**
 * `AudioDot` is what most consumers want: the `DotMark` + `ListenDot` pair
 * with the text-only fallback and the playback-error notice already wired.
 * Reach for the bare `ListenDot` only when you're supplying your own circle.
 */
export { AudioDot } from './components/AudioDot';
export type { AudioDotProps } from './components/AudioDot';
export { RecordingContent } from './components/RecordingContent';
export type { RecordPhase } from './components/RecordingContent';
export { DotMark } from './components/DotMark';
export type { DotMarkVariant, DotMarkTone } from './components/DotMark';
export { DotPair } from './components/DotPair';
export { DotString } from './components/DotString';
export { EmbedPrompt } from './components/EmbedPrompt';
export type { EmbedPromptProps } from './components/EmbedPrompt';
export { HairlineRipple } from './components/HairlineRipple';
export { CaptureSweep } from './components/CaptureSweep';
export { MergedDotSuccess } from './components/MergedDotSuccess';
export { PromptCard } from './components/PromptCard';
/**
 * Motion feature providers. Every component above renders `m.*`, which needs
 * ONE of these as an ancestor — see the files for which to pick. Exported from
 * separate modules so an app that only needs the animation subset never pulls
 * layout projection into its bundle.
 */
export { MotionProvider } from './components/MotionProvider';
export { MotionProviderMax } from './components/MotionProviderMax';
export {
    EditorialDisplay,
    EditorialTitle,
    EditorialLede,
    EditorialMeta,
} from './components/typography';

// Hooks (exposed because apps may render auxiliary surfaces that
// need them — e.g., apps/web's TwoDotsAuthProvider uses
// `useContainerSize` for its own measurements).
export { useAudioRecorder } from './hooks/use-audio-recorder';
export type {
    UseAudioRecorderProps,
    AudioRecorderState,
} from './hooks/use-audio-recorder';
export { useContainerSize } from './hooks/use-container-size';

// Dot geometry — the shared source of truth for control/glyph sizes and the
// canonical dot diameters. Exported so consumers stop re-typing `w-40 h-40`
// and the `size-[clamp(...)]` expressions.
export {
    DOT_SIZE,
    DOT_PRIMARY_CONTROL,
    DOT_PRIMARY_ICON,
    DOT_STOP_ICON,
    DOT_PLAYBACK_ICON_MAX,
    DOT_PLAYBACK_ICON_MIN,
    playbackIconSize,
    playGlyphOffset,
} from './dot-metrics';

// Motion presets (shared dot-family animation vocabulary)
export {
    phaseTransition,
    micBreathing,
    buttonScalePrimary,
    buttonScaleSecondary,
    iconSwap,
    dotStringSettle,
    EASE_STANDARD,
} from './motion';

// Ports (interfaces apps fulfill with adapters)
export type {
    AuthProvider,
    AudioUploader,
    DotsAuthGate,
    LinkComponent,
} from './ports';
