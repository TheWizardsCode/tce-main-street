# Deployment

This document describes how the Main Street web build is published, how to set
it up for the first time, how to verify a release, and how to reproduce the
production build locally.

## Production URL

The site is published to GitHub Pages at:

**https://thewizardscode.github.io/tce-main-street/**

GitHub Pages serves a project site under the repository path (`/tce-main-street/`),
not at the domain root, which is why the production base path is a first-class
concern below.

## Release path

Publishing is **automatic on every push to `main`**, via
[`.github/workflows/deploy.yml`](.github/workflows/deploy.yml):

1. `dev` is promoted to `main` by the release process (the ship skill's
   `dev → main` merge). Agents never push to `main` directly.
2. The push to `main` triggers the workflow, which runs the quality gates and
   then deploys.

> **Never push to `main` directly.** All work lands on `dev`; `main` is only
> advanced by the release process. The workflow runs only on a push to `main`
> (there is no `workflow_dispatch` or pull-request trigger), so unreleased work
> can never be published.

### What the workflow does

[`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) runs on
`ubuntu-latest` with a `pages` concurrency group (`cancel-in-progress: true`,
so only one deployment runs at a time):

1. **Checkout** the repository with submodules — this composes `./core` over
   HTTPS (see [No stored credentials](#no-stored-credentials)).
2. **Setup Node.js** 20 with the npm cache.
3. **Install dependencies** — `npm ci`.
4. **Test** — `npm test` (unit suite); every Vitest run first passes the
   engine-checkout preflight (`npm run engine:check`), which fails loudly
   when `./core` is not the pinned engine or a descendant of it.
5. **Build** — `npm run build` (engine:sync + `tsc --noEmit && vite build` → `dist/`).
   Dev builds auto-advance `./core` to the latest engine dev head **and re-pin
   `configs/engine-pin.json` to that commit in the same step** (the pin tracks
   the engine `dev` tip; the pin and the gitlink travel together); release
   builds use `npm run build:release` with the committed
   `configs/engine-pin.json` (see [docs/dev/build-and-release.md](docs/dev/build-and-release.md)).
6. **Configure Pages** — `actions/configure-pages@v5`.
7. **Upload artifact** — `actions/upload-pages-artifact@v3`, `path: dist`.
8. **Deploy to GitHub Pages** — `actions/deploy-pages@v4`, exposing
   `page_url`.

Because the tests and build run **before** the upload, a failing test or build
blocks deployment and publishes nothing. `engine:sync` refuses loudly on a
dirty `./core` and warns (never fails) when the engine remote is unreachable.

### No stored credentials

The build composes the `./core` submodule from the public Tableau Card Engine
repository over **HTTPS**. `actions/checkout@v4` rewrites the SSH submodule URL
declared in [`.gitmodules`](.gitmodules) to HTTPS when no `ssh-key` is supplied,
so the workflow needs **no SSH keys and no repository secrets**. The contract
test `tests/deploy/deploy-workflow.test.ts` fails if any `secrets.` reference or
`ssh-key` input is introduced.

### Single-game content

The build uses this repository's single-game preset (`configs/game.json`),
selected by the game-discovery plugin's default. The published launcher
therefore contains exactly **Main Street** plus the core-owned **Gym**; no
sibling `tce-<game>` repository is composed and the all-games preset is never
used.

### Bundled card packs

The web build bundles the committed **Main Street Residential** card pack, so
the emitted `dist/` already carries the pack — its `manifest.json` and
`cards.csv` are inlined into the emitted JavaScript chunks and its art is
emitted (or inlined) as bundle assets. There is **no manual
`<contentDir>/packs/` copy step** and no `dist/packs/` directory: the bundling
is done at build time by [`src/MainStreetPackSources.ts`](src/MainStreetPackSources.ts)
via Vite's `import.meta.glob` (`?raw` for the pack text, `?url` for the pack
assets), and the Pages workflow uploads the resulting `dist/` unchanged.

Editing anything under [`packs/`](packs/README.md) changes the bundled pack
only after a rebuild — there is no runtime content-directory install in the
browser distribution. The Electron launcher keeps its content-directory install
path (`npm run build:card-pack` → `<contentDir>/packs/`), which is documented in
[packs/README.md](packs/README.md).

### Remote pack catalogue

The same build can carry a **signed remote catalogue** alongside the bundled
packs. It is configured with Vite environment variables and is **inert when
unset** (no remote source, no remote request).

| Variable | Meaning |
|----------|---------|
| `VITE_REMOTE_PACK_URL` | Base URL the remote `packs/` tree is served from, e.g. `https://packs.example.com/main-street`. The catalogue is read from `<base>/packs/manifest.json` and pack files from `<base>/packs/<gameId>/<packId>/…`. |
| `VITE_REMOTE_PACK_PUBLIC_KEY` | The pinned Ed25519 public key (raw 32-byte key, standard padded base64) every remote manifest signature must verify against. |

Both must be set for a single catalogue. Several catalogues compose through
`VITE_REMOTE_PACK_SOURCES`, a non-empty JSON array of
`{ "url", "publicKey" }` entries **in precedence order**:

```bash
VITE_REMOTE_PACK_SOURCES='[
  { "url": "https://packs.example.com/main-street", "publicKey": "<base64 key A>" },
  { "url": "https://partner.example.net/main-street", "publicKey": "<base64 key B>" }
]'
```

The declared order is kept, so the first catalogue listed wins a pack-id
conflict between remote sources; a malformed entry is skipped and reported
while its valid siblings still compose. Bundled packs are always registered
first and win any conflict.

**Changing the configuration requires a rebuild.** The URL, the pinned key and
the catalogue list are compiled into the bundle at build time; there is no
runtime or launcher override, and editing the host-side catalogue does not
change the pinned configuration. Rebuild and redeploy after any configuration
change.

Remote content is **fetched and refused only**: the manifest must arrive as a
signed envelope whose Ed25519 signature verifies against the pinned key, only
the configured host is requested, every catalogue read (manifest and pack CSV)
is bounded at ≈3 s, and any failure (unreachable host, timeout,
missing/invalid signature, malformed catalogue) rejects that source whole with
one console warning while the bundled packs keep playing. There is no
client-side caching, so the bundled packs remain the offline story.

The full hosting contract — layout, canonical signed payload with a reproducible
example, every verification outcome, degradation semantics, the key-separation
rule and the licence-clean requirement — is
[docs/dev/remote-pack-hosting.md](docs/dev/remote-pack-hosting.md).

## First-time setup

GitHub Pages must be enabled once for this repository by an administrator:

1. Open **Settings → Pages** for
   [`TheWizardsCode/tce-main-street`](https://github.com/TheWizardsCode/tce-main-street/settings/pages).
2. Under **Build and deployment → Source**, choose **GitHub Actions**.

Until this is done, the workflow's deploy step fails; once set, the next push to
`main` publishes the site. (If the organisation restricts project Pages, an
administrator must also allow it for the repository.)

## Verify a deployment

1. **Watch the run** — open the repository's **Actions** tab and confirm the
   latest **Deploy to GitHub Pages** run for the `main` push succeeded
   (`.github/workflows/deploy.yml`). The job summary links the deployed
   `page_url`.
2. **Load the site** — visit
   <https://thewizardscode.github.io/tce-main-street/>, start **Main Street**
   from the launcher, and confirm the browser console shows no 404s for the
   JavaScript/CSS entry bundle, card art or audio.

## Reproduce the production build locally

```bash
npm ci
npm test          # unit suite (engine-checkout preflight + Playwright Chromium pre-checks)
npm run build     # engine:sync + tsc --noEmit && vite build -> dist/
npm run preview   # serves dist/ at http://localhost:4173/tce-main-street/
```

For a bit-for-bit reproducible engine, use the release path instead:
`npm run build:release` compiles exactly the SHA in `configs/engine-pin.json`
after `engine:verify` confirms it matches the tracked engine branch. The pin
tracks the engine `dev` tip: a pin that lags is a genuine failure, and a dev
`engine:sync` re-pins it (staging the pin with the `core` gitlink), so a
committed tree never records the two divergent.

`npm run preview` runs `vite preview --host`, which serves the production bundle
under the configured Pages base, so the URL includes the project path:
**http://localhost:4173/tce-main-street/**. Open that URL (not the bare
`localhost:4173/`) and confirm the launcher boots with no 404s in the console.

## Share build for remote viewing

Serving a build to **another machine** should use the share build, which emits
no source maps:

```bash
npm run build:share   # engine:sync + tsc --noEmit + SOURCEMAP=off vite build -> dist/
npm run preview       # serves dist/ at http://localhost:4173/tce-main-street/
```

Why: `vite.config.ts` emits maps by default for local debugging, and a map is
large. Measured on this host (2026-12-10), `assets/index-*.js.map` is **16.5 MB
raw / 3.67 MB gzipped** against **1.24 MB gzipped** for the app JS itself, and
Chrome fetches the `.js.map` whenever DevTools is open. Over the upload uplink
of a remote preview (measured 23–37 KB/s, i.e. ~30 KB/s), the map adds over
two minutes to a page boot that takes ~40 s without it — a remote load went
from ~90 s to a two-minute-plus stall purely on map downloads.

`npm run build:share` sets `SOURCEMAP=off`, which `vite.config.ts` reads to
flip `build.sourcemap` to `false`; the switch is guarded by
`tests/main-street/vite-config-sourcemap-guard.test.ts` so it cannot silently
regress to "always on". Plain `npm run build` / `npm run build:release` keep
sourcemaps exactly as before, so local and CI debugging is unaffected. To
verify a share build produced no maps: `find dist -name '*.map'` prints
nothing.
## Serve the built bundle for sharing (brotli + immutable caching)

Serving `dist/` from another machine starts with `npm run build:share` (no source
maps — see [Share build for remote viewing](#share-build-for-remote-viewing)) and
`npm run preview -- --host`. That preview is a development server, though, and on
a slow uplink two of its defaults dominate the load time. Measured on the
development host on 2026-12-10:

| Observation | Measured value |
|---|---|
| Boot chunk, raw → gzip | 3.55 MB → **1.24 MB** |
| `Content-Encoding` advertised | `gzip` only — a client sending `Accept-Encoding: br` alone still receives the gzip-sized body |
| `Cache-Control` on the hashed asset | `no-cache` — every reload re-transfers the full 1.24 MB |
| Uplink from the host | ~**30 KB/s** (upload 23–37 KB/s) |

At that uplink a single refresh costs about 40 seconds even though the asset
filename is content-hashed and therefore immutable. The recipe below serves the
same `dist/` through a static server that (a) negotiates **brotli**, falling
back to gzip, and (b) lets a browser keep the hashed assets — turning a repeat
visit into a conditional revalidation of `index.html` only.

This is **optional documentation**: it adds no runtime dependency and does not
change `npm run preview`, the deploy workflow or the bundle itself.

### Caddy configuration (Pages base path)

Install [Caddy](https://caddyserver.com/docs/install), then serve `dist/` behind
a `Caddyfile` kept next to the repository root:

```caddy
:8080 {
	# Keep the GitHub Pages base path: /tce-main-street/ -> dist/
	handle_path /tce-main-street/* {
		root * dist

		# Content-hashed assets are immutable by definition.
		# handle_path has already stripped the prefix; match the bare path.
		@hashed path /assets/*
		header @hashed Cache-Control "public, max-age=31536000, immutable"

		# The HTML shell must stay revalidatable so a new build is picked up.
		@shell path / /index.html
		header @shell Cache-Control "no-cache"

		# Brotli when the client offers it, gzip otherwise.
		encode br gzip
		try_files {path}
		file_server
	}

	# Bare visits land on the base path instead of a directory listing.
	redir * /tce-main-street/
}
```

`handle_path` strips the `/tce-main-street/` prefix before `root * dist` maps
the request, so the served layout is exactly the emitted bundle
(`dist/index.html`, `dist/assets/*`). If you built with `PAGES_BASE=/` for a
root-served share, drop the prefix handling instead:

```caddy
:8080 {
	root * dist

	@hashed path /assets/*
	header @hashed Cache-Control "public, max-age=31536000, immutable"
	@shell path / /index.html
	header @shell Cache-Control "no-cache"

	encode br gzip
	try_files {path}
	file_server
}
```

Then run it and open the URL:

```bash
caddy run --config Caddyfile
# http://<host>:8080/tce-main-street/
```

> **Base-path caveat:** the Pages build rewrites every asset URL under
> `/tce-main-street/` (see [Base-path contract](#base-path-contract)). Serving a
> default build from the domain root (`root * dist` without `handle_path`) makes
> the page load but every script, stylesheet and card asset 404. Either keep the
> `handle_path /tce-main-street/*` wrapper (first config above) or rebuild with
> `PAGES_BASE=/ npm run build` and use the root-served variant.

nginx serves the same bundle with `brotli` (module build) or `gzip_static`:
`location /tce-main-street/assets/ { add_header Cache-Control "public, max-age=31536000, immutable"; brotli on; gzip on; }`
and `Cache-Control: no-cache` on the shell; the caveats and verification below
apply unchanged.

### Verify the recipe

Compression is negotiated per request. With the Pages-base config running:

```bash
# Name the largest emitted chunk once.
CHUNK=$(ls dist/assets/*.js | head -1 | xargs basename)
ASSET="http://localhost:8080/tce-main-street/assets/$CHUNK"

# 1. A brotli-capable client gets Content-Encoding: br.
curl -sI -H 'Accept-Encoding: br' "$ASSET" | grep -i '^content-encoding'
# expected: content-encoding: br

# 2. A gzip-only client falls back to gzip.
curl -sI -H 'Accept-Encoding: gzip' "$ASSET" | grep -i '^content-encoding'
# expected: content-encoding: gzip

# 3. A client with no Accept-Encoding gets the raw body (no header).
curl -sI -H 'Accept-Encoding: identity' "$ASSET" | grep -i '^content-encoding' || echo 'no content-encoding (identity)'
```

`curl -I` issues a `HEAD` request; use `curl -o /dev/null -D -` if your edge
device answers `HEAD` differently.

Long-lived caching is visible on the response headers, so a repeat request for
the same hashed asset never re-downloads the body:

```bash
# 4. The hashed asset is immutable for a year.
curl -sI "$ASSET" | grep -i '^cache-control'
# expected: cache-control: public, max-age=31536000, immutable

# 5. The HTML shell is revalidated on every visit (304 when it is unchanged).
curl -sI http://localhost:8080/tce-main-street/ | grep -i '^cache-control'
# expected: cache-control: no-cache
```

In the browser, load the page once, then reload with DevTools open: the hashed
JavaScript chunk is served from disk/memory cache, while `index.html`
revalidates (`304 Not Modified`) and the transfer drops from ~1.24 MB to a few
hundred bytes.

## Base-path contract

GitHub Pages serves this project under `/tce-main-street/`, so the Vite `base`
option is set per mode in [`vite.config.ts`](vite.config.ts):

| Mode | `base` | Why |
|------|--------|-----|
| Production (`npm run build`) | Derived from the `package.json` name (last path segment → `/tce-main-street/`) | The Pages project site lives under the repository path. |
| Development (`npm run dev`) | `/` | The dev server serves from the domain root. |
| Electron (`vite build --mode electron`) | `./` | The bundle is loaded over `file://`, so assets must be relative. |

The production base is **derived, not hard-coded**: the last segment of the
`package.json` `name` is used (so a scoped package name resolves to its final
segment), and a **`PAGES_BASE`** environment variable overrides it for forks or
custom domains, e.g.:

```bash
PAGES_BASE=/my-fork/ npm run build
```

The build-output tests in `tests/deploy/` assert the derived base, the
`PAGES_BASE` override, and that the client-side 404 guard resolves under the
Pages base.
