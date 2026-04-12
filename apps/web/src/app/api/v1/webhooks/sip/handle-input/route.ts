import { NextRequest, NextResponse } from 'next/server';
import { ivrService, serializeIvrResponse } from '@/services/ivr';

export async function POST(req: NextRequest) {
    const userId = req.nextUrl.searchParams.get('userId') ?? '';
    const formData = await req.formData();
    const digits = formData.get('Digits') as string ?? '';

    const actions = await ivrService.handleDigitInput({ userId, digits });
    const xml = serializeIvrResponse(actions);

    return new NextResponse(xml, {
        headers: { 'Content-Type': 'text/xml' },
    });
}
