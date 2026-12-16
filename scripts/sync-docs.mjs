#!/usr/bin/env node
/*
 * sync-docs.mjs
 *
 * Pulls the docs tree from Micrurus-Ai/Corvid-lang into docs-site/src/content/docs/
 * so Starlight can render it. Runs before `astro dev` and `astro build`.
 *
 * - Publishes only what a person building with Corvid reads (PUBLISHED_DIRS
 *   and PUBLISHED_FILES below). The project's own records (proposals, launch
 *   lists, archives, internal notes) stay on GitHub, and a link to one of
 *   them from a published page goes there.
 * - Gives each page a `description:` from its first paragraph, so a search
 *   result shows what the page says and not one sentence for the whole site.
 * - Renames each section's README.md to index.md so Starlight serves it as the
 *   section landing page (e.g. /docs/book/ comes from book/README.md).
 * - Injects `title:` frontmatter from the first H1 on any file that lacks it
 *   (Starlight requires title; not every upstream md has frontmatter yet).
 *
 * Source-of-truth for content lives at:
 *   https://github.com/Micrurus-Ai/Corvid-lang/tree/main/docs
 *
 * Auth: public repo expected. If you hit rate limits or transition the repo to
 * private, set CORVID_LANG_TOKEN to a GitHub PAT with `contents:read`.
 */

