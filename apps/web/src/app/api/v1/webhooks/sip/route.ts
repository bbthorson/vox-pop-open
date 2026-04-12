import { NextRequest, NextResponse } from 'next/server';
import { ivrService, serializeIvrResponse } from '@/services/ivr';

export async function POST(req: NextRequest) {
    try {
        const formData = await req.formData();
        const to = formData.get('To') as string;

        if (!to) {
            return new NextResponse("Missing 'To' parameter", { status: 400 });
        }

        const actions = await ivrService.handleIncomingCall({ toAddress: to });
        const xml = serializeIvrResponse(actions);

        return new NextResponse(xml, {
            headers: { 'Content-Type': 'text/xml' },
        });
    } catch (error) {
        console.error('[SIP Webhook] Error:', error);
        return new NextResponse('Internal Server Error', { status: 500 });
    }
}
