'use client';

// TEMPORARY dev harness for editorial primitives + prompt-page preview.
// Delete after step 7.

import { Mic, Play, Share2 } from 'lucide-react';
import { DotMark } from '@/components/public/dots/DotMark';
import { DotPair } from '@/components/public/dots/DotPair';
import { EditorialDivider } from '@/components/public/EditorialDivider';
import { EditorialPromptCard } from '@/components/public/EditorialPromptCard';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import type { PromptView } from 'shared/types';
import {
    EditorialDisplay,
    EditorialTitle,
    EditorialLede,
    EditorialMeta,
} from '@/components/public/typography';

// Mock data for the profile preview section. Keeps the harness self-contained
// so we can verify layout without hitting Firestore. The `as unknown as
// PromptView` cast bypasses the full PromptView schema (which has 20+ fields);
// EditorialPromptCard only reads a small subset, so mocking the shape manually
// here is fine for a dev-only page.
const mockPrompt = (overrides: {
    id: string;
    title: string;
    description?: string;
    hasAudio?: boolean;
    replyCount: number;
}): PromptView =>
    ({
        record: {
            id: overrides.id,
            title: overrides.title,
            description: overrides.description ?? null,
            audioUrl: overrides.hasAudio ? 'about:blank' : null,
        },
        author: { handle: 'bradthorson', displayName: 'Brad Thorson' },
        replyCount: overrides.replyCount,
    }) as unknown as PromptView;

