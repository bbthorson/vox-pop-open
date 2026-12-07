import { render, screen } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import WebCaptureSettings from './WebCaptureSettings';

describe('WebCaptureSettings', () => {
  it('renders hosted page URL, embed snippet, and coming-soon widget branding', () => {
    render(<WebCaptureSettings handle="alice" />);
    expect(screen.getByText('Hosted pages')).toBeDefined();
    expect(screen.getByText(/\/@alice$/)).toBeDefined();
    expect(screen.getByText('Embed widget')).toBeDefined();
    expect(screen.getByText(/<vox-pop-prompt/)).toBeDefined();
    expect(screen.getByText('Widget branding')).toBeDefined();
    expect(screen.getByText('Soon')).toBeDefined();
  });

  it('prompts the user to set a handle when none is configured', () => {
    render(<WebCaptureSettings handle={null} />);
    expect(screen.getByText(/Public profile/)).toBeDefined();
  });
});
