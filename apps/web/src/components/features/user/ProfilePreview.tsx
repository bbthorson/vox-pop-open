'use client';

import React from 'react';
import { Avatar, AvatarFallback, AvatarImage } from '@vox-pop/ui/components/ui/avatar';
import { getInitials } from '@vox-pop/ui/lib/utils/get-initials';
import { APP_CONFIG } from '@vox-pop/web-api/config/app';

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
export interface ProfilePreviewProps {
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
    const [filePreviewUrl, setFilePreviewUrl] = React.useState<string | null>(null);

    React.useEffect(() => {
        if (!avatarFile) {
            setFilePreviewUrl(null);
            return;
        }
        const url = URL.createObjectURL(avatarFile);
        setFilePreviewUrl(url);
        return () => URL.revokeObjectURL(url);
    }, [avatarFile]);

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
        <div className="rounded-xl border border-border bg-card/40 overflow-hidden shadow-sm">
            {/* Browser chrome — signals "this is what visitors see" */}
            <div className="flex items-center gap-2 px-3 py-2 border-b border-border bg-muted/40">
                <div className="flex gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-full bg-destructive/60" />
                    <span className="h-2.5 w-2.5 rounded-full bg-warning/60" />
                    <span className="h-2.5 w-2.5 rounded-full bg-success/60" />
                </div>
                <div className="flex-1 mx-2 px-3 py-1 rounded-md bg-background/70 text-[11px] text-muted-foreground font-mono truncate">
                    {previewUrl}
                </div>
                <span className="text-[10px] uppercase tracking-wider text-muted-foreground/80 font-medium">
                    Live preview
                </span>
            </div>

            {/* Editorial-register card body. theme-editorial scopes the warm
                paper/serif look to this card; the surrounding workspace stays
                in its own register. */}
            <div className="theme-editorial bg-[hsl(34_36%_97%)] px-6 py-7">
                <div className="flex flex-col items-center text-center gap-4 max-w-prose mx-auto">
                    <div
                        className="rounded-full overflow-hidden border border-[hsl(20_20%_85%)] bg-white shadow-sm"
                        style={{ width: 96, height: 96 }}
                    >
                        <Avatar className="h-full w-full">
                            <AvatarImage src={effectiveAvatar} alt={effectiveDisplayName} />
                            <AvatarFallback className="text-xl font-bold text-[hsl(20_30%_25%)] bg-[hsl(34_36%_94%)]">
                                {getInitials(initialsSeed) || '?'}
                            </AvatarFallback>
                        </Avatar>
                    </div>

                    <div className="flex flex-col gap-1.5">
                        <p className="text-xs uppercase tracking-[0.15em] text-[hsl(20_15%_45%)] font-medium">
                            @{handle || 'yourhandle'}
                        </p>
                        <h2 className="font-heading text-2xl font-bold text-[hsl(20_30%_20%)] leading-tight">
                            {effectiveDisplayName}
                        </h2>
                        {bio && (
                            <p className="text-sm text-[hsl(20_15%_30%)] leading-relaxed mt-1">
                                {bio}
                            </p>
                        )}
                        {hasLinks && (
                            <ul className="mt-3 flex flex-col gap-1.5 text-sm">
                                {website && (
                                    <li>
                                        <span className="text-[hsl(12_86%_45%)] underline underline-offset-2 break-all">
                                            {website.replace(/^https?:\/\//, '').replace(/\/$/, '')}
                                        </span>
                                    </li>
                                )}
                                {links?.map((link, i) => (
                                    <li key={`${link.label}:${i}`}>
                                        <span className="text-[hsl(12_86%_45%)] underline underline-offset-2 break-all">
                                            {link.label || '(unnamed link)'}
                                        </span>
                                    </li>
                                ))}
                                {showBluesky && bluesky && (
                                    <li>
                                        <span className="text-[hsl(12_86%_45%)] underline underline-offset-2 break-all">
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
