---
status: active
last_validated: 2026-07-16
---

# Vox Pop API Documentation Index

Vox Pop defaults to **code and configuration files as the single source of truth** for API contracts. This keeps documentation in sync with execution and prevents manual documentation drift.

---

## 1. Public Platform API (Open Core)
The public REST API (`/api/v1/*`) handles core platform resources (identity, prompts, replies, and organizations).

*   **Antiphony Repository**: [github.com/bbthorson/antiphony](https://github.com/bbthorson/antiphony)
    *   This is the standalone open-core service defining post, profile, and tenant lexicon declarations.
*   **Interactive Reference**: Renders via Scalar at [docs.antiphony.dev](https://docs.antiphony.dev) (our developer docs site).
*   **Implementation**: Open-core route handlers are defined in the standalone Antiphony service.

---

## 2. App-Specific & Internal APIs
Internal endpoints, webhooks, and BFF (Backend-for-Frontend) endpoints are documented locally within their respective application directories.

*   **Creator Dashboard (BFF)**:
    *   Includes session auth, AT Protocol OAuth callbacks, and CSP reporting.
    *   **Location**: [apps/vox-pop-api/](../apps/vox-pop-api/) (Refer to Hono route declarations and inline docs).
*   **Telephony Connector**:
    *   Includes Twilio integration webhooks and SIP lookups.
    *   **Location**: [apps/telephony/](../apps/telephony/) (Refer to telephony route logic).
*   **Relationships CRM**:
    *   Includes viewer-scoped contact notes/tags and identity-merge.
    *   **Location**: [apps/vox-pop-api/](../apps/vox-pop-api/) under `/api/v1/people/*`. This was
        briefly its own `apps/relationships/` deployable; it folded into the BFF on 2026-07-25 (see
        `specs/data-separation.md` § Where it lives).
