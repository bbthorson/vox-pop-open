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
export { RecordingContent } from './components/RecordingContent';
export type { RecordPhase } from './components/RecordingContent';
export { DotMark } from './components/DotMark';
export { DotPair } from './components/DotPair';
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

// Motion presets (shared dot-family animation vocabulary)
export {
    phaseTransition,
    micBreathing,
    buttonScalePrimary,
    buttonScaleSecondary,
    iconSwap,
} from './motion';

// Ports (interfaces apps fulfill with adapters)
export type {
    AuthProvider,
    AudioUploader,
    DotsAuthGate,
    LinkComponent,
} from './ports';
