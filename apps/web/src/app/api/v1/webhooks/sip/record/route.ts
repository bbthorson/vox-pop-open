import { NextRequest, NextResponse } from 'next/server';
import { ivrService, serializeIvrResponse } from '@/services/ivr';

export async function POST(req: NextRequest) {
    const promptId = req.nextUrl.searchParams.get('promptId') ?? '';
    const formData = await req.formData();
    const recordingUrl = formData.get('RecordingUrl') as string ?? '';
    const caller = formData.get('Caller') as string ?? '';
    const from = formData.get('From') as string ?? '';

    const actions = await ivrService.handleRecordingComplete({
        promptId,
        recordingUrl,
        callerAddress: caller,
        callerPhoneNumber: from || undefined,
    });
    const xml = serializeIvrResponse(actions);

    return new NextResponse(xml, {
        headers: { 'Content-Type': 'text/xml' },
    });
}
