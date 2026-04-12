import { NextRequest, NextResponse } from 'next/server';
import { getAdminStorage } from '@/lib/firebase/admin';
import path from 'path';
import fs from 'fs';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const key = searchParams.get('key');
    const adminKey = process.env.ADMIN_SETUP_KEY;

    // Security: Require ADMIN_SETUP_KEY to be set and match the request key
    if (!adminKey || key !== adminKey) {
      console.warn('[FixCors] Unauthorized attempt to access CORS fix endpoint');
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const bucket = getAdminStorage().bucket();
    const bucketName = bucket.name;

    // Default CORS configuration that allows everything
    let corsConfig = [
      {
        origin: ["*"],
        method: ["GET"],
        maxAgeSeconds: 3600,
        responseHeader: ["Content-Type", "Access-Control-Allow-Origin"]
      }
    ];

    // Try to read cors.json from the project root
    try {
      const corsPath = path.join(process.cwd(), 'cors.json');
      if (fs.existsSync(corsPath)) {
        const fileContent = fs.readFileSync(corsPath, 'utf-8');
        corsConfig = JSON.parse(fileContent);
        console.log(`[FixCors] Loaded configuration from ${corsPath}`);
      } else {
        console.warn(`[FixCors] cors.json not found at ${corsPath}, using default wildcard config.`);
      }
    } catch (readError) {
      console.error('[FixCors] Error reading cors.json:', readError);
      // Fallback to default is already set
    }

    console.log(`[FixCors] Applying CORS to bucket: ${bucketName}`);
    await bucket.setCorsConfiguration(corsConfig);

    return NextResponse.json({
      success: true,
      message: `CORS configuration applied to bucket '${bucketName}'`,
      config: corsConfig
    });

  } catch (error: unknown) {
    console.error('[FixCors] Failed to set CORS:', error);
    const errorMessage = error instanceof Error ? error.message : 'An unknown error occurred';

    // Security: Do not leak stack traces to the client
    return NextResponse.json({
      success: false,
      error: errorMessage,
    }, { status: 500 });
  }
}
