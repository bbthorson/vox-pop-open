import { PendingScreen } from '../_pending';

/** Users — the support lookup screen (`specs/admin-dashboard.md` § 6.2). */
export default function AdminUsersPage() {
    return (
        <PendingScreen
            phase="P1"
            answers="Who is this person, what identities do they hold, what's attached to their account, and can I disable them?"
            notes={[
                'One search input, dispatched on shape: “+” → phone, “did:” → DID, “@”/bare → handle prefix, else uid.',
                'The phone branch uses the ensureUserForPhone READ path only — a search must never mint an identity as a side effect.',
                'Detail is one BFF call fanning out to identity, orgs, channels, connectors, voicemail, activity, and the creator’s canonical Antiphony posts. Each section degrades to “unavailable” on its own rather than failing the page.',
                'Phone numbers render masked (+1 ••• ••• 4821). Reveal is a separate audited action, landing in P3.',
                'Disable flips Firebase Auth’s disabled flag, requires a typed reason, and is reversible. Deletion is not offered — a half-implemented delete is worse than no button.',
            ]}
        />
    );
}
