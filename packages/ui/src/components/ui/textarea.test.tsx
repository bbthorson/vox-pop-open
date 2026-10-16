import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Textarea } from './textarea';

describe('Textarea component', () => {
  it('should render the textarea and allow typing', () => {
    render(<Textarea placeholder="Test Textarea" />);
    const textareaElement = screen.getByPlaceholderText('Test Textarea') as HTMLTextAreaElement;
    expect(textareaElement).toBeInTheDocument();

    fireEvent.change(textareaElement, { target: { value: 'Hello' } });
    expect(textareaElement.value).toBe('Hello');
  });
});
