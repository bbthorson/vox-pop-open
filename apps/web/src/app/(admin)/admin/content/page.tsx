import { PendingScreen } from '../_pending';

/** Content — recent posts and takedown (`specs/admin-dashboard.md` §§ 6.3, 8). */
export default function AdminContentPage() {
    return (
        <PendingScreen
            phase="P2"
            answers="What was posted recently, and can I take something down?"
            notes={[
                'The list is driven from the app layer (prompt_app_state, enrichments/replies/items), not from Antiphony — “the last 50 things, approximately” at 1% of the cost of a canonical feed read.',
                'Canonical fields hydrate per page in batches of ≤50, never in a loop.',
                'Takedown is an app-layer visibility flag, not a delete, and not a canonical mutation. It is reversible — the property that matters most for a one-person moderation team.',
                'The UI must say what the flag does, in words, at the point of action: hidden from Vox Pop surfaces; a published prompt may still be visible on the AT Protocol network.',
                'This is the largest phase because it touches the read paths — the composition layer has to start honoring moderation.hidden everywhere except here.',
            ]}
        />
    );
}
