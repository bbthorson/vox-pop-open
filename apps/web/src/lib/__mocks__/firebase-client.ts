import { vi } from 'vitest';

interface MockQueryDocumentSnapshot {
  id: string;
  data: () => {
    status: string;
    isRead: boolean;
  };
}

interface MockQuerySnapshot {
  docs: MockQueryDocumentSnapshot[];
}
export const auth = {
  onAuthStateChanged: vi.fn(),
  signOut: vi.fn(() => Promise.resolve()),
  signInWithPhoneNumber: vi.fn(() => Promise.resolve()),
  RecaptchaVerifier: vi.fn(),
  linkWithCredential: vi.fn(() => Promise.resolve()),
  PhoneAuthProvider: vi.fn(),
  signInWithCustomToken: vi.fn(() => Promise.resolve()),
};

export const db = {};
export const storage = {};
export const ref = vi.fn();
export const uploadBytes = vi.fn(() => Promise.resolve());
export const getDownloadURL = vi.fn(() => Promise.resolve('http://mock-url.com/file.webm'));
export const collection = vi.fn();
export const addDoc = vi.fn(() => Promise.resolve());
export const serverTimestamp = vi.fn();
export const getDoc = vi.fn((docRef) => {
    if (docRef.id === 'master-prompt-id') {
      return Promise.resolve({
        exists: () => true,
        data: () => ({
          title: 'Master Prompt',
          description: 'This is the master prompt.',
          status: 'active',
          isMaster: true,
        }),
      });
    }
    return Promise.resolve({
      exists: () => false,
      data: () => ({}),
    });
  });
  export const updateDoc = vi.fn(() => Promise.resolve());
  export const arrayUnion = vi.fn();
  export const query = vi.fn((q) => {
    return {
      ...q,
      onSnapshot: (callback: (snapshot: MockQuerySnapshot) => void) => {
        callback({
          docs: [
            {
              id: 'message-1',
              data: () => ({
                status: 'unread',
                isRead: false,
              }),
            },
          ],
        });
        return () => {};
      },
    };
  });
  export const where = vi.fn();
  export const getDocs = vi.fn(() =>
    Promise.resolve({
      docs: [
        {
          id: 'prompt-1',
          data: () => ({
            title: 'Test Prompt',
            description: 'This is a test prompt.',
            status: 'active',
          }),
        },
      ],
    })
  );
  export const onSnapshot = vi.fn((docRef, callback) => {
    if (docRef.id === 'master-user-id') {
      callback({
        exists: () => true,
        data: () => ({
          newRepliesCount: 5,
          newPromptsCount: 2,
        }),
      });
    } else {
      callback({
        exists: () => false,
        data: () => ({}),
      });
    }
    return () => {};
  });
  export const setDoc = vi.fn(() => Promise.resolve());
  export const arrayRemove = vi.fn();
  export const doc = vi.fn((db, collectionName, id) => ({
    id,
    path: `${collectionName}/${id}`,
  }));


// Mock User type, it's just a type so it doesn't need a value
export type User = { uid: string };
