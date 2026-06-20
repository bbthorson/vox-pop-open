"use client";

import { useState, useEffect } from 'react';
import { db, doc, onSnapshot, DocumentSnapshot, FirestoreError } from '@vox-pop/web-auth/lib/firebase/client';
import { useAuthState } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';

export interface BadgeCounts {
  unreadCount: number;
  newReplierCount: number;
}

export const useBadgeCounts = () => {
  const authState = useAuthState();
  const uid = authState.status === 'signed-in' ? authState.user.uid : null;
  const [counts, setCounts] = useState<BadgeCounts>({ unreadCount: 0, newReplierCount: 0 });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!uid) {
      setCounts({ unreadCount: 0, newReplierCount: 0 });
      setLoading(false);
      return;
    }

    // Reset to loading when (re)subscribing for a uid so a null→uid
    // transition doesn't briefly surface stale zeroed counts as "loaded".
    setLoading(true);
    const userDocRef = doc(db, 'users', uid);
    
    const unsubscribe = onSnapshot(userDocRef, (doc: DocumentSnapshot) => {
      if (doc.exists()) {
        const data = doc.data();
        setCounts({
          unreadCount: data.unreadReplyCount || 0, // Renamed from unreadMessageCount
          newReplierCount: data.newReplierCount || 0,
        });
      } else {
        setCounts({ unreadCount: 0, newReplierCount: 0 });
      }
      setLoading(false);
    }, (error: FirestoreError) => {
      console.error('Error listening to badge counts:', error);
      setLoading(false);
    });

    return () => unsubscribe();
  }, [uid]);

  return { counts, loading };
};
