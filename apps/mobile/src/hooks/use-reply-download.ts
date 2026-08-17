import { useCallback, useState } from 'react';
import * as Linking from 'expo-linking';
import * as inbox from '@/services/inbox';

/**
 * Download a voicemail as a named, editor-importable file.
 *
 * ## Two steps, because the URL and the authorization are separate problems
 *
 * `GET /replies/{id}/download` is bearer-authenticated and returns a URL that
 * is not: an mp3 rendition (or, failing that, the raw stored blob) behind a link
 * that carries its own credential — for the rendition, a token in the path
 * scoped to that one reply and good for five minutes. So the request goes
 * through `apiClient` like every other authenticated read, and the URL it hands
 * back is what actually gets fetched. Web does the same two-step for the same
 * reason — there, because an `<a href>` cannot carry a bearer.
 *
 * ## Why the OS fetches it, and not `expo-file-system`
 *
 * The second step hands the resolved URL to Android via `Linking.openURL`. The
 * response carries `Content-Disposition: attachment` with the filename the BFF
 * built (`show-prompt-caller.mp3`), so the system download manager saves
 * it under that name, into shared **Downloads**, with a notification and an
 * entry in Files — the place a creator (or Drive, or a DAW, or an email
 * attachment picker) can actually reach it.
 *
 * The alternative was `expo-file-system` writing the bytes ourselves. It loses
 * on every axis that matters here:
 *
 *   - `documentDirectory` is app-private sandbox storage. Nothing else on the
 *     device can open what lands there, so the file would need `expo-sharing`
 *     and a share-sheet round trip to be useful — which is a "send this
 *     somewhere" gesture, not a download.
 *   - Both are native modules absent from this app's dependencies, so they cost
 *     a new prebuild and dev-client rebuild.
 *   - We would be reimplementing progress, retry, and notification for a
 *     transfer the platform already handles.
 *
 * Fetching the bytes in-process only becomes the right answer if the app grows
 * a reason to hold the audio itself — offline playback of the archive, say — at
 * which point the download button is a different feature.
 *
 * The pending state is not cosmetic: the first download of a given recording
 * transcodes, and the route HEAD-probes the rendition before returning, so this
 * request can take seconds.
 */
export function useReplyDownload() {
    const [isPreparing, setIsPreparing] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const start = useCallback(async (replyId: string) => {
        setIsPreparing(true);
        setError(null);
        try {
            const download = await inbox.resolveDownload(replyId);
            await Linking.openURL(download.url);
        } catch (err) {
            console.error('[useReplyDownload] failed to prepare download:', err);
            setError('Could not prepare the download. Try again.');
        } finally {
            setIsPreparing(false);
        }
    }, []);

    return { start, isPreparing, error };
}
