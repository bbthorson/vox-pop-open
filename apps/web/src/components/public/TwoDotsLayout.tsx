'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { X, ArrowRight, Share2 } from 'lucide-react';
import { useTwoDotsAuth } from './TwoDotsAuthContext';
import { AuthGate } from './AuthGate';
import { MergedDotSuccess } from './MergedDotSuccess';
import { Dot } from '@/components/ui/Dot';
import { useAuth } from '@/components/auth/FirebaseAuthProvider';
import { RecaptchaVerifier } from '@/lib/firebase/client';

// No loading phase — dots render immediately on prompt pages.

interface TwoDotsLayoutProps {
  /** Content rendered inside the top (listen) dot */
  listenContent: React.ReactNode;
  /** Content rendered inside the bottom (reply) dot */
  replyContent: React.ReactNode;
  /** Prompt title displayed on the connection line */
  title: string;
  /** Optional description */
  description?: string | null;
  /** Footer content rendered below the dots section with clear separation */
  footer?: React.ReactNode;
  /** Whether a footer exists outside this component (affects dot sizing) */
  hasExternalFooter?: boolean;
  /** Whether this is running inside an off-site embed */
  isEmbed?: boolean;
  /** Creator handle for post-submission "See more" link */
  creatorHandle?: string;
  /** Creator display name for post-submission "See more" link */
  creatorDisplayName?: string;
}

// =============================================================================
// Layout sizing
// =============================================================================

// Fixed vertical space consumed by non-dot elements (px)
// Measured values — update if label/connection layout changes
// Labels now live INSIDE the dots, so no external label chrome.
const CHROME = {
  header: 56,        // AppHeader h-14 (measured)
  connection: 140,   // Connection lines (2×16) + title/desc (~80) + py-3 (24)
  footer: 92,        // Footer + border + padding (measured: 89, +3 buffer)
  padding: 56,       // Container pt-4 + pb-6 + flex gaps + breathing room
  paddingEmbed: 56,  // Container pt-6 + pb-8 + gaps (embed gets more breathing room)
} as const;

const DOT_MIN = 112;  // 7rem — minimum usable size
const DOT_MAX = 280;  // 17.5rem — lets dots fill ~70% of phone width
const DOT_AUTH = 64;   // Auth mode: dots shrink to icon size (w-16 h-16)
const DOT_MERGED_SCALE = 1.3; // Merged dot is 30% larger than individual dots

/**
 * Calculate the optimal dot diameter given viewport height.
 * Normal mode: Both dots fill available space equally, clamped to [DOT_MIN, DOT_MAX].
 * Auth mode: Fixed DOT_AUTH size — dots collapse so the keypad gets room.
 */
function calculateDotSize(viewportHeight: number, isAuthActive: boolean, hasFooter: boolean, isEmbed: boolean): number {
  if (isAuthActive) return DOT_AUTH;

  const chrome =
    (isEmbed ? 0 : CHROME.header) +
    CHROME.connection +
    (hasFooter ? CHROME.footer : 0) +
    (isEmbed ? CHROME.paddingEmbed : CHROME.padding);

  const available = viewportHeight - chrome;
  const dotSize = Math.floor(available / 2);

  return Math.max(DOT_MIN, Math.min(DOT_MAX, dotSize));
}

/**
 * TwoDotsLayout — The core visual metaphor for Vox Pop's public prompt page.
 *
 * Two dots represent two people in an async conversation:
 * - Top dot: Listen to the prompt (filled — content exists)
 * - Bottom dot: Record a reply (empty — waiting for content)
 *
 * Loading animation: dots appear horizontal (phone on hook),
 * then rotate to vertical (line is open) when content is ready.
 *
 * Auth mode: When the dial pad / auth gate is active, both dots
 * shrink to icon size (48px). The bottom dot becomes an X (cancel)
 * button, and the connection area expands to hold the keypad.
 * This gives the keypad maximum room while keeping the dots visible
 * as minimal brand anchors.
 *
 * @see CLAUDE.md "Branding: Two Dots" section for design rationale
 */
