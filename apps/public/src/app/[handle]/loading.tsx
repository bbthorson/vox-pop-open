/**
 * Loading skeleton for the creator profile.
 *
 * Both public routes are `revalidate = 60` ISR, so roughly one visitor per path
 * per minute pays the full RSC → BFF → Antiphony round-trip. Without a
 * boundary that visitor waits on a blank document; this holds the editorial
 * layout's shape (identity rail + prompt stream) so the page assembles rather
 * than appearing.
 *
 * Mirrors PublicProfile's grid exactly — same `max-w-editorial`, same
 * `1fr/2fr` split, same gaps — so nothing shifts when the real content lands.
 */
export default function ProfileLoading() {
  return (
    <div
      className="w-full max-w-editorial mx-auto px-6 py-10 md:py-14"
      // The skeleton is decoration; the real page announces itself when it
      // arrives. Without this a screen reader reads out the placeholder tree.
      aria-hidden="true"
    >
      <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-10 md:gap-16">
        {/* Identity rail */}
        <div className="flex flex-col items-center md:items-start gap-5">
          <div className="h-40 w-40 rounded-full bg-surface-sunken animate-pulse" />
          <div className="flex w-full flex-col items-center md:items-start gap-2">
            <div className="h-3 w-24 rounded bg-surface-sunken animate-pulse" />
            <div className="h-8 w-48 rounded bg-surface-sunken animate-pulse" />
            <div className="mt-2 h-4 w-full max-w-[16rem] rounded bg-surface-sunken animate-pulse" />
            <div className="h-4 w-3/4 max-w-[12rem] rounded bg-surface-sunken animate-pulse" />
          </div>
        </div>

        {/* Prompt stream */}
        <div className="flex flex-col gap-6">
          <div className="flex items-baseline justify-between">
            <div className="h-6 w-32 rounded bg-surface-sunken animate-pulse" />
            <div className="h-3 w-16 rounded bg-surface-sunken animate-pulse" />
          </div>
          <div className="h-px w-full bg-rule/60" />
          {/* One featured card then two compact ones — the real hierarchy. */}
          <div className="rounded-2xl border border-rule/60 bg-surface-raised p-6 md:p-8">
            <div className="h-3 w-20 rounded bg-surface-sunken animate-pulse" />
            <div className="mt-3 h-7 w-3/4 rounded bg-surface-sunken animate-pulse" />
            <div className="mt-3 h-4 w-full rounded bg-surface-sunken animate-pulse" />
            <div className="mt-2 h-4 w-2/3 rounded bg-surface-sunken animate-pulse" />
          </div>
          {[0, 1].map((i) => (
            <div key={i} className="rounded-2xl border border-rule/60 bg-surface-raised p-5">
              <div className="h-5 w-2/3 rounded bg-surface-sunken animate-pulse" />
              <div className="mt-3 h-4 w-full rounded bg-surface-sunken animate-pulse" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
