import { NextRequest, NextResponse } from 'next/server';
import { ivrService, serializeIvrResponse } from '@/services/ivr';

export async function POST(req: NextRequest) {
    try {
        const formData = await req.formData();
        const to = formData.get('To') as string;
        const forwardedFrom = formData.get('ForwardedFrom') as string | null;
        const called = formData.get('Called') as string | null;
        const from = formData.get('From') as string | null;

        if (!to && !forwardedFrom && !called) {
            return new NextResponse("Missing routing parameters", { status: 400 });
        }

        const actions = await ivrService.handleIncomingCall({
            toAddress: to || '',
            forwardedFrom: forwardedFrom || undefined,
            calledNumber: called || undefined,
            callerPhoneNumber: from || undefined,
        });
        const xml = serializeIvrResponse(actions);

        return new NextResponse(xml, {
            headers: { 'Content-Type': 'text/xml' },
        });
    } catch (error) {
        console.error('[SIP Webhook] Error:', error);
        return new NextResponse('Internal Server Error', { status: 500 });
    }
}
