# Build targets and runtime adapters

The web, extension and desktop targets, and the seams that hide what differs between them.

## Asking which target this is

**Target**: `environment.target` is `web` | `extension` | `desktop`. Never branch on it directly — ask one of the predicates in `service/target.ts`, which name the questions the app actually has: `packagedApp()` (installed rather than a web page: hash routing, absolute backend URL, its own menus), `localOnlyClient()` (no backend account: no login or registration guards, connections default to local) and `chromeExtension()` (Chrome itself: the Web Store, `chrome.permissions`, the client token). `desktopApp()` names the fourth case, for what Electron cannot do yet. `serverChangeable()` is a packaged app, which starts on the build's server and lets the user pick another on the sign-in page. The first two are the same set today and are named apart on purpose, because either can change without the other.

## The desktop app

**Desktop variant** — A second host target (Electron) lives under `electron/`. The renderer is the same Angular bundle produced by the new `electron` Angular build configuration. The `electron/main/` process owns the encrypted KV store (`safe-kv.ts`, backed by Electron's `safeStorage` / Windows DPAPI), IPC handlers (`electron/main/ipc/*.ts`), and auto-update bridge (`electron-updater`). Installers are **unsigned** on purpose, so `builder.config.js` must carry no `publisherName`, or electron-updater refuses every update — see `electron/README.md` § "Signing". The preload script (`electron/preload/preload.ts`) exposes a typed `window.electronAPI` surface via `contextBridge`. **Every IPC handler goes through `guardIpcMain` (`electron/main/ipc/caller.ts`)**, never `ipcMain` itself: it answers only the window's main frame on the bundle's `index.html` (see `electron/README.md` § "Who the main process answers"). **The renderer stays on `file://` (`loadFile`), never a custom scheme**: a page there sends no `Origin` and no preflight, which is what lets it reach any S3, STS or WebDAV server without CORS rules (`e2e/specs/electron-webdav.spec.ts` asserts it). A standard, secure scheme such as `app://` is an origin like any other, so every one of those requests would become CORS-checked, and no scheme privilege exempts it; this was weighed and refused. What `file://` cannot do gets a narrow scheme of its own, as the PDF viewer's `sv-viewer://pdf` does. Workers and wasm are not among those things: the log viewer and the AVI player run from `file://`, with `'wasm-unsafe-eval'` in the renderer's CSP (`window.ts`) for libav.js. Desktop v0.1.0 ships Windows only; macOS and Linux follow in v0.2.0+. Renderer-side adapter selection follows the per-target peer module pattern: `runtime.module.web.ts` is the default that `app.module.ts` imports; `angular.json` `fileReplacements` swap it to `runtime.module.extension.ts` for extension builds and to `runtime.module.desktop.ts` for `electron` / `electron-dev` builds. The desktop peer binds the adapter abstracts under `src/app/service/runtime/` to `Desktop*` concretes under `src/app/service/runtime/desktop/`.

## Runtime adapters

All `chrome.*` calls in the Angular bundle live behind injectable abstract-class seams under `src/app/service/runtime/`:

- `KeyValueStorage` — `chrome.storage.local` wrapper (get/set/remove/getAllWithPrefix/onChangedWithPrefix)
- `RuntimeInfo` — `chrome.runtime.getManifest().version` and `chrome.runtime.reload()` (as `applyUpdate()`)
- `UpdateChannel` — manual update-check flow (`chrome.runtime.requestUpdateCheck` + the `extensionUpdate` storage flag). Desktop also overrides `checkRequests$` (Help › Check for Updates), `checkNow` (the `updater:check` IPC) and `downloadFailures$`, whose defaults do nothing; a failed *check* stays in `main.log`, so an offline machine is not told so at every launch
- `WebAuthFlow` — OAuth. The extension concrete wraps `chrome.identity.launchWebAuthFlow`; the web concrete opens a popup (or a hidden iframe when non-interactive) and reads the result off a `BroadcastChannel`. Desktop still throws: it needs a main-process loopback the renderer cannot host.
- `CookieAccessor` — `chrome.cookies.get` (CSRF token retrieval)
- `HostPermissions` — `chrome.permissions.contains` / `request` (per-connection host grants)
- `DownloadsFolder` — `chrome.downloads.download` by relative path (`photos/2024/b.jpg` under the user's Downloads, folders made on the way), behind the **optional** `downloads` permission requested from the click: a required one would disable the extension on update until accepted. It is the only way to land a selection in Downloads itself, because Chrome's folder picker refuses that folder ("contains system files"). Desktop saves by path in the main process (`electron/main/ipc/downloads.ts`, channel `downloads:save`): it fetches an http(s) link itself and streams it to disk, takes the bytes for a `blob:` link (which means nothing outside the page), keeps every write inside `app.getPath('downloads')` and numbers a name already taken with an exclusive open. Web says `available: false`, and `MultiFileDownloadService` falls back to the picker there. **One file from a device connection** does not come through here (`FileDownloaderService`). *Download* clicks a link signed as an attachment (`Connector.saveUrl`), but only once `answersAsDownload` has checked it, because a click on a refused link would save its error page as the file, or replace the app; without a usable link the page reads the file into an object URL and the browser saves that, and past `LARGE_READ_BYTES` `LargeFilePrompt` offers Save as… first. *Save as…* streams into the file picked in the browser's save dialog (`SaveFilePicker`; Brave has none, and an account connection's bucket the page may not read). No download goes through another site's page.
- `DefaultApp` — the system's own program for a file (Open with default app). Desktop only: the main process writes a copy under `userData/opened`, cleared at the next start, and opens it with `shell.openPath`. Web and the extension say `available: false`.
- `AnonymousProbe` — one unsigned GET, answering with a status and three headers (`ETag`,
  `Content-Range`, `Content-Type`) and never a body, for the bucket-exposure check. It never
  follows a redirect and never rejects: every failure resolves as `{ status: 0, failure }`,
  because a caller forced to `catch` is one mistake away from reading a failure as a bucket that
  refused. **An abort is one of those failures, not an exception** — `get` takes an optional
  `AbortSignal`, and a fired one resolves the same shape rather than rejecting, so cancellation
  cannot be mistaken for a bucket that refused either. The extension concrete uses `fetch` (its
  host grant is what makes the answer honest) and composes the caller's signal with its own
  timeout through `AbortSignal.any`; web refuses (`available` is false) — it creates only cloud
  connections, which the backend probes.

  Desktop is the awkward one, and the reason is structural: **a live `AbortSignal` cannot cross
  `contextBridge`**, so the renderer cannot hand the main process the thing it wants cancelled.
  The desktop concrete mints a correlation id, sends it with `probe:get`, and on abort sends that
  id over a second channel, `probe:cancel`; the main process keeps in-flight controllers by id
  and aborts the one that matches. Any future seam that needs cancellation across that boundary
  needs the same two-channel shape — the signal itself will never marshal.

Per-target concretes live in target subdirectories (`web/`, `extension/`, `desktop/`) and are bound by per-target peer modules (`runtime.module.web.ts` default; `runtime.module.extension.ts` and `runtime.module.desktop.ts` swapped in via `angular.json` `fileReplacements` for their respective build configurations). `app.module.ts` imports `RuntimeModule` from `runtime.module.web.ts`; the file-replacement substitutes the *file*, not the class — every peer exports a class named `RuntimeModule`. **Consumers depend only on the abstracts**, never on the concretes.

When adding a new `chrome.*` surface, follow the same pattern: declare an abstract under `service/runtime/`, implement target-specific concretes under `service/runtime/{web,extension,desktop}/`, and add the binding to every peer module. The non-negotiable invariant is **zero references to the `chrome` global outside `src/app/service/runtime/extension/`** (and the extension-only `src/extension/background.js` / `content-script.js`, which are not part of the Angular bundle).

**A host's callbacks arrive outside Angular's zone.** zone.js patches nothing a host adds: a `chrome.*` listener or a callback the desktop preload hands across `contextBridge` runs in the root zone, and what it changes is not drawn until something else runs change detection. Every adapter stream that carries one emits in the zone it was subscribed from, as a patched browser event does, through `inSubscribersZone` (`utils/zone.ts`) placed after its filters, because each entry is a whole-app pass: a storage change of a key no subscriber asked for, or a menu command that is not the one asked for, must not cost one. A subscriber that only fills a cache subscribes outside the zone (`S3StateService`) and costs none. Consumers do not re-enter the zone themselves.

Forgetting one peer is the easy mistake, because `fileReplacements` compile only the peer you are building — the other two fail at runtime on their own targets. `runtime.module.peers.spec.ts` compares the three peers' provider sets against each other so an asymmetry fails in CI; the per-peer specs beside it assert which concrete each seam resolves to.
