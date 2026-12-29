# Stream Vessel frontend

Rules for anyone changing this repository, people and coding agents alike. `CLAUDE.md` only imports
this file. Detail belongs in `docs/design-notes/`: **keep this file short**, and add a rule here only
when it applies to most changes.

## Project overview

An Angular 22 web app for S3 file management, also built as a Chrome extension and an Electron desktop
app. PrimeNG UI, OAuth2 sign-in (Google, GitHub). The app is served at app.streamvessel.com; the
marketing site at streamvessel.com owns all SEO and is not part of this tree.

**Package manager:** pnpm, pinned in `package.json`. On a fresh clone run `corepack enable` once. On
Windows, enable Developer Mode so pnpm can create symlinks; otherwise it copies and uses more disk.

## This code is public

Nothing private lands here: no secrets, real
hosts, production settings or links to private repositories. Add no new issue references in code,
comments or docs.

## Where the details live

Each note holds the rules a change to that area must not break, and the reasons for them. **Read the
note before changing its area**; every rule there is expensive to rediscover and cheap to break.

| Working on | Read |
|---|---|
| The tree-table, the two-pane Explorer, file actions, drag and drop, `?open=` and `?path=` | `docs/design-notes/explorer.md` |
| `S3Service`, `Connector`, listing a folder page by page | `docs/design-notes/storage-contract.md` |
| Uploads, copies, multipart, signed links in batches, work outside the Angular zone | `docs/design-notes/transfers.md` |
| Zip, tar, `.gz` and `.zst` files | `docs/design-notes/archives.md` |
| CORS errors on a read, `<app-cors-remedy>` | `docs/design-notes/browser-read-cors.md` |
| Zoom and Webex recordings | `docs/design-notes/recordings-connectors.md` |
| Azure Blob Storage connections | `docs/design-notes/azure-connector.md` |
| This PC, the disk connector, `LocalDisk`, `svfile:` | `docs/design-notes/this-pc.md`, `electron/README.md` |
| The Activity log page | `docs/design-notes/activity-log.md` |
| The Share dialog, public links | `docs/design-notes/sharing.md` |
| File types, the viewer window, PDF, Office, images, video, Monaco, sandboxed frames | `docs/design-notes/file-viewers.md` |
| Comparing two files | `docs/design-notes/file-compare.md` |
| Version history, an AI app's History control | `docs/design-notes/version-history.md` |
| The log viewer, DuckDB-wasm | `docs/design-notes/log-viewer.md` |
| The assistant's chat | `docs/design-notes/assistant.md`, `docs/assistant-model-picker.md` |
| Web, extension or desktop differences, `chrome.*`, Electron | `docs/design-notes/targets-and-runtime.md`, `electron/README.md` |
| `src/app/ee/` (Enterprise): a provider's dedicated install, branding, console sign-in | `src/app/ee/docs/dedicated-install.md` |
| `src/app/cloud/`, `extension-points/`, the welcome flow | `docs/design-notes/hosted-service-code.md` |
| Lint rules, `strictTemplates` | `docs/design-notes/lint-and-type-checking.md` |
| `packages/s3-endpoint-kit`, adding a storage provider | `docs/design-notes/endpoint-kit.md` |
| Workflows, guardrails | `docs/design-notes/ci-and-web-image.md` |
| Unit and e2e tests | `docs/design-notes/testing.md`, `e2e/README.md` |
| PrimeNG, colours, the dark scheme, styles | `docs/design-notes/ui.md` |
| `angular.json`, `environment*.ts`, the server address, the clients' identities | `docs/design-notes/build-and-environments.md` |
| Feature flags | `docs/feature-flags.md` |

## Commands

What each one needs, and its options: `docs/design-notes/commands.md`.

