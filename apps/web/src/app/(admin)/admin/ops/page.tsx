import { PendingScreen } from '../_pending';

/** Ops — two buttons, and they stay two (`specs/admin-dashboard.md` § 6.4). */
export default function AdminOpsPage() {
    return (
        <PendingScreen
            phase="P3"
            answers="Run the enrichment sweep by hand; re-run enrichment for one stuck reply."
            notes={[
                'Both handlers call their libraries in-process (runEnrichmentSweep, runReplyEnrichment) — never an HTTP round trip to /api/v1/system/*, which would put SYSTEM_AUTH_TOKEN on a user-triggered path.',
                'The sweep renders its counts verbatim (examined / scored / stillPending / durationMs); those counts are already the operator-facing artifact it was built to produce.',
                'Both are idempotent, so a double-click is wasteful rather than harmful, and both are audited with their results.',
                'Nothing else goes here. This screen accretes buttons and needs to stay boring.',
            ]}
        />
    );
}
