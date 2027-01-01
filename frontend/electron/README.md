# Stream Vessel Desktop

Electron host for the Stream Vessel renderer.

## Local development

From the project root:

```sh
pnpm install
pnpm run build:electron-renderer
pnpm run build:electron-main
pnpm exec electron .
```

## Tests

```sh
pnpm run test:electron-main   # main-process tests via tsx --test
```

## Who the main process answers

Every IPC handler is registered through `guardIpcMain` (`main/ipc/caller.ts`), which `main.ts`
hands each `register*Handlers` in place of `ipcMain`. It answers the window's main frame on the
bundle's `index.html` (any route) and no one else: not a subframe (the `sv-viewer://pdf` frames
call no IPC), not another page, not a frame Electron reports as `null`. A refused `invoke` rejects
before the handler runs, a refused `send` is dropped, a refused `sendSync` gets `undefined`; each
refusal is logged with its channel and caller, never its arguments. Register a new handler the same
way, and add its channel to `caller.test.ts`, which fails until every channel the page can call is
covered. Only `main.ts` may import `ipcMain` (a `no-restricted-imports` rule in `.eslintrc.json`).

The preload asks main nothing while the page loads: the window's first, blank document runs it
too, with no URL the check could accept. What it needs at once (the version, and whether the store
is encrypted) comes on its command line instead (`additionalArguments`, `RUNTIME_ARGS`).

The window loads only the app, too: will-navigate admits a `file:` URL only inside `dist/electron`
(`url-guard.ts`), will-frame-navigate holds every frame in the page to the same (`frameMayLoad`), and `navigateOnDragDrop` stays off (`web-preferences.ts`), so a dropped file is
never loaded.

## Signing in to an account

Optional: signed out, connections stay on the computer. The app starts on app.streamvessel.com
(`backEndUrl` in `src/environments/environment.electron.ts`), and the sign-in page's Change link
picks another server. An email code works with any server. Google and GitHub are offered on the
default server only, and open in the system browser, because Google refuses embedded ones.

`main/ipc/sign-in.ts` listens on `http://127.0.0.1:<free port>/callback` for the browser to come
back, serves it a short page, and hands the address, with its one-time code, to the page, which
exchanges it with the PKCE verifier it kept. The listener lives for one attempt: until the browser
returns, the user cancels, or ten minutes pass. The account token is kept in the encrypted store.
The server's side is in `backend/docs/design-notes/client-token-auth.md`. A server older than the
desktop app's sign-in refuses the callback, so the server is deployed before a desktop release.

`e2e/specs/electron-account-sign-in.spec.ts` covers both ways in.

## This PC: the disk process

