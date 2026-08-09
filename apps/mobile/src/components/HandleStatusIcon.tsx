import type { HandleAvailability } from '@vox-pop/shared/types/settings';
import { AlertCircle, CheckCircle } from 'lucide-react-native';
import React from 'react';
import { ActivityIndicator } from 'react-native';
import { useThemeColors } from '@/hooks/use-theme-colors';

/**
 * The live verdict on a handle field, as the `rightSlot` of an {@link Input}.
 *
 * Extracted from `ProfileSettingsScreen`, which was its only caller until
 * onboarding needed the same field. Two copies of this would be two chances for
 * the settings form and the first-run flow to disagree about what "taken" looks
 * like, which is the sort of drift a user reads as a bug.
 *
 * `idle` renders nothing on purpose: it covers "too short", "unchanged" and
 * "the check failed" (see `HandleAvailability`), and all three mean *say
 * nothing* rather than *show a neutral marker*.
 */
export function HandleStatusIcon({ status }: { status: HandleAvailability }) {
    const colors = useThemeColors();

    switch (status) {
        case 'checking':
            return <ActivityIndicator size="small" color={colors.mutedForeground} />;
        case 'available':
            return <CheckCircle color={colors.success} size={18} />;
        case 'taken':
            return <AlertCircle color={colors.destructive} size={18} />;
        default:
            return null;
    }
}
