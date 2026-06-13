import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { PromptListItem } from './PromptListItem';
import { PromptView, ProfileView } from 'shared/types/views';
import { describe, it, expect, vi } from 'vitest';

describe('PromptListItem', () => {
    const mockPrompt: PromptView = {
        record: {
            id: '1',
            authorId: 'user1',
            title: 'Test Prompt',
            description: 'Test Description',
            audioUrl: 'https://example.com/audio.mp3',
            createdAt: new Date(),
            status: 'live',
        },
        author: {
            id: 'user1',
            handle: 'testuser',
            displayName: 'Test User',
            avatarUrl: 'https://example.com/photo.jpg',
            unreadReplyCount: 0,
            newReplierCount: 0,
        } as unknown as ProfileView,
        replyCount: 5,
        likeCount: 0,
        visibility: 'public',
        tags: [],
    };

    it('renders correctly', () => {
        render(
            <PromptListItem
                prompt={mockPrompt}
                isActive={false}
                onSelect={vi.fn()}
            />
        );

        expect(screen.getByText('Test Prompt')).toBeDefined();
        // Check for "5 replies" or "reply" using regex
        expect(screen.getByText(/5 replies/i)).toBeDefined();
        // Active prompts should not render a status badge — only archived do.
        // Assert both labels are absent so a regression that flips which
        // badge renders (e.g. Archived shown on active prompts) is caught.
        expect(screen.queryByText('Active')).toBeNull();
        expect(screen.queryByText('Archived')).toBeNull();
    });

    it('renders the Archived badge when status is archived', () => {
        const archivedPrompt: PromptView = {
            ...mockPrompt,
            record: { ...mockPrompt.record, status: 'archived' },
        };
        render(
            <PromptListItem
                prompt={archivedPrompt}
                isActive={false}
                onSelect={vi.fn()}
            />
        );

        expect(screen.getByText('Archived')).toBeDefined();
    });

    it('applies active styles when isActive is true', () => {
        render(
            <PromptListItem
                prompt={mockPrompt}
                isActive={true}
                onSelect={vi.fn()}
            />
        );

        const button = screen.getByRole('button');
        expect(button.className).toContain('border-l-primary');
    });

    it('calls onSelect when clicked', () => {
        const handleSelect = vi.fn();
        render(
            <PromptListItem
                prompt={mockPrompt}
                isActive={false}
                onSelect={handleSelect}
            />
        );

        fireEvent.click(screen.getByRole('button'));
        expect(handleSelect).toHaveBeenCalledWith(mockPrompt);
    });
});
