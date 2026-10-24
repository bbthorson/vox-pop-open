'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

// The Web Speech API isn't in lib.dom.d.ts. Define just enough to use safely.
interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: { transcript: string };
}
interface SpeechRecognitionEventLike extends Event {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}
interface SpeechRecognitionErrorEventLike extends Event {
  error: string;
  message?: string;
}
interface SpeechRecognitionLike extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: ((e: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

declare global {
  interface Window {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  }
}

interface UseSpeechRecognitionOptions {
  /** Fires once after `stop()` has been called and the engine has emitted its
   *  final transcript. Receives the accumulated finalized text (interim
   *  fragments excluded). */
  onFinal?: (transcript: string) => void;
  /** BCP-47 language tag. Defaults to 'en-US'. */
  language?: string;
}

interface UseSpeechRecognitionState {
  /** Whether the browser exposes a usable SpeechRecognition implementation. */
  supported: boolean;
  /** True between `start()` and the engine's `end` event. */
  isListening: boolean;
  /** Latest non-finalized transcript fragment (the in-progress utterance). */
  interim: string;
  start: () => void;
  stop: () => void;
}

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

export function useSpeechRecognition(options?: UseSpeechRecognitionOptions): UseSpeechRecognitionState {
  const { onFinal, language = 'en-US' } = options ?? {};

  const [supported] = useState<boolean>(() => getSpeechRecognitionCtor() !== null);
  const [isListening, setIsListening] = useState(false);
  const [interim, setInterim] = useState('');

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const finalAccumRef = useRef<string>('');
  // Track which finalized results we've already consumed across `onresult` calls
  // so we don't double-count when the engine emits cumulative results arrays.
  const consumedFinalIndexRef = useRef<number>(0);
  // Keep onFinal in a ref so the engine's `onend` always invokes the latest
  // callback without us having to recreate the recognition instance.
  const onFinalRef = useRef(onFinal);
  useEffect(() => {
    onFinalRef.current = onFinal;
  }, [onFinal]);

  // Lazily build the recognition instance the first time start() is called.
  const ensureRecognition = useCallback((): SpeechRecognitionLike | null => {
    if (recognitionRef.current) return recognitionRef.current;
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return null;

    const recognition = new Ctor();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = language;

    recognition.onstart = () => setIsListening(true);

    recognition.onresult = (event) => {
      let interimFragment = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const transcript = result[0].transcript;
        if (result.isFinal) {
          if (i >= consumedFinalIndexRef.current) {
            finalAccumRef.current = (finalAccumRef.current + ' ' + transcript).trim();
            consumedFinalIndexRef.current = i + 1;
          }
        } else {
          interimFragment += transcript;
        }
      }
      setInterim(interimFragment);
    };

    recognition.onerror = (event) => {
      // 'no-speech', 'audio-capture', 'aborted', 'network', etc. We don't
      // surface these — the audio recorder is the source of truth, STT is
      // best-effort. Log for debugging.
      console.warn('[useSpeechRecognition] error:', event.error, event.message);
    };

    recognition.onend = () => {
      setIsListening(false);
      setInterim('');
      const transcript = finalAccumRef.current.trim();
      finalAccumRef.current = '';
      consumedFinalIndexRef.current = 0;
      if (transcript) onFinalRef.current?.(transcript);
    };

    recognitionRef.current = recognition;
    return recognition;
  }, [language]);

  const start = useCallback(() => {
    const recognition = ensureRecognition();
    if (!recognition) return;
    finalAccumRef.current = '';
    consumedFinalIndexRef.current = 0;
    setInterim('');
    try {
      recognition.start();
    } catch {
      // `start()` throws if called while already listening — safe to ignore.
    }
  }, [ensureRecognition]);

  const stop = useCallback(() => {
    const recognition = recognitionRef.current;
    if (!recognition) return;
    try {
      recognition.stop();
    } catch {
      // No-op if already stopped.
    }
  }, []);

  // Cleanup: abort on unmount so a lingering recognition doesn't survive.
  useEffect(() => {
    return () => {
      const recognition = recognitionRef.current;
      if (!recognition) return;
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      recognition.onstart = null;
      try { recognition.abort(); } catch { /* ignore */ }
      recognitionRef.current = null;
    };
  }, []);

  return { supported, isListening, interim, start, stop };
}
