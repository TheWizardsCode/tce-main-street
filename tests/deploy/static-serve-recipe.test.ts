/**
 * Static-serve recipe docs-drift guard (MS-0MXI8V97F006O72G).
 *
 * `DEPLOYMENT.md` documents an optional brotli + immutable-cache recipe for
 * serving the built bundle (Caddy), and `README.md` points at it from the
 * remote-preview guidance. This is a documentation-only deliverable, so the
 * tests couple the prose to itself the same way the other docs-drift guards do:
 *
 * 1. the section exists, states the measured baseline it improves on
 *    (1.24 MB gzip per load, gzip-only `Content-Encoding`, `Cache-Control:
 *    no-cache`, ~30 KB/s uplink);
 * 2. the quoted Caddyfile actually carries the promised directives — brotli
 *    with gzip fallback (`encode br gzip`), immutable long-lived caching on
 *    the hashed assets, `no-cache` on the HTML shell, and the Pages base-path
 *    handling (`handle_path /tce-main-street/*` over `root * dist`);
 * 3. a root-served variant exists for the `PAGES_BASE=/` build;
 * 4. the verification steps are copy-pasteable curl commands whose expected
 *    headers (`content-encoding: br`, the immutable cache-control value)
 *    appear verbatim in the section;
 * 5. `README.md` links the section via an anchor that resolves against the
 *    heading actually present in `DEPLOYMENT.md`.
 *
 * @module tests/deploy/static-serve-recipe
 */

import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(__dirname, '../..');

const SECTION_HEADING =
	'## Serve the built bundle for sharing (brotli + immutable caching)';

function read(relativePath: string): string {
	return fs.readFileSync(path.join(REPO_ROOT, relativePath), 'utf8');
}

/** Collapse line wrapping so prose assertions do not depend on line breaks. */
function flatten(markdown: string): string {
	return markdown.replace(/\s+/g, ' ').trim();
}

/** The `##`-to-next-`##` slice of `DEPLOYMENT.md` starting at the recipe heading. */
function recipeSection(): string {
	const deployment = read('DEPLOYMENT.md');
	const start = deployment.indexOf(SECTION_HEADING);
	expect(start, `DEPLOYMENT.md must contain the heading "${SECTION_HEADING}"`).toBeGreaterThan(-1);
	const rest = deployment.slice(start + SECTION_HEADING.length);
	const next = rest.search(/^## /m);
	return next === -1 ? rest : rest.slice(0, next);
}

/** All fenced code blocks tagged `caddy` inside a markdown slice. */
function caddyBlocks(markdown: string): string[] {
	const blocks: string[] = [];
	const fence = /```caddy\n([\s\S]*?)```/g;
	let match: RegExpExecArray | null;
	while ((match = fence.exec(markdown)) !== null) {
		blocks.push(match[1]);
	}
	return blocks;
}

/** GitHub's heading slug rule: lowercase, drop punctuation, each space to a dash. */
function headingSlug(heading: string): string {
	return heading
		.replace(/^#+\s*/, '')
		.toLowerCase()
		.replace(/[^\w\s-]/g, '')
		.trim()
		.replace(/\s/g, '-');
}

describe('static-serve recipe section (DEPLOYMENT.md)', () => {
	it('states the measured baseline it improves on', () => {
		const section = flatten(recipeSection());
		// The 2026-12-10 measurements the recipe is justified against.
		expect(section).toContain('1.24 MB');
		expect(section).toContain('gzip');
		expect(section).toMatch(/Cache-Control: no-cache/);
		expect(section).toMatch(/30 KB\/s/);
	});

	it('quotes a Caddyfile with the promised directives for the Pages base path', () => {
		const blocks = caddyBlocks(recipeSection());
		expect(blocks.length, 'at least one caddy code block must be quoted').toBeGreaterThan(0);
		const baseConfig = blocks[0];
		// Pages base-path handling.
		expect(baseConfig).toContain('handle_path /tce-main-street/*');
		expect(baseConfig).toContain('root * dist');
		// Brotli first, gzip fallback.
		expect(baseConfig).toContain('encode br gzip');
		// Immutable long-lived caching on the hashed assets (matchers inside
		// `handle_path` see the prefix-stripped path).
		expect(baseConfig).toContain('path /assets/*');
		expect(baseConfig).toContain('Cache-Control "public, max-age=31536000, immutable"');
		// The HTML shell stays revalidatable.
		expect(baseConfig).toContain('Cache-Control "no-cache"');
	});

	it('quotes a root-served variant for the PAGES_BASE=/ build', () => {
		const section = recipeSection();
		expect(flatten(section)).toContain('PAGES_BASE=/');
		const blocks = caddyBlocks(section);
		expect(blocks.length, 'a root-served variant needs a second caddy block').toBeGreaterThan(1);
		const rootConfig = blocks[1];
		expect(rootConfig).toContain('root * dist');
		expect(rootConfig).toContain('encode br gzip');
		expect(rootConfig).toContain('path /assets/*');
		expect(rootConfig).not.toContain('handle_path');
	});

	it('gives copy-pasteable verification with the expected headers', () => {
		const section = flatten(recipeSection());
		// A brotli-capable client request and its expected response header.
		expect(section).toContain("curl -sI -H 'Accept-Encoding: br'");
		expect(section.toLowerCase()).toContain('content-encoding: br');
		// A repeat request on a hashed asset and its expected cache header.
		expect(section.toLowerCase()).toContain('cache-control: public, max-age=31536000, immutable');
		expect(section.toLowerCase()).toContain('cache-control: no-cache');
	});
});

describe('README pointer to the recipe', () => {
	it('links an anchor that resolves against the DEPLOYMENT.md heading', () => {
		const readme = read('README.md');
		const slug = headingSlug(SECTION_HEADING);
		expect(readme).toContain(`DEPLOYMENT.md#${slug}`);
		expect(readme.toLowerCase()).toMatch(/brotli/);
	});
});