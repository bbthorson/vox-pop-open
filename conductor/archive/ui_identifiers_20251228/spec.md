# Track Spec: Standardized UI Identifiers (data-testid)

## Overview
To improve the "agent-friendliness" and testability of Vox Pop, we will implement a standardized system of unique identifiers (`data-testid`) across the entire UI. This will allow coding agents and automated testing tools (Playwright) to reliably locate, interact with, and verify components regardless of their visual styling or DOM nesting.

## Functional Requirements
- **Standard Attribute:** All primary interactive elements and semantic containers MUST use the `data-testid` attribute.
- **Naming Convention:** Use kebab-case reflecting the component's purpose or role (e.g., `prompt-list-container`, `record-audio-button`).
- **Scope of Implementation:**
    - **Containers:** Major layout sections, cards, lists, and forms.
    - **Interactions:** Buttons, inputs, links, and custom controls (like the audio recorder).
- **Consistency:** Ensure that dynamically generated items (like list entries) have predictable IDs (e.g., `prompt-item-{id}`).

## Non-Functional Requirements
- **Performance:** Identifiers should not impact runtime performance.
- **Maintainability:** IDs should be descriptive enough that developers understand their purpose without needing to look at the rendered UI.

## Acceptance Criteria
- [ ] Core Dashboard components (Prompt management, Navigation) have `data-testid` attributes.
- [ ] Public-facing pages (Listener recording flow) have `data-testid` attributes.
- [ ] Global layout elements (Sidebar, Header) have `data-testid` attributes.
- [ ] A small set of Playwright tests is updated or added to verify that components are reachable via these new IDs.

## Out of Scope
- Changing existing CSS classes or internal component logic (this is purely an "observability" layer).
- Implementing these IDs in third-party libraries where we don't control the source (unless wrapped).
