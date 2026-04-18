'use client';

// TEMPORARY dev harness for DotMark / DotPair primitives.
// Delete after step 4 (prompt page redesign) lands.

import { Mic, Play } from 'lucide-react';
import { DotMark } from '@/components/public/dots/DotMark';
import { DotPair } from '@/components/public/dots/DotPair';
import {
    EditorialDisplay,
    EditorialTitle,
    EditorialLede,
    EditorialMeta,
} from '@/components/public/typography';

export default function DevDotsPage() {
    return (
        <div className="theme-editorial min-h-screen bg-background text-foreground px-6 py-12 md:px-12">
            <div className="max-w-editorial mx-auto space-y-16">
                <header>
                    <EditorialMeta>Dev harness · step 3</EditorialMeta>
                    <EditorialDisplay className="mt-2">
                        Editorial primitives at a glance
                    </EditorialDisplay>
                    <EditorialLede className="mt-4">
                        Verifies DotMark variants, DotPair arrangements, and typography
                        tokens render with the warm paper register.
                    </EditorialLede>
                </header>

                <section>
                    <EditorialTitle>DotMark variants</EditorialTitle>
                    <div className="mt-6 grid grid-cols-1 sm:grid-cols-3 gap-12 sm:gap-8 place-items-center">
                        <div className="flex flex-col items-center gap-2">
                            <DotMark variant="filled" tone="primary" size={160}>
                                <Play className="h-8 w-8 text-primary" fill="currentColor" />
                            </DotMark>
                            <EditorialMeta>filled · primary</EditorialMeta>
                        </div>
                        <div className="flex flex-col items-center gap-2">
                            <DotMark variant="ring" tone="accent-warm" size={160}>
                                <Mic className="h-8 w-8 text-accent-warm" />
                            </DotMark>
                            <EditorialMeta>ring · warm</EditorialMeta>
                        </div>
                        <div className="flex flex-col items-center gap-2">
                            <DotMark variant="ghost" tone="muted" size={160}>
                                <span className="text-ink-subtle text-sm">merged</span>
                            </DotMark>
                            <EditorialMeta>ghost · muted</EditorialMeta>
                        </div>
                    </div>
                </section>

                <section>
                    <EditorialTitle>DotPair · stacked (current brand)</EditorialTitle>
                    <div className="mt-6 max-w-md mx-auto">
                        <DotPair
                            variant="stacked"
                            listen={
                                <DotMark variant="filled" tone="primary" size={160} label="LISTEN">
                                    <Play className="h-7 w-7 text-primary" fill="currentColor" />
                                </DotMark>
                            }
                            reply={
                                <DotMark variant="ring" tone="accent-warm" size={160} label="REPLY">
                                    <Mic className="h-7 w-7 text-accent-warm" />
                                </DotMark>
                            }
                            between={
                                <>
                                    <h2 className="font-heading font-bold text-lg text-ink-strong">
                                        What's your worst first-date story?
                                    </h2>
                                    <p className="text-sm text-ink-muted mt-1">
                                        Keep it short and weird.
                                    </p>
                                </>
                            }
                        />
                    </div>
                </section>

                <section>
                    <EditorialTitle>DotPair · orbit (editorial default)</EditorialTitle>
                    <div className="mt-6">
                        <DotPair
                            variant="orbit"
                            listen={
                                <DotMark variant="filled" tone="primary" size={180}>
                                    <Play className="h-9 w-9 text-primary" fill="currentColor" />
                                </DotMark>
                            }
                            reply={
                                <DotMark variant="ring" tone="accent-warm" size={140}>
                                    <Mic className="h-7 w-7 text-accent-warm" />
                                </DotMark>
                            }
                            between={
                                <EditorialMeta>Listen · then reply</EditorialMeta>
                            }
                        />
                    </div>
                </section>
            </div>
        </div>
    );
}
