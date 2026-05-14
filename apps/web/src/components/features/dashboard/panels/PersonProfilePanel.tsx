'use client';

import React, { useState, useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Users, MessageSquare, Calendar, X, Plus, Phone } from 'lucide-react';
import { format } from 'date-fns';
import { EmptyState } from '@/components/ui/EmptyState';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { PanelHeader } from '@/components/layout/PanelHeader';
import { getInitials } from '@/lib/utils/get-initials';
import { NotesField } from '../NotesField';
import { TIMING } from '@/config/timing';
import type { EnrichedReplier } from 'shared/types';
import { useAuth } from '@/components/auth/FirebaseAuthProvider';

const EMPTY_TAGS: string[] = [];

interface CrmNotesData {
    notes: string;
    tags: string[];
}

interface PersonProfilePanelProps {
    person: EnrichedReplier | null;
}

export function PersonProfilePanel({ person }: PersonProfilePanelProps) {
    const [newTag, setNewTag] = useState('');
    const handle = person?.profile.handle;
    const queryClient = useQueryClient();
    const { authenticatedApi } = useAuth();

    const { data: crmData } = useQuery({
        queryKey: ['crm-notes', handle],
        queryFn: async (): Promise<CrmNotesData> => {
            const data = await authenticatedApi.get<{ notes?: string; tags?: string[] }>(`/people/${encodeURIComponent(handle!)}/notes`);
            return { notes: data.notes || '', tags: data.tags || [] };
        },
        enabled: !!handle,
        staleTime: TIMING.STALE_TIME.CRM_NOTES,
    });

    const notes = crmData?.notes ?? '';
    const tags = crmData?.tags ?? EMPTY_TAGS;

    const handleSaveNotes = useCallback(async (newNotes: string) => {
        if (!handle) return;
        await authenticatedApi.post(`/people/${encodeURIComponent(handle)}/notes`, { notes: newNotes });
        queryClient.setQueryData<CrmNotesData>(['crm-notes', handle], prev => ({
            notes: newNotes,
            tags: prev?.tags ?? [],
        }));
    }, [handle, queryClient, authenticatedApi]);

    const handleAddTag = useCallback(async () => {
        if (!handle || !newTag.trim()) return;
        const updatedTags = [...tags, newTag.trim()];
        queryClient.setQueryData<CrmNotesData>(['crm-notes', handle], prev => ({
            notes: prev?.notes ?? '',
            tags: updatedTags,
        }));
        setNewTag('');
        await authenticatedApi.post(`/people/${encodeURIComponent(handle)}/notes`, { tags: updatedTags });
    }, [handle, newTag, tags, queryClient, authenticatedApi]);

    const handleRemoveTag = useCallback(async (tagToRemove: string) => {
        if (!handle) return;
        const updatedTags = tags.filter(t => t !== tagToRemove);
        queryClient.setQueryData<CrmNotesData>(['crm-notes', handle], prev => ({
            notes: prev?.notes ?? '',
            tags: updatedTags,
        }));
        await authenticatedApi.post(`/people/${encodeURIComponent(handle)}/notes`, { tags: updatedTags });
    }, [handle, tags, queryClient, authenticatedApi]);

    if (!person) {
        return (
            <div className="flex h-full items-center justify-center bg-background border-l border-border/50">
                <EmptyState
                    icon={Users}
                    title="No Contact Selected"
                    description="Select a contact to view their profile."
                />
            </div>
        );
    }

    const { profile } = person;
    const initials = getInitials(profile.handle);
    const joinDate = profile.createdAt ? format(new Date(profile.createdAt), 'MMM d, yyyy') : 'Unknown';

    return (
        <div className="flex flex-col h-full bg-background w-full border-l border-border">
            {/* Header Bar */}
            <PanelHeader title="Profile" />

            <div className="flex-1 overflow-y-auto">
                {/* Profile Header */}
                <div className="px-6 pt-6 pb-5 text-center border-b border-border">
                    <Avatar className="h-20 w-20 mx-auto mb-3">
                        <AvatarFallback className="text-2xl font-semibold bg-primary/10 text-primary">
                            {initials}
                        </AvatarFallback>
                    </Avatar>
                    <h2 className="font-semibold text-xl">{profile.handle || 'Anonymous'}</h2>
                    {profile.bio && (
                        <p className="text-sm text-muted-foreground mt-1">{profile.bio}</p>
                    )}
                </div>

                {/* Contact Info */}
                <div className="px-6 py-4 border-b border-border">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">Contact Info</h3>
                    <div className="space-y-2.5 text-sm">
                        {person.phoneNumber && (
                            <div className="flex items-center gap-3">
                                <Phone className="h-4 w-4 text-muted-foreground flex-shrink-0" />
                                <span className="text-muted-foreground">Phone</span>
                                <span className="ml-auto font-medium">{person.phoneNumber}</span>
                            </div>
                        )}
                        <div className="flex items-center gap-3">
                            <Calendar className="h-4 w-4 text-muted-foreground flex-shrink-0" />
                            <span className="text-muted-foreground">Joined</span>
                            <span className="ml-auto font-medium">{joinDate}</span>
                        </div>
                        <div className="flex items-center gap-3">
                            <MessageSquare className="h-4 w-4 text-muted-foreground flex-shrink-0" />
                            <span className="text-muted-foreground">Total Replies</span>
                            <span className="ml-auto font-medium">{person.totalReplies}</span>
                        </div>
                        <div className="flex items-center gap-3">
                            <Calendar className="h-4 w-4 text-muted-foreground flex-shrink-0" />
                            <span className="text-muted-foreground">First Contact</span>
                            <span className="ml-auto font-medium">{format(new Date(person.firstReplyAt), 'MMM d, yyyy')}</span>
                        </div>
                    </div>
                </div>

                {/* Tags */}
                <div className="px-6 py-4 border-b border-border">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">Tags</h3>
                    <div className="flex flex-wrap gap-1.5 mb-2">
                        {tags.map(tag => (
                            <span
                                key={tag}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-primary/10 text-primary"
                            >
                                {tag}
                                <button
                                    type="button"
                                    onClick={() => handleRemoveTag(tag)}
                                    className="hover:bg-primary/20 rounded-full p-0.5"
                                    aria-label={`Remove tag ${tag}`}
                                >
                                    <X className="h-3 w-3" />
                                </button>
                            </span>
                        ))}
                    </div>
                    <div className="flex items-center gap-1.5">
                        <input
                            type="text"
                            value={newTag}
                            onChange={(e) => setNewTag(e.target.value)}
                            onKeyDown={(e) => e.key === 'Enter' && handleAddTag()}
                            placeholder="Add tag..."
                            className="flex-1 px-2 py-1 text-xs rounded border border-border bg-background focus:ring-1 focus:ring-ring outline-none"
                        />
                        <button
                            type="button"
                            onClick={handleAddTag}
                            disabled={!newTag.trim()}
                            className="p-1 rounded hover:bg-accent text-muted-foreground disabled:opacity-50"
                            aria-label="Add tag"
                        >
                            <Plus className="h-3.5 w-3.5" />
                        </button>
                    </div>
                </div>

                {/* Person-level Notes */}
                <div className="px-6 py-4 border-b border-border">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">Notes</h3>
                    <NotesField
                        key={handle}
                        initialValue={notes}
                        onSave={handleSaveNotes}
                        placeholder="Add notes about this contact..."
                    />
                </div>

                {/* AT Protocol (future) */}
                <div className="px-6 py-4">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">Identity</h3>
                    <p className="text-xs text-muted-foreground italic">
                        AT Protocol identity fields will appear here in a future update.
                    </p>
                </div>
            </div>
        </div>
    );
}
