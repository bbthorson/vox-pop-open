import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Input } from './input';

describe('Input component', () => {
  it('should render the input and allow typing', () => {
    render(<Input placeholder="Test Input" />);
    const inputElement = screen.getByPlaceholderText('Test Input') as HTMLInputElement;
    expect(inputElement).toBeInTheDocument();

    fireEvent.change(inputElement, { target: { value: 'Hello' } });
    expect(inputElement.value).toBe('Hello');
  });
});