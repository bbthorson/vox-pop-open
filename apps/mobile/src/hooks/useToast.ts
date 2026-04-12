import { Alert, Platform, ToastAndroid } from 'react-native';

type ToastVariant = 'default' | 'success' | 'error';

interface ToastOptions {
  title?: string;
  variant?: ToastVariant;
}

/** Lightweight toast for React Native. Uses ToastAndroid on Android, Alert on iOS. */
export function toast(message: string, options?: ToastOptions) {
  if (Platform.OS === 'android') {
    ToastAndroid.show(message, ToastAndroid.SHORT);
  } else {
    Alert.alert(options?.title ?? '', message);
  }
}
