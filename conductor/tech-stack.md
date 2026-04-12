# Technology Stack

## Frontend
*   **Next.js 16 (App Router):** Core framework for routing and server-side rendering.
*   **React 19:** UI library.
*   **Tailwind CSS:** Utility-first CSS framework for styling.
*   **Shadcn/UI & Radix UI:** Accessible component primitives and pre-built components.
*   **TanStack Query (React Query):** Data fetching, caching, and state synchronization.
*   **Hybrid Authentication**: Supports both secure session cookies (Next.js) and standard Firebase ID Tokens (Bearer) for third-party API clients.
*   **Framer Motion:** For smooth UI animations and transitions.
*   **Lucide React:** Icon library.

## Backend & Infrastructure (Firebase)
*   **Firebase Authentication:** Managing user accounts (Phone + Magic Link).
*   **Cloud Firestore:** NoSQL document database for application data.
*   **Firebase Storage:** Hosting captured audio files.
*   **Cloud Functions for Firebase:** Serverless backend logic.

## Data Validation & Shared Logic
*   **Zod:** Centralized schema definition and validation for Records, Views, and DTOs. Found in `shared/`.
*   **TypeScript:** Static typing for improved developer experience and code quality.

## Testing & Quality Assurance
*   **Vitest:** For fast unit and component testing.
*   **Playwright:** For comprehensive end-to-end browser testing.
*   **ESLint:** Pluggable linting for JavaScript and TypeScript.

## Deployment & Environments
*   **App Hosting (Firebase):** Next.js optimized hosting environment.
*   **Firebase Emulators:** For full local development environment reproduction.
