'use client';

import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Check, UserPlus } from 'lucide-react';
import { Dot } from '@/components/ui/Dot';
import Link from 'next/link';

interface MergedDotSuccessProps {
    /** Size of the merged dot in pixels */
    dotSize: number;
    /** Whether the user authenticated during this session */
    isNewUser: boolean;
    /** Creator handle for "See more" link */
    creatorHandle?: string;
    /** Creator display name for "See more" link */
    creatorDisplayName?: string;
    /** Called when "Send another" is clicked */
    onSendAnother: () => void;
}

/**
 * MergedDotSuccess — Content shown after the two dots merge on successful reply.
 *
 * Shows a brief checkmark success animation, then transitions to a CTA:
 * - New users: "Create your profile" button
 * - Returning users: "Reply sent" confirmation
 *
 * Below the dot: link to the creator's profile page.
 */
export function MergedDotSuccess({
    dotSize,
    isNewUser,
    creatorHandle,
    creatorDisplayName,
    onSendAnother,
}: MergedDotSuccessProps) {
    const [showCta, setShowCta] = useState(false);

    // Transition from checkmark to CTA after a brief delay
    useEffect(() => {
        const timer = setTimeout(() => setShowCta(true), 1500);
        return () => clearTimeout(timer);
    }, []);

    const creatorName = creatorDisplayName || (creatorHandle ? `@${creatorHandle}` : null);

    return (
        <motion.div
            className="flex flex-col items-center gap-4"
            initial={{ scale: 0.3, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ type: 'spring', stiffness: 200, damping: 22, delay: 0.15 }}
        >
            {/* Merged dot */}
            <Dot
                variant="filled"
                style={{ width: dotSize, height: dotSize }}
            >
                <AnimatePresence mode="wait">
                    {!showCta ? (
                        /* Phase 1: Checkmark success */
                        <motion.div
                            key="checkmark"
                            className="flex flex-col items-center gap-2"
                            initial={{ opacity: 0, scale: 0.5 }}
                            animate={{ opacity: 1, scale: 1 }}
                            exit={{ opacity: 0, scale: 0.8 }}
                            transition={{ type: 'spring', stiffness: 300, damping: 20 }}
                        >
                            <div className="w-16 h-16 rounded-full bg-success/20 flex items-center justify-center">
                                <Check className="h-8 w-8 text-success" />
                            </div>
                            <span className="text-sm font-medium text-foreground">Sent!</span>
                        </motion.div>
                    ) : (
                        /* Phase 2: CTA */
                        <motion.div
                            key="cta"
                            className="flex flex-col items-center gap-3 px-4"
                            initial={{ opacity: 0, y: 8 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{ duration: 0.3 }}
                        >
                            {isNewUser ? (
                                <>
                                    <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center">
                                        <UserPlus className="h-5 w-5 text-primary" />
                                    </div>
                                    <p className="text-sm text-muted-foreground text-center leading-snug">
                                        Want to ask your own questions?
                                    </p>
                                    <Link
                                        href="/settings"
                                        className="px-5 py-2 rounded-full bg-primary text-primary-foreground text-sm font-medium shadow-md hover:bg-primary/90 transition-colors"
                                    >
                                        Create your profile
                                    </Link>
                                </>
                            ) : (
                                <>
                                    <div className="w-12 h-12 rounded-full bg-success/20 flex items-center justify-center">
                                        <Check className="h-6 w-6 text-success" />
                                    </div>
                                    <span className="text-sm font-medium text-foreground">Reply sent</span>
                                </>
                            )}
                            <button
                                onClick={onSendAnother}
                                className="text-xs text-primary hover:underline mt-1"
                            >
                                Send another reply
                            </button>
                        </motion.div>
                    )}
                </AnimatePresence>
            </Dot>

            {/* "See more from @handle" link */}
            {creatorHandle && (
                <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ delay: 0.4 }}
                >
                    <Link
                        href={`/@${creatorHandle}`}
                        className="text-sm text-muted-foreground hover:text-foreground transition-colors"
                    >
                        See more from {creatorName}
                    </Link>
                </motion.div>
            )}
        </motion.div>
    );
}
