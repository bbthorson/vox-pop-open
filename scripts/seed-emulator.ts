/**
 * Seed script for Firebase emulators.
 *
 * Populates Firestore with test data for the org-as-context model:
 * - 2 users (nilay, brad) with handles
 * - 1 organization (The Verge) with slug "verge" and rssFeedUrl
 * - Org membership for both users
 * - 3 org-context prompts (authored by different users, orgId set)
 * - 2 personal prompts (no orgId)
 *
 * Usage:
 *   FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 npx tsx scripts/seed-emulator.ts
 */

import * as admin from 'firebase-admin';

// Point at emulator
process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';

if (!admin.apps.length) {
  admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT || 'vox-pop-simple' });
}
const db = admin.firestore();

// --- IDs ---
const USER_NILAY_ID = 'user_nilay_001';
const USER_BRAD_ID = 'user_brad_001';
const ORG_VOXPOP_DEFAULT = 'org_voxpop_default';
const ORG_VERGE_ID = 'org_verge_001';

const PROMPT_ORG_1 = 'prompt_org_001';
const PROMPT_ORG_2 = 'prompt_org_002';
const PROMPT_ORG_3 = 'prompt_org_003';
const PROMPT_PERSONAL_1 = 'prompt_personal_001';
const PROMPT_PERSONAL_2 = 'prompt_personal_002';

