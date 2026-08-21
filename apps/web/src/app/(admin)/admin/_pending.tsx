/**
 * The shared body of a console screen whose phase has not landed
 * (`specs/admin-dashboard.md` § 13).
 *
 * These screens exist now rather than later for one reason: the nav is the
 * console's map, and a map with four dead links teaches an operator to distrust
 * it. A page that states which phase owns the screen, and what it will answer,
 * is honest chrome — not a stub apologising for itself.
 *
 * Prefixed `_` so Next treats the folder/file as private and does not route it.
 */
export function PendingScreen({
    phase,
    answers,
    notes,
}: {
    /** The spec phase that builds this screen — "P1", "P2", "P3". */
    phase: string;
    /** The question this screen exists to answer, verbatim from § 2. */
    answers: string;
    /** What is already decided about how it will work. */
    notes: string[];
}) {
    return (
        <div className="max-w-2xl space-y-4">
            <div className="inline-flex items-center rounded-full border border-border px-2.5 py-0.5 text-xs uppercase tracking-wide text-muted-foreground">
                {phase} — not built yet
            </div>
            <p className="text-sm text-foreground">{answers}</p>
            <ul className="space-y-1.5 text-sm text-muted-foreground">
                {notes.map((note) => (
                    <li key={note} className="flex gap-2">
                        <span aria-hidden>·</span>
                        <span>{note}</span>
                    </li>
                ))}
            </ul>
            <p className="text-xs text-muted-foreground">
                The BFF route behind this screen is already mounted and gated; it answers 501
                until the phase lands.
            </p>
        </div>
    );
}
