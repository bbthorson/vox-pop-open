## 2026-01-10 - Nested Interactive Elements in Cards
**Learning:** React components like `<Button>` render semantic `<button>` tags by default. When placing a visual "button" inside a clickable card (which already has `role="button"`), this creates invalid nested interactive controls.
**Action:** Use `buttonVariants` from the design system on a `div` or `span` for the internal element to maintain the visual style without the semantic conflict. Ensure the outer container has a descriptive `aria-label` if the content doesn't fully describe the action.

## 2026-01-26 - Navigation Accessibility
**Learning:** Navigation components (`AppSidebar`, `MobileBottomNav`) often rely on visual cues (colors) for active states but lack the semantic `aria-current="page"` attribute for screen readers.
**Action:** Ensure all navigation links include `aria-current={isActive ? 'page' : undefined}` to programmatically indicate the current page. Also verify icon-only links have `aria-label`.
