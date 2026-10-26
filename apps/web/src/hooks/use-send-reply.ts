'use client';

import { useCallback, useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import type { AudioEmbed } from 'shared/types/audio';

/**
 * Send a recorded reply to someone else's prompt, as the signed-in creator
 * (`specs/drafts/relationship-prompt-depth.md` § 8). The same two BFF calls the
 * public capture page makes, from the dashboard session instead of a phone
 * sign-in, so the reply is attributed to the creator's own account:
 *
 *  1. `POST /audio/upload` with `parentPostId`, which stores the audio in the
 *     prompt's private reply space (Antiphony fixes a blob's visibility at its
 *     first upload, so it has to land there now).
 *  2. `POST /replies`, embedding the blob ref the upload returned.
 *
 * **One idempotency key per recording.** A retry after a failure re-sends the
 * same take under the same key, so a request that did land but whose response
 * was lost does not post the reply twice. A new recording gets a new key.
 *
 * Only prompts can be replied to: the BFF refuses a reply parent (403
 * `reply_to_reply_not_supported`), and nothing here offers one.
 */
export function useSendReply(promptId: string) {
    const authenticatedApi = useAuthenticatedApi();
    const queryClient = useQueryClient();
    const keys = useRef(new WeakMap<Blob, string>());

    const keyFor = useCallback((blob: Blob) => {
        let key = keys.current.get(blob);
        if (!key) {
            key = crypto.randomUUID();
            keys.current.set(blob, key);
        }
        return key;
    }, []);

    return useMutation({
        mutationFn: async (recording: Blob) => {
            const { uploadAudioViaBff } = await import('@vox-pop/bff-client/upload-audio');
            const type = recording.type || 'audio/webm';
            const ext = type.includes('mp4') || type.includes('m4a') ? 'm4a' : 'webm';
            const audio = await uploadAudioViaBff(recording, authenticatedApi.raw, `reply.${ext}`, {
                parentPostId: promptId,
            });
            const embed: AudioEmbed = { $type: 'dev.antiphony.embed.audio', audio };
            return authenticatedApi.postData<{ postId: string }>(
                '/replies',
                { parentPostId: promptId, text: '', embed },
                { headers: { 'Idempotency-Key': keyFor(recording) } },
            );
        },
        onSuccess: () => {
            // The prompt's reply count moved; refetch wherever it is shown.
            void queryClient.invalidateQueries({ queryKey: ['person-prompt', promptId] });
            void queryClient.invalidateQueries({ queryKey: ['person-prompts'] });
        },
    });
}
