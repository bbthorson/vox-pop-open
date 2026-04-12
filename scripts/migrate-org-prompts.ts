/**
 * Migration: Org-as-Context Prompt Model
 *
 * Migrates existing prompts where authorId is an org ID to the new model:
 * - Sets orgId = authorId (the current org ID)
 * - Sets authorId = createdBy (the actual user who created it)
 * - For prompts where createdBy is missing, sets authorId to the org's ownerId
 *
 * Usage:
 *   npx tsx scripts/migrate-org-prompts.ts [--dry-run]
 *
 * Requires GOOGLE_APPLICATION_CREDENTIALS or Firebase emulator environment.
 */

import * as admin from 'firebase-admin';

const DRY_RUN = process.argv.includes('--dry-run');

async function main() {
  // Initialize Firebase Admin
  if (!admin.apps.length) {
    admin.initializeApp();
  }
  const db = admin.firestore();

  console.log(`\n=== Migrate Org-Owned Prompts to Org-as-Context Model ===`);
  console.log(`Mode: ${DRY_RUN ? 'DRY RUN (no writes)' : 'LIVE'}\n`);

  // Step 1: Get all organization IDs
  const orgsSnapshot = await db.collection('organizations').get();
  const orgMap = new Map<string, { id: string; ownerId: string; name: string }>();

  for (const doc of orgsSnapshot.docs) {
    const data = doc.data();
    orgMap.set(doc.id, {
      id: doc.id,
      ownerId: data.ownerId,
      name: data.name,
    });
  }

  console.log(`Found ${orgMap.size} organizations: ${[...orgMap.values()].map(o => o.name).join(', ')}`);

  if (orgMap.size === 0) {
    console.log('No organizations found. Nothing to migrate.');
    return;
  }

  // Step 2: Find prompts where authorId matches an org ID
  let migratedCount = 0;
  let skippedCount = 0;
  let errorCount = 0;

  for (const [orgId, org] of orgMap) {
    const promptsSnapshot = await db
      .collection('prompts')
      .where('authorId', '==', orgId)
      .get();

    console.log(`\nOrg "${org.name}" (${orgId}): ${promptsSnapshot.size} prompts to migrate`);

    for (const doc of promptsSnapshot.docs) {
      const data = doc.data();

      // Already migrated (has orgId set)
      if (data.orgId) {
        console.log(`  SKIP ${doc.id} — already has orgId=${data.orgId}`);
        skippedCount++;
        continue;
      }

      // Determine the real author
      const realAuthorId = data.createdBy || org.ownerId;

      const update = {
        orgId: orgId,
        authorId: realAuthorId,
      };

      console.log(`  ${DRY_RUN ? 'WOULD MIGRATE' : 'MIGRATING'} ${doc.id}: authorId ${orgId} → ${realAuthorId}, orgId → ${orgId}`);

      if (!DRY_RUN) {
        try {
          await doc.ref.update(update);
          migratedCount++;
        } catch (err) {
          console.error(`  ERROR migrating ${doc.id}:`, err);
          errorCount++;
        }
      } else {
        migratedCount++;
      }
    }
  }

  console.log(`\n=== Migration Summary ===`);
  console.log(`Migrated: ${migratedCount}`);
  console.log(`Skipped (already done): ${skippedCount}`);
  console.log(`Errors: ${errorCount}`);
  if (DRY_RUN) {
    console.log(`\nThis was a DRY RUN. Run without --dry-run to apply changes.`);
  }
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
