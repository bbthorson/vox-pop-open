# Dashboard Route Group `(dashboard)`

This directory contains the **Authenticated Route Group** for the application. All routes within this folder share a common layout and require user authentication.

## Layout

The layout is defined in `layout.tsx` and wraps all child pages with the `AppLayout` component. This provides:
- **Authentication Check**: Redirects unauthenticated users to `/login`.
- **App Bar**: A consistent top navigation bar (Left-aligned logo, "New Prompt" / "Settings" buttons).
- **Structure**: Standard page container and styling.

## Routes & Domain Mapping

| Route | Directory | Description |
| :--- | :--- | :--- |
| `/dashboard` | `dashboard` | The main user feed and overview. |
| `/prompts` | `prompts` | **(Formerly Vox)** Displays prompts and their replies. |
| `/listeners` | `listeners` | **(Formerly Pop)** Displays listener engagement and stats. |
| `/onboard` | `onboard` | The user onboarding flow. |
| `/settings` | `settings` | User profile and application settings. |
| `/new-prompt` | `new-prompt` | The flow for creating a new prompt. |

## Key Concepts

- **Prompts (Vox)**: The content creators make.
- **Listeners (Pop)**: The audience engaging with the content.
