# Build configurations and environments

Why the esbuild builder, what each configuration does, and the environment fields and flags.

## Build configurations (angular.json)

**The esbuild builder requires Angular 19 or newer, and that is not a preference.** Zone.js
cannot patch native `async`/`await`, so Angular tells esbuild to downlevel async/await —
and with it every **async generator** and `for await...of` — via `getFeatureSupport()` in
`@angular/build`. esbuild's lowering of that construct was broken until **0.28.0**: a
generator shared by concurrent consumers, where one consumer `return`s early, rejects the
others with `undefined`. `@aws-sdk/lib-storage` did exactly this on every upload, so on
Angular 18 (which pins esbuild `0.23.0`) every extension and desktop upload failed silently
with "Upload failed" and wrote nothing, while the web build — which uploads over
`HttpClient`, not the SDK — stayed green. Angular 19 pins esbuild `0.28.0`, 20 and 21 pin `0.28.1`, 22 pins `0.28.2`, and even that
lowering still corrupts the same generator once its consumers run without Angular's tick
between them, which is why lib-storage is gone (see `transfers.md`). **Do not
downgrade Angular below 19 while this builder is in use, do not override `esbuild` below
0.28.0, and do not bring a shared async generator back into a transfer path.** The
original failure reproduces in ~40 lines with no Angular and no AWS SDK.

