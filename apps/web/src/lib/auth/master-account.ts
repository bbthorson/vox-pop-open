import 'server-only';
import { getAdminAuth } from '@/lib/firebase/admin';
import { env } from '@/env';

export async function ensureMasterAccount(): Promise<string> {
  const auth = getAdminAuth();
  const uid = env.FIREBASE_MASTER_ACCOUNT_UID;

  if (!uid) {
    throw new Error("FIREBASE_MASTER_ACCOUNT_UID is not defined");
  }

  try {
    await auth.getUser(uid);
    console.log(`Master account ${uid} already exists.`);
    return uid;
  } catch (error: unknown) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'auth/user-not-found') {
      console.log(`Creating master account ${uid}...`);
      await auth.createUser({
        uid: uid,
        displayName: 'Vox Pop Master',
        email: `master-${uid}@voxpop.local`,
      });
      console.log(`Master account ${uid} created.`);
      return uid;
    }
    throw error;
  }
}