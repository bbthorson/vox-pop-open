import { defineConfig, type UserConfig } from 'tsdown';

/**
 * Dual ESM/CJS build for `@vox-pop/shared`.
 *
 * Why a bundler instead of plain `tsc`: the source uses *extensionless*
 * relative imports (`from './types/records'`). Node's ESM resolver requires
 * explicit extensions, which `tsc` does not add — so a tsc-emitted ESM build
 * is broken at runtime. Rolldown (via tsdown) resolves the imports at build
 * time, producing working ESM and CJS.
 *
 * Output layout — two sibling trees with explicit, self-describing extensions
 * (no `package.json` `type` markers needed):
 *   dist/esm/  → `.js`  + `.d.ts`   ESM (ESM under the root `"type": "module"`);
 *               consumed via the `import` condition (external consumers).
 *   dist/cjs/  → `.cjs` + `.d.cts`  CommonJS (the extension forces CJS
 *               regardless of the root `type`); consumed via `require`
 *               (`functions` depends on this). This is what retires the old
 *               `dist/package.json {"type":"commonjs"}` marker hack.
 *
 * `zod` stays external so there is a single zod module instance across the
 * ESM/CJS boundary — without that, `@hono/zod-openapi`'s `.openapi()`
 * extension never reaches schemas defined here (the dual-package hazard this
 * whole setup exists to avoid).
 */
const entry = [
  'index.ts',
  'api-codecs.ts',
  'auth-tokens.ts',
  'nsid.ts',
  'errors/index.ts',
  'utils/index.ts',
  'observability/index.ts',
  'observability/report-error.ts',
  'types/api.ts',
  'types/audio-limits.ts',
  'types/blob.ts',
  'types/channels.ts',
  'types/deletion.ts',
  'types/envelope.ts',
  'types/feature-upsell.ts',
  'types/features.ts',
  'types/people.ts',
  'types/prompt-performance.ts',
  'types/prompt-share.ts',
  'types/private-prompts.ts',
  'types/prompts.ts',
  'types/records.ts',
  'types/remote-posts.ts',
  'types/replies.ts',
  'types/settings.ts',
  'types/spaces.ts',
  'types/stats.ts',
  'types/views.ts',
  'types/voicemail.ts',
  'types/webhooks.ts',
];

const common: UserConfig = {
  entry,
  deps: {
    // `zod` and `@antiphony/shared` both stay external so there is a single
    // module instance of each. For zod that is the dual-package hazard
    // `@hono/zod-openapi`'s `.openapi()` extension trips over; for the
    // contract it is the same argument one layer up — `types/audio.ts` and
    // `types/blob.ts` are re-exports of it, and bundling a copy in here would
    // put a second set of protocol schemas in the tree, which is the shape of
    // the problem adopting it was meant to remove. It is a real `dependency`,
    // so consumers resolve it. (tsdown already externalizes `dependencies`;
    // naming them keeps the intent from depending on that default.)
    neverBundle: ['zod', '@antiphony/shared'],
  },
  dts: true,
  sourcemap: false,
  treeshake: true,
  // tsdown minifies to `dce-only` by default; tsup did not minify at all.
  minify: false,
  // Natural extensions: `.js`/`.d.ts` for ESM, `.cjs`/`.d.cts` for CJS (the
  // root is `"type": "module"`, so CJS is disambiguated by extension).
  // tsdown's `node` default is `.mjs`/`.cjs`, which would break every path in
  // the `exports` map.
  fixedExtension: false,
  // `clean` is handled by the build script wiping `dist/` first, so neither
  // config clobbers the other's output.
  clean: false,
  // The exports map in package.json is hand-maintained (the `types/*`
  // wildcard and `typesVersions` are deliberate); do not let tsdown rewrite
  // it.
  exports: false,
};

export default defineConfig([
  // ESM: Rolldown factors the shared modules (e.g. types re-exported by index)
  // into chunks, so the same schema instance is reused across entry points
  // instead of duplicated.
  { ...common, format: 'esm', outDir: 'dist/esm' },
  // CJS: Rolldown code-splits CJS too (tsup/esbuild could not), so the CJS
  // tree gets the same chunk sharing. zod stays external either way.
  { ...common, format: 'cjs', outDir: 'dist/cjs' },
]);
