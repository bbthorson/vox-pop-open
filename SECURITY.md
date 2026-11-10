# Security Policy

## Reporting a vulnerability

**Do not open a public GitHub issue.** Email **security@voxpop.audio** (the same
contact published at <https://voxpop.audio/.well-known/security.txt>).

Please include a description, steps to reproduce, the impact you expect, and a
suggested fix if you have one.

Vox Pop has one maintainer. I'll acknowledge a report within 48 hours and aim to
have a fix or a mitigation plan within 7 days.

## Scope

This policy covers the code in this repository: the BFF (`apps/vox-pop-api`),
the web, public, embed and mobile clients, and the telephony adapter
(`apps/telephony`). Use the same address for the hosted service at voxpop.audio.

Vox Pop is built on the Antiphony platform (`api.antiphony.dev`), which owns the
audio posts, replies, blobs and audio processing. Vulnerabilities in that layer
belong to [`bbthorson/antiphony`](https://github.com/bbthorson/antiphony). If you
are not sure which side an issue is on, send it here and it will be routed.

## More

The controls in place and the design decisions behind them are described in
[`docs/SECURITY.md`](docs/SECURITY.md).
