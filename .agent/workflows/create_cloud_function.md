---
description: Scaffolding a Firebase Cloud Function (Triggers and Callables)
---

# Workflow: Create a Cloud Function

Use this workflow to safely scaffold a new Firebase Cloud Function (either a background Firestore trigger or a client callable HTTPS endpoint).

## Step 1: Determine the Function Type
Determine if the requested function is a **Trigger** or a **Callable**:
- **Triggers** (`functions/src/triggers/[domain].ts`): Runs automatically in the background when Firestore data changes (create, update, delete).
- **Callables** (`functions/src/callable/[domain].ts`): Runs on-demand when requested by a client (e.g., `generateVideo`).

## Step 2: Write the Function
If the function domain already exists (e.g., a new operation on `users`), add your code to the existing file. If it is a new domain, create a new file in the appropriate folder.

**CRITICAL RULE: Zod Schemas**
If accessing data, you **must** import the typed schema from `packages/shared/types/records.ts` to ensure consistency with the web and mobile apps.

### Boilerplate for a Firestore Trigger
```typescript
import { onDocumentCreated, onDocumentUpdated } from "firebase-functions/v2/firestore";
import * as logger from "firebase-functions/logger";
import { db } from "../admin";
import type { SomeRecord } from "../../../packages/shared/types/records"; // Import types

export const onSomeRecordCreated = onDocumentCreated(
    {
        document: "collectionName/{docId}",
        // memory: "1GiB", // Optional: boost if doing heavy computation
    },
    async (event) => {
        const snapshot = event.data;
        if (!snapshot) return;

        const docId = event.params.docId;
        const data = snapshot.data() as SomeRecord;

        // 1. Check for Idempotency — CRITICAL to prevent infinite loops
        // If this function updates the same document it triggers on,
        // you MUST check what changed to avoid re-triggering yourself.
        if (data.status === "processed") {
            logger.log("Already processed, skipping.");
            return;
        }

        // 2. Do Work...

        // 3. Update the record (the idempotency check in step 1 prevents infinite loops)
        await snapshot.ref.update({ status: "processed" });
    }
);
```

### Boilerplate for a Callable
```typescript
import { onCall, HttpsError } from "firebase-functions/v2/https";
import * as logger from "firebase-functions/logger";

export const doSomethingOnDemand = onCall(
    {
        // memory: "1GiB", // Optional: boost if doing heavy computation
    },
    async (request) => {
        // 1. Verify Authentication
        if (!request.auth) {
            throw new HttpsError("unauthenticated", "User must be logged in.");
        }
        const uid = request.auth.uid;

        // 2. Validate Payload (use Zod if complex)
        const { specificField } = request.data;
        if (!specificField) {
            throw new HttpsError("invalid-argument", "Missing specificField in payload.");
        }

        // 3. Do Work...
        logger.info(`Processing request for user ${uid}`);

        return { success: true, result: "data" };
    }
);
```

## Step 3: Register the Function
If you created a **new file**, you MUST export it in the master registrar.
1. Open `functions/src/index.ts`
2. Append `export * from "./triggers/[new_file]";` or `export * from "./callable/[new_file]";`

## Step 4: Verify Deployment Configuration
Functions deploy automatically on merge to `master`. If testing locally, remind the user that they can test this in the emulator using:
`npx firebase emulators:start --only functions,firestore,auth`
