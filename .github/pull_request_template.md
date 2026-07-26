## Summary

<!-- What does this PR do and why? -->

## Tier

<!-- Which tier does this change affect? See docs/FEATURES.md -->
- [ ] Tier 1 (Antiphony — lexicons / shared contracts; the platform itself lives in `bbthorson/antiphony`)
- [ ] Tier 2 (Hosted services & BFF)
- [ ] Tier 3 (Clients)

## Checklist

- [ ] `npm run build` passes
- [ ] Tests pass (`npx vitest run`)
- [ ] No tier-boundary violation (the BFF must not import `@antiphony/core`)
- [ ] Zod validation on any new API inputs
- [ ] No secrets or API keys in code
