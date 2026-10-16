import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Slider } from './slider';

describe('Slider component', () => {
  it('should render the slider', () => {
    render(<Slider defaultValue={[50]} max={100} step={1} />);
    const slider = screen.getByRole('slider');
    expect(slider).toBeInTheDocument();
  });
});
