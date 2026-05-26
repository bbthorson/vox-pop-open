import React, { useEffect, useState, useCallback } from 'react';
import { View, Text, ActivityIndicator, Alert, StyleSheet } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { apiClient, getAudioProxyUrl } from '../../../src/lib/api-client';
import { TwoDotsLayout } from '../../../src/components/two-dots/TwoDotsLayout';
import { colors, fonts, spacing } from '../../../src/theme';

/**
 * API response shape from GET /api/v1/prompts/public/[handle]/[promptId]
 * Returns { success, data: { user, prompt } }
 */
interface PublicPromptResponse {
    success: boolean;
    data: {
        user: {
            id: string;
            handle: string;
            displayName?: string;
            avatarUrl?: string | null;
        };
        prompt: {
            record: {
                id: string;
                title: string;
                description?: string | null;
                audioUrl: string;
                authorId: string;
                status: string;
            };
            author: {
                handle: string;
                displayName?: string;
            };
            replyCount: number;
        };
    };
}

export default function PublicPromptScreen() {
    const { handle, promptId } = useLocalSearchParams<{ handle: string; promptId: string }>();
    const [data, setData] = useState<PublicPromptResponse['data'] | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (!handle || !promptId) return;

        apiClient
            .getPublic<PublicPromptResponse>(`/prompts/public/${handle}/${promptId}`)
            .then((res) => setData(res.data))
            .catch(() => setError('Prompt not found'))
            .finally(() => setLoading(false));
    }, [handle, promptId]);

    const handleReplyAccept = useCallback(
        async (uri: string) => {
            if (!data) return;
            try {
                // Build multipart form with the recording
                const formData = new FormData();
                formData.append('audio', {
                    uri,
                    type: 'audio/m4a',
                    name: 'reply.m4a',
                } as unknown as Blob);
                formData.append('promptId', data.prompt.record.id);

                await apiClient.postMultipart('/replies', formData);
                Alert.alert('Sent!', 'Your reply has been recorded.');
            } catch (err) {
                console.error('PublicPromptScreen: reply submit failed', err);
                Alert.alert('Error', 'Failed to send your reply. Please try again.');
            }
        },
        [data],
    );

    // Loading state
    if (loading) {
        return (
            <View style={styles.centered}>
                <ActivityIndicator size="large" color={colors.primary} />
                <Text style={styles.loadingText}>Loading...</Text>
            </View>
        );
    }

    // Error state
    if (error || !data) {
        return (
            <View style={styles.centered}>
                <Text style={styles.errorText}>{error || 'Prompt not found'}</Text>
            </View>
        );
    }

    // Two-dots layout
    return (
        <View style={styles.container}>
            <TwoDotsLayout
                title={data.prompt.record.title}
                description={data.prompt.record.description}
                audioUrl={getAudioProxyUrl(data.prompt.record.audioUrl)}
                onReplyAccept={handleReplyAccept}
            />
        </View>
    );
}

const styles = StyleSheet.create({
    container: {
        flex: 1,
        backgroundColor: colors.background,
    },
    centered: {
        flex: 1,
        justifyContent: 'center',
        alignItems: 'center',
        backgroundColor: colors.background,
        padding: spacing.lg,
    },
    loadingText: {
        marginTop: spacing.md,
        fontSize: fonts.md,
        color: colors.mutedForeground,
    },
    errorText: {
        fontSize: fonts.lg,
        color: colors.destructive,
    },
});
