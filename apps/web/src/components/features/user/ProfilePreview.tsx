'use client';

import React from 'react';
import { Avatar, AvatarFallback, AvatarImage } from '@vox-pop/ui/components/ui/avatar';
import { getInitials } from '@vox-pop/ui/lib/utils/get-initials';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';

/**
 * Live preview of the public `/@handle` page, driven by SettingsForm state.
 *
 * Renders the editorial-register identity rail (avatar, display name, handle,
 * bio, links, optional Bluesky) inside a "browser chrome" frame. The frame
 * makes it explicit that this is a screenshot of a foreign surface — which is
 * the only context where mixing the editorial register into a workspace page
 * is acceptable (the design system otherwise forbids it).
 *
 * Avatar accepts either a saved URL string or an in-progress `File` for
 * per-keystroke avatar feedback before upload.
 */
interface ProfilePreviewProps {
    handle: string;
    displayName?: string | null;
    bio?: string | null;
    avatarUrl?: string | null;
    avatarFile?: File | null;
    website?: string | null;
    links?: Array<{ label: string; url: string }>;
    bluesky?: { handle: string; did: string };
    showBlueskyPublicly?: boolean;
}

export function ProfilePreview({
    handle,
    displayName,
    bio,
    avatarUrl,
    avatarFile,
    website,
    links,
    bluesky,
    showBlueskyPublicly,
}: ProfilePreviewProps) {
    // The object URL is an external resource with a lifetime, so it is made and
    // revoked in an effect: a `useMemo` would leak under StrictMode's double
    // render and hand back a revoked URL after its simulated unmount. Keyed by
    // the file it previews, so a cleared or replaced file never shows a stale
    // (already revoked) URL, and the "no file" case needs no state at all.
    const [filePreview, setFilePreview] = React.useState<{ file: File; url: string } | null>(null);

    React.useEffect(() => {
        if (!avatarFile) return;
        const url = URL.createObjectURL(avatarFile);
        // eslint-disable-next-line react-hooks/set-state-in-effect -- publishing an external resource made in this effect
        setFilePreview({ file: avatarFile, url });
        return () => URL.revokeObjectURL(url);
    }, [avatarFile]);

    const filePreviewUrl = filePreview && filePreview.file === avatarFile ? filePreview.url : null;

    const effectiveAvatar = filePreviewUrl || avatarUrl || undefined;
    const effectiveDisplayName = displayName || (handle ? `@${handle}` : 'Your name');
    const initialsSeed = displayName || handle || '';
    const previewUrl = handle
        ? `${APP_CONFIG.PUBLIC_HOST}/@${handle}`
        : `${APP_CONFIG.PUBLIC_HOST}/@yourhandle`;

    const showBluesky = !!(showBlueskyPublicly && bluesky?.handle);
    const hasLinks =
        !!website || (links && links.length > 0) || showBluesky;

    return (
        <div className="rounded-xl border border-border bg-card/40 overflow-hidden shadow-xs">
            {/* Browser chrome — signals "this is what visitors see" */}
            <div className="flex items-center gap-2 px-3 py-2 border-b border-border bg-muted/40">
                <div className="flex gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-full bg-destructive/60" />
                    <span className="h-2.5 w-2.5 rounded-full bg-warning/60" />
                    <span className="h-2.5 w-2.5 rounded-full bg-success/60" />
                </div>
                <div className="flex-1 mx-2 px-3 py-1 rounded-md bg-background/70 text-2xs text-muted-foreground font-mono truncate">
                    {previewUrl}
                </div>
                <span className="text-2xs uppercase tracking-wider text-muted-foreground/80 font-medium">
                    Live preview
                </span>
            </div>

            {/* Editorial-register card body. theme-editorial scopes the warm
                paper/serif look to this card; the surrounding workspace stays
                in its own register. */}
            <div className="theme-editorial bg-background px-6 py-7">
                <div className="flex flex-col items-center text-center gap-4 max-w-prose mx-auto">
                    <div
                        className="rounded-full overflow-hidden border border-rule bg-surface-raised shadow-xs"
                        style={{ width: 96, height: 96 }}
                    >
                        <Avatar className="h-full w-full">
                            <AvatarImage src={effectiveAvatar} alt={effectiveDisplayName} />
                            <AvatarFallback className="text-xl font-bold text-ink-strong bg-surface-sunken">
                                {getInitials(initialsSeed) || '?'}
                            </AvatarFallback>
                        </Avatar>
                    </div>

                    <div className="flex flex-col gap-1.5">
                        <p className="text-xs uppercase tracking-[0.15em] text-ink-subtle font-medium">
                            @{handle || 'yourhandle'}
                        </p>
                        <h2 className="font-heading text-2xl font-bold text-ink-strong leading-tight">
                            {effectiveDisplayName}
                        </h2>
                        {bio && (
                            <p className="text-sm text-ink-muted leading-relaxed mt-1">
                                {bio}
                            </p>
                        )}
                        {hasLinks && (
                            <ul className="mt-3 flex flex-col gap-1.5 text-sm">
                                {website && (
                                    <li>
                                        <span className="text-primary underline underline-offset-2 break-all">
                                            {website.replace(/^https?:\/\//, '').replace(/\/$/, '')}
                                        </span>
                                    </li>
                                )}
                                {links?.map((link, i) => (
                                    <li key={`${link.label}:${i}`}>
                                        <span className="text-primary underline underline-offset-2 break-all">
                                            {link.label || '(unnamed link)'}
                                        </span>
                                    </li>
                                ))}
                                {showBluesky && bluesky && (
                                    <li>
                                        <span className="text-primary underline underline-offset-2 break-all">
                                            @{bluesky.handle} on Bluesky
                                        </span>
                                    </li>
                                )}
                            </ul>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}
