import { useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, TextInput, ActivityIndicator, Alert } from 'react-native';
import { useRouter } from 'expo-router';
import { useAuth } from '../src/context/AuthContext';
import { storageService } from '../src/services/storage';
import { promptService } from '../src/services/prompts';
import RecordingFlow from '../src/components/RecordingFlow';

export default function NewPromptScreen() {
    const { user, loading } = useAuth();
    const router = useRouter();
    const [title, setTitle] = useState('');
    const [description, setDescription] = useState('');
    const [recordingUri, setRecordingUri] = useState<string | null>(null);
    const [uploading, setUploading] = useState(false);

    // Auth guard — redirect to login if accessed via deep link without auth
    if (!loading && !user) {
        router.replace('/login');
        return null;
    }

    async function handlePublish() {
        if (!user || !recordingUri || !title) {
            Alert.alert("Error", "Please record audio and add a title.");
            return;
        }

        setUploading(true);
        try {
            const audioUrl = await storageService.uploadAudio(recordingUri);
            await promptService.createPrompt({ title, description, audioUrl });

            Alert.alert("Success", "Prompt published!");
            setRecordingUri(null);
            setTitle('');
            setDescription('');
            router.back();

        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : 'Publish failed';
            Alert.alert("Error", message);
        } finally {
            setUploading(false);
        }
    }

    return (
        <View style={styles.container}>
            <View style={styles.form}>
                <Text style={styles.label}>Title</Text>
                <TextInput
                    style={styles.input}
                    placeholder="What's on your mind?"
                    value={title}
                    onChangeText={setTitle}
                />

                <Text style={styles.label}>Description (Optional)</Text>
                <TextInput
                    style={[styles.input, styles.textArea]}
                    placeholder="Add some context..."
                    multiline
                    value={description}
                    onChangeText={setDescription}
                />
            </View>

            <View style={styles.recorderArea}>
                {recordingUri ? (
                    /* Recording accepted — show publish button */
                    <>
                        <Text style={styles.acceptedLabel}>Recording ready</Text>
                        <TouchableOpacity
                            style={[styles.publishButton, (!title || uploading) && styles.disabled]}
                            onPress={handlePublish}
                            disabled={!title || uploading}
                        >
                            {uploading ? (
                                <ActivityIndicator color={colors.white} />
                            ) : (
                                <Text style={styles.publishText}>Publish Prompt</Text>
                            )}
                        </TouchableOpacity>
                        <TouchableOpacity onPress={() => setRecordingUri(null)} style={styles.reRecordBtn}>
                            <Text style={styles.reRecordText}>Record Again</Text>
                        </TouchableOpacity>
                    </>
                ) : (
                    <RecordingFlow onAccept={setRecordingUri} />
                )}
            </View>
        </View>
    );
}

import { colors, radius, fonts } from '../src/theme';

const styles = StyleSheet.create({
    container: { flex: 1, padding: 20, backgroundColor: colors.background },
    form: { marginBottom: 30 },
    label: { fontSize: fonts.md, fontWeight: '600', marginBottom: 8, color: colors.foreground },
    input: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, padding: 12, marginBottom: 16, fontSize: fonts.md, color: colors.foreground },
    textArea: { height: 80, textAlignVertical: 'top' },
    recorderArea: { alignItems: 'center', marginBottom: 30 },
    acceptedLabel: { fontSize: fonts.sm, color: colors.success, fontWeight: '600', marginBottom: 16 },
    reRecordBtn: { marginTop: 12, padding: 10 },
    reRecordText: { color: colors.primary, fontSize: fonts.sm },
    publishButton: { backgroundColor: colors.primary, paddingHorizontal: 32, paddingVertical: 14, borderRadius: radius.full, alignItems: 'center' },
    disabled: { opacity: 0.5 },
    publishText: { color: colors.white, fontWeight: 'bold', fontSize: fonts.md },
});
