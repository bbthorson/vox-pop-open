# Specification: TS Path Mappings for Local Package Development

Status: Proposed (2026-06-20). Address Architecture Drift #3 in `docs/tech-debt.md`.

---

## 1. Problem & Context

Currently, downstream workspaces (`apps/web`, `apps/core-api`, `apps/telephony`, `apps/relationships`) import shared packages (`@vox-pop/shared`, `@vox-pop/core`, `@vox-pop/ui`, `@vox-pop/embed-ui`) via npm workspaces. 
Because the `package.json` for these packages references compiled files in `dist/` (e.g. `"main": "dist/index.js"`), downstream bundlers and IDE type-checkers read from the gitignored `dist/` folders.

When a developer edits source code in a package (e.g. adding a new property to a schema in `packages/shared/src/types/views.ts` or modifying a button styling in `packages/ui/src/components/ui/button.tsx`), the running application does not see the changes until the package is rebuilt manually via `npm run build -w @vox-pop/<package>`. 

---

## 2. Proposed Changes

We can eliminate this rebuild step entirely by mapping the npm package scopes directly to their typescript source files for local development.

### A. Next.js App configuration (`apps/web/tsconfig.json`)

Map `@vox-pop/*` package scopes to their local source folder files under `packages/*`:

```json
{
  "compilerOptions": {
    // ... other options
    "paths": {
      "@/*": ["./src/*"],
      "shared/*": ["../../packages/shared/*"],
      "@vox-pop/core/*": ["../../packages/core/*"],
      
      // Map exact package imports directly to TS entry points
      "@vox-pop/shared": ["../../packages/shared/index.ts"],
      "@vox-pop/shared/*": ["../../packages/shared/*"],
      "@vox-pop/core": ["../../packages/core/index.ts"],
      "@vox-pop/ui": ["../../packages/ui/src/index.ts"],
      "@vox-pop/ui/*": ["../../packages/ui/src/*"],
      "@vox-pop/embed-ui": ["../../packages/embed-ui/src/index.ts"],
      "@vox-pop/embed-ui/*": ["../../packages/embed-ui/src/*"]
    }
  }
}
```

### B. Hono API configuration (`apps/core-api/tsconfig.json`)

Do the same for the backend tsconfig:

```json
{
  "compilerOptions": {
    // ... other options
    "paths": {
      "shared/*": ["../../packages/shared/*"],
      "@vox-pop/core/*": ["../../packages/core/*"],
      
      // Map package names to TS sources
      "@vox-pop/shared": ["../../packages/shared/index.ts"],
      "@vox-pop/core": ["../../packages/core/index.ts"]
    }
  }
}
```

### C. Enable Next.js Package Transpilation (`apps/web/next.config.mjs`)

Next.js does not transpile packages inside `node_modules` by default. Since npm workspaces symlinks packages into `node_modules`, we must instruct Next.js to transpile them:

```javascript
const nextConfig = {
  // Instructs Next.js to transpile the local TS packages on the fly
  transpilePackages: [
    '@vox-pop/shared',
    '@vox-pop/core',
    '@vox-pop/ui',
    '@vox-pop/embed-ui'
  ],
  // ... other configs
};
```

---

## 3. Benefits

- **Zero Terminal Overhead**: Editing a button component in `packages/ui` will instantly hot-reload (HMR) the dashboard in the browser.
- **Immediate Type Feedback**: VS Code / IDEs will immediately show type errors across package boundaries without requiring a compilation step.
- **Consistent Local vs CI Experience**: Local development uses source mapping for high velocity, while CI will continue to verify package isolation by building clean `dist/` distributions.

---

## 4. Verification Plan

1. Open `apps/web` via `npm run dev`.
2. Modify a simple presentational utility or style inside `packages/ui` (e.g. append a character to a label or tweak a Tailwind class).
3. Confirm the browser page updates automatically without running any terminal commands.
4. Verify that modifying a type or interface in `@vox-pop/shared` triggers instant typescript errors in IDE files importing that type.
