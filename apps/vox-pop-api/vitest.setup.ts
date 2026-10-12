/**
 * Suite-wide setup.
 *
 * ## Why `DATABASE_URL` is cleared
 *
 * `lib/neon.ts` reads `DATABASE_URL` per call and connects to whatever it
 * names. That is the right rule for a deployment and a trap for a test run:
 * anyone who has exported the secret to run a migration or a backfill would
 * have any test that reaches an unmocked `getSql()` write to their real Neon
 * branch. The failures would be confusing, and the successes would be worse.
 *
 * So the suite clears it. Route tests mock the bindings; the Postgres adapter
 * tests replace `lib/neon.js` wholesale with the PGlite harness and never read
 * this variable. Neither wants the ambient value, and nothing in the suite
 * should ever reach a real database — with this cleared, a test that tries
 * fails loudly with "DATABASE_URL is not set" instead.
 */
delete process.env.DATABASE_URL;
