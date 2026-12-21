'use client';

import { motion, MotionConfig } from 'framer-motion';
import { type OrganizationViewPublic, type PromptView } from 'shared/types/views';
import { Avatar, AvatarFallback, AvatarImage } from '@vox-pop/ui/components/ui/avatar';
import { EditorialDivider } from '@/components/public/EditorialDivider';
import { EditorialPromptCard } from '@/components/public/EditorialPromptCard';
import {
    DotMark,
    EditorialDisplay,
    EditorialLede,
    EditorialMeta,
    EditorialTitle,
    MotionProviderMax,
} from '@vox-pop/brand-ui';
import { Globe } from 'lucide-react';
import { getInitials } from '@vox-pop/ui/lib/utils/get-initials';
import { jsonLd } from '@vox-pop/ui/lib/utils/json-ld';
import { safeHref } from '@vox-pop/ui/lib/utils/safe-href';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';

interface OrgPublicProfileProps {
    org: OrganizationViewPublic;
    prompts: PromptView[];
}

/**
 * OrgPublicProfile — editorial storefront for an organization.
 *
 * Two-column layout on ≥md (identity rail + content stream), collapses to
 * single column below. The content stream is the org's published VoxPop
 * prompts (first card rendered as `featured` to match the user-profile
 * hierarchy), or an editorial empty state when nothing's published.
 */
export function OrgPublicProfile({ org, prompts }: OrgPublicProfileProps) {
    const { record } = org;
    const orgHandle = org.groupHandle || record.slug;
    const hasPrompts = prompts.length > 0;

    const [featuredPrompt, ...restPrompts] = prompts;

    return (
        /* Own LazyMotion provider: this is a separate Astro island, so the one
           in ClientProviders does not reach it. EditorialPromptCard renders
           DotMark (`m.div`). See the note in PublicPrompt.tsx. */
        <MotionProviderMax>
        <MotionConfig reducedMotion="user">
        <div className="w-full max-w-editorial mx-auto px-6 py-10 md:py-14">
            <script
                type="application/ld+json"
                dangerouslySetInnerHTML={{
                    __html: jsonLd({
                        '@context': 'https://schema.org',
                        '@type': 'Organization',
                        name: record.name,
                        description: record.description,
                        image: record.avatarUrl,
                        url: `${APP_CONFIG.PUBLIC_BASE_URL}/@${orgHandle}`,
                        ...(record.websiteUrl && { sameAs: record.websiteUrl }),
                    }),
                }}
            />

            <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-10 md:gap-16">
                {/* Identity rail */}
                <motion.aside
                    className="flex flex-col items-center md:items-start text-center md:text-left gap-5"
                    initial={{ y: 8 }}
                    animate={{ y: 0 }}
                    transition={{ duration: 0.3 }}
                >
                    <div
                        className="rounded-full overflow-hidden border border-rule/60 bg-surface-raised shadow-editorial"
                        style={{ width: 160, height: 160 }}
                    >
                        <Avatar className="h-full w-full">
                            <AvatarImage
                                src={record.avatarUrl || undefined}
                                alt={record.name}
                            />
                            <AvatarFallback className="text-3xl font-heading font-bold text-ink-strong bg-surface-sunken">
                                {getInitials(record.name)}
                            </AvatarFallback>
                        </Avatar>
                    </div>

                    <div className="flex flex-col gap-2 max-w-prose">
                        <EditorialMeta>@{orgHandle}</EditorialMeta>
                        <EditorialDisplay as="h1" className="max-w-full">
                            {record.name}
                        </EditorialDisplay>
                        {record.description && (
                            <EditorialLede className="mt-2">
                                {record.description}
                            </EditorialLede>
                        )}
                        {record.websiteUrl && (
                            <a
                                href={safeHref(record.websiteUrl)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="mt-1 inline-flex items-center gap-1.5 text-sm text-ink-muted hover:text-ink-strong transition-colors"
                            >
                                <Globe className="h-3.5 w-3.5" />
{record.websiteUrl.replace(/^https?:\/\//, '').split('/')[0]}
                            </a>
                        )}
                    </div>

                    {/* Ornament — DotPair hint echoing the brand */}
                    <div
                        className="mt-2 flex items-center gap-2"
                        aria-hidden="true"
                    >
                        <DotMark
                            variant="filled"
                            tone="primary"
                            size={14}
                            className="shadow-none"
                        />
                        <span className="h-px w-6 bg-rule/60" />
                        <DotMark
                            variant="ring"
                            tone="primary"
                            size={14}
                            className="shadow-none"
                        />
                    </div>
                </motion.aside>

                {/* Content stream */}
                <motion.section
                    className="flex flex-col gap-6"
                    initial={{ y: 8 }}
                    animate={{ y: 0 }}
                    transition={{ delay: 0.15, duration: 0.3 }}
                >
                    <div className="flex items-baseline justify-between gap-4">
                        <EditorialTitle as="h2">Open lines</EditorialTitle>
                        {hasPrompts && (
                            <EditorialMeta>
                                {`${prompts.length} ${prompts.length === 1 ? 'prompt' : 'prompts'}`}
                            </EditorialMeta>
                        )}
                    </div>

                    <EditorialDivider
                        ornament={
                            <div className="flex items-center gap-1.5" aria-hidden="true">
                                <DotMark variant="filled" tone="primary" size={6} className="shadow-none" />
                                <DotMark variant="ring" tone="primary" size={6} className="shadow-none" />
                            </div>
                        }
                    />

                    {hasPrompts ? (
                        // Content renders eagerly — see PublicProfile for the
                        // rationale (the stream is SSR-visible, not held behind
                        // a staggered post-hydration reveal).
                        <div className="flex flex-col gap-6">
                            {featuredPrompt && (
                                <EditorialPromptCard
                                    prompt={featuredPrompt}
                                    handle={record.slug}
                                    variant="featured"
                                    showAuthor
                                />
                            )}
                            {restPrompts.map((prompt) => (
                                <EditorialPromptCard
                                    key={prompt.record.id}
                                    prompt={prompt}
                                    handle={record.slug}
                                    variant="compact"
                                    showAuthor
                                />
                            ))}
                        </div>
                    ) : (
                        <div className="flex flex-col items-center gap-4 py-12 text-center">
                            <div className="flex items-center gap-2 opacity-60" aria-hidden="true">
                                <DotMark variant="ghost" tone="muted" size={28} className="shadow-none" />
                                <DotMark variant="ghost" tone="muted" size={28} className="shadow-none" />
                            </div>
                            <EditorialTitle as="p">No content yet</EditorialTitle>
                            <EditorialLede className="text-ink-muted">
                                {record.name} hasn&apos;t published any content. Check
                                back soon.
                            </EditorialLede>
                        </div>
                    )}
                </motion.section>
            </div>
        </div>
        </MotionConfig>
        </MotionProviderMax>
    );
}
