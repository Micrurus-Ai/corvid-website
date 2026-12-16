#!/usr/bin/env node
/*
 * assemble-public.mjs
 *
 * Builds the Firebase Hosting deploy artifact at ./public by combining:
 *   - The marketing landing + SEO surface at /
 *   - The Starlight build output (docs-site/dist/) at /docs/*
 *   - The blog Astro build output (blog-site/dist/) at /blog/*
 *   - The benchmarks Astro build output (benchmarks-site/dist/) at /benchmarks/*
 *   - The playground Astro build output (playground-site/dist/) at /playground/*
 *
 * Each Astro project sets its own base path (`/docs`, `/blog`, `/benchmarks`,
 * `/playground`), so the dist trees' internal asset URLs already point at
 * the right roots. We just copy each dist into its mount point under public/.
 *
 * Idempotent: clears ./public before assembling.
 */

import { existsSync, mkdirSync, rmSync, readdirSync, statSync, copyFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const PUBLIC_DIR = resolve(REPO_ROOT, 'public');
const DOCS_DIST = resolve(REPO_ROOT, 'docs-site/dist');
const BLOG_DIST = resolve(REPO_ROOT, 'blog-site/dist');
const BENCHMARKS_DIST = resolve(REPO_ROOT, 'benchmarks-site/dist');
const PLAYGROUND_DIST = resolve(REPO_ROOT, 'playground-site/dist');

// Top-level files/dirs that make up the marketing landing + SEO surface.
const LANDING_ENTRIES = [
  'index.html',
  'assets',
  'logos',
  'social',
  'robots.txt',
  'sitemap.xml',
];

function copyRecursive(src, dst) {
  if (!existsSync(src)) return;
  const isDir = statSync(src).isDirectory();
  if (isDir) {
    mkdirSync(dst, { recursive: true });
    for (const entry of readdirSync(src)) {
      copyRecursive(join(src, entry), join(dst, entry));
    }
  } else {
    mkdirSync(dirname(dst), { recursive: true });
    copyFileSync(src, dst);
  }
}

function main() {
  if (!existsSync(DOCS_DIST)) {
    throw new Error(
      `docs-site build output not found at ${DOCS_DIST}. Run \`npm --prefix docs-site run build\` first.`,
    );
  }

  // Clean public/ entirely so deletes upstream propagate.
  if (existsSync(PUBLIC_DIR)) {
    rmSync(PUBLIC_DIR, { recursive: true, force: true });
  }
  mkdirSync(PUBLIC_DIR, { recursive: true });

  // 1. Copy the landing.
  for (const entry of LANDING_ENTRIES) {
    const src = resolve(REPO_ROOT, entry);
    if (!existsSync(src)) {
      console.warn(`[assemble-public] WARNING: landing entry '${entry}' not found, skipping`);
      continue;
    }
    copyRecursive(src, join(PUBLIC_DIR, entry));
  }

  // 2. Copy the docs site into /docs/.
  copyRecursive(DOCS_DIST, join(PUBLIC_DIR, 'docs'));
  console.log(`[assemble-public] mounted docs-site/dist -> public/docs/`);

  // 3. The checker the home page's live slide runs: the WebAssembly module
  // and its loader, which the playground-site build fetches and builds.
  // The playground itself is at demo.corvid-lang.org; the old one here,
  // the blog and the benchmarks page are no longer published (2026-12-16).
  const CHECKER = join(PLAYGROUND_DIST, 'wasm');
  if (existsSync(join(CHECKER, 'corvid_browser.js'))) {
    copyRecursive(CHECKER, join(PUBLIC_DIR, 'checker'));
    console.log(`[assemble-public] mounted playground-site/dist/wasm -> public/checker/`);
  } else {
    throw new Error(`the checker was not found at ${CHECKER}; the home page's live slide needs it`);
  }

  console.log(`[assemble-public] public/ assembled`);
}

main();
