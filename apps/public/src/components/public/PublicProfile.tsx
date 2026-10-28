'use client';

import { motion, MotionConfig } from 'framer-motion';
import type { ProfileViewBasic, PromptViewPublic } from 'shared/types/views';
import { Avatar, AvatarFallback, AvatarImage } from '@vox-pop/ui/components/ui/avatar';
import { getInitials } from '@vox-pop/ui/lib/utils/get-initials';
import { jsonLd } from '@vox-pop/ui/lib/utils/json-ld';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';

import { EditorialPromptCard } from '@/components/public/EditorialPromptCard';
import { EditorialDivider } from '@/components/public/EditorialDivider';
import { safeHref } from '@vox-pop/ui/lib/utils/safe-href';
import {
    DotMark,
    EditorialDisplay,
    EditorialLede,
    EditorialMeta,
    EditorialTitle,
    MotionProviderMax,
} from '@vox-pop/brand-ui';

interface PublicProfileProps {
    // Public storefront — the profile is projected to the basic (PII-stripped)
    // shape by `feedService.getUserProfileData`. This component only ever reads
    // public fields (handle, displayName, bio, avatar, website, links, bluesky).
    user: ProfileViewBasic;
    prompts: PromptViewPublic[];
}

/**
 * PublicProfile — editorial storefront for a creator.
 *
 * Two-column on ≥md: left rail carries identity (avatar, display name,
 * bio, dot-pair ornament), right column is the prompt list. Mobile
 * collapses to a single centered column.
 *
 * The first prompt renders as a featured EditorialPromptCard to signal
 * the creator's most-recent work; subsequent prompts render as a
 * readable compact list.
 */
