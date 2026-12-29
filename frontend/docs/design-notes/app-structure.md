# App structure

How the Angular app is put together, and where a new file goes.

- **No NgRx** — State lives in singleton services (`@Injectable({ providedIn: 'root' })`) using BehaviorSubject/ReplaySubject
- **Modules**: NgModule-based (not standalone components), with constructor injection; angular-eslint's `prefer-standalone` and `prefer-inject`, on in its `recommended` set since v20, are off in `.eslintrc.json` for that reason, as is the template rule `prefer-control-flow` (on in its `recommended` set since v21): the templates use `*ngIf`/`*ngFor`, and moving them is a change of its own
- **Change detection runs on zone.js.** Angular is zoneless by default since 21, so `AppModule` provides `provideZoneChangeDetection()` and the unit-test builder gives TestBed the same (it sees `zone.js` in the build's polyfills); drop either and the app stops drawing, or several hundred specs fail with `ExpressionChangedAfterItHasBeenCheckedError`. Angular 22 also made `OnPush` the default strategy, so every component that relied on the old default names `ChangeDetectionStrategy.Eager` (added by the v22 migration); a new component names one too
- **Lazy loading**: SvModule is lazy-loaded
- **Routing**: `/` is the app home (`S3ConnectionsComponent`) in all builds; the marketing/legal pages live on the marketing site (streamvessel.com), outside this tree. Retired web paths `/tos|/privacy|/faq|/contact-us` hard-redirect there via `externalRedirectGuard`.
- **Route guards**: Function-based (`CanActivateFn`)
- **HTTP interceptors** (in order): NotAuthorized → CSRF → Retry. `RetryInterceptor` backs off with full jitter, so requests that failed together do not retry in lockstep, and honours `Retry-After` up to `MAX_RETRY_AFTER_MS` in total; specs fix its timing through `RETRY_TIMING`.
- **Feature flags**: the `features` object, each `'on' | 'off' | 'coming-soon'`; read them through `FeaturesService.state()`/`isEnabled()`. A server feature (sharing, public links, MCP, automations, log agents, Zoom, Webex, connection reports, maintenance) is read through `ServerFeatures` (`service/server-config/`), which also asks the server (`GET /be/api/install/config`): see `docs/feature-flags.md` § The server decides

## Key directories

```
src/app/
├── service/              # Core services (auth, login, features, GA, toasts, onboarding state)
├── interceptors/         # HTTP interceptors
├── layout/               # Shell components (topbar, sidebar, menu, footer)
├── extension-points/     # Shell extension points (banners, topbar, menu items, activation events) — public, empty by default
├── cloud/                # Hosted-service-only code (GA4, rate prompt, share, account banner), entered only through CloudModule
├── ee/                   # Enterprise code (a provider's dedicated install), entered only through editions.ts
├── external-viewer/      # Video share-link viewer at lnk/:uuid, reads /be/shared/:uuid
├── notfound/             # 404
├── sv/                   # Main feature module (lazy)
│   ├── common/           # Shared components, directives, validators; service/ holds account + the registration guard
│   ├── storage-manager/  # Explorer, connections, file actions
│   └── onboarding/       # Welcome flow
└── utils/                # Global utilities
src/environments/         # Environment configs (7: dev/prod, extension x3, electron x2)
e2e/                      # Playwright e2e suite (extension mode + MiniStack in Docker)
├── env.ts                #   Per-checkout Compose project name + host ports, derived from the checkout path
├── docker-compose.yml    #   MiniStack AWS emulator (S3 + STS) + Apache mod_dav, both image-pinned
├── playwright.base.ts      #   Settings the four configs share; workers:1 by default, web overrides it
├── global-setup.ts         #   Throws if --workers overrides workers:1 (extension, webdav and electron configs)
├── playwright.config.ts    #   Extension projects — needs Docker + the e2e extension build
├── playwright.web.config.ts      #   chromium-web — needs only the dev server (CI: the production bundle, E2E_WEB_DIST)
├── playwright.electron.config.ts #   electron-app — needs the desktop build + Docker (MiniStack, mod_dav)
├── playwright.webdav.config.ts   #   chromium-webdav — needs Docker + the e2e extension build
├── playwright.installer.config.ts # installer — the real app: Windows installer, Linux AppImage or macOS dmg; run inside frontend-build-windows / -linux / -macos
├── playwright.smoke.config.ts     # transfer-ux-smoke — the transfer UX smoke test, run by hand (pnpm run e2e:smoke), never by CI's suite
├── playwright.bench.config.ts     # upload-bench — upload throughput and an extension folder copy, run by hand (pnpm run e2e:bench), never by CI's suite
├── playwright.copy-bench.config.ts # copy-bench — web copy throughput, run by hand (pnpm run e2e:bench:copy), never by CI's suite
├── bench/                #   the upload and copy throughput benchmarks, and the upload one's runner
├── smoke/                #   the transfer UX smoke test: spec, run.ts, summary.ts, README (scenarios and expectations)
├── installer/            #   installer suite: install, update, uninstall the packaged app
├── fixtures/             #   extension persistent-context fixture, MiniStack constants
├── helpers/              #   selectors map, connection-dialog actions
├── cloud/                #   specs of src/app/cloud/ (GA4, engagement prompts; project chromium-extension-cloud); replaced together with src/app/cloud/ in the hosted build
├── ee/                   #   specs of src/app/ee/ (project chromium-web-ee); Enterprise code too
└── specs/                #   test cases (`specs/web/` and `specs/webdav/` are owned by their own configs)
```

**What lives at `src/app/` root rather than under `sv/`.** `SvModule` is lazy-loaded, so anything `AppModule`, `AppRoutingModule`, `AppLayoutModule` or a root service depends on **cannot** live under `sv/` — putting it there pulls it into the initial bundle anyway and inverts the layer direction. That is why `service/app-messages.service.ts` (in `AppModule.providers`), `service/onboarding-state.service.ts` (an `APP_INITIALIZER` dependency) and `utils/pkce-challenge.ts` sit at app root, and why `extension-points/` (what the shell renders) and `cloud/` (`CloudModule`, imported by `AppModule`) and `ee/` (`EeModule`, through `editions.ts`) are siblings of `layout/` rather than features under `sv/`.

Test a new file against that rule, not against the list of what a directory already holds.
