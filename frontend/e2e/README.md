# E2E Test Suite

Playwright-driven end-to-end tests for the Stream Vessel Chrome extension. Tests boot the **built MV3 extension** in a persistent Chromium context and exercise it against [`MiniStack`](https://github.com/ministackorg/ministack) (a LocalStack-family AWS emulator) running in Docker on a per-checkout port (see MiniStack lifecycle below).

## What's covered

- Connection CRUD (create, edit, delete, persistence across reload)
- Connection Test against MiniStack (happy path + unreachable endpoint)
- Provider tiles (R2, B2) — endpoint reveal + save/edit round-trip
- Assume-role UI (provider switching, field visibility)
- Assume-role full flow against MiniStack (uses Chromium's `--host-resolver-rules` to rewrite `*.amazonaws.com` → MiniStack)
- Extension update nudge (banner appearance, dismiss, update apply, dedupe)
- Cloud features, in their own project (`chromium-extension-cloud`, see [The cloud suite](#the-cloud-suite)): the share popover, the two-step rate prompt, the account banner, and GA4 event emission
- Toolbar file-picker upload (single file, multi-file, selected-folder prefix) and drag-and-drop upload — round-trips verified via MiniStack GetObject
- File download via row menu, Download and Save as…: the bytes on disk, a server that refuses signed links or ignores the attachment, and a refused read (see [How a download is checked on disk](#how-a-download-is-checked-on-disk))
- WebDAV: connection create/edit, browsing in both explorer views, and — against a real Apache `mod_dav` — listing seeded content, opening a nested folder, and a genuine 401 (see [The WebDAV suite](#the-webdav-suite))

## What's not covered (yet)

- File browse / object operations (beyond upload/download happy paths)
- Service worker update-check alarm pathway
- Assume-role error mapping (only happy path today)

## How a download is checked on disk

`e2e/specs/download.spec.ts` downloads one file from a device connection and compares what was written with what was stored.

- **Download** is the browser's own, so Playwright's `download` event hands over the file. Its URL says which way it went: the storage's signed link, or a `blob:` where the storage would not answer that link as a download.
- **Save as…** opens the browser's save dialog (`showSaveFilePicker`), which is native, so Playwright cannot click it. The spec answers it with a file in the page's private folder (`navigator.storage.getDirectory()`): the same kind of handle, written to disk by the same browser code. What stays untested is the dialog itself.

## Running locally

The npm scripts handle the full lifecycle:

```bash
pnpm run e2e:extension  # Bring up Docker, build the extension, run the extension specs, tear down
pnpm run e2e:up         # Start this checkout's MiniStack alone, without running the suite
pnpm run e2e:down       # Force-stop the MiniStack container after an aborted run
pnpm run e2e:logs       # Tail this checkout's MiniStack container logs
pnpm run e2e:webdav     # Bring up the WebDAV server only, build the extension, run the WebDAV specs, tear down
```

### Which extension build the suite uses

`pnpm run e2e:extension` builds **`extension`** — the artifact that ships. There is no second build configuration: `setup/prepare-extension-dirs.ts` copies the output and rewrites the compiled `environment` object inside the copy with `src/environments/environment.extension-e2e.ts`, which uses placeholder GA4 identifiers so a hit that escaped the suite's interception and DNS block cannot reach the live property, and omits the `google` OAuth block. `extension.setup.ts` is the Playwright wrapper around it: it supplies the four `dist/` paths and the patch step, and nothing else. That split is what lets `setup/prepare-extension-dirs.test.ts` cover the copy order under `pnpm run test:e2e-support`, without a browser or Docker.

The patch (`e2e/setup/patch-environment.ts`) anchors on the object's first two fields, because the bundler's chunk name and the minified const name change on every build. It **fails the setup** unless it matches exactly once across the bundle: a silent no-op would run the whole suite against the production GA4 credentials with every spec still passing. If an Angular or minifier change alters the emitted shape, that is where it surfaces. The esbuild builder minifies booleans to `!0`/`!1` exactly as Terser did, so the anchor survived that swap unchanged.

The build is copied once to a `-staging` name nothing loads, patched there, and only then copied out to the two loadable paths, so **every byte in a directory the suite loads came from an already-patched source**, whether the run throws or is killed.

There is deliberately **no directory rename** in the setup, and reintroducing one would be a regression rather than a tidy-up. On Windows any process watching the checkout — an IDE indexer, a language service, a file-sync tool — can hold a handle on a freshly created directory, and that handle fails `renameSync` with EPERM. It is not a transient AV scan and retrying does not clear it, so the whole suite dies in `extension-setup` before a single spec runs.

Two things that guarantee deliberately does *not* say. An interrupted run can leave an unpatched `-staging` directory, which does carry production credentials — nothing loads it, and `clearE2eDirs()` removes it (or aborts the run) before the next preparation touches anything. And a kill mid-copy can leave a loadable directory that is partial, or complete but stale — patched either way, but a later `--no-deps` run may launch on it rather than failing outright. If that matters some day, the fix is a `.e2e-ready` sentinel written last and asserted by the fixture, not a return to renaming.

Because the payload is patched in rather than compiled against the app, the extension build no longer fails when `environment.extension.ts` gains a field the payload lacks — it would just read `undefined` in every spec. `src/app/service/feature-flags.spec.ts` asserts the two key sets match (minus `google`) and is the only guard against that.

The Explorer view is in every build, so extension specs reach it whichever build the suite uses. Extension-mode coverage still matters on its own terms: the `chromium-web` project cannot substitute, because its mocked backend serves connection CRUD and `GET /be/api/s3/list/page` (one folder level, or with `mode=all` the recursive listing behind bucket search) only, with no route for object upload, delete, create-folder or copy/move. Extension mode also exercises a different data path (direct AWS SDK calls rather than `/be/api/…`), so MiniStack coverage there is the only end-to-end check of that code.

`e2e/specs/explorer-view-toggle.spec.ts` asserts that the view toggle renders at all in extension mode, giving the Explorer a direct extension-mode check rather than relying on every other Explorer spec to fail informatively if it didn't.

The extension directories each live at a different path, so Chrome derives a **different extension id** for each and they do **not** share `chrome.storage` — connections seeded in one are invisible in the others:

| Path | Produced by | Purpose |
|---|---|---|
| `dist/extension` | `pnpm run build-extension` | what users get |
| `dist/extension-dev` | `pnpm run build-extension-dev` | manual testing |
| `dist/extension-e2e` | `prepare-extension-dirs.ts`, copied from `dist/extension` | this suite; host permissions granted at install |
| `dist/extension-e2e-ungranted` | `prepare-extension-dirs.ts`, same copy before the manifest fold | `permission-prompt.spec.ts` only |

Both copies carry the e2e environment, so no context in the suite loads the production GA4 credentials; they differ in host permissions alone.

The setup only ever **reads** `dist/extension` — every patch lands on the copy, so that directory holds exactly what `pnpm run build-extension` produced, which is what the store release ships and what anyone loading it unpacked gets. Note that `pnpm run e2e:extension` rebuilds it as its first step, so an unpacked load of that directory picks up whatever the suite last built from.

For iteration on individual specs while Docker is already up and the extension is built, skip the wrapper:

```bash
pnpm exec playwright test --config e2e/playwright.config.ts e2e/specs/connection-crud.spec.ts
```

For web-only iteration, neither Docker nor a built extension is needed — the `chromium-web` project skips the `extension-setup` dependency, and the dev server is auto-started by `playwright.web.config.ts`'s `webServer` config:

```bash
pnpm run e2e:web
```

That is `ng serve`. CI serves `build-prod`'s bundle instead, through `e2e/serve-dist.ts`;
`E2E_WEB_DIST=dist/sv pnpm run e2e:web` does the same locally after `pnpm run build-prod`. Every
test loads the app from scratch, and the minified bundle halves the suite's time.

## Architecture

### Four configs

`webServer` is config-level in Playwright, not project-level, so a single config made every
extension run pay ~54s for a dev server only the web specs use. The suite is therefore split
into four configs sharing `e2e/playwright.base.ts`.

`workers: 1` is the base default because the **extension** suite has one persistent
context, one MiniStack bucket and one `chrome.storage`, so multi-worker is not safe
there. The **webdav** suite has the same problem with a different shared resource: one
persistent context and one server share every spec file writes to. Neither is a default
anyone may quietly override — both configs wire `e2e/global-setup.ts`, which throws if
`--workers` changes it, because the failure mode (two contexts racing one bucket, or one
share) surfaces as unrelated specs failing rather than as anything pointing at the cause.

The **web** config overrides it (`workers: undefined, fullyParallel: true`). None of
those reasons apply there: no persistent context, no bucket, no `chrome.storage`, and
`mockBackend` installs its routes per page. Running it parallel cut it by about a third on an 8-core machine. Playwright's default is half the logical cores, so what it buys on CI depends on the runner: a 2-vCPU runner resolves to one worker and no gain. The web job is not the critical path either — `e2e-extension` is.

| Config | Projects | Requires | Script |
|---|---|---|---|
| `playwright.config.ts` | `extension-setup`, `chromium-extension`, `chromium-extension-aws-rewrite`, `chromium-extension-bucket-vhost` | Docker (MiniStack) + `dist/extension` | `pnpm run e2e:extension` |
| `playwright.web.config.ts` | `chromium-web`, `chromium-web-ee` | the dev server, or the bundle in `E2E_WEB_DIST` (CI), which this config starts | `pnpm run e2e:web` |
| `playwright.electron.config.ts` | `electron-app` | `pnpm run build:electron-renderer` + `build:electron-main`; xvfb on Linux; Docker (MiniStack + Apache `mod_dav`) | `pnpm run e2e:electron` |
| `playwright.webdav.config.ts` | `webdav-setup`, `chromium-webdav` | Docker (Apache `mod_dav`) + `dist/extension` | `pnpm run e2e:webdav` |

- **`extension-setup`** — runs `e2e/setup/extension.setup.ts`, which calls
  `prepare-extension-dirs.ts`: copies `dist/extension`,
  patches the copy's `environment` object, then splits it into
  `dist/extension-e2e-ungranted` and `dist/extension-e2e` (the latter folding
  `optional_host_permissions` back into install-time `host_permissions`), and provisions
  the MiniStack bucket + `e2e-assume-role` IAM role. Declared as a dependency by all three
  extension projects. Note `permission-prompt.spec.ts` loads the *ungranted* copy in its
  own context, so the runtime host-permission gate actually fires.
- **`chromium-extension`** — default. All extension specs except `assume-role-aws-flow` and
  `endpoint-bucket-detection` (which need their own `--host-resolver-rules`), and excluding
  `specs/web/` and `electron-*` via `testIgnore`.
- **`chromium-extension-aws-rewrite`** — maps `s3.amazonaws.com` / `sts.amazonaws.com` to
  MiniStack. Runs only `assume-role-aws-flow.spec.ts`.
- **`chromium-extension-bucket-vhost`** — maps `*.digitaloceanspaces.com` to the in-spec
  stub. Runs only `endpoint-bucket-detection.spec.ts`.
- **`chromium-web`** — headless Chromium against the dev server. No extension fixture, no
  MV3 args, no setup dependency, so Docker is not required.
- **`chromium-web-ee`** — the same, for the specs in `e2e/ee/specs/`: a storage provider's dedicated
  install, whose code is in `src/app/ee/` under the Enterprise license. A checkout without the two
  folders has no spec in this project.
- **`electron-app`** — drives the packaged desktop renderer via `_electron.launch`. It has no
  setup project: `electron-s3.spec.ts` provisions MiniStack from its own `beforeAll`, and the
  containers are started by hand (`pnpm exec tsx e2e/compose.ts up -d --wait ministack webdav`)
  or by CI; `e2e:electron` does not start them.
- **`webdav-setup` / `chromium-webdav`** — everything under `specs/webdav/`, which
  `playwright.config.ts` excludes by `testIgnore` so the extension projects never pick it up.
  The setup project prepares the same patched extension directories (it does **not** depend on
  MiniStack, which this suite never talks to) and empties the WebDAV share. See
  [The WebDAV suite](#the-webdav-suite) below.

The extension projects launch headed via xvfb in CI — MV3 service workers don't register in
Playwright's headless modes. `electron-app` needs xvfb for the same reason (Electron has no
Linux headless mode). The web project runs fully headless.

Each config writes its own HTML report directory (`playwright-report-extension`,
`playwright-report-web`, `playwright-report-electron`, `playwright-report-webdav`) so four CI
jobs never collide on an artifact name. They do share `e2e/test-results`, which Playwright clears at run start — do
not run two configs concurrently in one checkout.

### MiniStack lifecycle

- `e2e/docker-compose.yml` starts MiniStack on a **per-checkout host port**. `e2e/env.ts` hashes the
  checkout's absolute path into a Compose project name (`sv-e2e-<hash8>`) and a base port in
  20000–29996, then takes four consecutive ports from it: MiniStack, the bucket-vhost stub, the
  dev server, and the WebDAV server. The block is `BLOCK_SIZE` wide and now full — a fifth
  service means widening it, not squeezing one in. Two worktrees can therefore run the suite at the same time, and `down -v` in one cannot
  touch the other's container.
- Nothing threads those values anywhere: `playwright.config.ts`, the fixtures and the specs all
  import `e2e/env.ts` and derive them again, so running one spec directly works with no setup.
- `E2E_PORT_BASE` (a multiple of 4) moves this checkout's whole block — use it if the derived one
  collides with something else on your machine. `E2E_WEB_PORT=4200` points only the dev server at an
  already-running `pnpm start`.
- Use the pnpm scripts, not raw `docker compose`: `pnpm run e2e:up`, `e2e:down`, `e2e:logs`. Raw
  `docker compose -f e2e/docker-compose.yml up` still works but binds the **4566** default in a
  separate `e2e` project, which the suite will not talk to. That default is deliberate — it is what
  keeps `scripts/manual-extension-launch.mjs` and the screenshot skills working unchanged.
  Those, `e2e:up` and both runners all name **`ministack`** rather than bringing up the whole
  file, because it now holds a second service: an unnamed `up` publishes the WebDAV port too,
  and one port already taken fails the `up` as a whole — so MiniStack would not start, and the
  error would name Docker rather than the port.
- `e2e/setup/extension.setup.ts` provisions a default S3 bucket and an `e2e-assume-role` IAM role
  (with an inline S3 read policy + an open trust policy) before any extension-dependent test runs.
  The setup project only runs when `chromium-extension` or `chromium-extension-aws-rewrite` is selected.
  The provisioning itself is `helpers/ministack-provision.ts`, idempotent, which the desktop suite
  (`electron-s3.spec.ts`, no setup project) also calls.
- `e2e/run-tests.ts` resets the container (`down -v`) *before* starting it, so a killed run cannot
  leave a dirty one for the next run to adopt, and tears it down at the end regardless of test result.

Constants for the role ARN, default bucket, and endpoint live in `e2e/fixtures/ministack.ts`.

### The WebDAV suite

`specs/webdav/` has its own config, its own setup project and its own CI job. Two of its spec
files drive `helpers/webdav-stub.ts` — route interception — which is the right tool for shapes a
real server will not produce on demand: a 401, a malformed multistatus, a member the principal
cannot stat. `real-server.spec.ts` drives the real thing instead.

**Why a real server.** `bytemark/webdav:2.4` is Apache `mod_dav`, pinned in
`docker-compose.yml` for the same reason MiniStack is. The write verbs are exactly where a
hand-written fake agrees with its author rather than with RFC 4918: MKCOL's 409 on a missing
parent, DELETE's recursion over a collection, COPY/MOVE's `Destination` and `Overwrite`, the 403
for a self-copy, and the 207 that reports a *partial* failure the `webdav` library reads as
success. The stub answers 405 to every mutating verb, so it can assert that writes are refused
and nothing more.

It paid for itself on its first CI runs, twice, before a single write verb was wired to it. Every
WebDAV fetch now sets `credentials: 'omit'`, because the app attaches Basic itself and the
browser's credential machinery must stay out of it. Given a `WWW-Authenticate: Basic` 401 — what
every real server answers a wrong password with — the browser either opens its own sign-in box and
never settles the fetch (the connect dialog freezes on `busy`, no message) or silently retries with
a credential cached for that realm (a rejected password reports as connected). Which one happens
depends on the auth cache, so it failed intermittently: the first run lost both dialog tests, the
second only the wrong-password one. A route-interception stub cannot reproduce either — a fulfilled
response is synthesised past the network stack's auth handling — so the stub's own 401 tests passed
throughout. **A stub's 401 and a server's 401 are not the same event.**

Three details are load-bearing:

- **Basic, not Digest.** The image defaults to Digest over HTTP; the connector sends Basic and
  only Basic (`AuthType.Password`), so Digest would 401 every correct credential. `AUTH_TYPE:
  Basic` in the compose file is what makes the suite testable at all.
- **Plain `http://127.0.0.1:<port>`.** `assertSecureUrl` admits http to a loopback **literal**
  and refuses every public host, so this is the one address the connector will talk to without
  TLS. Do not substitute `localhost`: it is a name, not an address, and is refused on purpose.
- **Seeding goes over WebDAV**, from Node (`helpers/webdav-server.ts`), not through
  `docker exec`. A server that cannot be written to then fails loudly at seed time instead of
  surfacing as a mystery assertion three tests later. `seedWebDavShare` empties the share first
  and writes entries shortest-path-first, because MKCOL answers 409 when the parent is missing.
  It runs per spec file, not once per suite: these tests write, so one leaving a folder behind
  would decide whether the next one's create or delete passes. Nothing persists past the run
  either way — `run-webdav-tests.ts` does `down -v` before it starts and again in `finally`.

`e2e/run-webdav-tests.ts` starts **only** the `webdav` service (through `e2e/run-suite.ts`) so the
suite does not pay for MiniStack. The service has no Compose healthcheck — that can only run
binaries the image happens to ship — so `webdav.setup.ts` polls the published port from Node
(`waitForWebDav`) and a slow start times out with a message naming the container. Teardown is still the whole compose project, which means the
two Docker suites must not run concurrently in one checkout — they also share
`dist/extension-e2e`, so that was already true before the containers were.

### The `extension` fixture

`e2e/fixtures/extension.ts` exports a Playwright `test` extended with:

| Fixture | Purpose |
|---|---|
| `context` | Persistent Chromium context with the built extension auto-loaded. Worker-scoped — see [Performance](#performance). |
| `extensionId` | The extension's runtime ID, extracted from its service worker URL. Worker-scoped. |
| `extensionPage` | A new tab on `chrome-extension://<id>/index.html`. Most specs use this. Test-scoped; the fixture resets state before each test (see below). |
| `openSeeded` | A function the test calls to seed a saved connection into `chrome.storage.local` and route to its explorer, replacing the dialog choreography. Takes `Partial<S3Connection>` overrides (e.g. `bucketPath` for a scoped connection). |

**Why `openSeeded` is a function and not a pre-opened page.** A dozen specs seed
their MiniStack bucket inside the test body, and the layout specs set the viewport
before opening — both orderings would break if the fixture navigated on its own.
The test decides when to open.

**Dependency worth knowing.** The seeded path reaches the explorer only because
`setup/prepare-extension-dirs.ts` folds `optional_host_permissions` into install-time
`host_permissions`. `bucket-selector.component.ts`'s `gatedLoadBuckets` otherwise
bails to the grant prompt, and every seeded spec fails with an unhelpful
"explorer tree not visible".

**Per-test reset.** Because the Chromium context is shared across all tests in a worker, the `extensionPage` fixture resets state at the start of each test:

1. `resetExtensionStorage()` (clear + set) wipes `chrome.storage.local` and reseeds the baseline keys from `makeBaselineStorage()` (`fixtures/constants.ts`) so specs don't see the welcome page or either engagement banner: `onboarding_welcome_shown`, `first_bucket_listed_at`, `rate_prompt_state: 'dismissed_forever'`, `account_cta_state: 'dismissed_forever'`. Both prompts have to be suppressed, and for the same reason: the account prompt's activation gate is `first_bucket_listed_at`, which this seeds.
2. `closeExtraPages()` (`helpers/service-worker.ts`) closes all tabs from the previous test (the persistent context's initial blank page is kept).

Both steps are `resetExtensionState()`, exported from the fixture so a fixture extending this one (`cloud/ga4/fixture.ts`) can run its own step between the reset and the open.

Specs that take `context` + `extensionId` directly (bypassing `extensionPage`) must call `resetExtensionState(context)` in their own `beforeEach` — see `extension-update-nudge.spec.ts` for the pattern. Specs that need to layer extra storage state on top of the baseline (e.g., `cloud/engagement/specs/rate-prompt.spec.ts` and `account-cta.spec.ts` arming their prompt with `armEngagementPrompt()` from `fixtures/constants.ts`, which resets all five pacing keys, not only the state) use `setExtensionStorage()` for a merge-not-wipe write.

### GA4 isolation

`pnpm run build-extension` turns GA4 on when `private/build-values.mjs` is there. Two things keep its hits out of the live property, and both stay for as long as any build sends GA4:

1. `blockGa4(context)` (`helpers/ga4-route.ts`), installed by the `extension` fixture and by the two specs that launch their own context, fulfills every request to `www.google-analytics.com` with `204` (GA4's real non-debug response) so the app's success path runs.
2. Every context launches with `--host-resolver-rules=MAP www.google-analytics.com ~NOTFOUND`, so a hit that escapes the route — the install welcome tab boots Angular and can emit `page_view`/`welcome_shown` before any route is registered — fails DNS instead. Route interception fulfills matched requests before DNS, so the route still answers. (The aws-rewrite project composes its S3/STS maps into the same single flag; see `hostResolverRules` in the fixture.) GitHub is handled the same way: `github.com`, `api.github.com` and `*.githubusercontent.com` are null-routed, so a stub route that stops matching fails rather than reaching the real GitHub.

### The cloud suite

`e2e/cloud/` is the e2e half of `src/app/cloud/`: the specs of what only the hosted service builds in. The hosted build replaces both folders together, and the public build ships placeholders in their place, so nothing outside `e2e/cloud/` may test or import cloud code; a lint rule enforces the import half. It mirrors `src/app/cloud/`, one folder per feature, and the `chromium-extension-cloud` project in `playwright.config.ts` runs every spec under it (its own `testDir`, so `chromium-extension` never sees them).

`cloud/engagement/` covers the share popover, the rate prompt and the account banner:

- `specs/share.spec.ts`, `rate-prompt.spec.ts`, `account-cta.spec.ts` are behaviour specs on the plain `extension` fixture.
- `selectors.ts` (`engagementSel`) holds the prompts' selectors, which the public `sel` map does not carry.
- `web-store.ts` holds the published Web Store id they check links against.

`cloud/ga4/` covers the analytics events. **Specs under `specs/` check behaviour only and never read an analytics event.**

- `capture.ts` has the `GA4Event` type, `captureGa4(context, buffer)` (parses each Measurement Protocol POST, `{ client_id, events: GA4Event[] }`, into the buffer, then fulfills `204`), and `expectGa4Event(events, name, paramsMatcher?)`, which polls for a match. Use it to wait for an event, never `waitForTimeout`.
- `fixture.ts` is the `extension` fixture plus a `ga4Events` array, cleared per test. Its capture route is registered after `blockGa4`, and Playwright runs the latest matching route first, so it answers. It also overrides `extensionPage` to clear the buffer between the storage reset and the open, so what the closing tabs emitted is dropped and what the new page emits on boot is kept.
- `specs/` walk the same path as a behaviour spec, as far as the event needs, and assert on what was sent.

A new event assertion goes in `cloud/ga4/specs/`, and a spec of any other cloud feature in that feature's folder, never in a behaviour spec under `specs/`. A behaviour spec that needs the app to have *done* something reads the DOM, storage or the network, never the event that reports it.

### Selectors

`e2e/helpers/selectors.ts` exports a `sel` object that is where selectors **should** live, and where most of them do. It is not yet literally the only source: a handful of specs still inline `[data-testid=…]` strings. Prefer `sel`; add the key rather than the literal. PrimeNG quirks:

- `<p-checkbox>` / `<p-toggleswitch>` lay a transparent native `<input>` (`.p-checkbox-input`, `.p-toggleswitch-input`) over the drawn box. Read state via the input (`.isChecked()`) and click the input itself: it is what takes the pointer. When it is occluded, call `.click()` on it via `evaluate`.
- `<p-password>` requires `inputId=` to forward the id to the inner input.

Form inputs use existing template `id=` attributes. Non-input elements (buttons, list wrappers, rows) use `data-testid` added specifically for tests.

### Shared helper modules

- `helpers/s3.ts` — MiniStack S3 client factory + bucket helpers: `getMinistackS3`, `seedBucket`, `clearBucket`, `resetBucketWith`, `listKeys`.
- `fixtures/constants.ts` — `makeBaselineStorage()`, `armEngagementPrompt()` and the shared viewports.
- `helpers/service-worker.ts` — `getServiceWorker`, `getExtensionId`, `closeExtraPages`.
- `helpers/ga4-route.ts` — `blockGa4` and the GA4 URL pattern. Capture is `cloud/ga4/capture.ts`.
- `helpers/bucket-search.ts` — `SEED_KEYS`, `openSearch`, `runQuery`, shared by `bucket-search.spec.ts`, `scoped-connection.spec.ts` and the two under `specs/web/`.

  `bucket-search.spec.ts` holds everything the standard `SEED_KEYS` serves. The search on a
  scoped connection runs at the end of `scoped-connection.spec.ts`'s first test, which already
  creates one through the dialog. The bulk-count tests are `specs/web/bucket-search-scale.spec.ts`.
  What needs no bucket at all is in `bucket-search-dialog.component.spec.ts`.
- `fixtures/web.ts` — `mockBackend`, plus:
  - `openSeeded` / `openSeededExplorerView`, as in the extension fixture: set
    `mockBackend.seededKeys` to flat keys and they open the explorer over a bucket of them.
  - `mockBackend.seedBucketKeys(id, MOCK_BUCKET, keys)` for a spec that opens its own route.
  - `MOCK_CONNECTION`, the account connection to spread (set `connectionName`).
  - `test.use({ explorerView: 'explorer' })`, the saved view a page starts on (default: tree-table).

### Performance

The persistent Chromium context is **worker-scoped**: one cold Chromium + MV3 boot per worker (currently `workers: 1`, so once per run). Tests reuse the same browser and reset chrome.storage + close stale tabs between runs, which is roughly 5× faster than the previous per-test boot model. Tradeoff: tests are now expected to be hermetic via the fixture's reset rather than via context isolation, so any new spec that writes outside `chrome.storage.local` (cookies, IndexedDB, SW memory) needs to either avoid that or extend the reset.

### Linting

`e2e/**/*.ts` is covered by `pnpm run lint`, with `@typescript-eslint/no-unused-vars` enabled for
this tree only (`.eslintrc.json`). It catches the dead imports and orphaned helpers that
`check:e2e` cannot — `tsconfig` here sets neither `strict` nor `noUnusedLocals`.

The rule runs with **`args: "none"`**, which is load-bearing and must not be tightened: a
Playwright fixture requested but never referenced is often the thing that activates it.
`mcp-access.spec.ts` destructures `mockBackend` purely for the route handlers it installs, and
argument checking would flag it as dead and invite its deletion.

**`e2e/**/*.ts` is covered by three sibling `overrides` blocks, each with a different
`excludedFiles`** — `excludedFiles` drops the whole block, not just its `extends`, so one block
could not carry all three scopes:

| Rules | Applies to |
|---|---|
| `@typescript-eslint/no-unused-vars` (`args: "none"`) | everything under `e2e/` |
| `@typescript-eslint/no-floating-promises` | everything except `e2e/**/*.test.ts`, whose `node:test` `describe`/`it` calls legitimately trip it |
| `plugin:playwright/recommended` + `expect-expect` options | real specs only — not `e2e/setup/**` (a setup project, where `setup()` aliases `test()`), `e2e/**/*.test.ts`, or the runners (`e2e/run-tests.ts`, `e2e/run-suite.ts`, `e2e/smoke/run.ts`, `e2e/smoke/summary.ts`) |

The three share no rule name today. **Keep it that way** — per the trap documented in
`docs/design-notes/lint-and-type-checking.md`, eslintrc *replaces* a rule's options per rule name across overlapping blocks, so
adding `no-unused-vars` to the third block would silently void the `args: "none"` in the first
with nothing in the diff to say so.

`expect-expect` uses `assertFunctionNames`, listing the suite's assertion helpers explicitly rather
than an `^expect` pattern: a pattern would green-light any future `expect*`-named helper, including
one that asserts nothing — the exact failure this rule set was adopted to catch. **Add new
`expect*`-named helpers to that list as you write them.** A helper that is missing from it only
misfires once some test relies on it as its *sole* assertion, and then the error reads "Test has no
assertions" about a test that plainly asserts.

`maxWarnings: 0` in `angular.json` is what makes these rules bind; without it the `warn`-severity
ones would print and exit 0. `reportUnusedDisableDirectives: "error"` (a **string** — a boolean
fails the builder's schema) keeps the inline disables honest.

**Two blind spots. A clean run is weaker evidence than it looks.**

*Name-scoped:* `no-wait-for-timeout`, `prefer-locator`, `no-element-handle`, `no-eval`,
`no-wait-for-selector`, `no-networkidle` and `no-page-pause` find the page object by variable
name — `/(^(page|frame)|(Page|Frame)$)/`. The `waitForTimeout` on `second` in
`cloud/ga4/specs/extension-update.spec.ts` is invisible to the rule for that reason, and renaming that
variable to match would fail the build until a disable is added.

*Test-body-scoped:* `expect-expect`, `no-conditional-in-test`, `no-conditional-expect` and
`no-skipped-test` only inspect `test()` callbacks, so everything in `e2e/helpers/` is inert to
them — as are module-level helpers inside a spec file, such as `settledIconClipping` in
`explorer-layout-scroll.spec.ts`.

## The transfer UX smoke test

`e2e/smoke/` is a separate, slower suite that checks what the user sees while files move, copy,
delete, rename and drag, in both explorer views, with a video per scenario. Its own config
(`playwright.smoke.config.ts`) keeps it out of the extension projects; run it with
`pnpm run e2e:smoke` or the "Transfer UX smoke test" workflow. It waits through quiet periods on
purpose, so one helper there carries a `waitForTimeout` with its reason. All the Docker runners
share `e2e/run-suite.ts` (container reset, MiniStack, build, Playwright, teardown). See
[`smoke/README.md`](smoke/README.md).

## Adding a new spec

1. Add testids to the component(s) under `src/` if needed (Form `<input>`s reuse existing `id=`; other elements use `data-testid`).
2. Add the new selectors to `helpers/selectors.ts`.
3. Keep fixture data in the spec that uses it. Promote it to `helpers/` only once a second spec needs it — the one shared data module that existed had a single consumer.
4. Write the spec under `e2e/specs/<topic>.spec.ts`, importing `test` and `expect` from `../fixtures/extension`.
   A spec that only reads layout over a listing and writes nothing goes under `e2e/specs/web/`
   with `../../fixtures/web` instead: no Docker, no reseeding, and the bundle phones get.
5. Run locally via `pnpm exec playwright test --config e2e/playwright.config.ts e2e/specs/<topic>.spec.ts`.
6. If the spec needs `*.amazonaws.com` rewriting, exempt it from the default project's `testMatch` regex in `playwright.config.ts` and add a sibling `testMatch` entry to the aws-rewrite project.
7. A WebDAV spec goes under `e2e/specs/webdav/` instead, which `playwright.config.ts` ignores and `playwright.webdav.config.ts` owns; run it with `--config e2e/playwright.webdav.config.ts`.
8. A new **setup** file under `e2e/setup/` belongs to exactly one config. Name it in that
   config's setup project and check the others do not match it — `pnpm exec playwright test
   --config <each> --list | grep setup` says which ones claim it. A `/\.setup\.ts$/` glob
   silently adopts every other config's setup.

## Troubleshooting

- **"did not expect test.describe() to be called here"** — Playwright resolved `@playwright/test` through two different paths (npx vs pnpm). Use `pnpm exec playwright test` (not `npx playwright`); the wrapper script `e2e/run-tests.ts` already does this.
- **Tests pass locally but fail in CI** — CI runs headed under xvfb. Most differences trace back to timing — use `expect.poll` and `expect(...).toBeVisible({ timeout })` rather than fixed waits.
- **MiniStack health probe times out** — `pnpm run e2e:extension` preflights its ports and will tell you if one
  is taken; if it started but never went healthy, bring it up with `pnpm run e2e:up` (which leaves it
  running) and read `pnpm run e2e:logs`.
- **"no available IPv4 addresses" from Docker** — abandoned per-checkout projects accumulate bridge
  networks and Docker's default pool is finite. `docker compose ls` lists them; `docker network prune`
  clears the leftovers.
- **Welcome tab appears mid-test** — the fixture waits up to 2s for the install-time welcome tab and closes it. If a new flow opens its own tab, the fixture may close that instead. Check the predicate at `extension.ts` around the `welcomePage` block.
