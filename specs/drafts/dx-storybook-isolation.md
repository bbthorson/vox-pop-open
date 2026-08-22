# Specification: Component Isolation Sandbox with Storybook

Status: Proposed (2026-06-20). Sandbox for isolated styling and testing of UI components.

---

## 1. Problem & Context

Currently, presentational components (e.g., dial pads, profile headers, prompt cards, custom inputs) reside in `@vox-pop/ui` or `apps/web/src/components`. To view, style, or test these components in different states (e.g. loading, error, empty, overflowing text), developers must navigate to specific page routes and manually trigger database/API states.

This process is slow, makes styling new components tedious, and increases the difficulty of conducting accessibility (a11y) audits or visual QA across responsive breakpoints.

---

## 2. Proposed Changes

We will set up **Storybook** inside `@vox-pop/ui` (and optionally `@vox-pop/brand-ui`) to provide a sandbox environment where developers can render and interact with UI primitives in isolation from Next.js routes, React Query, or Firebase Auth.

### A. Configure Storybook in `@vox-pop/ui`

Initialize Storybook config under `packages/ui/.storybook/`:

1. **`.storybook/main.ts`** (Configure paths and Tailwind/PostCSS integration):
   ```typescript
   import type { StorybookConfig } from "@storybook/react-vite";

   const config: StorybookConfig = {
     stories: ["../src/**/*.mdx", "../src/**/*.stories.@(js|jsx|mjs|ts|tsx)"],
     addons: [
       "@storybook/addon-links",
       "@storybook/addon-essentials",
       "@storybook/addon-interactions",
       "@storybook/addon-a11y" // Critical for accessibility validation
     ],
     framework: {
       name: "@storybook/react-vite",
       options: {},
     },
     viteFinal: async (config) => {
       // Support Tailwind and preset styles
       return config;
     },
   };
   export default config;
   ```

2. **`.storybook/preview.ts`** (Configure decorators, viewports, and styles):
   ```typescript
   import type { Preview } from "@storybook/react";
   import "@vox-pop/design-tokens/dist/tokens.css"; // Load tailwind presets/globals
   import "../src/globals.css"; // Shared UI CSS

   const preview: Preview = {
     parameters: {
       controls: {
         matchers: {
           color: /(background|color)$/i,
           date: /Date$/i,
         },
       },
       viewport: {
         // Enable easy toggle between Mobile/Tablet/Desktop presets
         viewports: {
           mobile: { name: "Mobile", styles: { width: "375px", height: "667px" } },
           tablet: { name: "Tablet", styles: { width: "768px", height: "1024px" } },
           desktop: { name: "Desktop", styles: { width: "1440px", height: "900px" } },
         },
       },
     },
   };
   export default preview;
   ```

### B. Add Scripts to `@vox-pop/ui/package.json`

Add Storybook commands to the workspace package scripts:

```json
{
  "scripts": {
    "build": "tsc",
    "typecheck": "tsc --noEmit",
    "storybook": "storybook dev -p 6006",
    "build-storybook": "storybook build"
  }
}
```

Add root script in `package.json`:
```json
"storybook:ui": "npm run storybook -w @vox-pop/ui"
```

---

## 3. Example Story (`packages/ui/src/components/ui/button.stories.tsx`)

A standard Storybook story defining primary, secondary, and disabled button states:

```typescript
import type { Meta, StoryObj } from '@storybook/react';
import { Button } from './button';

const meta = {
  title: 'Primitives/Button',
  component: Button,
  tags: ['autodocs'],
  argTypes: {
    variant: {
      control: 'select',
      options: ['default', 'destructive', 'outline', 'secondary', 'ghost', 'link'],
    },
    size: {
      control: 'select',
      options: ['default', 'sm', 'lg', 'icon'],
    },
  },
} satisfies Meta<typeof Button>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    children: 'Record Response',
    variant: 'default',
  },
};

export const Outline: Story = {
  args: {
    children: 'Cancel',
    variant: 'outline',
  },
};

export const Disabled: Story = {
  args: {
    children: 'Sending...',
    disabled: true,
  },
};
```

---

## 4. Benefits

- **Component Catalog**: Serves as interactive documentation for existing UI tokens, components, and layouts.
- **a11y Auditing Built-In**: `@storybook/addon-a11y` highlights contrast ratio errors, missing labels, and keyboard accessibility violations directly in the story preview panel.
- **Zero App State Dependency**: You can design and tweak complex states (e.g. rendering audio waveform loading bars) without actually uploading real audio files or mocking backend responses.

---

## 5. Verification Plan

1. Run the local Storybook dev server:
   ```bash
   npm run storybook:ui
   ```
2. Navigate to `http://localhost:6006` in the browser.
3. Verify that the button, card, and other primitive stories load, style controls are functional, and custom breakpoints can be toggled.
