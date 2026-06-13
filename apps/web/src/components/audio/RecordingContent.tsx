// RecordingContent now lives in @vox-pop/embed-ui alongside its siblings
// (ListenDot, ReplyDot). This re-export keeps the local path stable for
// any apps/web imports that haven't migrated to the package import yet.
export { RecordingContent, type RecordPhase } from '@vox-pop/embed-ui';