const MOCK_PROMPTS: PromptView[] = [
    mockPrompt({
        id: 'prompt-featured',
        title: "What's the worst first-date story you can bear to share?",
        description: 'Keep it short and weird. Bonus points for the recovery arc.',
        hasAudio: true,
        replyCount: 12,
    }),
    mockPrompt({
        id: 'prompt-2',
        title: 'Tell me about the last song that made you cry.',
        description: 'Extra credit if you can still sing it.',
        replyCount: 3,
    }),
    mockPrompt({
        id: 'prompt-3',
        title: 'One thing you believed at 18 that you now find embarrassing.',
        replyCount: 0,
    }),
];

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

                <section>
                    <EditorialTitle>Prompt page preview (editorial)</EditorialTitle>
                    <div className="mt-8 flex flex-col items-center gap-10 py-8">
                        {/* Hero band */}
                        <div className="flex flex-col items-center text-center gap-4 max-w-prose">
                            <EditorialMeta>A prompt from @bradthorson</EditorialMeta>
                            <EditorialDisplay as="h1">
                                What's the worst first-date story you can bear to share?
                            </EditorialDisplay>
                            <EditorialLede>
                                Keep it short and weird. Bonus points for the recovery arc.
                            </EditorialLede>
                        </div>

                        {/* Dots band */}
                        <div className="w-full max-w-md">
                            <DotPair
                                variant="stacked"
                                listen={
                                    <DotMark variant="filled" tone="primary" size={220} label="LISTEN">
                                        <Play className="h-11 w-11 text-primary" fill="currentColor" />
                                    </DotMark>
                                }
                                reply={
                                    <DotMark variant="ring" tone="accent-warm" size={220} label="REPLY">
                                        <Mic className="h-9 w-9 text-accent-warm" />
                                    </DotMark>
                                }
                            />
                        </div>

                        {/* Action band */}
                        <div className="w-full max-w-prose">
                            <div className="flex items-center justify-between border-t border-rule/60 pt-4">
                                <EditorialMeta>Share this prompt</EditorialMeta>
                                <button className="inline-flex items-center gap-2 text-sm text-ink-muted hover:text-ink-strong transition-colors">
                                    <Share2 className="h-4 w-4" />
                                    <span>Share</span>
                                </button>
                            </div>
                        </div>
                    </div>
                </section>

                <section>
                    <EditorialTitle>Profile page preview (editorial)</EditorialTitle>
                    <div className="mt-8 grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-10 md:gap-16">
                        {/* Identity rail */}
                        <aside className="flex flex-col items-center md:items-start text-center md:text-left gap-5">
                            <div
                                className="rounded-full overflow-hidden border border-rule/60 bg-surface-raised shadow-editorial"
                                style={{ width: 160, height: 160 }}
                            >
                                <Avatar className="h-full w-full">
                                    <AvatarFallback className="text-3xl font-heading font-bold text-ink-strong bg-surface-sunken">
                                        BT
                                    </AvatarFallback>
                                </Avatar>
                            </div>

                            <div className="flex flex-col gap-2 max-w-prose">
                                <EditorialMeta>@bradthorson</EditorialMeta>
                                <EditorialDisplay as="h1" className="max-w-full">
                                    Brad Thorson
                                </EditorialDisplay>
                                <EditorialLede className="mt-2">
                                    Audio-first conversations with my listeners. Recording
                                    the weirder side of everyday stories.
                                </EditorialLede>
                            </div>

                            <div className="mt-2 flex items-center gap-2" aria-hidden="true">
                                <DotMark variant="filled" tone="primary" size={14} className="shadow-none" />
                                <span className="h-px w-6 bg-rule/60" />
                                <DotMark variant="ring" tone="accent-warm" size={14} className="shadow-none" />
                            </div>
                        </aside>

                        {/* Prompt stream */}
                        <section className="flex flex-col gap-6">
                            <div className="flex items-baseline justify-between">
                                <EditorialTitle as="h2">Open lines</EditorialTitle>
                                <EditorialMeta>3 prompts</EditorialMeta>
                            </div>

                            <EditorialDivider
                                ornament={
                                    <div className="flex items-center gap-1.5" aria-hidden="true">
                                        <DotMark variant="filled" tone="primary" size={6} className="shadow-none" />
                                        <DotMark variant="ring" tone="accent-warm" size={6} className="shadow-none" />
                                    </div>
                                }
                            />

                            <div className="flex flex-col gap-6">
                                <EditorialPromptCard
                                    prompt={MOCK_PROMPTS[0]}
                                    handle="bradthorson"
                                    variant="featured"
                                />
                                <EditorialPromptCard
                                    prompt={MOCK_PROMPTS[1]}
                                    handle="bradthorson"
                                    variant="compact"
                                />
                                <EditorialPromptCard
                                    prompt={MOCK_PROMPTS[2]}
                                    handle="bradthorson"
                                    variant="compact"
                                />
                            </div>
                        </section>
                    </div>
                </section>

                <section>
                    <EditorialTitle>Profile · empty state</EditorialTitle>
                    <div className="mt-6 flex flex-col items-center gap-4 py-12 text-center">
                        <div className="flex items-center gap-2 opacity-60" aria-hidden="true">
                            <DotMark variant="ghost" tone="muted" size={28} className="shadow-none" />
                            <DotMark variant="ghost" tone="muted" size={28} className="shadow-none" />
                        </div>
                        <EditorialTitle as="p">No prompts yet</EditorialTitle>
                        <EditorialLede className="text-ink-muted">
                            @bradthorson hasn&apos;t opened any lines. Check back soon.
                        </EditorialLede>
                    </div>
                </section>

                <section>
                    <EditorialTitle>Merged success state</EditorialTitle>
                    <div className="mt-8 flex flex-col items-center gap-6 text-center max-w-prose mx-auto">
                        <DotMark variant="ghost" tone="muted" size={240}>
                            <div className="rounded-full bg-primary/10 flex items-center justify-center w-20 h-20">
                                <svg viewBox="0 0 24 24" fill="none" className="w-10 h-10 text-primary">
                                    <path d="M20 6L9 17l-5-5" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                                </svg>
                            </div>
                        </DotMark>
                        <div className="flex flex-col items-center gap-2">
                            <EditorialTitle>Thanks — your voice is in.</EditorialTitle>
                            <EditorialLede className="text-ink-muted">
                                @bradthorson will hear it next.
                            </EditorialLede>
                        </div>
                        <div className="flex items-center gap-5 text-sm">
                            <button className="text-ink-muted hover:text-ink-strong transition-colors">
                                Send another reply
                            </button>
                            <span className="text-ink-subtle" aria-hidden="true">·</span>
                            <span className="text-ink-muted">
                                See more from @bradthorson
                            </span>
                        </div>
                        <EditorialMeta className="mt-1 text-ink-subtle">
                            Your response is private
                        </EditorialMeta>
                    </div>
                </section>
            </div>
        </div>
    );
}
