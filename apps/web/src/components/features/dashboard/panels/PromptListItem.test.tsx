import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { PromptListItem } from './PromptListItem';
import { PromptView, ProfileView } from 'shared/types';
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
        expect(screen.getByText('Active')).toBeDefined();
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
