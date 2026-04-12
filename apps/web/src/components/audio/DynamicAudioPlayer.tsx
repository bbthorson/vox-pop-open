'use client';

import dynamic from 'next/dynamic';
import { Loader2 } from 'lucide-react';

const DynamicAudioPlayer = dynamic(
    () => import('./AudioPlayer'),
    {
        ssr: false,
        loading: () => (
            <div className="flex items-center justify-center h-12 w-full rounded-lg bg-muted/50">
                <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
            </div>
        ),
    }
);

export type { AudioPlayerVariant } from './AudioPlayer';
export default DynamicAudioPlayer;
