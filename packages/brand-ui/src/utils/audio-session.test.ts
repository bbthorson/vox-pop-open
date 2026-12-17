import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  setAudioSessionType,
  claimPlayback,
  releasePlayback,
  stopActivePlayback,
} from './audio-session';

describe('setAudioSessionType', () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'audioSession');
  });

  it('sets the category where WebKit exposes navigator.audioSession', () => {
    const session = { type: 'auto' };
    Object.defineProperty(navigator, 'audioSession', { value: session, configurable: true });
    setAudioSessionType('playback');
    expect(session.type).toBe('playback');
    setAudioSessionType('play-and-record');
    expect(session.type).toBe('play-and-record');
  });

  it('is a no-op where the API is missing', () => {
    expect('audioSession' in navigator).toBe(false);
    expect(() => setAudioSessionType('playback')).not.toThrow();
  });

  it('swallows a setter that rejects the category', () => {
    const session = {
      get type() {
        return 'auto';
      },
      set type(_: string) {
        throw new TypeError('unsupported');
      },
    };
    Object.defineProperty(navigator, 'audioSession', { value: session, configurable: true });
    expect(() => setAudioSessionType('playback')).not.toThrow();
  });
});

describe('playback coordinator', () => {
  afterEach(() => {
    stopActivePlayback();
  });

  it('stops the previous player when a new player claims playback', () => {
    const stopFirst = vi.fn();
    const stopSecond = vi.fn();

    claimPlayback(stopFirst);
    expect(stopFirst).not.toHaveBeenCalled();

    claimPlayback(stopSecond);
    expect(stopFirst).toHaveBeenCalledTimes(1);
    expect(stopSecond).not.toHaveBeenCalled();
  });

  it('ignores stale releasePlayback tokens', () => {
    const stopFirst = vi.fn();
    const stopSecond = vi.fn();

    const firstToken = claimPlayback(stopFirst);
    claimPlayback(stopSecond);

    // Releasing the first (already superseded) token must not clear the second owner.
    releasePlayback(firstToken);
    stopActivePlayback();
    expect(stopSecond).toHaveBeenCalledTimes(1);
  });

  it('does not call stop if the active player already released', () => {
    const stopFirst = vi.fn();
    const token = claimPlayback(stopFirst);
    releasePlayback(token);

    stopActivePlayback();
    expect(stopFirst).not.toHaveBeenCalled();
  });
});
