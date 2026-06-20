'use client';

import { motion } from 'framer-motion';
import { cn } from '../../lib/utils';

interface IllustrationProps {
    className?: string;
}

/**
 * Friendly microphone illustration for empty inbox states.
 * Uses brand coral color with subtle animation.
 */
export function MicrophoneIllustration({ className }: IllustrationProps) {
    return (
        <motion.svg
            className={cn("text-primary", className)}
            width="120"
            height="120"
            viewBox="0 0 120 120"
            fill="none"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5 }}
        >
            {/* Microphone body */}
            <motion.rect
                x="45"
                y="25"
                width="30"
                height="50"
                rx="15"
                fill="currentColor"
                initial={{ scaleY: 0, originY: 1 }}
                animate={{ scaleY: 1 }}
                transition={{ delay: 0.2, type: "spring", stiffness: 200 }}
            />

            {/* Microphone grille lines */}
            {[0, 1, 2, 3, 4].map((i) => (
                <motion.line
                    key={i}
                    x1="50"
                    y1={35 + i * 8}
                    x2="70"
                    y2={35 + i * 8}
                    stroke="hsl(var(--primary-foreground))"
                    strokeWidth="2"
                    strokeLinecap="round"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 0.3 }}
                    transition={{ delay: 0.4 + i * 0.05 }}
                />
            ))}

            {/* Sound waves */}
            {[1, 2, 3].map((i) => (
                <motion.path
                    key={i}
                    d={`M${80 + i * 10} 40 Q ${88 + i * 10} 50 ${80 + i * 10} 60`}
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    fill="none"
                    initial={{ pathLength: 0, opacity: 0 }}
                    animate={{ pathLength: 1, opacity: 0.7 - i * 0.2 }}
                    transition={{ delay: 0.5 + i * 0.1, duration: 0.4 }}
                />
            ))}

            {/* Stand arc */}
            <motion.path
                d="M35 75 Q35 85 45 85 L75 85 Q85 85 85 75"
                stroke="hsl(var(--muted-foreground))"
                strokeWidth="3"
                strokeLinecap="round"
                fill="none"
                initial={{ pathLength: 0 }}
                animate={{ pathLength: 1 }}
                transition={{ delay: 0.3, duration: 0.4 }}
            />

            {/* Stand pole */}
            <motion.line
                x1="60"
                y1="85"
                x2="60"
                y2="100"
                stroke="hsl(var(--muted-foreground))"
                strokeWidth="3"
                strokeLinecap="round"
                initial={{ pathLength: 0 }}
                animate={{ pathLength: 1 }}
                transition={{ delay: 0.5, duration: 0.3 }}
            />

            {/* Base */}
            <motion.line
                x1="45"
                y1="100"
                x2="75"
                y2="100"
                stroke="hsl(var(--muted-foreground))"
                strokeWidth="4"
                strokeLinecap="round"
                initial={{ scaleX: 0 }}
                animate={{ scaleX: 1 }}
                transition={{ delay: 0.6, duration: 0.3 }}
            />
        </motion.svg>
    );
}

/**
 * Quiet inbox illustration - a cozy sleeping microphone with animated zzz.
 */
export function QuietInboxIllustration({ className }: IllustrationProps) {
    return (
        <motion.svg
            className={cn("text-muted-foreground", className)}
            width="160"
            height="120"
            viewBox="0 0 160 120"
            fill="none"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.5 }}
        >
            {/* Sleeping microphone (tilted) */}
            <motion.g
                initial={{ rotate: 0 }}
                animate={{ rotate: [-8, -5, -8] }}
                transition={{ duration: 3, repeat: Infinity, ease: "easeInOut" }}
                style={{ transformOrigin: "70px 95px" }}
            >
                <rect
                    x="55"
                    y="35"
                    width="30"
                    height="45"
                    rx="15"
                    fill="currentColor"
                    opacity="0.6"
                />
                {/* Closed eyes */}
                <path
                    d="M63 52 Q65 54 67 52"
                    stroke="hsl(var(--background))"
                    strokeWidth="2"
                    strokeLinecap="round"
                    fill="none"
                />
                <path
                    d="M73 52 Q75 54 77 52"
                    stroke="hsl(var(--background))"
                    strokeWidth="2"
                    strokeLinecap="round"
                    fill="none"
                />
                {/* Stand */}
                <line
                    x1="70"
                    y1="80"
                    x2="70"
                    y2="95"
                    stroke="currentColor"
                    strokeWidth="3"
                    strokeLinecap="round"
                    opacity="0.5"
                />
                <line
                    x1="55"
                    y1="95"
                    x2="85"
                    y2="95"
                    stroke="currentColor"
                    strokeWidth="4"
                    strokeLinecap="round"
                    opacity="0.5"
                />
            </motion.g>

            {/* Animated Zzz */}
            <motion.text
                x="95"
                y="45"
                fill="hsl(var(--primary))"
                fontSize="16"
                fontWeight="bold"
                fontFamily="var(--font-rubik), sans-serif"
                initial={{ opacity: 0, y: 5 }}
                animate={{ opacity: [0, 1, 1, 0], y: [5, 0, 0, -5] }}
                transition={{ duration: 2.5, repeat: Infinity, delay: 0 }}
            >
                z
            </motion.text>
            <motion.text
                x="108"
                y="32"
                fill="hsl(var(--primary))"
                fontSize="14"
                fontWeight="bold"
                fontFamily="var(--font-rubik), sans-serif"
                initial={{ opacity: 0, y: 5 }}
                animate={{ opacity: [0, 1, 1, 0], y: [5, 0, 0, -5] }}
                transition={{ duration: 2.5, repeat: Infinity, delay: 0.4 }}
            >
                z
            </motion.text>
            <motion.text
                x="118"
                y="22"
                fill="hsl(var(--primary))"
                fontSize="11"
                fontWeight="bold"
                fontFamily="var(--font-rubik), sans-serif"
                initial={{ opacity: 0, y: 5 }}
                animate={{ opacity: [0, 1, 1, 0], y: [5, 0, 0, -5] }}
                transition={{ duration: 2.5, repeat: Infinity, delay: 0.8 }}
            >
                z
            </motion.text>
        </motion.svg>
    );
}

/**
 * No messages illustration - an empty speech bubble with a friendly vibe.
 */
export function EmptyMessagesIllustration({ className }: IllustrationProps) {
    return (
        <motion.svg
            className={cn("text-muted-foreground", className)}
            width="140"
            height="120"
            viewBox="0 0 140 120"
            fill="none"
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.5 }}
        >
            {/* Speech bubble */}
            <motion.path
                d="M20 45 C20 25 40 15 70 15 C100 15 120 25 120 45 C120 65 100 75 70 75 C60 75 45 80 35 90 L40 70 C28 68 20 58 20 45Z"
                fill="hsl(var(--muted))"
                stroke="currentColor"
                strokeWidth="2"
                initial={{ pathLength: 0 }}
                animate={{ pathLength: 1 }}
                transition={{ duration: 0.8 }}
            />

            {/* Dots indicating "no messages yet" */}
            {[0, 1, 2].map((i) => (
                <motion.circle
                    key={i}
                    cx={55 + i * 15}
                    cy="45"
                    r="4"
                    fill="currentColor"
                    initial={{ scale: 0 }}
                    animate={{ scale: [0, 1.2, 1] }}
                    transition={{ delay: 0.6 + i * 0.1, duration: 0.3 }}
                />
            ))}
        </motion.svg>
    );
}
