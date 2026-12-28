---
name: manual-desktop-launch
description: Use when the user asks to launch the Stream Vessel desktop app (Electron) for manual testing. Covers building the renderer + main process and launching via `electron .`. Windows-focused for v0.1.0.
---

# Manually launching the desktop app for QA

## Overview

The repo ships an Electron app that runs on Windows (v0.1.0 target; macOS/Linux support is deferred). It requires two build steps — the Angular renderer and the Node.js main process — followed by a single launch command.

The app opens a single window loading `dist/electron/index.html` with the full Stream Vessel UI and persists state to `%APPDATA%\stream-vessel-desktop\storage.json` (encrypted KV store). DevTools are available for debugging.

## When to use

- "Build and run the desktop app so I can click around"
- "Test the onboarding flow on desktop"
- "Verify the safeStorage credential flow locally"
- "Check the update banner end-to-end"
- After making a renderer or main-process change you want to eyeball before committing

Do NOT use this for automated verification: the desktop e2e specs (`e2e/specs/electron-*.spec.ts`) do that. The launch is for human-in-the-loop inspection.

## Quick reference

```bash
pnpm run build:electron-renderer
pnpm run build:electron-main
pnpm exec electron .
```

The app opens a single window. Close it or Ctrl+C the terminal to stop.

## Prerequisites

- pnpm installed and `pnpm install` already run in the current worktree or codebase root
- Node 22+
- Windows (v0.1.0 target)

## Step-by-step

### 1. Build the renderer (Angular app)

```bash
pnpm run build:electron-renderer
```

This compiles the Angular application and emits `dist/electron/index.html`, `main.*.js`, `polyfills.*.js`, styles, and assets. The main process will load this HTML file in the app window.

If you're iterating on the UI, you can skip rebuilding the main process (step 2) and just re-run this command, then restart the app.

### 2. Build the main process (Node.js)

```bash
pnpm run build:electron-main
```

This transpiles `electron/main/**/*.ts` to `dist/electron-main/` (CommonJS). It includes the IPC handlers, update check logic, and window lifecycle code. Changes to `electron/main/**/*` require this rebuild.

### 3. Launch the app

```bash
pnpm exec electron .
```

The app opens a single window running the renderer from `dist/electron/index.html`. You will see the full Stream Vessel UI.

## Using DevTools

Press **Ctrl+Shift+I** to open DevTools. You can:
- Inspect the DOM
- Run JavaScript in the console
- Check the Network tab for API calls
- View Application tab for localStorage, IndexedDB, etc.

## Stored data and reset

App state (S3 connections, onboarding flags, settings) is stored in an encrypted KV store at:

```
%APPDATA%\stream-vessel-desktop\storage.json
```

To reset the app to a fresh state without reinstalling:

1. Close the app
2. Delete the `storage.json` file
3. Relaunch

## Verifying the update banner

The app can display an update-available banner when the main process detects a new version and downloads it. To trigger this for visual testing:

### Quick test (manual injection)

1. Open DevTools (Ctrl+Shift+I)
2. The banner is rendered by the `UpdateChannel` Angular service, but injecting state through the console is cumbersome because the renderer code is minified. The easier path is below.

### Full test (code edit)

1. Edit `electron/main/ipc/updater.ts` to broadcast a fake `downloaded` event a few seconds after window creation:

   ```typescript
   // In the window creation handler, after mainWindow is created:
   setTimeout(() => {
       mainWindow.webContents.send('updater:status', {
           state: 'downloaded',
           version: '0.2.0-test'
       });
   }, 3000);
   ```

2. Rebuild: `pnpm run build:electron-main`
3. Relaunch: `pnpm exec electron .`
4. After 3 seconds, the banner should appear

Remove the timeout before committing.

## Common mistakes

- **Forgetting to build first.** `dist/electron/` is gitignored. If the renderer hasn't been built on this branch, the app will crash with a file-not-found error. Always run `pnpm run build:electron-renderer` first.
- **Not rebuilding after main-process changes.** The main process runs from `dist/electron-main/`. If you edit `electron/main/**/*.ts` but skip `pnpm run build:electron-main`, the app will run stale code. Always rebuild after touching the main process.
- **Running on macOS or Linux.** v0.1.0 targets Windows only. Electron will launch on other platforms, but safeStorage and path handling are Windows-specific.
- **Modifying storage.json by hand.** The file is encrypted. Corrupt it and the app won't boot. Safer to delete it and let the app recreate it.

## File / system map

- `electron/main/` — Main process source (Node.js, IPC, window lifecycle, updates)
- `dist/electron-main/` — Compiled main process (output from `pnpm run build:electron-main`)
- `src/` — Angular renderer source (shared with web app)
- `dist/electron/` — Compiled renderer (output from `pnpm run build:electron-renderer`)
- `package.json` → `build:electron-renderer`, `build:electron-main` scripts
- `%APPDATA%\stream-vessel-desktop\storage.json` — Encrypted runtime state
