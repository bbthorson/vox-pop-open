// Chrome Prompt API (window.LanguageModel) — feature-detected, fail-soft.
// When the API is unavailable (Firefox, Safari, older Chrome, missing Gemini
// Nano download), this helper returns null and the caller leaves the title
// blank. We deliberately don't fall back to a server-side LLM here: the
// product decision is "use on-device AI if present, otherwise let the user
// write the title themselves."

interface LanguageModelSession {
  prompt(input: string, options?: { signal?: AbortSignal }): Promise<string>;
  destroy(): void;
}
interface LanguageModelStatic {
  availability(options?: unknown): Promise<'available' | 'downloadable' | 'downloading' | 'unavailable'>;
  create(options?: unknown): Promise<LanguageModelSession>;
}

declare global {
  interface Window {
    LanguageModel?: LanguageModelStatic;
  }
}

const TITLE_MAX_CHARS = 100;
const TRANSCRIPT_MAX_CHARS = 2000;

export async function generatePromptTitle(
  transcript: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const text = transcript.trim();
  if (!text || typeof window === 'undefined' || !window.LanguageModel) return null;

  try {
    const availability = await window.LanguageModel.availability({
      expectedInputs: [{ type: 'text', languages: ['en'] }],
      expectedOutputs: [{ type: 'text', languages: ['en'] }],
    });
    // 'downloadable' and 'downloading' mean the model isn't ready yet — skip
    // rather than block the user on a multi-GB download triggered by their
    // first prompt recording.
    if (availability !== 'available') return null;

    const session = await window.LanguageModel.create({
      expectedInputs: [{ type: 'text', languages: ['en'] }],
      expectedOutputs: [{ type: 'text', languages: ['en'] }],
    });
    try {
      const instruction = [
        'You are titling an audio prompt from a podcast creator who wants their audience to respond.',
        'Summarize the transcript below into a concise question-style title.',
        'Constraints: under 60 characters, no surrounding quotes, no trailing period, no preamble like "Title:".',
        '',
        `Transcript: ${text.slice(0, TRANSCRIPT_MAX_CHARS)}`,
      ].join('\n');

      const result = await session.prompt(instruction, signal ? { signal } : undefined);
      return sanitizeTitle(result);
    } finally {
      session.destroy();
    }
  } catch (err) {
    if ((err as { name?: string }).name === 'AbortError') return null;
    console.warn('[generatePromptTitle] failed:', err);
    return null;
  }
}

function sanitizeTitle(raw: string): string | null {
  let t = raw.trim();
  // Strip a leading "Title:" / "Here's a title:" preamble if the model ignores instructions.
  t = t.replace(/^["'`]+|["'`]+$/g, '');
  t = t.replace(/^(title|here(?:'s| is)? (?:a )?(?:title|suggestion))[:\s-]+/i, '').trim();
  t = t.replace(/[.!?]+$/g, '').trim();
  if (!t) return null;
  if (t.length > TITLE_MAX_CHARS) t = t.slice(0, TITLE_MAX_CHARS).trim();
  return t;
}
