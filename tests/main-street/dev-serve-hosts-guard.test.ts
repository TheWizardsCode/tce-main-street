/**
 * Serve-host contract for `dev` vs `preview` (MS-0MXI6XKFM006ETN5).
 *
 * `npm run dev` binds **loopback only**: the dev server serves an unbundled
 * module graph (364 requests / ~19.5 MB per page load measured on this host),
 * has no authentication, and registers the `/api/transcripts` POST endpoint —
 * the engine's transcript plugin documents it as a remote-triggerable
 * heap-amplification vector on a `--host`-exposed dev server. Exposing it by
 * default bought nothing usable anyway: over a remote link the unbundled graph
 * takes minutes to arrive.
 *
 * Remote viewing therefore goes through `npm run preview -- --host`, which
 * serves the built bundle (one ~3.5 MB file). These tests pin both halves of
 * that contract, because the only way the exposure comes back is somebody
 * re-adding `--host` to `dev` "for convenience".
 *
 * @module tests/main-street/dev-serve-hosts-guard
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const pkg = JSON.parse(
  fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8'),
) as { scripts?: Record<string, string> };

const dev = pkg.scripts?.dev ?? '';
const preview = pkg.scripts?.preview ?? '';

describe('package.json — serve hosts (MS-0MXI6XKFM006ETN5)', () => {
  it('keeps the dev server on loopback (no --host)', () => {
    expect(dev).not.toContain('--host');
  });

  it('still runs the soft engine sync before the dev server', () => {
    expect(dev).toBe('npm run engine:dev-sync && vite');
  });

  it('exposes the built bundle for network viewing via preview --host', () => {
    expect(preview).toBe('vite preview --host');
  });

  it('never swaps the roles: preview must not be the unbundled dev server', () => {
    // A future refactor that points `preview` at `vite`/`vite dev` would make the
    // network-exposed path the unbundled one, which is the problem this pins.
    expect(preview.startsWith('vite preview')).toBe(true);
    expect(dev.startsWith('vite preview')).toBe(false);
  });
});
