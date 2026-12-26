# candleon.top

The website and the user docs, in English at the root and in German under `/de/`. Next.js and Fumadocs write plain files to `dist/`, and nginx serves them.

```bash
SITE_POSTAL_ADDRESS="Example Street 1, 12345 Example City" pnpm build:website
pnpm test:website
pnpm --filter @cake/website dev
```

This repository is public, so the postal address for the imprint is never committed. The build reads it from `SITE_POSTAL_ADDRESS` and stops without it. In Coolify it is a build variable.

## Where things are

- `content/en` and `content/de`: the docs. Every page needs both files with the same name.
- `src/data/de.ts`: German text for the start page. A missing text stops the build.
- `src/lib/legal.ts`: imprint and privacy policy.
- `src/data/release.ts`: the downloads. Change it with each release.
- `public/docs`: screenshots, only with example data.

## Use this setup for another project

Copy this folder and change `src/site.config.ts`, `src/styles/tokens.css`, `src/styles/site.css`, the icons and `og` images in `public/`, `content/`, `src/data/`, the section components, the address in `scripts/check-site.mjs` and the `www` redirect in `nginx.conf`. The Fumadocs parts work as they are: `source.config.ts`, `src/lib/`, `src/app/`, and `Docs`, `Search`, `Language` and `Provider` in `src/components/`.
