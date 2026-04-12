import { NextResponse } from 'next/server';
import { getAdminAuth } from '@/lib/firebase/admin';

export async function POST(request: Request) {
  if (process.env.NODE_ENV !== 'test' && process.env.NODE_ENV !== 'development') {
    return new NextResponse('Not found', { status: 404 });
  }

  try {
    const { uid, claims } = await request.json();
    if (!uid) {
      return new NextResponse('UID is required', { status: 400 });
    }

    const auth = getAdminAuth();
    const customToken = await auth.createCustomToken(uid, claims);

    return NextResponse.json({ token: customToken });
  } catch (error) {
    console.error('E2E login error:', error);
    return new NextResponse('Internal Server Error', { status: 500 });
  }
}
