import { colors } from '../theme';

const HIGH_THRESHOLD = 7;
const LOW_THRESHOLD = 3;

/**
 * Returns { bg, text } colors for an engagement score badge.
 * High scores (7+) get green, low (1-3) get orange, middle stays default.
 */
export function getEngagementScoreColor(score: number): { bg: string; text: string } {
    if (score >= HIGH_THRESHOLD) return { bg: '#ECFDF5', text: '#059669' };
    if (score <= LOW_THRESHOLD) return { bg: '#FFF7ED', text: '#EA580C' };
    return { bg: colors.secondary, text: colors.primary };
}
