# Vox Pop API Documentation Index

Vox Pop defaults to **code and configuration files as the single source of truth** for API contracts. This keeps documentation in sync with execution and prevents manual documentation drift.

---

## 1. Public Platform API (Open Core)
The public REST API (`/api/v1/*`) handles core platform resources (identity, prompts, replies, and organizations).

*   **OpenAPI Contract**: [apps/core-api/openapi.json](../apps/core-api/openapi.json)
    *   This is the machine-readable contract generated directly from our live Hono route declarations.
    *   CI verifies the set of public routes against [openapi.surface.json](../apps/core-api/openapi.surface.json) on every pull request.
*   **Interactive Reference**: Renders via Scalar at [vox-pop-docs.web.app](https://vox-pop-docs.web.app) (our developer docs site).
*   **Implementation**: Look directly at the route files in [apps/core-api/src/adapters/inbound/rest/](../apps/core-api/src/adapters/inbound/rest/) for Zod validation schemas and route logic.

---

## 2. App-Specific & Internal APIs
Internal endpoints, webhooks, and BFF (Backend-for-Frontend) endpoints are documented locally within their respective application directories.

*   **Creator Dashboard (BFF)**:
    *   Includes session auth, AT Protocol OAuth callbacks, and CSP reporting.
    *   **Location**: [apps/web/src/app/api/](../apps/web/src/app/api/) (Refer to Next.js route handlers and inline comments).
*   **Telephony Connector**:
    *   Includes Twilio integration webhooks and SIP lookups.
    *   **Location**: [apps/telephony/](../apps/telephony/) (Refer to telephony route logic).
*   **Relationships CRM Service**:
    *   Includes viewer-scoped contact notes and the opt-in discovery directory.
    *   **Location**: [apps/relationships/](../apps/relationships/) (Refer to Hono adapter controllers).
