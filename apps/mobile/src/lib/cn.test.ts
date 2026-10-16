import { describe, it, expect } from 'vitest';
import { cn } from './cn';

/**
 * `cn` is three lines wrapping two libraries, so these are not really testing
 * our code — they are pinning the **version pairing**, which is the part that
 * can break underneath us.
 *
 * apps/mobile is on Tailwind v4 while `tailwind-merge` is 2.6.1, which was
 * built against v3's utility set. That mismatch is fine today because every
 * class the primitives use exists in both, and twMerge's behaviour on a class
 * it doesn't recognise is to pass it through unmerged rather than drop it. But
 * "fine today" is exactly the kind of claim worth a test: if a conflict stops
 * collapsing, nothing throws — a caller's `className` quietly loses to the
 * component's base class, and only on some properties. See the doc comment in
 * cn.ts for why the collapse is load-bearing on native at all.
 */
describe('cn', () => {
    it('collapses conflicting utilities to the last one', () => {
        expect(cn('px-4', 'px-3')).toBe('px-3');
        expect(cn('h-12', 'h-9')).toBe('h-9');
        expect(cn('rounded-xl', 'rounded-full')).toBe('rounded-full');
        expect(cn('gap-3', 'gap-2')).toBe('gap-2');
        expect(cn('opacity-50', 'opacity-60')).toBe('opacity-60');
    });

    it('collapses colours across opacity modifiers', () => {
        // The `/15` slash syntax compiles to `color-mix()` under Tailwind v4.
        // twMerge has to see through the modifier to know these are the same
        // property, or a selected row would keep its unread background too.
        expect(cn('bg-accent/15', 'bg-muted/50')).toBe('bg-muted/50');
        expect(cn('text-foreground', 'text-muted-foreground')).toBe('text-muted-foreground');
    });

    it('collapses a named size against an arbitrary one', () => {
        expect(cn('text-[13px]', 'text-sm')).toBe('text-sm');
        expect(cn('min-h-[80px]', 'min-h-0')).toBe('min-h-0');
    });

    it('keeps a side-specific border alongside the all-sides one', () => {
        // DashboardListRow depends on this exact pair: `border-border/50` sets
        // the divider while `border-l-primary` paints the selection rail. If
        // twMerge treated them as one group the rail would erase the divider.
        expect(cn('border-border/50', 'border-l-primary')).toBe(
            'border-border/50 border-l-primary',
        );
    });

    it('keeps a variant-prefixed class alongside its unprefixed twin', () => {
        // Also DashboardListRow: the pressed tint is `active:bg-accent/10` over
        // a selected `bg-accent/15`. Collapsing these would drop the press
        // feedback on selected rows, or the selection itself.
        expect(cn('bg-accent/15', 'active:bg-accent/10')).toBe(
            'bg-accent/15 active:bg-accent/10',
        );
    });

    it('drops falsy branches, which is how the variant maps are written', () => {
        // Written through a function rather than as `false && 'hidden'` so the
        // operands are not literals — which is both what the call sites really
        // look like (`emphasis === 'subtle' && 'opacity-60'` in
        // DashboardListRow) and what keeps `no-constant-binary-expression` from
        // flagging the line.
        const subtle = (emphasis: string) => emphasis === 'subtle';
        expect(cn('flex-1', subtle('default') && 'hidden', undefined, null, '')).toBe('flex-1');
        expect(cn('bg-muted/50', subtle('subtle') && 'opacity-60')).toBe(
            'bg-muted/50 opacity-60',
        );
    });
});