import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, statSync, readdirSync, copyFileSync } from 'node:fs';
import { dirname, join, relative, resolve, basename, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');

const SOURCE_REPO = process.env.CORVID_LANG_REPO ?? 'https://github.com/Micrurus-Ai/Corvid-lang.git';
const SOURCE_REF = process.env.CORVID_LANG_REF ?? 'main';
const CACHE_DIR = resolve(REPO_ROOT, '.corvid-source');
const SOURCE_DOCS = join(CACHE_DIR, 'docs');
const TARGET_DOCS = resolve(REPO_ROOT, 'docs-site/src/content/docs');

// What the website's docs publish, by name at the top of docs/. Anything
// else there is the project's own record and is left on GitHub. A new
// folder or page for users is added here to appear on the site.
const PUBLISHED_DIRS = new Set([
  'book', 'guides', 'recipes', 'reference', 'migration', 'operations',
  'security', 'help', 'releases', 'assets',
]);
const PUBLISHED_FILES = new Set([
  'README.md', 'stability.md', 'ai-operated-apps.md', 'langchain-parity.md',
  'ml-ecosystem.md', 'developer-production-guide.md',
]);
// Pages inside a published folder that are written for maintainers.
const UNPUBLISHED_PATHS = new Set(['operations/ci.md', 'operations/observability-conformance.md', 'security/stability-contract.md']);

function isPublished(pathFromDocs) {
  const parts = pathFromDocs.split('/');
  if (UNPUBLISHED_PATHS.has(pathFromDocs)) return false;
  return parts.length === 1 ? PUBLISHED_FILES.has(parts[0]) || PUBLISHED_DIRS.has(parts[0]) : PUBLISHED_DIRS.has(parts[0]);
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  if (r.status !== 0) {
    throw new Error(`Command failed: ${cmd} ${args.join(' ')} (exit ${r.status})`);
  }
}

// The language's repository, as a repository of its own inside CACHE_DIR.
//
// The folder can exist without being one: the deploy restores a cached
// `.corvid-source/target` before this runs, which makes the folder. A git
// command run there then acts on the repository around it, this website's:
// the deploy of 2026-12-16 fetched and reset the website's own checkout
// and found no docs. So the test is the folder's own `.git`, and a folder
// without one is made a repository in place, since git will not clone into
// a folder that is not empty.
function cloneOrFetch() {
  const url = injectTokenIfPresent(SOURCE_REPO);
  mkdirSync(CACHE_DIR, { recursive: true });
  if (!existsSync(join(CACHE_DIR, '.git'))) {
    console.log(`[sync-docs] making ${CACHE_DIR} a clone of ${SOURCE_REPO} (shallow, ref=${SOURCE_REF})...`);
    run('git', ['-C', CACHE_DIR, 'init', '--quiet']);
    run('git', ['-C', CACHE_DIR, 'remote', 'add', 'origin', url]);
  } else {
    console.log(`[sync-docs] refreshing the clone at ${CACHE_DIR}...`);
    run('git', ['-C', CACHE_DIR, 'remote', 'set-url', 'origin', url]);
  }
  run('git', ['-C', CACHE_DIR, 'fetch', '--depth=1', 'origin', SOURCE_REF]);
  run('git', ['-C', CACHE_DIR, 'reset', '--hard', 'FETCH_HEAD']);
}

function injectTokenIfPresent(url) {
  const token = process.env.CORVID_LANG_TOKEN;
  if (!token || !url.startsWith('https://github.com/')) return url;
  return url.replace('https://', `https://x-access-token:${token}@`);
}

function clearTarget() {
  if (existsSync(TARGET_DOCS)) {
    rmSync(TARGET_DOCS, { recursive: true, force: true });
  }
  mkdirSync(TARGET_DOCS, { recursive: true });
}

function walkAndCopy(srcRoot, dstRoot) {
  const entries = readdirSync(srcRoot);
  for (const entry of entries) {
    const srcPath = join(srcRoot, entry);
    const isDir = statSync(srcPath).isDirectory();

    const fromDocs = relative(SOURCE_DOCS, srcPath).split(/[\\/]/).join('/');
    if (!isPublished(fromDocs)) {
      if (srcRoot === SOURCE_DOCS) console.log(`[sync-docs] not published: ${fromDocs}`);
      continue;
    }

    if (isDir) {
      const dstSubdir = join(dstRoot, entry);
      mkdirSync(dstSubdir, { recursive: true });
      walkAndCopy(srcPath, dstSubdir);
      continue;
    }

    if (!entry.endsWith('.md') && !entry.endsWith('.mdx')) {
      // Copy non-markdown assets (diagrams, images) verbatim.
      copyFileSync(srcPath, join(dstRoot, entry));
      continue;
    }

    const dstName = basename(entry).toLowerCase() === 'readme.md' ? 'index.md' : entry;
    const dstPath = join(dstRoot, dstName);
    const content = readFileSync(srcPath, 'utf-8');

    // Compute the file's directory relative to docs/ root (POSIX form, for
    // link resolution). Top-level files have fileDir === '.'.
    const fileRelToDocs = relative(SOURCE_DOCS, srcPath).split(/[\\/]/).join('/');
    const fileDir = posix.dirname(fileRelToDocs);

    const withFrontmatter = ensureFrontmatter(content, srcPath);
    const withRewrittenLinks = rewriteMarkdownLinks(withFrontmatter, fileDir);
    writeFileSync(dstPath, withRewrittenLinks);
  }
}

// Top-level directories that legitimately exist inside docs/. Anything else
// at the docs-tree root (e.g. crates/, ROADMAP.md, .github/) is repo-level
// content and should redirect to GitHub instead of staying as a relative
// link that resolves to a 404 on the website.
const DOCS_TOP_DIRS = PUBLISHED_DIRS;
const GITHUB_BASE = 'https://github.com/Micrurus-Ai/Corvid-lang/blob/main/';

// Rewrite all Markdown link targets in the file body. Image syntax (`![alt](src)`)
// is left untouched so synced image assets keep working.
function rewriteMarkdownLinks(content, fileDir) {
  return content.replace(
    /(^|[^!])(\[(?:[^\]\\]|\\.)*\])\(([^()\s]+)(\s+"[^"]*")?\)/g,
    (_match, prefix, textPart, target, titlePart = '') => {
      const newTarget = rewriteLinkTarget(target, fileDir);
      return `${prefix}${textPart}(${newTarget}${titlePart})`;
    },
  );
}

function rewriteLinkTarget(target, fileDir) {
  // Skip absolute URLs, schemes, anchors, root-relative paths.
  if (/^(https?:\/\/|mailto:|tel:|#|\/|data:|ftp:)/i.test(target)) return target;

  const hashIdx = target.indexOf('#');
  const pathPart = hashIdx >= 0 ? target.slice(0, hashIdx) : target;
  const anchorSuffix = hashIdx >= 0 ? target.slice(hashIdx) : '';

  if (!pathPart) return target;
  // Skip pure query-string links — they don't fit our rewrite model.
  if (pathPart.startsWith('?')) return target;

  // Resolve under a sentinel so ../ traversals above docs/ are detectable.
  const SENTINEL = '__DOCS__';
  const fileDirNorm = fileDir === '.' ? '' : fileDir;
  const resolved = posix.normalize(posix.join(SENTINEL, fileDirNorm, pathPart));

  // Path escaped above docs/ via ../ — point at GitHub source.
  if (!resolved.startsWith(`${SENTINEL}/`) && resolved !== SENTINEL) {
    return `${GITHUB_BASE}${resolved}${anchorSuffix}`;
  }

  let webPath = resolved === SENTINEL ? '' : resolved.slice(SENTINEL.length + 1);

  // First-segment check: a path that stays inside the docs/ tree but whose
  // first segment isn't a known docs subdirectory (book, guides, …) is
  // repo-rooted content masquerading as docs (e.g. `../../crates/foo.rs`
  // resolves to `crates/foo.rs`, `../../ROADMAP.md` resolves to `ROADMAP.md`).
  // Only README/index at the docs root is a legitimate "docs landing" target.
  const firstSeg = webPath.split('/')[0];
  const isReadmeOrIndex = /^(README|index)(\.mdx?)?$/i.test(webPath);
  // A page of docs/ the site does not publish (a proposal, a launch list):
  // the link goes to it on GitHub, under docs/.
  const underDocs = existsSync(join(SOURCE_DOCS, webPath)) || resolvedExistsInDocs(webPath);
  if (underDocs && !isReadmeOrIndex && !isPublished(webPath.replace(/\/+$/, '')) && !isPublished(webPath.replace(/\/+$/, '') + '.md')) {
    return `${GITHUB_BASE}docs/${webPath}${anchorSuffix}`;
  }
  if (
    firstSeg &&
    !DOCS_TOP_DIRS.has(firstSeg) &&
    !PUBLISHED_FILES.has(webPath) &&
    !PUBLISHED_FILES.has(webPath + '.md') &&
    !isReadmeOrIndex
  ) {
    return `${GITHUB_BASE}${webPath}${anchorSuffix}`;
  }

  // Non-markdown extension (e.g. `.cor`, `.rs`, `.toml`) → source code, not
  // a docs page. Point at GitHub so it renders in the source viewer.
  const extMatch = webPath.match(/\.([a-z0-9]+)$/i);
  if (extMatch && !/^mdx?$/i.test(extMatch[1])) {
    return `${GITHUB_BASE}docs/${webPath}${anchorSuffix}`;
  }

  // Existence check: if the upstream file/dir doesn't exist, the link is a
  // content typo. Fall back to GitHub blob view so the reader at least
  // lands on something real instead of a 404 in the docs site.
  if (!resolvedExistsInDocs(webPath)) {
    return `${GITHUB_BASE}docs/${webPath}${anchorSuffix}`;
  }

  // In-docs path: strip .md/.mdx, collapse README/index to its directory.
  webPath = webPath.replace(/\.mdx?$/i, '');
  webPath = webPath.replace(/(^|\/)README$/i, '$1');
  webPath = webPath.replace(/(^|\/)index$/i, '$1');
  webPath = webPath.replace(/\/+$/, '');

  // Mirror Astro's content-collection slug normalization on each path
  // segment: lowercase + strip periods (so `v1.0-demo-script.md` resolves
  // to `v10-demo-script`, matching the route Astro emits).
  webPath = webPath.split('/').map(astroSlug).join('/');

  if (!webPath) return `/docs${anchorSuffix}`;
  return `/docs/${webPath}${anchorSuffix}`;
}

// Astro's content collection slug-from-filename rules (observed):
// lowercase, strip periods. Other punctuation is preserved.
function astroSlug(seg) {
  return seg.toLowerCase().replace(/\./g, '');
}

// Check whether a path (relative to docs/ root) corresponds to a renderable
// docs page upstream. A bare directory with no markdown does NOT count —
// Astro can't generate a route for it. Valid only if any of:
//   - <path>.md / <path>.mdx exists (extension stripped in author's link)
//   - <path>/README.md or <path>/index.md exists (directory landing)
function resolvedExistsInDocs(webPath) {
  const base = join(SOURCE_DOCS, webPath);
  if (existsSync(base + '.md')) return true;
  if (existsSync(base + '.mdx')) return true;
  if (existsSync(join(base, 'README.md'))) return true;
  if (existsSync(join(base, 'index.md'))) return true;
  return false;
}

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
const H1_RE = /^#\s+(.+?)\s*$/m;

function ensureFrontmatter(content, srcPath) {
  const fm = content.match(FRONTMATTER_RE);
  const h1 = content.match(H1_RE);
  const titleFromH1 = h1 ? h1[1].trim() : basename(srcPath, '.md').replace(/^\d+-/, '').replace(/-/g, ' ');

  if (fm) {
    const body = content.slice(fm[0].length);
    const lines = [];
    if (!/^title:\s/m.test(fm[1])) lines.push(`title: ${escapeYamlString(titleFromH1)}`);
    const described = descriptionOf(body);
    if (!/^description:\s/m.test(fm[1]) && described) lines.push(`description: ${escapeYamlString(described)}`);
    if (lines.length === 0) return content;
    return `---\n${lines.join('\n')}\n${fm[1]}\n---\n${body}`;
  }

  // No frontmatter — add a minimal block. Strip the first H1 since Starlight
  // renders the title from frontmatter (avoids a duplicate H1).
  const stripped = h1 ? content.replace(H1_RE, '').replace(/^\r?\n+/, '') : content;
  const described = descriptionOf(stripped);
  const description = described ? `description: ${escapeYamlString(described)}\n` : '';
  return `---\ntitle: ${escapeYamlString(titleFromH1)}\n${description}---\n\n${stripped}`;
}

// A page's description for search results and link previews: its first
// paragraph of prose, as plain text, cut at a word near 160 characters.
// Headings, lists, tables, code, quotes and HTML are not prose; a page that
// opens with none gets no description and falls back to the site's.
function descriptionOf(markdown) {
  const paragraphs = markdown.replace(/\r\n/g, '\n').replace(/```[\s\S]*?```/g, '').split(/\n\s*\n/);
  for (const paragraph of paragraphs) {
    const text = paragraph.trim();
    if (!text || /^(#|[-*+] |\d+\. |\||>|<|!\[|---)/.test(text)) continue;
    const plain = text
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/[*_`]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (plain.length < 40) continue;
    if (plain.length <= 160) return plain;
    const cut = plain.slice(0, 158);
    return cut.slice(0, cut.lastIndexOf(' ')).replace(/[,;:]$/, '') + '…';
  }
  return null;
}

// Every title is written as a quoted YAML string. A bare title that begins
// with a backtick, a bracket, an asterisk or another YAML indicator is not
// a string to YAML, and one such page stopped the whole build. A JSON
// string is a valid double-quoted YAML string.
function escapeYamlString(s) {
  return JSON.stringify(s);
}

function main() {
  cloneOrFetch();
  if (!existsSync(SOURCE_DOCS)) {
    throw new Error(`Source docs not found at ${SOURCE_DOCS}. Has the upstream repo's docs/ tree moved?`);
  }
  clearTarget();
  walkAndCopy(SOURCE_DOCS, TARGET_DOCS);
  console.log(`[sync-docs] copied docs/ → ${relative(REPO_ROOT, TARGET_DOCS)}`);
}

main();