- `pnpm start` — dev server at http://localhost:4200 (`start:docker` binds `0.0.0.0` for the server's nginx)
- `pnpm run build` / `build-extension` / `build-extension-dev` / `build-extension-community` — web, extension, extension in watch mode, community extension
- `pnpm run build-community` / `test:community` — the web build and unit tests without the Enterprise code
- `pnpm run build:electron` — full desktop build (`build:electron-renderer`, `build:electron-main` for its halves)
- `pnpm exec electron .` — the desktop app against the local dev build (`manual-desktop-launch` skill)
- `pnpm run lint` — ESLint
- `pnpm test` — unit tests, Vitest in headless Chromium (`test:coverage` for a report)
- `pnpm run test:electron-main` / `test:e2e-support` / `test:extension-worker` — Node tests
- `pnpm run check:kit` / `check:e2e` — type-check the endpoint kit / the e2e code
- `pnpm run e2e:web` — no Docker; `e2e:extension`, `e2e:webdav` need Docker; `e2e:electron` needs the desktop build and Docker
- `pnpm run e2e:up` / `e2e:logs` / `e2e:down` — this checkout's e2e containers
- `pnpm run e2e:smoke`, `e2e:bench`, `e2e:bench:copy`, `e2e:installer` — run by hand or by a workflow of their own. Run the matching benchmark before and after a change to the upload or copy path

The web build calls `/be` on its own origin, so against a local server it runs behind the server's nginx at
`http://localhost`, not on `localhost:4200` (`manual-backend-launch` skill). Packaged builds call the
backend's absolute URL.

## Architecture

The full layout and the reasons: `docs/design-notes/app-structure.md`.

- **No NgRx**: state lives in singleton services (`providedIn: 'root'`) with BehaviorSubject/ReplaySubject.
- **NgModules and constructor injection**, not standalone components or `inject()`; templates use
  `*ngIf`/`*ngFor`. The lint rules that prefer the newer forms are off for that reason.
- **Change detection runs on zone.js.** `AppModule` provides `provideZoneChangeDetection()`; without it
  the app stops drawing. Every component names its strategy, and a new one names one too: Angular 22
  defaults to `OnPush`, and components that relied on the old default say `ChangeDetectionStrategy.Eager`.
- **`SvModule` is lazy-loaded.** Anything `AppModule`, `AppRoutingModule`, `AppLayoutModule` or a root
  service depends on cannot live under `sv/`, or it is pulled into the initial bundle. Test a new file
  against that rule, not against what a directory already holds.
- **Routing**: `/` is the app home (`S3ConnectionsComponent`) in every build. The retired paths `/tos`,
  `/privacy`, `/faq` and `/contact-us` redirect to the marketing site (`externalRedirectGuard`). Route
  guards are functions (`CanActivateFn`).
- **HTTP interceptors**, in order: NotAuthorized → CSRF → Retry.

## Rules that apply to any change

- **Features depend on the `Connector` port** (`ConnectorRegistry.for(scope)`), never on
  `S3LocalService` or a dispatcher. A target that cannot serve a method answers `UnsupportedOnTarget`.
- **A view never loads a whole folder.** Page through `Connector.listItemsPage`. Never `take(1)` or
  `firstValueFrom` a self-draining listing: it silently stops at the first page.
- **File actions speak `ExplorerItem`**, never a view's row type or `TreeNode`. Its `key` is relative to
  the connection's scope; operations take a `ConnectionScope`, events carry `storageRef(scope)`.
- **Bytes move outside the Angular zone, as Blobs, never as a stream or a byte array**, and never through
  `@aws-sdk/lib-storage` or another shared async generator.
- **Nothing a customer named goes in the URL or analytics**: no bucket, folder, file or search text. The
  explorer's workspace lives in storage, not in the URL.
- **Never branch on `environment.target`**; ask a predicate in `service/target.ts`. No `chrome.*` outside
  `service/runtime/extension/` (`src/extension/` is not in the Angular bundle); a new adapter is bound in
  all three `runtime.module.*.ts`.
