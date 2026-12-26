---
title: Contributing
description: What to know before you open a pull request.
sidebar:
  order: 5
---

Small fixes are welcome as a pull request right away. For anything bigger, please ask first on [Discord](https://discord.gg/8jUj3m6ceK) or in an [issue](https://github.com/Tctcl/cake-harness/issues). Cake leaves out many things on purpose, and it would be a pity to do the work for nothing.

## Code

- TypeScript in strict mode, ES modules only, and `node:` in front of Node.js modules.
- Write a small helper before you add a dependency or a layer.
- In `apps/web/src`, use the colour variables. CI rejects hex colours outside the theme files.

## Where to be careful

Changes to these four areas need tests:

1. Data that belongs to a user, and how it is kept apart from other users
2. Keys and other secrets
3. Approvals and modes
4. Workers: pairing, local policy, stopping and revoking

[Security internals](../security/) explains how they work.

## Before you open a pull request

Run the [checks](../local-development/#checks). Then describe what you changed and why, and which commands you ran with what result. Never commit keys, `.env` files or the `.cake-data` folder.

The full rules are in [`CONTRIBUTING.md`](https://github.com/Tctcl/cake-harness/blob/main/CONTRIBUTING.md). Cake is under the MIT license, and so are contributions to it.
