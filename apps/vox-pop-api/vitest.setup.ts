/**
 * Suite-wide setup.
 *
 * ## Why `DATABASE_URL` is cleared
 *
 * `lib/ports/bindings.ts` selects Postgres or Firebase from the presence of
 * `DATABASE_URL`, read per call. That is the right rule for a deployment and a
 * trap for a test run: anyone who has exported the secret to run a migration or
 * the backfill would silently flip every route test onto the Postgres bindings,
 * against their real Neon branch. The failures would be confusing, and the
 * successes would be worse.
 *
 * So the suite pins the selection. Route tests exercise the seam and mock it;
 * the Postgres adapter tests replace `lib/neon.js` wholesale with the PGlite
 * harness and never read this variable. Neither wants the ambient value, and
 * nothing in the suite should ever reach a real database.
 */
delete process.env.DATABASE_URL;
