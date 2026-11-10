## Summary

<!-- What does this PR do and why? Link the issue if there is one. -->

## Checklist

- [ ] `npm run typecheck` passes
- [ ] `npm run lint` passes (it also checks links and paths in the docs)
- [ ] `npm run test` passes
- [ ] Generated files are regenerated and committed if their source changed (see CONTRIBUTING.md):
  - [ ] BFF route or schema change: `npm run openapi -w @vox-pop/api`
  - [ ] `package.json` change: `npm install`, with `package-lock.json` committed
  - [ ] Mobile design-token change: `npm run theme -w @vox-pop/mobile`
- [ ] New API inputs and outputs are validated with Zod
- [ ] No secrets, API keys or personal data in the diff
