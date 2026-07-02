# Cloud Run image for the Vox Pop BFF (@vox-pop/api, Hono).
#
# NOT used by Firebase App Hosting: App Hosting (inbox/prompts) is
# buildpack-based and ignores Dockerfiles. This file is consumed only by
# `gcloud run deploy vox-pop-api --source .` (see specs/stream4-forward-plan.md
# § F0 / the deploy command in the PR). We moved the BFF to Cloud Run because
# App Hosting's Next.js-oriented monorepo build kept misdetecting this Hono
# service as Next and skipping devDependencies at build.
#
# Build context = repo ROOT: npm workspaces keep a single package-lock.json
# here, and esbuild bundles @vox-pop/hosted + @antiphony/shared from SOURCE via
# tsconfig path aliases, so the whole workspace must be present at build time.
# Single stage (mirrors the local build exactly) for reliability over image
# size — this is a low-traffic solo service.
FROM node:22-slim
WORKDIR /app

# Install the full workspace (incl. devDependencies like esbuild — the default
# `npm ci`, NOT a production install) then build the BFF bundle.
COPY . .
RUN npm ci && cd apps/vox-pop-api && npm run build

ENV NODE_ENV=production
# Cloud Run injects PORT (default 8080); apps/vox-pop-api/src/index.ts binds
# process.env.PORT. The ESM bundle resolves firebase-admin/pino/pino-pretty
# (esbuild externals) from the installed node_modules.
CMD ["node", "apps/vox-pop-api/dist/index.js"]
