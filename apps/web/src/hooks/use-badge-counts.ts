"use client";

import { useState, useEffect } from 'react';
import { db, doc, onSnapshot, DocumentSnapshot, FirestoreError } from '@/lib/firebase/client';
import { useAuth } from '../components/auth/FirebaseAuthProvider';

export interface BadgeCounts {
  unreadCount: number;
  newReplierCount: number;
}

export const useBadgeCounts = () => {
  const { user } = useAuth();
  const [counts, setCounts] = useState<BadgeCounts>({ unreadCount: 0, newReplierCount: 0 });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!user?.uid) {
      setCounts({ unreadCount: 0, newReplierCount: 0 });
      setLoading(false);
      return;
    }

    const userDocRef = doc(db, 'users', user.uid);
    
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
  }, [user?.uid]);

  return { counts, loading };
};
