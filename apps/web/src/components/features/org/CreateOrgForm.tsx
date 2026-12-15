'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { toast } from 'sonner';
import { ArrowLeft } from 'lucide-react';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { ApiError } from '@vox-pop/bff-client/client';
import { Button } from '@vox-pop/ui/components/ui/button';
import { Input } from '@vox-pop/ui/components/ui/input';
import { Textarea } from '@vox-pop/ui/components/ui/textarea';
import { Label } from '@vox-pop/ui/components/ui/label';
import { FeatureUpsell } from '@/components/features/billing/FeatureUpsell';

function slugify(name: string): string {
    return name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 30);
}

interface CreatedOrgResponse {
    record: {
        id: string;
        slug: string;
        name: string;
    };
}

export default function CreateOrgForm() {
    const router = useRouter();
    const api = useAuthenticatedApi();

    const [name, setName] = useState('');
    const [slug, setSlug] = useState('');
    const [slugTouched, setSlugTouched] = useState(false);
    const [description, setDescription] = useState('');
    const [websiteUrl, setWebsiteUrl] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [gated, setGated] = useState(false);

    const handleNameChange = (value: string) => {
        setName(value);
        if (!slugTouched) {
            setSlug(slugify(value));
        }
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError(null);

        const trimmedName = name.trim();
        const trimmedSlug = slug.trim().toLowerCase();
        if (trimmedName.length < 2) {
            setError('Organization name must be at least 2 characters.');
            return;
        }
        if (!/^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/.test(trimmedSlug)) {
            setError('Handle must be 3–30 lowercase letters, numbers, or hyphens.');
            return;
        }

        setSubmitting(true);
        try {
            const created = await api.postData<CreatedOrgResponse>('/organizations', {
                name: trimmedName,
                slug: trimmedSlug,
                ...(description.trim() ? { description: description.trim() } : {}),
                ...(websiteUrl.trim() ? { websiteUrl: websiteUrl.trim() } : {}),
            });
            toast.success(`Created ${created.record.name}`);
            router.push(`/orgs/${encodeURIComponent(created.record.slug)}/settings`);
            router.refresh();
        } catch (err) {
            if (err instanceof ApiError && err.status === 403 && err.code === 'TIER_REQUIRED') {
                setGated(true);
                return;
            }
            setError(err instanceof Error ? err.message : 'Could not create organization');
        } finally {
            setSubmitting(false);
        }
    };

    if (gated) {
        return (
            <div className="space-y-6">
                <Link
                    href="/settings/organizations"
                    className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
                >
                    <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                    Back to organizations
                </Link>
                <FeatureUpsell feature="organizations.create" />
            </div>
        );
    }

    return (
        <div className="space-y-6">
            <div className="space-y-2">
                <Link
                    href="/settings/organizations"
                    className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
                >
                    <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                    Back to organizations
                </Link>
                <h1 className="text-xl font-semibold tracking-tight text-foreground">New organization</h1>
                <p className="text-sm text-muted-foreground">
                    Publish prompts together and share an audience with your team.
                </p>
            </div>

            <form onSubmit={(e) => void handleSubmit(e)} className="space-y-5">
                <div className="space-y-2">
                    <Label htmlFor="org-name">Name</Label>
                    <Input
                        id="org-name"
                        value={name}
                        onChange={(e) => handleNameChange(e.target.value)}
                        placeholder="Acme Radio"
                        maxLength={100}
                        required
                    />
                </div>

                <div className="space-y-2">
                    <Label htmlFor="org-slug">Handle</Label>
                    <div className="flex items-center gap-2">
                        <span className="text-sm text-muted-foreground">@</span>
                        <Input
                            id="org-slug"
                            value={slug}
                            onChange={(e) => {
                                setSlugTouched(true);
                                setSlug(e.target.value.toLowerCase());
                            }}
                            placeholder="acme-radio"
                            maxLength={30}
                            required
                        />
                    </div>
                    <p className="text-xs text-muted-foreground">
                        Lowercase letters, numbers, and hyphens. Used for your public team page.
                    </p>
                </div>

                <div className="space-y-2">
                    <Label htmlFor="org-description">Description (optional)</Label>
                    <Textarea
                        id="org-description"
                        value={description}
                        onChange={(e) => setDescription(e.target.value)}
                        placeholder="What your team or show is about"
                        rows={3}
                        maxLength={500}
                    />
                </div>

                <div className="space-y-2">
                    <Label htmlFor="org-website">Website (optional)</Label>
                    <Input
                        id="org-website"
                        type="url"
                        value={websiteUrl}
                        onChange={(e) => setWebsiteUrl(e.target.value)}
                        placeholder="https://example.com"
                    />
                </div>

                {error && (
                    <p role="alert" className="text-sm text-destructive">
                        {error}
                    </p>
                )}

                <div className="flex items-center gap-3">
                    <Button type="submit" isLoading={submitting}>
                        {submitting ? 'Creating…' : 'Create organization'}
                    </Button>
                    <Button type="button" variant="ghost" onClick={() => router.back()} disabled={submitting}>
                        Cancel
                    </Button>
                </div>
            </form>
        </div>
    );
}
