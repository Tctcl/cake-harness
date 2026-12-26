import { createMDX } from 'fumadocs-mdx/next';

const withMDX = createMDX();

/** @type {import('next').NextConfig} */
const config = {
  // Plain files in dist/, so any static host can serve them.
  output: 'export',
  distDir: 'dist',
  trailingSlash: true,
  reactStrictMode: true,
  images: { unoptimized: true },
  // English and German have their own root layouts, so the 404 page needs its own document.
  experimental: { globalNotFound: true },
};

export default withMDX(config);
