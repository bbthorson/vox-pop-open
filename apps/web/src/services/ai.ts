/**
 * @proprietary Tier 2 — Requires Google Vertex AI (GCLOUD_PROJECT env var).
 * Not part of the open-source core. See FEATURES.md for tier details.
 */
import { VertexAI } from '@google-cloud/vertexai';
import logger from '@/lib/logger';

const project = process.env.GCLOUD_PROJECT || process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
if (!project) throw new Error('GCLOUD_PROJECT or NEXT_PUBLIC_FIREBASE_PROJECT_ID must be set');
const location = 'us-central1';

const vertexAI = new VertexAI({ project, location });

export class AIService {
    private model = vertexAI.getGenerativeModel({ model: 'gemini-1.5-flash' });

    async summarizeText(text: string): Promise<string> {
        try {
            const prompt = `Summarize the following text concisely in one or two sentences:\n\n${text}`;
            const result = await this.model.generateContent(prompt);
            const response = await result.response;
            const output = response.candidates?.[0]?.content?.parts?.[0]?.text;
            return output?.trim() || 'Summary unavailable.';
        } catch (error) {
            logger.error('Error generating summary:', error);
            throw new Error('Failed to generate summary.');
        }
    }

    async transcribeAudio(audioUrl: string): Promise<string> {
        try {
            logger.info(`[AIService] Transcribing audio from: ${audioUrl}`);
            const audioResponse = await fetch(audioUrl);
            if (!audioResponse.ok) {
                throw new Error(`Failed to fetch audio: ${audioResponse.statusText}`);
            }
            const audioBuffer = await audioResponse.arrayBuffer();
            const base64Audio = Buffer.from(audioBuffer).toString('base64');

            const result = await this.model.generateContent({
                contents: [{
                    role: 'user',
                    parts: [
                        {
                            inlineData: {
                                mimeType: 'audio/webm',
                                data: base64Audio,
                            },
                        },
                        { text: 'Transcribe this audio message accurately. Just return the text. No conversational filler or formatting.' },
                    ],
                }],
            });

            const response = await result.response;
            const text = response.candidates?.[0]?.content?.parts?.[0]?.text;
            logger.info(`[AIService] Transcription complete: ${text?.substring(0, 50)}...`);
            return text?.trim() || '';
        } catch (error) {
            logger.error('Error during transcription:', error);
            throw new Error('Failed to transcribe audio.');
        }
    }
}

export const aiService = new AIService();
