import { apiClient } from '../lib/api-client';
import { unwrapEnvelope } from '../lib/envelope';

// Endpoint returns `{ success: true, data: { audioUrl } }` post envelope-Phase-2.
// `postMultipart` returns the raw body (we don't have a *Data multipart
// variant yet); unwrap manually.
interface UploadEnvelope {
    success: boolean;
    data: { audioUrl: string };
}

export const storageService = {
    /** Upload an audio file from a local URI to the server. Returns the public URL. */
    async uploadAudio(localUri: string): Promise<string> {
        const response = await fetch(localUri);
        const blob = await response.blob();

        const formData = new FormData();
        formData.append('file', {
            uri: localUri,
            type: 'audio/m4a',
            name: 'recording.m4a',
        } as unknown as Blob);

        const raw = await apiClient.postMultipart<UploadEnvelope>('/audio/upload', formData);
        const { audioUrl } = unwrapEnvelope<{ audioUrl: string }>(raw);
        return audioUrl;
    },
};
