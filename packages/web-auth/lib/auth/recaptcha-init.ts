/**
 * Shared reCAPTCHA initializer for phone-OTP flows.
 *
 * Two consumers today:
 *   - `EditorialPublicPrompt` preloads on mount (perf — Google script
 *     starts loading before the user opens the auth sheet).
 *   - `AuthGate.handleDial` calls this as a lazy-init fallback if the
 *     preload hasn't completed by the time the user submits their
 *     phone number. Without that fallback, fast users (or users
 *     coming back from an embed-redirect handoff that opens the sheet
 *     on mount) hit a "Authentication not ready" error — Bug 1 from
 *     `specs/drafts/post-roadmap-followups.md`.
 *
 * The element ID defaults to `recaptcha-preload`, which is rendered
 * unconditionally by `EditorialPublicPrompt`. Pass an explicit ID
 * for surfaces that need a different container.
 *
 * NOTE (reCAPTCHA Enterprise): the project activates reCAPTCHA Enterprise
 * for phone auth via `initializeRecaptchaConfig(auth)` in
 * `lib/firebase/client.ts`, while this helper constructs a *v2*
 * `RecaptchaVerifier`. With SDK v12 that pairing is normally fine (the
 * verifier defers to the active Enterprise config). But if a "Send code
 * succeeds, no SMS" report coincides with `recaptchaEnterpriseReady ===
 * false` (logged by the send path) OR the Firebase console shows zero
 * Enterprise assessments, this v2/Enterprise split is the next thing to
 * reconcile — do NOT change it blindly; verify against the console first.
 */

import type { Auth } from 'firebase/auth';
import { RecaptchaVerifier } from '@vox-pop/web-auth/lib/firebase/client';

export const DEFAULT_RECAPTCHA_CONTAINER_ID = 'recaptcha-preload';

/**
 * Construct + render an invisible RecaptchaVerifier against the given
 * DOM container. Resolves to the rendered verifier on success.
 *
 * If the container element is missing from the DOM at call time, a
 * hidden one is created and appended to `document.body`. This makes
 * the helper safe to call from contexts that don't render the preload
 * div (AuthGate used outside `EditorialPublicPrompt`, a future
 * refactor that moves the preload mount, etc.). Without this fallback
 * Firebase throws an opaque DOM error and the user sees
 * "Authentication not ready" — the very bug this helper exists to
 * prevent (per Gemini review on PR #515).
 *
 * Errors otherwise propagate to the caller — Firebase throws on
 * misconfigured domains, missing site keys, and a few other
 * surfaceable conditions. The caller is responsible for showing a
 * user-facing message.
 */
export async function initRecaptchaVerifier(
    auth: Auth,
    containerId: string = DEFAULT_RECAPTCHA_CONTAINER_ID,
): Promise<RecaptchaVerifier> {
    if (typeof document !== 'undefined' && !document.getElementById(containerId)) {
        // Render-target fallback. Hidden so the bare div doesn't affect
        // layout; the invisible reCAPTCHA badge positions itself
        // (typically bottom-right) once rendered.
        const container = document.createElement('div');
        container.id = containerId;
        container.style.display = 'none';
        document.body.appendChild(container);
    }

    const verifier = new RecaptchaVerifier(auth, containerId, {
        size: 'invisible',
        callback: () => {
            // Solved — Firebase consumes this in signInWithPhoneNumber.
        },
        'expired-callback': () => {
            // Do NOT recreate — Firebase fetches a fresh token on next use.
        },
    });
    await verifier.render();
    return verifier;
}
