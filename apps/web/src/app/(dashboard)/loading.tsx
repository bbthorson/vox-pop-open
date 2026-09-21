import { WorkspaceLayout } from "@/components/layout/WorkspaceLayout";
import { ListPaneSkeleton, DetailPaneSkeleton } from "@/components/layout/PaneSkeleton";

/**
 * Global loading state for the dashboard route group.
 * Matches the 2-pane shell every dashboard tab now uses.
 *
 * The panes themselves live in `PaneSkeleton` so their geometry is derived from
 * the real `PanelHeader` rather than copied — see that file's header for the
 * drift this closed (July audit C1).
 *
 * No title: this covers every tab in the group, so the route does not yet know
 * whether the panel above the list says Inbox, Prompts or People.
 */
export default function Loading() {
  return (
    <WorkspaceLayout
      activeMobilePane="list"
      listPane={<ListPaneSkeleton />}
      detailPane={<DetailPaneSkeleton />}
    />
  );
}
