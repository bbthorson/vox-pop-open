import { PendingScreen } from '../_pending';

/** Audit — the log of what staff did (`specs/admin-dashboard.md` § 7). */
export default function AdminAuditPage() {
    return (
        <PendingScreen
            phase="P1"
            answers="What did staff do in here, and when?"
            notes={[
                'Lands WITH the first working mutation, never after it — a mutation shipped before its audit trail is unattributable forever, and no later phase can go back and record it.',
                'Every mutation writes one admin_audit document BEFORE returning, in the same handler. A failed audit write fails the action.',
                'Append-only: no update or delete path exists, in code or in firestore.rules.',
                'The actor is the verified DID, not a uid — so a master-account action is legibly a break-glass action rather than an anonymous one.',
                'Reads are unaudited except PII reveals; auditing every GET produces a log nobody reads.',
            ]}
        />
    );
}
