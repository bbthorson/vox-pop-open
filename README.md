# Vox Pop

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

Vox Pop is an engagement and productivity tool for content creators, podcasters, and communities. It allows creators to capture high-quality audio responses from their audience, streamline their workflow, and engage directly with their most dedicated listeners.

## Open-Core Model

Vox Pop follows an **open-core** model. The base platform for recording and receiving voice messages is open source and self-hostable. Premium features (AI transcription, voice isolation, etc.) are layered on top through the hosted application and paid tiers. See [FEATURES.md](FEATURES.md) for the full tier breakdown.

## Tech Stack

- **Frontend (Web):** Next.js (App Router), React, Tailwind CSS
- **Frontend (Mobile):** Expo (React Native), TypeScript
- **UI Components:** Shadcn/UI, Radix UI
- **Backend:** Firebase (Authentication [Phone + Magic Link], Firestore, Storage, Cloud Functions)
- **AI Integration:** Google Gemini 1.5 Flash (Audio Transcription & Summarization)
- **Logging/Ops:** Winston (Structured Logging), Custom API Rate Limiting
- **Testing:** Vitest (Unit/Component), Playwright (E2E)
- **Shared Types:** Zod for type-safe data validation (Records, Views, DTOs).

## Getting Started

Follow these steps to set up the project locally.

### Prerequisites

- Node.js (Version 22, as specified in `.nvmrc`)
- npm (or your preferred package manager)
- A Firebase project

### Installation

1.  **Clone the repository:**
    ```bash
    git clone https://github.com/bbthorson/vox-pop-simple.git
    cd vox-pop-simple
    ```

2.  **Install dependencies:**
    ```bash
    npm install
    ```

3.  **Set up environment variables:**
    Copy the example env files and fill in your Firebase project values:
    ```bash
    cp apps/web/.env.example apps/web/.env.local
    ```
    See `apps/web/.env.example` and `functions/.env.example` for all required variables. You can get Firebase config values from your Firebase project settings.

4.  **Run the development server:**
    *   **Web App:** `npm run dev` (runs the web workspace)
    *   **Mobile App:** `cd apps/mobile && npm start`
    
    The web app will start at `http://localhost:9002`.

## Documentation

- **[Project Context & Rules](GEMINI.md):** The single source of truth for architecture, workflow rules, and coding standards.
- **[Design System](specs/design-system.md):** Specifications for UI components and styling.
- **[Authentication Architecture](specs/auth-architecture.md):** Details on the authentication flow and architecture.
- **[Data Model](specs/data-model.md):** Details on the application's data structure and relationships.
- **[Testing Strategy](specs/testing-strategy.md):** Overview of the testing approach, tools, and methodologies.

## License

MIT - see [LICENSE](LICENSE) for details.