The computer's own files are served by a utility process (`main/disk/disk-process.ts`, forked on
the first call and again after a crash), never by main itself and never by the page. The page calls
`disk:call` / `disk:cancel` / `disk:token` (`main/ipc/disk.ts`); main checks the root and the
relative path (`main/disk/disk-paths.ts`: a forward-slash path under Home, a known folder or a
drive, no `..`, no `\`, no `:`) and forwards absolute paths. Bytes go through `svfile://r/<token>`
(`main/disk/svfile-protocol.ts`), one file per token: a `fetch` token is spent by its response, a
`viewer` token lasts until the page navigates or closes (`main/disk/read-tokens.ts`). Main checks
the token and finds the file; the disk process opens it and reads the span (`main/disk/disk-reads.ts`),
so a dead network drive never holds one of main's threads. Each response's body comes back over a
`MessagePort` of its own (`main/disk/read-stream.ts`): main grants credit a chunk at a time, so the
disk process reads only a few chunks ahead, and a cancel (a `<video>` seeking, an aborted fetch)
closes the file at once. A body nobody reads or cancels is let go of after `STALLED_BODY_MS`.
Electron's `net.fetch` of a `file:` URL applies a Range but answers 200 with no `Content-Range`, so
the span is read here and answered 206. Nothing S3-related ever crosses: keys and STS credentials
stay in the page.

On Windows every reparse point comes out of a folder listing as a link, OneDrive's Files On-Demand
placeholders among them. The disk process asks `lstat` of each such entry, which calls only a
symbolic link, a junction or a mount point a link and downloads nothing, so the walk still enters a
placeholder folder (`e2e/specs/electron-disk-windows.spec.ts` makes real Cloud Files placeholders on
the Windows runner).

Writes (`main/disk/disk-writes.ts`) take the same route: `mkdir`, `rename`, `copy` (a move on one
drive is a rename), `moveFolder` (a folder moved whole by one rename, or `moved: false` with nothing
changed, and the page walks it), `saveUrl` (an http(s) link the disk process fetches with `net.fetch`, so a copy
from S3 passes no byte through the page), `copyFromPath` (a picked file, by the path the preload
reads with `webUtils.getPathForFile` and sends itself: the page's generic channel refuses `copyFromPath`), `writeStream` with its `writeChunk`s (a file the page holds, 8 MB at a time),
`writeBytes` (the editor's Save) and `removeEmptied`. Main holds every name a
write creates to Windows' rules (`main/disk/windows-names.ts`) and checks a picked path is a plain
absolute path (on Windows a drive path: no UNC or device path) with no `..`.
Each file is written to a temporary name beside it (cut to fit a long name) and renamed over it; a
cancel stops it before that rename. Each temporary file is noted in a journal under `userData/disk-writes`
(`--sv-journal=`) until it is renamed or removed; the disk process's first write sweeps what a
crash left, by that journal alone (never by a name that only looks like ours), once untouched for
an hour. Bytes written so far come back as
`disk:progress`, and a page that reloads or closes cancels its calls in flight. Delete is `disk:trash`: the disk process checks each item against its
volume's Recycle Bin (`main/disk/recycle-bin.ts`), main hands what passes to `shell.trashItem`, and
names the rest in one native dialog (`main/disk/disk-shell.ts`), whose Delete permanently alone
deletes for good, each item answered on its own. With `forGood` (the page's Delete permanently) the
bin is skipped and the same dialog always asks. `disk:trashable` asks the same check ahead, so the
page offers Undo only for what the bin will take. Off Windows no size is held back. One `disk:trash` runs at a time, so two dialogs never show at once. `disk:showInFolder` and `disk:openWithDefault` (which asks first for anything
that could run) complete the set.

Pins (`main/disk/disk-pins.ts`) add a folder as a root of its own, `pin-` and ten letters, listed
after the drives. `disk:pin` takes no path: main shows its own folder picker, so a pin is always a
folder the person chose, a network share (`\\host\share`) included, which reaches This PC no other
way. Main keeps them in `userData/disk-pins.json`, never in `storage.json`, which the page writes, and
tells the page each pin's id and folder name alone (`disk:pins`); `disk:unpin` takes an id. Every
call resolves a pin as it does a place, and `roots` lists the pins without reading them, so a share
that is down does not hold the list.

`disk:watch` (`main/disk/disk-watch.ts`) watches the one folder a pane shows, never what lies
below it, and sends `disk:changed` with the watch's id `WATCH_QUIET_MS` (500 ms) after the last
change of a burst; the page lists the folder again through its own calls. It is `fs.watch`, except on
Windows, where a watch holds the folder open and Windows then refuses to rename any folder above it:
there the folder's modified time is read every `POLL_MS` (2 s), which catches a file added, removed
or renamed. A share, or a drive letter .NET's `DriveInfo` does not call fixed or removable, is not
watched. `disk:unwatch` ends one, and a page that reloads or closes ends all of its own.

`disk:dragOut` hands a row drag to the OS (`main/disk/disk-drag.ts`): the page sends the rows' roots
and ids from its `dragstart`, which it cancels; main resolves each as it does a delete's (no place
itself, no name the shell would misread) and calls `webContents.startDrag` on the page that asked,
with the OS's icon for the first file, or a plain one if none comes within `ICON_WAIT_MS`. It answers
nothing: one bad item starts no drag. A drop back into the window is the OS's files, which the page
copies as it does any.

All of it sits behind `DISK_SWITCH` (`main/disk/disk-switch.ts`), on for `win32` alone; an
unpackaged app also serves the disk for `SV_DISK_FOR_TESTS=1`, which is how
`e2e/specs/electron-disk.spec.ts` and `electron-disk-writes.spec.ts` run on Linux (and on
`build-windows`, `electron-disk-windows.spec.ts` and `electron-disk-windows-writes.spec.ts`, the
second on a small NTFS volume whose bin holds 1 MB). Main passes whether it serves the disk to the
preload (`--sv-disk-served=`), which offers the page `electronAPI.disk` only then. The page's
`LOCAL_DISK` flag only shows the row.

## Packaging (Windows)

```sh
pnpm run build:electron
```

Outputs `release/Stream-Vessel-Windows-Setup-<version>.exe`.

The packaged app is `electron/`, not the project root. electron-builder packs the production
dependencies of the app directory's `package.json` whatever `files` says, so `electron/` is a pnpm
workspace package whose `package.json` lists only what the main process requires
(`electron-updater`, `electron-log`); the renderer comes in from `dist/electron` beside it. A new
`require` in `main/` needs its package added there, with `pnpm add --filter stream-vessel-desktop`:
it still resolves in development, from the root `node_modules`, and fails only in the installed
app. The installer smoke test checks that no root dependency reaches `app.asar`.

### Icon

`resources/icon.ico` (16–256 px) is the SV circle mark from `src/assets/icons/*/sv_icon_circle.png`,
the same one the extension and the favicon use. electron-builder refuses a Windows icon under
256 px and the largest source is 128 px, so the frames are a reconstruction: the flat three-colour
art was upscaled per colour layer and clipped to the circle (centre 64,64, radius 62 in the 128 px
source). The clip also removes a defect the PNGs and `favicon.ico` still carry — the corners right
of centre are opaque off-white, not transparent, which shows as a light half-square on a dark
background. Replace the file with an export from a vector master when one exists.

`resources/icons/<size>x<size>.png` are the same frames, for Linux: electron-builder puts them in the
AppImage's `hicolor` icon theme.

## Packaging (Linux)

```sh
pnpm run build:electron   # on Linux
```

Outputs `release/Stream-Vessel-Linux.AppImage` and `latest-linux.yml`.
AppImage is the one Linux format electron-updater replaces without root. `.deb` and `.rpm` would
update only through a `pkexec` password prompt.

- **No version in the file name.** electron-updater writes an update over the file the user
  started, so a launcher or shortcut pointing at it keeps working. With a version in the name it
  moves the update to the new name and deletes the old file.
- **No libfuse2.** `toolsets.appimage` picks the static AppImage runtime, which Ubuntu 22.04 and
  later run as downloaded; the default runtime needs `libfuse2`, which they no longer install.
- **No `--no-sandbox` to pass.** Ubuntu 24.04 forbids the unprivileged user namespaces Chromium's
  sandbox uses; the AppImage's `AppRun` sees that and adds `--no-sandbox` itself.
- **The desktop entry and the window match.** `extraMetadata.desktopName` sets the window's class
  (X11) and app id (Wayland) to the entry's name, so the desktop shows the icon and groups the
  window under it.

"Update now" starts the new AppImage *before* this one has quit, so the new copy waits for the
single-instance lock rather than handing its launch to a window that is closing
(`main/instance-lock.ts`). The copy keeps files in the old image open, so the old image stays
mounted, and the old file's space taken, until the updated app exits.

`e2e/installer/appimage-update.spec.ts` (CI's `frontend-build-linux`) starts the AppImage, checks its
desktop entry and icons, and updates it to a build one version higher from a loopback feed. Both
are built with `e2e/installer/feed-builder.config.js`, since an AppImage's `app-update.yml` is
inside its read-only image.

## Packaging (macOS)

```sh
pnpm run build:electron   # on a Mac
```

Outputs `release/Stream-Vessel-macOS-<version>.dmg` and `latest-mac.yml`. One universal app, for Apple
silicon and Intel.

- **Ad-hoc signed** ("Signing"). The reasons for each setting are beside it in `builder.config.js`.
  electron-builder signs nothing in a pull request's build unless `CSC_FOR_PULL_REQUEST` is `true`, which CI sets.
- **A new version is a download.** The app checks the feed as the others do but downloads nothing
  (`autoDownload` off in `ipc/updater.ts`). The banner's button says Download and opens
  `extraMetadata.downloadPage`; "Signing" says why it cannot install.
- **The Keychain asks after an update.** `safeStorage` keeps its key in the login Keychain, which knows
  the app by its signature, and an ad-hoc one is new in every build. Always Allow answers it until the
  next version. Refused, the app says so and quits (`main/storage/keychain.ts`): going on would set the
  encrypted store aside and start an empty one in plain text.

`resources/icon.icns` is the circle mark again, up to 1024 px, redrawn from the 256 px frame inside the
margin macOS icons keep.

`e2e/installer/macos-dmg.spec.ts` (CI's `frontend-build-macos`, and the release on the file it uploads)
copies the app out of the dmg, checks its signature and starts it.

## Signing

Community builds are **unsigned**, on purpose. An unsigned installer runs: SmartScreen shows "Windows
protected your PC", and "More info → Run anyway" installs it. A self-signed key gets exactly the same
screen, and a trusted certificate needs a secret in the repository that builds the release. The signed
build belongs to the official edition, which the stores sign (Microsoft Store, later Mac App Store).

What this gives up is authenticated updates. electron-updater checks a downloaded update against the
sha512 in `latest.yml`, which comes from the same release as the installer, so whoever can publish a
release can ship an update. That makes the release host's access the boundary.

**Keep `publisherName` out of `builder.config.js`.** With one in `app-update.yml`, electron-updater checks
every update's Authenticode signature and refuses the unsigned ones, so installed copies silently stop
updating. `frontend-build-windows` in CI fails if the packaged `app-update.yml` carries the field.

macOS cannot follow the same path all the way. Apple silicon runs nothing unsigned, so
the build is ad-hoc signed, which takes no certificate, and a downloaded app that
Apple has not notarized has to be allowed once under System Settings → Privacy & Security → "Open
Anyway". Squirrel.Mac accepts an update only under the running app's code-signing identity, which an
ad-hoc signature ties to one build, so a macOS community build checks for a new version and offers its
download instead of installing it. Linux builds are unsigned, and AppImage updates work without a
signature.

## Releasing

A `v*` tag releases the image, the extension and the desktop apps (Windows, Linux and macOS) together
(`.github/workflows/release.yml`). The steps are in the root `AGENTS.md`, "Cutting a community
release"; this is what the desktop app adds to them. The feed installed copies read is the
repository `publish` names in `builder.config.js`, the public `streamvessel/streamvessel`.

- The tag is `v` + the `version` in `electron/package.json`. The workflow refuses any other, or the
  release would sit on one version while installed copies are told another.
- The workflow uploads the installer to a **draft** release on that tag. Installed copies read only
  the latest *published* release, so a draft reaches no one. Once it is published, they pick it up
  within six hours.
- Install the Windows app and start the Linux AppImage and the macOS app from the draft before
  publishing.

**What is left to you.** Before uploading, the release job installs, updates and uninstalls its
own installer on the runner (`e2e/installer/install-update.spec.ts`; `ci.yml`'s
`frontend-build-windows` runs the same on desktop PRs). The install from the draft is for what a runner cannot show:

- the download from the draft, and SmartScreen's "Windows protected your PC" for an unsigned
  file ("More info", then "Run anyway");
- on a Mac, the first start of a downloaded copy: macOS blocks it, and System Settings → Privacy &
  Security → "Open Anyway" lets it run;
- the installer's own pages, the icon and the shortcuts as a user sees them;
- a connection to a real provider (AWS S3, and R2 or Wasabi): Test, browse, upload, download;
- after the first published update, the "updated to vX" toast in the restarted app;
- an update over a copy installed for all users: the suite installs per user only.

"Update now" installs silently and restarts the app (`ipc/updater.ts` says why).

**The latest release must be a desktop release.** electron-updater asks GitHub for the repository's
latest release and reads `latest.yml` from it. Any other release marked latest leaves every installed
copy failing its update check until the next desktop release.

A version with a pre-release part (`0.1.1-rc.1`) is uploaded as a pre-release as well, so publishing
it never makes it the latest release, and installed copies never see it. A copy installed from one
follows stable releases like any other (`ipc/updater.ts` turns electron-updater's pre-release
channel off), so it moves to `0.1.1` once that is published.

**Running a release again:** the workflow refuses a tag that already has a release, drafts
included, so delete the draft first. A published release is never replaced: ship the next version.

## Updates

electron-updater checks the `publish` feed at launch and every 6 hours, downloads what it finds and
shows the restart banner (on macOS it downloads nothing and shows a Download button). Help › Check for Updates checks now and says what it found. A
failed download is reported with a toast; a failed check is written only to the log, or an offline
machine would be told so at every launch. The process sets the AppUserModelID the installer gave
its shortcuts (`extraMetadata.appUserModelId`), without which Windows shows no notification for an
app that was not started from a shortcut.

On Windows an update downloads the whole installer. Downloading only what changed needs a
`.exe.blockmap` file beside each installer, which the release leaves out to keep its list of files
short (`nsis.differentialPackage`, and `disableDifferentialDownload` in `ipc/updater.ts`). An
AppImage carries its block map inside, so Linux still downloads only what changed.

## Menu bar

`main/menu.ts` builds File, Edit, View and Help (plus the app and Window menus on macOS). The
renderer owns the explorer's items: `AppMenuService` (`src/app/sv/storage-manager/common/keyboard/`)
sends them over `menu:set` once, at app start (`src/app/service/app-menu-start.ts`), and then sends
`menu:state`, `{ [id]: boolean }`, whenever what can run changes. Main applies that state in place
(`getMenuItemById(id).enabled`), never by rebuilding, which would close a menu the user has open.
The state comes from the same check a click makes, so a greyed item and a click's "why not" agree;
a click that still cannot run says why in a toast. Download, Rename, Delete and the other commands
that need items act on the ticked items, else on the keyboard's current row while it is drawn (its
list or the folder tree holds focus), so an item is greyed exactly when its key would do nothing.
Upload, New folder and Paste write where the toolbar does (the folder on screen), never into a
folder-tree node that only has keyboard focus. Cut, Copy, Paste and Select all are never greyed:
they fall back to the native roles in a text field. A click goes to the window it was made in.

On Windows and Linux the items show their keys without registering them (`registerAccelerator:
false`); the renderer's key handler does the keys. On macOS only the clipboard items carry keys, so
a greyed item never swallows a keystroke. Refresh is Ctrl+R (Cmd+R) only where the host has a menu
bar (`MENU_BAR`), since a browser tab and the extension reload the page on it; the dev build's Reload
is Ctrl+Shift+R for that reason. Help › About is Electron's own `about` role on Windows and Linux (a
Mac has it in the app menu), showing what `main.ts` passes to `setAboutPanelOptions`: the
`displayName` builder.config.js stamps into the packaged package.json (`app.name` there is the
package name), else "Stream Vessel".
`e2e/specs/electron-menu.spec.ts` reads the real menu.

## Logs and crashes

The main process writes `logs/main.log` under the app's userData folder (`%APPDATA%\<name>\logs\main.log`
on Windows): every `console` call in `electron/main/`, electron-updater's log, uncaught exceptions,
unhandled rejections and the reason each renderer or child process died (`electron/main/logging.ts`).
The `[startup]` lines time each step of a launch, with the processor time beside it: a slow step that
used little of it was waiting, on the disk or on a busy machine (`startup-log.ts`).
It rotates at 1 MB, keeping one `main.old.log`. Ask a user for that file when the app misbehaves.

A crashed window reloads by itself up to three times a minute; a fourth crash asks whether to
reload or quit, so a renderer that dies on load cannot spin (`renderer-recovery.ts`,
`e2e/specs/electron-crash-recovery.spec.ts`). Crash minidumps (`crashReporter`) are not collected:
there is nowhere to send them yet.

## Linting

`electron/**/*.ts` is covered by `pnpm run lint` via two sibling `overrides` blocks in
`.eslintrc.json`:

| Rules | Applies to |
|---|---|
| `@typescript-eslint/no-unused-vars` (`args: "none"`), `no-misused-promises` | everything under `electron/` |
| `@typescript-eslint/no-floating-promises` | everything except `electron/**/*.test.ts`, whose `node:test` `describe`/`it` calls legitimately trip it (8 + 45 of them) |

Two blocks rather than one because **`excludedFiles` drops the whole block, not just one rule**.
Folding them together would silently strip `no-unused-vars` and `no-misused-promises` from the six
test files — a regression that once shipped and had to be corrected in `e2e/`.

`args: "none"` is deliberate: an IPC handler that ignores a parameter it must still declare is
normal here.

**The rules run against the root `tsconfig.json` program, not `electron/tsconfig.json`.** The root
declares no `include`, so it already contains all 18 files; `electron/tsconfig.json` excludes
`**/*.test.ts`, which would make every test file a `parserOptions.project` parse error. The
trade-off is that linting sees `lib: ["ES2022","dom"]` and `types: ["chrome","node","vitest/globals"]`
where the build sees neither `dom` nor those types — the competing `setInterval`/`URL`/`console`
overloads resolve correctly today, but it is a latent false-negative source.

`maxWarnings: 0` and `reportUnusedDisableDirectives: "error"` apply here as everywhere, so a
new violation fails the build rather than printing a warning.