export function PublicProfile({ user, prompts }: PublicProfileProps) {
    const displayName = user.displayName || `@${user.handle}`;
    const [featured, ...rest] = prompts;

    return (
        /* Own LazyMotion provider: this is a separate Astro island, so the one
           in ClientProviders does not reach it. EditorialPromptCard renders
           DotMark (`m.div`). See the note in PublicPrompt.tsx. */
        <MotionProviderMax>
        <MotionConfig reducedMotion="user">
        <div className="w-full max-w-editorial mx-auto px-6 py-10 md:py-14">
            {/* Structured data for SEO. Use jsonLd() to escape `<` in user-
                controlled fields (displayName, bio, handle) — JSON.stringify
                alone does not escape `</script>` and would allow XSS. */}
            <script
                type="application/ld+json"
                dangerouslySetInnerHTML={{
                    __html: jsonLd({
                        '@context': 'https://schema.org',
                        '@type': 'Person',
                        name: displayName,
                        alternateName: user.handle,
                        description: user.bio,
                        image: user.avatarUrl,
                        url: `${APP_CONFIG.PUBLIC_BASE_URL}/@${user.handle}`,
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
                                src={user.avatarUrl || undefined}
                                alt={displayName}
                            />
                            <AvatarFallback className="text-3xl font-heading font-bold text-ink-strong bg-surface-sunken">
                                {getInitials(user.displayName || user.handle)}
                            </AvatarFallback>
                        </Avatar>
                    </div>

                    <div className="flex flex-col gap-2 max-w-prose">
                        {/* The h1 is unconditional. Rendering it only when a
                            displayName exists left handle-only creators with NO
                            h1 at all — the page's first heading became "Open
                            lines" (an h2), a heading-order failure on the app's
                            indexable surface. The @handle above is EditorialMeta
                            (a span), so it can't stand in.

                            When there's no display name the handle IS the
                            name, so it becomes the h1 and the meta line is
                            dropped rather than printed twice. */}
                        {user.displayName ? (
                            <>
                                <EditorialMeta>@{user.handle}</EditorialMeta>
                                <EditorialDisplay as="h1" className="max-w-full">
                                    {user.displayName}
                                </EditorialDisplay>
                            </>
                        ) : (
                            <EditorialDisplay as="h1" className="max-w-full">
                                @{user.handle}
                            </EditorialDisplay>
                        )}
                        {user.bio && (
                            <EditorialLede className="mt-2">{user.bio}</EditorialLede>
                        )}
                        {(user.website || (user.links && user.links.length > 0) || user.bluesky) && (
                            <ul className="mt-3 flex flex-col gap-1.5 text-sm">
                                {user.website && (
                                    <li>
                                        <a
                                            href={safeHref(user.website)}
                                            target="_blank"
                                            rel="noopener noreferrer me"
                                            className="text-accent-warm underline underline-offset-2 decoration-accent-warm/40 hover:decoration-accent-warm break-all"
                                        >
                                            {user.website.replace(/^https?:\/\//, '').replace(/\/$/, '')}
                                        </a>
                                    </li>
                                )}
                                {user.links?.map((link) => (
                                    <li key={`${link.label}:${link.url}`}>
                                        <a
                                            href={safeHref(link.url)}
                                            target="_blank"
                                            rel="noopener noreferrer me"
                                            className="text-accent-warm underline underline-offset-2 decoration-accent-warm/40 hover:decoration-accent-warm break-all"
                                        >
                                            {link.label}
                                        </a>
                                    </li>
                                ))}
                                {user.bluesky && (
                                    <li>
                                        <a
                                            href={`https://bsky.app/profile/${user.bluesky.handle}`}
                                            target="_blank"
                                            rel="noopener noreferrer me"
                                            className="text-accent-warm underline underline-offset-2 decoration-accent-warm/40 hover:decoration-accent-warm break-all"
                                        >
                                            @{user.bluesky.handle} on Bluesky
                                        </a>
                                    </li>
                                )}
                            </ul>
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
                            tone="accent-warm"
                            size={14}
                            className="shadow-none"
                        />
                    </div>
                </motion.aside>

                {/* Prompt stream */}
                <motion.section
                    className="flex flex-col gap-6"
                    initial={{ y: 8 }}
                    animate={{ y: 0 }}
                    transition={{ delay: 0.15, duration: 0.3 }}
                >
                    <div className="flex items-baseline justify-between">
                        <EditorialTitle as="h2">Open lines</EditorialTitle>
                        {prompts.length > 0 && (
                            <EditorialMeta>
                                {prompts.length} {prompts.length === 1 ? 'prompt' : 'prompts'}
                            </EditorialMeta>
                        )}
                    </div>

                    <EditorialDivider
                        ornament={
                            <div className="flex items-center gap-1.5" aria-hidden="true">
                                <DotMark variant="filled" tone="primary" size={6} className="shadow-none" />
                                <DotMark variant="ring" tone="accent-warm" size={6} className="shadow-none" />
                            </div>
                        }
                    />

                    {prompts.length > 0 ? (
                        // Prompt cards render eagerly (no per-item entrance
                        // animation): the list is the reason the page exists,
                        // so it must be painted in SSR and visible immediately
                        // rather than held at opacity:0 behind a staggered
                        // reveal that only runs after hydration. The section
                        // wrapper above still carries a single short fade.
                        <div className="flex flex-col gap-6">
                            {featured && (
                                <EditorialPromptCard
                                    prompt={featured}
                                    handle={user.handle!}
                                    variant="featured"
                                />
                            )}

                            {rest.map((prompt) => (
                                <EditorialPromptCard
                                    key={prompt.record.id}
                                    prompt={prompt}
                                    handle={user.handle!}
                                    variant="compact"
                                />
                            ))}
                        </div>
                    ) : (
                        <div className="flex flex-col items-center gap-4 py-12 text-center">
                            <div className="flex items-center gap-2 opacity-60" aria-hidden="true">
                                <DotMark variant="ghost" tone="muted" size={28} className="shadow-none" />
                                <DotMark variant="ghost" tone="muted" size={28} className="shadow-none" />
                            </div>
                            <EditorialTitle as="p">No prompts yet</EditorialTitle>
                            <EditorialLede className="text-ink-muted">
                                @{user.handle} hasn&apos;t opened any lines. Check back soon.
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