All seven app configurations (and `unit-test`, the unit tests' JIT build) run on **`@angular-devkit/build-angular:browser-esbuild`**, not the
webpack `browser` builder. It is the drop-in esbuild replacement: its schema is a strict
superset of `browser`'s, and it writes straight to `outputPath` because it hard-codes
`browser: ''` in the output layout it hands the underlying `application` builder.

That last detail is the whole reason this project uses `browser-esbuild` and **not
`application` directly**. `application` writes to `dist/<name>/browser/`, and that one
subdirectory would break extension packaging, the e2e patch step and Electron's
`loadFile` (`electron/main/window.ts`) simultaneously. Do not "modernise" this to
`application` without moving all three in the same change. `ng update` offers exactly that as
its optional `use-application-builder` migration: do not run it as part of a version bump.

Two option groups do not survive the esbuild builder, and were removed rather than left
to warn: `vendorChunk` and `commonChunk` (warned-and-ignored), and `buildOptimizer`
(absent from the `application` schema entirely — `browser-esbuild` spreads unknown
options straight through, so leaving it is not harmless). `namedChunks` and
`extractLicenses` *are* supported and stay.

The theme is no stylesheet: PrimeNG 21 writes its styles at runtime (see `ui.md`), so
`src/index.html` links no theme file.

- **production** — AOT, optimization, budget: 3MB warn / 5MB error
- **community** — added to `production` (`production,community`), leaves out the Enterprise code: `editions.ts` → `editions.community.ts`. It repeats `production`'s replacement, because a later configuration's list replaces the earlier one (`src/app/ee/docs/dedicated-install.md`). `unit-test-community` is the same replacement for the unit tests, added to `unit-test`
- **extension** — Output to `dist/extension`, base href `./index.html`; `fileReplacements` swap `environment.ts` → `environment.extension.ts` **and** `runtime.module.web.ts` → `runtime.module.extension.ts` (this is what binds the runtime adapters, `targets-and-runtime.md`)
- **extension-dev** — No optimization, source maps, watch mode
- **development** — Source maps, named chunks

There is **no e2e build configuration** — the suite builds `extension` and patches copies of the artifact. `e2e/setup/prepare-extension-dirs.ts` copies `dist/extension` and rewrites the compiled `environment` object in the copy with `src/environments/environment.extension-e2e.ts` (placeholder GA4 identifiers, no `google` block), producing two directories that differ only in host permissions: `dist/extension-e2e` (folded in at install time, loaded by the fixture) and `dist/extension-e2e-ungranted` (left optional, loaded by `permission-prompt.spec.ts` so the runtime gate fires). Neither carries production credentials. `extension.setup.ts` supplies the paths and the patch step and does nothing else, which is what lets `prepare-extension-dirs.test.ts` cover the choreography under `pnpm run test:e2e-support`. The build is copied once to a `-staging` name nothing loads, patched there, and only then copied out to the two loadable paths, so whether a run throws or is interrupted, **every byte in a directory the suite loads came from an already-patched source**. There is deliberately **no directory rename** anywhere in the setup — see `e2e/README.md` § "Which extension build the suite uses" for why reintroducing one would be a regression. The guarantee stops short of completeness: a run killed mid-copy can leave a partial (but patched) loadable directory, and can leave an unpatched `-staging` directory, which does carry production credentials but which nothing loads. The next run must clear all three before it does anything else.

That swap is sound because the object survives minification as one literal and every consumer reads it through the module reference. `e2e/setup/patch-environment.ts` anchors on content — never on the module id or the minified const name — and **fails the setup unless it matches exactly once**, because a silent no-op would run the suite against the production GA4 credentials with every spec still passing. Do not reintroduce a second build configuration to change an e2e value: add it to the payload.

The trade-off the payload carries: it is no longer compiled against the app, so a field added to `environment.extension.ts` and forgotten there reads `undefined` in every extension spec while production has a value, with every check still green. The key-set assertion in `src/app/service/feature-flags.spec.ts` is the only thing standing in for the compile error that used to catch this.

The extension directories (`dist/extension`, `dist/extension-dev`, and the suite's two patched copies) live at different paths, so Chrome derives a **different extension id** for each and they do **not** share `chrome.storage`. `dist/extension-community` is the exception: its key pins one id wherever it is loaded. Connections seeded in one are invisible in the others; an empty list after switching builds is expected, not a bug.

## Environment properties

Key fields: `production`, `target`, `backEndUrl` (a packaged app's default server, below), `backEndPort` (empty unless the backend is on a non-default port), `mcpUrl` (the dedicated MCP host of the server at `backEndUrl`; on any other server, or when empty, the app hands out that server's own `/be/mcp`), `backEndPrefix` (`/be`), `google` (`driveClientId`), `github` (`clientId`, `appSlug`), `ga4` (`measurementId`, `apiSecret`, `enabled`, `siteUrl`), `legal` (`termsUrl`, `privacyUrl` — an empty value hides every link to that page and drops its `/tos` or `/privacy` redirect; read through `service/legal-links.ts`), `features`. The Web Store id and the rate prompt's install age are not environment fields: they belong to the cloud engagement code, in `ENGAGEMENT_SETTINGS` (`src/app/cloud/engagement/engagement-settings.ts`), derived from the target and `environment.production`.

The real `google`, `github` and `ga4` values live in `private/build-values.mjs`, which the public repository does not get. `build-prod` and `build-extension` write them into the finished build (`scripts/fill-build-values.mjs`); a build without that file has no Google Drive and no analytics. A service whose values are all empty is left out; one with only some of them set fails the build.

**A packaged app starts on the build's server and the user may pick another.** `backEndUrl` is the
default (app.streamvessel.com today). The sign-in page shows the server in use with a Change link
(`ServerAddressComponent`), and My profile shows it read-only; it changes only while signed out,
because an account token belongs to one server. `ServerAddressService` keeps a choice in
`KeyValueStorage` (`server_address`, the origin only; https, or http to a loopback or private
literal), stores nothing for the default, and hands the choice to `backend-url.ts` in an
`APP_INITIALIZER`, so `backendOrigin()` stays synchronous. Saving takes effect without a reload,
which holds only while **every reader of the backend URL reads it per call**: an interceptor
field, a service field or a module constant initialised from `backendBase()`/`backendHostLabel()`
keeps the previous server. Web never reads a choice: it stays same-origin.

**Google and GitHub sign-in are offered only where the server will accept them**
(`providerSignInAvailable`, `service/provider-sign-in.ts`): on the build's own server
(`onDefaultServer()`), which allowlists the store extension's id and takes the desktop app's
`127.0.0.1` callback, and never in the community extension, which no server allowlists; email
sign-in works everywhere. The community desktop app has both, as its callback carries no id. The community extension
knows itself by its id, `RuntimeInfo.getClientId()` against `COMMUNITY_EXTENSION_ID`.

The community clients carry their own identities, so they install beside the official ones: the
extension's pinned id (`cldimmgoidilpjpkkmkjoenklibecojf`, stamped into build output by
`scripts/community-extension.mjs`, which reads the id from `provider-sign-in.ts`, never into
`src/extension/manifest.json`); `electron/builder.config.js` is the community desktop app (its own
appId, product name and userData folder) and its `publish` block is the update feed, the public
repo's releases. The official builds override both.

**The extension's service worker takes its build parameters from `src/extension/build-config.js`**,
because `background.js` is outside the Angular bundle and cannot read `src/environments/`.
`UNINSTALL_FEEDBACK` (`enabled`, `url`) is the page Chrome opens on removal. It is off in the source, so
a build's users never report to the hosted service; `build-extension` turns it on with the address in
`private/build-values.mjs`.

**The flag inventory, both ways to flip one, and the traps live in
[`docs/feature-flags.md`](../feature-flags.md). Read it before touching a flag.** What must not
be broken:

- **Read flags through `FeaturesService` (`state()`, `isEnabled()`), never `environment.features`
  directly** — a direct read silently ignores the URL override. A feature the server can switch off
  is read through `ServerFeatures` instead (`state()`, `shown()`), which also applies its target rules (`SERVER_FEATURES`).
- **A `features` URL parameter overrides the defaults in every build, production included** —
  `?features=SCOPED_CLOUD_CONNECTIONS_ENABLED,-MAINTENANCE`, empty value clears. `DISABLE_*` names are refused
  because they turn protections off rather than gating UI, so **name any future flag of that kind
  `DISABLE_*`** and it is covered for free.
- **A new flag goes into all seven `environment*.ts` files and into the `EnvWithFlags` type in
  `src/app/service/feature-flags.spec.ts`**, which is what makes a dropped flag a compile error.
  That spec's `ENVIRONMENTS` array is per environment file, not per flag: **register every new
  `environment*.ts` there**, or the new file is outside the guard entirely.