- **Read flags through `FeaturesService` or `ServerFeatures`**, never `environment.features`. A new flag
  goes into all seven `environment*.ts` files and `EnvWithFlags` in `feature-flags.spec.ts`.
- **Read the backend's address on every call** (`backendBase()`); a packaged app's user can change it.
- **Nothing outside `src/app/cloud/` imports from it**, except `app.module.ts`; the same holds for
  `e2e/cloud/`.
- **Nothing outside `src/app/ee/` imports from it**, except `editions.ts`; the same holds for `e2e/ee/`.
  They hold the Enterprise code, under its own license, and everything else must build and pass its
  tests with both deleted (`build-community`, `test:community`).
- **Never open a file's object URL in a tab except through `tabLink`**, and never add
  `allow-same-origin`, `allow-modals` or a permission to a viewer frame. A file can hold code.
- **Colours are `--p-*` tokens**, never a hex value, a numbered palette step or `white`, so the dark
  scheme follows. An unlayered global rule beats every PrimeNG rule: scope overrides to our own classes.
- **`SvModule` accepts unknown tags and properties** (`CUSTOM_ELEMENTS_SCHEMA`), so a renamed or
  undeclared component renders nothing with the build, lint and unit tests green. Look at the result.
- **Lint exclusion lists only shrink.** Never add a file to make a build pass.
- **Builds stay on `browser-esbuild`**: do not switch to `application`, override `esbuild` below 0.28.0,
  or add an e2e build configuration.

## Where verification runs

A dev machine is often shared by several agents, and `pnpm run lint` alone is given an 8 GB heap.
**Default to pushing the branch and letting CI verify**; the full matrix takes about 5 minutes.

- Local: `check:e2e`, `check:kit`, `pnpm test sv --include='**/<area>/**/*.spec.ts'` (end the glob in
  `.spec.ts`: every file it matches becomes an entry), one Playwright spec under `--grep`.
- CI: `lint`, any `build-*`, the full `pnpm test sv`, all four `e2e:*`.

**Open a draft PR as soon as the branch exists** (`gh pr create --draft --fill`): CI runs on PR→main and
push→main only. `gh pr checks --watch` waits for it; without `--watch` it exits non-zero while checks
are only pending. Batch fixups into one push: every run takes the whole matrix.

On red, read the artifact before reproducing, and reproduce only the spec it names:

    id=$(gh run list --workflow=ci.yml --branch "$(git branch --show-current)" \
           --limit 1 --json databaseId --jq '.[0].databaseId')
    gh run view "$id" --log-failed
    gh run download "$id" -p 'playwright-report-*'   # uploaded on failure only

Use gh's built-in `--jq`: there is no standalone `jq`, and a `| jq` pipe spins to timeout. A local e2e
result is weaker evidence than CI's: a spec can fail for reasons of the machine alone, and `e2e:web`
reuses whichever worktree already owns :4200. Never use one to decide whether a branch is green.

**A PR description says why and what**, in clear, concise, simple words. It opens with the motivation:
the problem or need, in a sentence or two. Then what is new, what changed and what stays the same, each
as a short line. Not how the work went, not the full design argument (that belongs in a design note or the
commit message). Keep it current when a later push changes what the PR does.

## Conventions

- Indent 4 spaces; single quotes in TypeScript; styles in SCSS; `strict: false` in tsconfig.
- Component selectors start with `app-`. Files are `kebab-case.type.ts`; DTOs and models are PascalCase
  (`ErrorResponse.ts`).
- In template text, write `&#64;` for `@`, `&#123;` for `{` and `&#125;` for `}`: Angular reads the plain
  characters as control flow. Attribute values need no escaping.
- Create git worktrees only inside `.worktrees/` at the project root; it is git-ignored.
- Add or upgrade dependencies with `pnpm add` / `pnpm update`, which update the lockfile. After a hand
  edit of `package.json`, `pnpm install` refuses to (`preferFrozenLockfile` in `pnpm-workspace.yaml`).
