/**
 * Shared Framer Motion animation presets.
 *
 * These now live canonically in `@vox-pop/embed-ui` (`src/motion.ts`) so the
 * dot components there (ReplyDot, ListenDot) and apps/web's RecordingContent
 * share a single source — no more duplicated inline values drifting apart.
 *
 * Re-exported here to keep `@/lib/motion-presets` a stable import path for
 * apps/web consumers and to give apps/web a home for any future web-only
 * presets without churning import sites.
 */
export {
    phaseTransition,
    micBreathing,
    buttonScalePrimary,
    buttonScaleSecondary,
} from '@vox-pop/embed-ui';
