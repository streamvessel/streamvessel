# Commands

Every script in `package.json` worth knowing, and what it needs.

- `pnpm start` — Dev server (127.0.0.1:4200, so the URL is http://localhost:4200)
- `pnpm run start:docker` — Dev server bound to `0.0.0.0`, so the server's nginx container can reach it on Linux; it is then reachable from your network too
- `pnpm run build` — Production build
- `pnpm run build-community` — Production web build without the Enterprise code (`src/app/ee/`); the community extension below is another thing and contains it
- `pnpm run build-extension` — Chrome extension build
- `pnpm run build-extension-dev` — Extension dev build (watch mode)
- `pnpm run build-extension-community` — The community extension: the `extension` build copied to `dist/extension-community` with the pinned community key stamped into its manifest and the uninstall page off (`scripts/community-extension.mjs`)
- `pnpm test` — Unit tests (Vitest in Playwright's headless Chromium)
- `pnpm run test:community` — The same tests without the Enterprise code, whether or not its folder is there
- `pnpm run test:coverage` — Unit tests with V8 coverage, an HTML report at `coverage/sv/index.html` (about 3 minutes, not run by CI)
- `pnpm run lint` — ESLint
- `pnpm run e2e:extension` — Playwright e2e tests against a `MiniStack` AWS emulator in Docker (S3 + STS; requires Docker)
- `pnpm run e2e:down` — Force teardown of **this checkout's** e2e containers (both of them) after an aborted run
- `pnpm run e2e:web` / `pnpm run e2e:electron` — Web-bundle specs (no Docker, no extension build) / desktop specs (needs the Electron build, plus Docker for MiniStack and mod_dav: `pnpm exec tsx e2e/compose.ts up -d --wait ministack webdav`)
- `pnpm run e2e:installer` — On a throwaway machine. Windows: installs the built NSIS installer for the current user, updates it from a loopback feed to a build one version higher, uninstalls it (run by CI's `frontend-build-windows` and the release via `.github/actions/desktop-installer-smoke`). Linux: starts the AppImage and updates it the same way (`frontend-build-linux`; see `electron/README.md` § "Packaging (Linux)"). macOS: starts the app from the dmg `SV_SMOKE_DMG` names (`frontend-build-macos`). Specs in `e2e/installer/`
- `pnpm run e2e:webdav` — WebDAV specs against a real Apache `mod_dav` in Docker (requires Docker; starts only that container, not MiniStack)
- `pnpm run e2e:up` / `pnpm run e2e:logs` — Start / tail this checkout's MiniStack without running the suite
- `pnpm run e2e:smoke` — The transfer UX smoke test (`e2e/smoke/`, its own config, not in CI's suite): moves, copies, deletes, renames, drags and Undo in both explorer views, with a video per scenario (`SMOKE_GREP`, `NO_BUILD=1`, `OUT=`); also the hand-run "Transfer UX smoke test" workflow. See `e2e/smoke/README.md`
- `pnpm run e2e:bench` — Upload throughput, and a folder copy in the extension (`e2e/bench/upload-throughput.bench.ts`, its own config, not in CI's suite): times toolbar uploads of many small files and a folder Copy/Paste in the extension against MiniStack, with and without added latency (`BENCH_CASES=500x10240@0,500x10240@50`, `FOLDER_COPY_BENCH_CASES=500x1024@0`, `none` skips a group, `NO_BUILD=1`, `BENCH_PROFILE=<dir>` for CPU profiles). Run it before and after a change to the upload or copy path
- `pnpm run e2e:bench:copy` — Copy throughput (`e2e/bench/copy-throughput.bench.ts`, not in CI's suite, no Docker): a web copy of small files between two account connections against fake buckets with added latency (`COPY_BENCH_CASES=300x1024@50/20`, `COPY_BENCH_BATCH=on|off|both`). Run it before and after a change to the copy path
- `pnpm run build:electron-renderer` — Build the Angular bundle for the Electron app (`dist/electron/`)
- `pnpm run build:electron-main` — Compile the Electron main + preload sources (`electron/dist-main/`)
- `pnpm run build:electron` — Full desktop build (renderer + main + electron-builder: NSIS installer, AppImage or dmg, by the machine it runs on)
- `pnpm run test:electron-main` — Run the main-process Node test suite (via `tsx --test`)
- `pnpm run test:e2e-support` — Node tests for the e2e support code (env, seeding, extension-dir setup); no browser, no Docker
- `pnpm run test:extension-worker` — Node tests for the extension's service worker (`src/extension/*.test.mjs`, which the extension build leaves out) and the build scripts, and the check that an edition adds nothing from `sv/` to the first load (`scripts/*.test.mjs`), and the checks of our own values (`private/*.test.mjs`)
- `pnpm exec electron .` — Launch the desktop app against the local dev build (see `manual-desktop-launch` skill)

Backend: the web build calls `/be` on its own origin, so against a local server it runs behind the server's nginx at `http://localhost`, not on `localhost:4200` directly (see the `manual-backend-launch` skill). The packaged builds call the backend's absolute URL.