async function seed() {
  console.log('=== Seeding Firebase Emulator ===\n');

  const now = admin.firestore.Timestamp.now();
  const daysAgo = (n: number) =>
    admin.firestore.Timestamp.fromDate(new Date(Date.now() - n * 86400000));

  // --- Users ---
  const users = [
    {
      id: USER_NILAY_ID,
      handle: 'nilay',
      displayName: 'Nilay Patel',
      bio: 'Editor-in-chief of The Verge. Host of Decoder.',
      avatarUrl: 'https://placehold.co/200x200/7c3aed/white?text=NP',
      domain: 'voxpop.com',
      createdAt: daysAgo(90),
      tier: 'creator_pro',
      status: 'active',
      orgMemberships: { [ORG_VOXPOP_DEFAULT]: 'member', [ORG_VERGE_ID]: 'owner' },
    },
    {
      id: USER_BRAD_ID,
      handle: 'brad',
      displayName: 'Brad Thorson',
      bio: 'Building Vox Pop.',
      avatarUrl: 'https://placehold.co/200x200/2563eb/white?text=BT',
      domain: 'voxpop.com',
      createdAt: daysAgo(120),
      tier: 'creator_pro',
      status: 'active',
      orgMemberships: { [ORG_VOXPOP_DEFAULT]: 'member', [ORG_VERGE_ID]: 'admin' },
    },
  ];

  for (const user of users) {
    await db.collection('users').doc(user.id).set(user);
    await db.collection('handles').doc(user.handle).set({ uid: user.id });
    console.log(`  User: @${user.handle} (${user.id})`);
  }

  // --- Default Vox Pop Org ---
  const defaultOrg = {
    id: ORG_VOXPOP_DEFAULT,
    name: 'Vox Pop',
    slug: 'voxpop',
    description: 'The default Vox Pop community.',
    ownerId: 'system',
    createdAt: daysAgo(365),
    tier: 'free',
    domainVerified: false,
  };

  await db.collection('organizations').doc(defaultOrg.id).set(defaultOrg);

  // Add both users to default org
  for (const user of users) {
    await db.collection('organizations').doc(ORG_VOXPOP_DEFAULT)
      .collection('members').doc(user.id)
      .set({ orgId: ORG_VOXPOP_DEFAULT, userId: user.id, role: 'member', joinedAt: user.createdAt });
  }
  console.log(`  Default org: ${defaultOrg.name} (@${defaultOrg.slug})`);

  // --- The Verge Organization ---
  const org = {
    id: ORG_VERGE_ID,
    name: 'The Verge',
    slug: 'verge',
    description: 'The Verge covers the intersection of technology, science, art, and culture.',
    avatarUrl: 'https://placehold.co/200x200/f43f5e/white?text=TV',
    rssFeedUrl: 'https://feeds.megaphone.fm/vergecast',
    websiteUrl: 'https://www.theverge.com',
    ownerId: USER_NILAY_ID,
    createdAt: daysAgo(60),
    tier: 'business',
    domainVerified: false,
  };

  await db.collection('organizations').doc(org.id).set(org);

  // Org membership subcollection
  await db.collection('organizations').doc(ORG_VERGE_ID)
    .collection('members').doc(USER_NILAY_ID)
    .set({ role: 'owner', joinedAt: daysAgo(60) });
  await db.collection('organizations').doc(ORG_VERGE_ID)
    .collection('members').doc(USER_BRAD_ID)
    .set({ role: 'admin', joinedAt: daysAgo(30) });

  console.log(`  Org: ${org.name} (@${org.slug})`);

  // --- Org Prompts (orgId set, different authors) ---
  const orgPrompts = [
    {
      id: PROMPT_ORG_1,
      authorId: USER_NILAY_ID,
      orgId: ORG_VERGE_ID,
      createdBy: USER_NILAY_ID,
      title: 'What did you think of the Apple Vision Pro review?',
      description: 'We just published our full review. Drop a voice note with your hot takes.',
      audioUrl: '',
      createdAt: daysAgo(5),
      status: 'live',
      aiStatus: 'complete',
      aiSummary: 'Nilay asks listeners for their reaction to The Verge\'s Apple Vision Pro review.',
    },
    {
      id: PROMPT_ORG_2,
      authorId: USER_BRAD_ID,
      orgId: ORG_VERGE_ID,
      createdBy: USER_BRAD_ID,
      title: 'Best podcast app in 2026?',
      description: 'We\'re doing a listener segment on Decoder. What\'s your go-to podcast app and why?',
      audioUrl: '',
      createdAt: daysAgo(3),
      status: 'live',
      aiStatus: 'complete',
      aiSummary: 'Brad polls listeners on their favorite podcast apps for an upcoming Decoder segment.',
    },
    {
      id: PROMPT_ORG_3,
      authorId: USER_NILAY_ID,
      orgId: ORG_VERGE_ID,
      createdBy: USER_NILAY_ID,
      title: 'Your unpopular tech opinion',
      description: 'Tell us your most unpopular tech take. The spicier the better.',
      audioUrl: '',
      createdAt: daysAgo(1),
      status: 'live',
      aiStatus: 'complete',
      aiSummary: 'Listeners share their most unpopular tech opinions for the show.',
    },
  ];

  for (const prompt of orgPrompts) {
    await db.collection('prompts').doc(prompt.id).set(prompt);
    console.log(`  Org prompt: "${prompt.title}" by ${prompt.authorId}`);
  }

  // --- Personal Prompts (no orgId) ---
  const personalPrompts = [
    {
      id: PROMPT_PERSONAL_1,
      authorId: USER_BRAD_ID,
      createdBy: USER_BRAD_ID,
      title: 'How do you use voice notes?',
      description: 'I\'m curious how people use async voice — DMs, group chats, social?',
      audioUrl: '',
      createdAt: daysAgo(10),
      status: 'live',
      aiStatus: 'complete',
      aiSummary: 'Brad asks about voice note usage habits.',
    },
    {
      id: PROMPT_PERSONAL_2,
      authorId: USER_NILAY_ID,
      createdBy: USER_NILAY_ID,
      title: 'Should I get a mechanical keyboard?',
      description: 'I\'ve been using the Magic Keyboard for years. Convince me to switch.',
      audioUrl: '',
      createdAt: daysAgo(7),
      status: 'live',
      aiStatus: 'complete',
      aiSummary: 'Nilay debates switching to a mechanical keyboard.',
    },
  ];

  for (const prompt of personalPrompts) {
    await db.collection('prompts').doc(prompt.id).set(prompt);
    console.log(`  Personal prompt: "${prompt.title}" by ${prompt.authorId}`);
  }

  console.log('\n=== Seed Complete ===');
  console.log(`\nTest URLs (once dev server is running):`);
  console.log(`  Org profile:     http://localhost:3000/@verge`);
  console.log(`  Org prompt:      http://localhost:3000/@verge/${PROMPT_ORG_1}`);
  console.log(`  Org RSS feed:    http://localhost:3000/feeds/@verge/rss`);
  console.log(`  User profile:    http://localhost:3000/@nilay`);
  console.log(`  User prompt:     http://localhost:3000/@nilay/${PROMPT_PERSONAL_2}`);
  console.log(`  User RSS feed:   http://localhost:3000/feeds/@nilay/rss`);
}

seed().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
