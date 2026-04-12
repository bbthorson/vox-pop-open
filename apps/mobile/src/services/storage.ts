import { apiClient } from '../lib/api-client';

interface UploadResponse {
    audioUrl: string;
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

        const result = await apiClient.postMultipart<UploadResponse>('/uploads/audio', formData);
        return result.audioUrl;
    },
};