export function TwoDotsLayout({
  listenContent,
  replyContent,
  title,
  description,
  footer,
  hasExternalFooter = false,
  isEmbed = false,
  creatorHandle,
  creatorDisplayName,
}: TwoDotsLayoutProps) {
  const { authGate, bottomDotAction, recaptchaRef, setRecaptchaReady, mergeState, resetMerge } = useTwoDotsAuth();
  const { auth } = useAuth();
  const isAuthActive = authGate.isActive;
  const isMerged = mergeState !== null;
  const hasFooter = (!!footer || hasExternalFooter) && !isEmbed;

  // Dynamic dot sizing based on viewport height
  const [dotPx, setDotPx] = useState<number | null>(null);

  const recalc = useCallback(() => {
    setDotPx(calculateDotSize(window.innerHeight, isAuthActive, hasFooter, isEmbed));
  }, [isAuthActive, hasFooter, isEmbed]);

  const resizeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevHeightRef = useRef(typeof window !== 'undefined' ? window.innerHeight : 0);

  useEffect(() => {
    recalc();
    const handleResize = () => {
      if (resizeTimeoutRef.current) clearTimeout(resizeTimeoutRef.current);
      resizeTimeoutRef.current = setTimeout(() => {
        const currentHeight = window.innerHeight;
        if (Math.abs(currentHeight - prevHeightRef.current) > 80) {
          prevHeightRef.current = currentHeight;
          recalc();
        }
      }, 150);
    };
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
      if (resizeTimeoutRef.current) clearTimeout(resizeTimeoutRef.current);
    };
  }, [recalc]);

  // Eagerly initialize invisible reCAPTCHA so the Google script loads
  // while the user is listening/recording, not after they hit submit.
  // IMPORTANT: The verifier must NOT be cleared/recreated during an active
  // auth flow — doing so invalidates the verification session and causes
  // "code expired" errors when the user enters their OTP.
  useEffect(() => {
    if (isEmbed || !auth || recaptchaRef.current) return;

    const initRecaptcha = async () => {
      try {
        const verifier = new RecaptchaVerifier(auth, 'recaptcha-preload', {
          size: 'invisible',
          callback: () => { /* reCAPTCHA solved — token is valid for ~2 min */ },
          'expired-callback': () => {
            // Token expired. Do NOT clear/recreate the verifier here —
            // if the user is mid-OTP-flow, clearing the verifier invalidates
            // the verification session. Firebase SDK will request a fresh
            // token automatically on the next signInWithPhoneNumber call.
            console.warn('[reCAPTCHA] Token expired — will refresh on next use');
          },
        });
        // Explicitly render to load the Google reCAPTCHA script now.
        // Without this, signInWithPhoneNumber renders on-demand and
        // a failed/slow render causes Firebase to reject as bot traffic.
        await verifier.render();
        recaptchaRef.current = verifier;
        setRecaptchaReady(true);
      } catch (err) {
        console.error('Failed to pre-initialize reCAPTCHA:', err);
      }
    };

    initRecaptcha();

    return () => {
      try { recaptchaRef.current?.clear(); } catch { /* may already be cleared */ }
      recaptchaRef.current = null;
      setRecaptchaReady(false);
    };
  }, [auth, isEmbed, recaptchaRef, setRecaptchaReady]);

  // Use CSS fallback until JS measures viewport
  const dotStyle = dotPx
    ? { width: dotPx, height: dotPx }
    : undefined;
  const dotFallback = dotPx ? '' : 'w-52 h-52 md:w-64 md:h-64';

  const handleShare = async () => {
    const url = typeof window !== 'undefined' ? window.location.href : '';
    const shareData = { title: 'Vox Pop', text: 'Listen and respond on Vox Pop', url };
    if (navigator.share && navigator.canShare?.(shareData)) {
      try { await navigator.share(shareData); } catch { /* user cancelled */ }
    } else {
      try { await navigator.clipboard.writeText(url); } catch { /* ignore */ }
    }
  };

  return (
    <div className="relative flex flex-col items-center justify-center w-full max-w-md mx-auto px-4 py-8 flex-grow">
      {/* Share button — top-right of content area */}
      {!isEmbed && (
        <button
          onClick={handleShare}
          className="absolute top-2 right-4 p-2 rounded-full text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
          title="Share"
          aria-label="Share"
        >
          <Share2 className="h-4 w-4" />
        </button>
      )}

      {/* Invisible reCAPTCHA — pre-loaded so script is ready when auth starts */}
      {!isEmbed && <div id="recaptcha-preload" />}

      {/* Main content — two dots OR merged success dot */}
      {/* popLayout: exiting two-dots is removed from flow immediately so the
           merged success dot enters without waiting for the 300ms exit animation.
           This eliminates the brief flash of the two-dots layout after reply submission. */}
      <AnimatePresence mode="popLayout">
        {isMerged ? (
          /* MERGED STATE — single dot with success content */
          <motion.div
            key="merged"
            layout
            className="flex flex-col items-center justify-center w-full flex-grow"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.3 }}
          >
            <MergedDotSuccess
              dotSize={dotPx ? Math.min(Math.floor(dotPx * DOT_MERGED_SCALE), DOT_MAX) : 240}
              isNewUser={mergeState.isNewUser}
              creatorHandle={creatorHandle}
              creatorDisplayName={creatorDisplayName}
              onSendAnother={resetMerge}
            />
          </motion.div>
        ) : (
          /* TWO-DOT STATE — normal listen/reply layout */
          <motion.div
            key="two-dots"
            className={`flex flex-col items-center gap-0 w-full ${isAuthActive ? 'flex-grow' : ''}`}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, scale: 0.9 }}
            transition={{ duration: 0.3 }}
          >
            {/* Top dot — Listen */}
            <motion.div
              className="relative shrink-0"
              initial={{ y: 0, x: -60 }}
              animate={{ y: 0, x: 0 }}
              transition={{ type: 'spring', stiffness: 200, damping: 20, delay: 0.05 }}
            >
              <Dot variant="filled" className={dotFallback} style={dotStyle} label={!isAuthActive ? 'LISTEN' : undefined} labelPosition="top" dotSize={dotPx} layoutId="top-dot">
                {isAuthActive ? (
                  /* Auth mode: show a mini play icon or just the dot */
                  <div className="w-full h-full flex items-center justify-center opacity-60">
                    {listenContent}
                  </div>
                ) : (
                  listenContent
                )}
              </Dot>
            </motion.div>

            {/* Connection line with prompt info OR auth gate */}
            <motion.div
              className={`flex flex-col items-center py-3 w-full ${isAuthActive ? 'flex-grow justify-center' : ''}`}
              initial={{ opacity: 0, scaleY: 0 }}
              animate={{ opacity: 1, scaleY: 1 }}
              transition={{ delay: 0.3, duration: 0.4 }}
            >
              {/* Connection lines hidden in auth mode to maximize keypad space */}
              {!isAuthActive && <div className="w-px h-4 bg-border shrink-0" />}

              <AnimatePresence mode="wait">
                {isAuthActive && authGate.handlers ? (
                  <motion.div
                    key="auth"
                    initial={{ opacity: 0, scale: 0.9 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.9 }}
                    transition={{ type: 'spring', stiffness: 300, damping: 25 }}
                    className="py-2 w-full flex items-center justify-center"
                  >
                    <AuthGate
                      onAuthenticated={authGate.handlers.onAuthenticated}
                      onCancel={authGate.handlers.onCancel}
                      isEmbed={isEmbed}
                    />
                  </motion.div>
                ) : (
                  <motion.div
                    key="info"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    className="text-center py-2 px-2 max-w-full overflow-hidden"
                  >
                    <h1 className="text-lg font-bold font-heading leading-tight line-clamp-2">
                      {title}
                    </h1>
                    {description && (
                      <p className="text-sm text-muted-foreground mt-1 leading-snug line-clamp-2">
                        {description}
                      </p>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>

              {!isAuthActive && <div className="w-px h-4 bg-border shrink-0" />}
            </motion.div>

            {/* Bottom dot — Reply (or X cancel in auth mode) */}
            <motion.div
              className="relative shrink-0"
              initial={{ y: 0, x: 60 }}
              animate={{ y: 0, x: 0 }}
              transition={{ type: 'spring', stiffness: 200, damping: 20, delay: 0.1 }}
            >
              {isAuthActive && (bottomDotAction || authGate.handlers) ? (
                /* Auth mode: bottom dot is cancel (X) or dial (Phone) */
                <Dot variant={bottomDotAction?.mode === 'dial' ? 'filled' : 'empty'} style={dotStyle} layoutId="bottom-dot">
                  <button
                    onClick={bottomDotAction?.onTrigger ?? authGate.handlers?.onCancel}
                    className={`w-full h-full flex items-center justify-center rounded-full transition-colors ${bottomDotAction?.mode === 'dial' ? 'bg-primary hover:bg-primary/90' : 'hover:bg-accent/50'}`}
                    aria-label={bottomDotAction?.mode === 'dial' ? 'Send verification code' : 'Cancel authentication'}
                  >
                    {bottomDotAction?.mode === 'dial' ? (
                      <ArrowRight className="h-6 w-6 text-primary-foreground" />
                    ) : (
                      <X className="h-6 w-6 text-muted-foreground" />
                    )}
                  </button>
                </Dot>
              ) : (
                <Dot variant="empty" className={dotFallback} style={dotStyle} label="REPLY" dotSize={dotPx} layoutId="bottom-dot">
                  {replyContent}
                </Dot>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Footer — clearly separated from the dots (hidden in merged state) */}
      {footer && !isMerged && (
        <motion.div
          className="mt-6 pt-4 border-t border-border/50 w-full shrink-0"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.6 }}
        >
          {footer}
        </motion.div>
      )}
    </div>
  );
}

