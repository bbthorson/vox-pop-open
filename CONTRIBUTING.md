# Contributing

Thanks for looking. Issues are welcome: bugs, accessibility problems, browser
quirks, ideas. So are pull requests.

Vox Pop has one maintainer, so expect a reply in days rather than hours, and
please open an issue before starting anything large. Security problems go to
the private address in [SECURITY.md](SECURITY.md), not to an issue.

## Setup

Node 22 (see `.nvmrc`) and nothing else: no cloud account, no emulators.

```bash
npm install
npm run doctor      # preflight: Node version, free ports
npm run dev:stack   # migrates and seeds a local database, then runs the BFF, web and public apps
```

Details are in [`docs/local-dev.md`](docs/local-dev.md). [`CLAUDE.md`](CLAUDE.md)
is the short guide to the architecture and conventions, and applies to human
contributors as much as to coding agents.

## Before opening a pull request

```bash
npm run typecheck
npm run lint        # also checks links and paths in the docs
npm run test
```

Some committed files are generated from source, and CI fails when one is stale
even though the three commands above still pass. Regenerate and commit them with
the change that caused them:

| If you changed | Run |
| --- | --- |
| A BFF route, or a schema one references | `npm run openapi -w @vox-pop/api` |
| Any `package.json` | `npm install` (commits `package-lock.json`) |
| Mobile design tokens | `npm run theme -w @vox-pop/mobile` |

A diff in `apps/vox-pop-api/openapi.public.json` is a public contract change and
needs a version bump and changelog entry: see
[`docs/api-versioning.md`](docs/api-versioning.md).

## How changes land

`master` is protected. Every change, including the maintainer's, lands through a
pull request that passes CI; there are no direct pushes. No approving review is
required, so CI is the gate.

Protocol and platform work (the lexicons, audio storage, transcription) happens
in [`bbthorson/antiphony`](https://github.com/bbthorson/antiphony), not here.

## Licence

By contributing, you agree that your contribution is licensed under the
[MIT licence](LICENSE). The Vox Pop name and logo are not covered by it: see
[TRADEMARKS.md](TRADEMARKS.md). Participation is covered by the
[Code of Conduct](CODE_OF_CONDUCT.md).

**Sign off every commit** under the
[Developer Certificate of Origin](https://developercertificate.org/): add a
`Signed-off-by: Your Name <you@example.com>` line (`git commit -s` does it),
which certifies you have the right to contribute the change under the MIT
licence. Vox Pop is open core (`specs/open-core-placement.md`): everything here
is MIT, and any future source-available code would live under a `proprietary/`
directory with its own licence, maintained in-house.
