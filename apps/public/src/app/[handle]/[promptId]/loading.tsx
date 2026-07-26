/**
 * Loading skeleton for the reply-capture page.
 *
 * This route awaits two BFF calls before it can render anything (the prompt and
 * the handle resolution), and at `revalidate = 60` one visitor per minute pays
 * that in full. Holds the dot-pair silhouette so the highest-value page in the
 * product doesn't open as a blank viewport.
 *
 * Dot sizing repeats PublicPrompt's `clamp()` values verbatim — including the
 * `dvh`-on-mobile / `dvmin`-on-desktop split — so the real dots land exactly
 * where the placeholders were. See the reasoning in PublicPrompt.tsx.
 */
const DOT_SIZE = 'size-[clamp(10rem,24dvh,15rem)] md:size-[clamp(12rem,22dvmin,18rem)]';

export default function PromptLoading() {
  return (
    <div
      className="relative flex flex-col items-center justify-center w-full flex-1 min-h-0 px-6 py-4 md:py-8"
      aria-hidden="true"
    >
      <div className="w-full max-w-editorial mx-auto flex flex-col items-center">
        {/* Stacked on mobile, side-by-side on md+ — DotPair's `responsive`
            orientation. */}
        <div className="flex w-full flex-col items-center gap-4 md:flex-row md:justify-center md:gap-10">
          <div className={`${DOT_SIZE} shrink-0 rounded-full bg-surface-sunken animate-pulse`} />

          <div className="flex flex-col items-center gap-3 py-1 md:max-w-sm">
            {/* Byline, title, lede */}
            <div className="h-6 w-40 rounded-full bg-surface-sunken animate-pulse" />
            <div className="h-8 w-64 max-w-full rounded bg-surface-sunken animate-pulse" />
            <div className="h-4 w-52 max-w-full rounded bg-surface-sunken animate-pulse" />
          </div>

          <div
            className={`${DOT_SIZE} shrink-0 rounded-full border-2 border-rule/60 animate-pulse`}
          />
        </div>
      </div>
    </div>
  );
}
