# Product Guidelines

## Brand Voice & Personality
*   **Modern & Minimalist:** The Beta focus is on speed, utility, and seamlessness. We are a "utility first" tool that respects the creator's existing workflow.
*   **Reliable Utility:** We are professional and dependable, acting as a trusted part of the creator's tech stack, not a replacement for their entire studio.
*   **Forward-Looking:** We build with the intent that our "power users" might eventually consume our value via API/Integration, meaning our standalone UI must be lean and focused.

## User Experience (UX) Principles
*   **Frictionless Listener Experience (Critical):** Listeners MUST be able to record and submit audio without creating an account, downloading an app, or jumping through hoops. "One tap to record" is the gold standard.
*   **Speed & Efficiency:** The dashboard interactions (creating prompts, reviewing audio) must be instant. We respect the creator's time.
*   **Clear Handoffs:** It must be immediately obvious how to get a prompt "out" to the world (share links) and how to get content "in" to the creator's edit (download/export).

## Visual Identity & Design System
*   **Adaptable Neutrality:** The UI should use a clean, neutral palette that doesn't clash with a creator's brand or a future host website.
*   **Native Feel:** Components should feel at home on the web (and mobile web), using standard patterns that users instinctively understand. This prepares us for future "embeddable" contexts.
*   **Strategic Branding:** Branding should be present and polished, but minimal enough that it doesn't distract. It should exist to drive awareness and serve as a value-add removal feature for future premium tiers.
*   **Accessibility First:** While neutral, contrast and tap targets must meet accessibility standards to ensure every listener can participate.
*   **Audio Standardization:** We strictly use `audio/webm` for internal recording and storage to ensure cross-browser reliability and accurate metadata. We avoid "format lying" (e.g., mislabeling WebM as WAV).

## Workflow & Development Standards
*   **"Vibe" Limit:** Functional > Perfect. Ship it when it works well, refine it based on usage.
*   **Public-First API Mindset:** Build backend services as if they will be consumed by third parties (because they eventually will be).
