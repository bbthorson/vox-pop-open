# Monorepo Applications Catalog

This directory contains the 6 sub-applications that comprise the Vox Pop platform.

---

## Catalog Overview

| Application | Port (Local) | Domain (Prod) | Deploy Target | Role & Scope |
| :--- | :--- | :--- | :--- | :--- |
| [core-api](./core-api) | `8090` | `api.voxpop.com` | Firebase App Hosting | **Canonical REST API (Hono)**: Handles users, prompts, replies, and organizations. Open-source core. |
| [web](./web) | `3000` | `inbox.voxpop.com` | Firebase App Hosting | **Creator Dashboard (Next.js)**: Inbox interface, creator settings, onboarding, session authentication. |
| [marketing](./marketing) | `3001` | `voxpop.com` (apex) | Firebase Hosting (Static) | **Marketing Site (Next.js)**: Clean landing page, features list, pricing, and terms. No Auth/Firebase dependencies. |
| [telephony](./telephony) | (Internal) | `telephony.voxpop.com` | Firebase App Hosting | **Twilio Connector (Hono)**: Handles Twilio IVR calls, SIP routing, dedicated numbers, and call verification. |
| [relationships](./relationships) | (Internal) | `relationships.voxpop.com` | Firebase App Hosting | **CRM Service (Hono)**: Handles per-viewer notes/tags and the opt-in hashed phone number discovery directory. |
| [embed](./embed) | `3002` | `embed.voxpop.com` | Firebase Hosting (Static) | **Voice Recorder Widget (Vite)**: Embedded iframe recorder injected on third-party sites for anonymous recording. |

---

## Port Mappings (Local Development)
When running the full local stack via `npm run dev:stack`, the following ports are mapped:
*   `3000`: Next.js Creator Dashboard (`apps/web`)
*   `8090`: Hono platform core (`apps/core-api` — port 8080 is reserved by the Firestore emulator)
*   `8080`: Firestore Local Emulator
*   `9099`: Firebase Auth Emulator
*   `9199`: Firebase Storage Emulator
*   `4000`: Firebase Emulator UI (inspections)
*   `3001`: Next.js Static Marketing (`apps/marketing`, optional manual start)
*   `3002`: Vite Embed Widget (`apps/embed`, optional manual start)

---

## Dependency Graph
```
        +--------------+        +-------------------+
        |  apps/web    |------->|  apps/relationships|
        |  (Next.js)   |        |  (CRM / Contacts) |
        +--------------+        +-------------------+
               |                          |
               | (HTTP via serverProxy)   |
               v                          v
        +-------------------------------------------+
        |             apps/core-api (Hono)          |
        |          (Canonical Platform Core)        |
        +-------------------------------------------+
               ^                          ^
               | (HTTP call-fw lookup)    | (Voicemail ingest)
        +---------------+                 |
        | apps/telephony|-----------------+
        | (Twilio/SIP)  |
        +---------------+
```
All applications depend on shared workspace packages under the `packages/` directory:
*   `@vox-pop/shared`: Types, schemas, views, and error definitions.
*   `@vox-pop/core`: Domain core classes, ports, and services.
*   `@vox-pop/ui`: Shared presentational UI elements (Shadcn/Radix).
