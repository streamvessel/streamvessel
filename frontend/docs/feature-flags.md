# Feature flags

A flag is a value under `features` in `src/environments/environment*.ts`, one of three states:

- `'on'` — the build offers it;
- `'coming-soon'` — a disabled entry with a Coming soon tag, where the surface has one (a menu
  row, a picker tile, a Share dialog way). A surface without one (a route, a guard, a background
  call) treats it as off;
- `'off'` — nothing.

Every build target has its own environment file, so one flag can be on for the extension and off
on the web. A flag says only what this **client build** offers; for a server feature the server has
the last word (see [The server decides](#the-server-decides)).

**Read a flag only through `FeaturesService`**: `state('FLAG')`, or `isEnabled('FLAG')` for
`state === 'on'`. It is the single reader of `environment.features`; a direct read ignores the URL
override below. **Read a server feature only through `ServerFeatures`** (`state(x)`: shown /
coming-soon / hidden; `shown(x)`), which combines the flag with the server's answer. That is why
Target rules (desktop, extension) live in `SERVER_FEATURES` beside each feature, so `ServerFeatures.state()` applies them for every reader.

## The flags

| Flag | Kind | Gates | Read by | On in (off elsewhere unless it says coming soon) |
| --- | --- | --- | --- | --- |
| `CONNECTION_SHARING` | server: `sharing` | **granting** another user access to a connection at READ / WRITE / FULL | `ServerFeatures.shown('sharing')` | web, dev, production and the three extension environments; off on desktop |
| `PUBLIC_LINKS` | server: `publicLinks` | publishing a file or folder of an account S3 connection as a public link (Share publicly…, the Public links page) | `ServerFeatures.shown('publicLinks')` | web, dev, production and the three extension environments; off on desktop |
| `AUTOMATIONS` | server: `automations` | automations: the Automations page (`/automations`, its details pages and dialogs, App access, Approved addresses), Automate… in a folder's menu and the lightning marker on watched folders, and the automations permission on the MCP access page | `ServerFeatures.shown('automations')`, which also refuses every packaged target: `/be/api/webhooks` takes the web session or an MCP bearer and refuses the extension's client token | nowhere yet (the server's `app.automations.enabled` is off by default too) |
| `RECEIVE_SHARED_CONNECTIONS` | server: `sharing` | **receiving** — the invitations block, and the `include=shared` parameter that brings accepted connections into the list | `ServerFeatures.shown('receiveShares')` | web, dev, production and the three extension environments; off on desktop |
| `CONNECTION_ISSUE_REPORT` | server: `connectionReports` | the offer to send a redacted report after repeated connection failures | `S3LocalConnectionComponent.canReport` | the three extension environments |
| `GOOGLE_DRIVE` | build | Google Drive as a second connector | `driveEnabled()` — both Drive directions: the Send to Drive item-menu entry and toolbar button, and the Import from Google Drive toolbar button and folder-menu entry | web, the two extension builds and `environment.extension-e2e.ts`; off on desktop, which has no WebAuthFlow |
| `GITHUB` | build | GitHub as a third connector | the GitHub tile in the Add connection picker, the Sign in again button on a GitHub row, and the bucket picker's sign-in prompt (`githubEnabled()`, which also needs a client id) | nowhere yet; coming soon everywhere |
| `ZOOM` | server: `zoom` | Zoom cloud recordings as an account connector | the Zoom tile in the Add connection picker, and the Sign in again and Archive buttons on a Zoom row (`ServerFeatures.shown('zoom')`, coming soon on desktop); the connect dialog also needs the server to report a configured Zoom app | nowhere yet; coming soon everywhere |
| `WEBEX` | server: `webex` | Webex meeting recordings as an account connector | the Webex tile in the Add connection picker, and the Sign in again and Archive buttons on a Webex row (`ServerFeatures.shown('webex')`, coming soon on desktop); the connect dialog also needs the server to report a configured Webex integration | web, dev, production and the three extension environments; coming soon on desktop |
| `WEBDAV` | build | WebDAV as a fourth connector | the WebDAV tile in the Add connection picker (`ServerFeatures.buildVisibility('WEBDAV')`) | the three extension environments and both Electron environments; coming soon on web |
| `AZURE_BLOB` | build | Azure Blob Storage, on the device or on the account | the Azure Blob Storage tile in the Add connection picker (`ServerFeatures.buildVisibility('AZURE_BLOB')`) | `environment.ts`, `extension-dev` and `electron-dev`; coming soon in every shipped build and in `extension-e2e`, which must match `extension` |
| `LOCAL_DISK` | build | This PC: the built-in connection to the computer's own disk, read only for now | `diskEnabled()` (`connectors/disk/disk-enabled.ts`), which also needs the desktop app; the main process serves the disk only behind its own switch (`electron/main/disk/disk-switch.ts`), which the page cannot reach | off everywhere |
| `MAINTENANCE` | server: `maintenance` (account rows only) | the Maintenance page (`/maintenance`), the wrench on each owned S3 connection row, the unfinished-uploads banner, the exposure padlock chip on each owned S3 connection row, the banner's public-bucket line, the Maintenance page's exposure card and its size card | `maintenanceEnabledGuard`, `AppMenuComponent`, `S3ConnectionsComponent.maintenanceEnabled` | every environment |
| `LOG_AGENTS` | server: `logIngest` | the Log agents page (`/log-agents`) and its menu entry: create an agent, show its secret once, rotate, revoke, open its folder | `ServerFeatures.shown('logIngest')`, `logAgentsEnabledGuard` | off everywhere |
| `ASSISTANT` | server: `assistant`; never on the extension or desktop | the assistant's button in the explorer's toolbar, its chat panel and settings (`backend/docs/design-notes/assistant.md`), the line on the Invite people panel that recipients may use it, and the owner's versioning requests on the Connections page | `ServerFeatures.shown('assistant')` | off everywhere until the server's agent route ships |
| `MCP` | server: `mcp` | the MCP page (`/mcp`) and its menu entry, the Activity log (`/activity-log`, its menu entry and the audit card's link), its token dialogs, an AI app's consent screen (`/mcp/connect`), Automations' App access (it mints MCP tokens), the Connections page's AI agents link, the public link page's Use with MCP | `ServerFeatures.shown('mcp')`, `mcpEnabledGuard` | on everywhere |
| `SCOPED_CLOUD_CONNECTIONS_ENABLED` | build | the Bucket / path field on the **cloud** connection form | `S3ConnectionComponent.scopedCloudEnabled` | web, production and the three extension environments; off on desktop, which has no cloud connections |
| `PANE_FUNCTION_KEYS` | build | F5–F8 two-pane keys (copy, move, new folder, delete); desktop only by default because a browser reloads on F5 | `PANE_KEYS` token (`common/keyboard/pane-keys.ts`) | the two desktop environments |
| `DISABLE_CSRF` | build | skips the `/be/csrf` initializer and the CSRF interceptor | `app.module.ts`, `CsrfInterceptor` | extension and desktop environments |
| `DISABLE_LOGIN` | build | hides every login surface and suppresses auth checks/token startup | login routes, `AuthService`, account UI, token initializer | desktop environments |

Notes worth having before you flip one:

- **`CONNECTION_SHARING`** needs the backend account. The web app always has it and the extension
  has it once signed in, so both turn it on; `ServerFeatures.shown('sharing')` refuses desktop whatever the flag
  says, because its `file://` renderer has no route to the backend. In the extension, a grant is
  made only on an account (cloud) connection: the share dialog's picker lists no device
  connection, and the share button on a device row explains that instead — signed out it asks the
  user to sign in or create an account, signed in it offers the move to the account and opens the
  share dialog on the moved copy. The Shared access page is reachable signed out and shows a
  sign-in / create-account CTA (`registeredIfSignedInGuard`, as on the MCP page); the share counts
  wait for sign-in. It does not bring receiving with it: a `?features=CONNECTION_SHARING` link
  turns on every granting surface and no receiving.
- **`PUBLIC_LINKS`** gates only the owner's side: Share publicly… in the item menu and the Public
  links page. The visitor's page (`/p/<token>`) has no flag, so a link already handed out keeps
  working whatever a build says; revoking it is what ends it. Like granting, it needs the backend
  account and an account connection the user owns (`canManageAccess`), and `ServerFeatures.shown('publicLinks')`
  refuses desktop whatever the flag says.
- **`RECEIVE_SHARED_CONNECTIONS`** is the other half, split out when granting was web-only
  and being granted was not. Unlike granting it has **no target check**, so a URL override can
  reach desktop too. It is not enough on its own there: `DISABLE_LOGIN`
  still hides the account, a cloud connection needs a host grant for the backend origin, and on a
  packaged client the invitations are asked for only once the account is ready.
- **`GITHUB`** and **`WEBDAV`** are the only switch for their connectors: no code checks which
  app it is. A tile whose flag is `coming-soon` stays in the Add connection picker, greyed out,
  saying *Coming soon*; `off` leaves it out. A tile that is on but has nowhere to be saved in this
  app (WebDAV on web) says Coming soon too. Where a target cannot serve a connector yet, its environment files keep the flag
  off, which is why `WEBDAV` is off on web (a browser cannot speak WebDAV cross-origin without a
  per-connection host grant). `GITHUB` stays off on desktop because its auth service refuses
  every target but the extension in its own code; with a `?features=GITHUB` override its tile still
  says Coming soon, as the desktop build has no client id. Both connectors save on the device only, so on the web, which saves only
  to the account, their tiles stay disabled whatever the flag says.
- **`CONNECTION_ISSUE_REPORT`** is off on the web (that path uses `S3ConnectionComponent`, and the
  backend already logs the test it ran) and on desktop, which waits until something
  gives its `file://` renderer a transport.
- **`LOG_AGENTS`** waits on the backend, whose `/api/ingest/agents` routes sit behind the backend's
  own `app.ingest.enabled` because this flag can be switched on from the URL. A backend without them
  shows the page's "Couldn't load your log agents". Creating an agent or a secret takes a browser
  session, so a packaged app lists, revokes and opens agents but sends the user to the web app to
  create one.
- **`DISABLE_LOGIN`** is the one availability switch for login as a whole. It is on only in
  desktop builds now, which remain usable with local connections and no account; the extension
  signs in with an email code or with Google or GitHub, all three against the client token.
  Authentication methods are target capabilities, not flags; no target check is part of login
  availability itself. Signed out, the extension is what it always
  was: local connections, keys that never leave the machine.
- **`DISABLE_CSRF`** is independent of login availability. Extension and desktop do not use a
  backend cookie session, so they do not initialize or attach a CSRF token.

- **`AZURE_BLOB`** gates the picker tile only, as `WEBDAV` does: a saved connection keeps browsing with
  the flag off. The web saves on the account only, so turn it on there after a backend that has Azure
  connections is deployed. In the extension a device connection needs a host grant for the storage
  account's host; desktop needs none.

- **`LOCAL_DISK`** adds This PC to the connection list. It is no permission: a `?features=LOCAL_DISK`
  override shows the row, and every call then fails unless the main process serves the disk,
  which only its own switch decides (off in every release, and on in an unpackaged build only for
  the e2e suite's `SV_DISK_FOR_TESTS`).

- **`WEBDAV`** gates the picker tile only. The connector is registered unconditionally, so a
  connection that already exists keeps browsing with the flag off.

  In the extension, a per-connection host grant takes WebDAV requests out of CORS. On desktop
  nothing needs to: Electron does not apply CORS to a page loaded from `file://` (no `Origin`
  header, no preflight, every response readable), so a server that sends no CORS headers works,
  and the host-grant stub that answers yes is accurate. `e2e/specs/electron-webdav.spec.ts`
  drives the desktop build against the Apache `mod_dav` container, which sends none, and asserts
  the `file://` behaviour itself, so an Electron upgrade that changes it fails there. Nextcloud
  sign-in (Login Flow v2) is offered only over https, and on desktop its page opens in the system
  browser through Electron's window-open handler.

- **`MAINTENANCE`** came on for web on 2026-09-25, once the backend had
  `GET /object/multipart/uploads` and `.../parts`, and `GET /object/bucket/exposure`. It is on in all seven environments now, so there is no target
  asymmetry left to keep in mind. Turning it on does not depend on a backend deployment having
  happened: those three GETs sit on paths that create, presign and abort do not share, precisely so
  a backend without them answers **404** rather than 405, and the page reads a 404 as "not available
  yet" instead of an error. So a web build ahead of its backend degrades to the same empty state it
  showed with the flag off. What it must not be given is a backend that answers something *else* on
  those paths.

## The server decides

A **server feature** (Kind "server" above) is shown only when the build offers it **and** the server
serves it. The server answers `GET /be/api/install/config`, anonymously:

```
{"dedicated":false,"branding":null,
 "signIn":{"mode":"stream-vessel-login","google":true,"github":true,"email":true},
 "features":{"sharing":true,"publicLinks":true,"mcp":true,"logIngest":false,"automations":false,
   "zoom":{"personal":true,"company":false},"webex":{"personal":true,"company":true},
   "connectionReports":false,"maintenance":true}}
```

Unknown keys are ignored and a missing key is off. Zoom and Webex count as served when any kind is.
`ServerFeatures.state(x)` (`service/server-config/server-features.service.ts`) combines the two:

| Build flag | Server on | Server off | No answer to go by |
| --- | --- | --- | --- |
| `on` | shown | hidden | shown |
| `coming-soon` | coming soon | hidden | coming soon |
| `off` | hidden | hidden | hidden |

"No answer to go by" means the build flag alone decides:

- **An older server** (no such route) guards `/api/**`, so it answers 401 signed out and 404
  signed in. Only those two read as older, and a 401 only on web: a packaged app sends its token,
  so a 401 there means the token was revoked or expired, which signs it out. Any other answer (a 403, 408 or 429, a 200 that is not
  a config) is no answer, so it never drops a kept one.
- **A packaged app signed out.** The extension and the desktop app ask only while signed in (at
  sign-in, and on a change of server).
- **No answer** (a timeout, a 5xx, no network): the answer already in use stands (a failed re-ask
  at sign-in changes nothing); else the last good answer, which every app keeps per server
  (`KeyValueStorage`, `server_config:<origin>`) and uses at once while it asks again. With nothing
  kept, the packaged apps use their build flags. The **web app** shows a full-page "Can't reach
  Stream Vessel" (`ServerUnreachableComponent`), after at most 3 s on a slow first start, and asks
  again every few seconds. Once the server
  answers it re-checks the session and returns to the page it was opened on, because the first
  navigation ran behind the screen. A public link's page (`/p/<token>`) never waits.
- **A packaged app's start** waits up to 1.5 s for its stored token before it reads whether it is
  signed in, so a signed-in start uses the kept answer from the first screen.

`ServerConfigLoader` sends the request through `HttpBackend`, past every interceptor: on web an
older server's 401 must not send anyone to sign in. A packaged app adds its token itself and ends
the session on a 401, as `AuthTokenInterceptor` does.

What reads it, and what is left when the server switches a feature off:

- Menu entries, route guards (`canMatch`, so `/mcp`, `/mcp/connect`, `/activity-log`,
  `/log-agents`, `/sharing`, `/public-links`, `/automations` and `/maintenance` fall through to
  the 404), the Add connection picker, the Share dialog, the MCP and token dialogs, Automations' App access, and the public
  link page's Use with MCP. The answer can arrive or change after startup, so these read it per
  use (getters) or follow `ServerFeatures.changes$`.
- A **Zoom or Webex connection** the server switched off stays listed with Delete and a *Turned off
  on this server* tag. It opens nothing, and the Explorer's connection list leaves it out
  (`turnedOffOnServer`). A pane open on it is emptied, but only on this session's answer, never a
  kept one that may be stale; the connection's stored state is kept for when the kind comes back.
- **Maintenance** switched off hides it for account connections; device connections keep it. The
  Maintenance banner then shows the device connections' saved results alone.
- **Sign-in**: the web app's login page offers the methods in `signIn`; an answer without
  `signIn` keeps the default rule. The extension and desktop
  read nothing before sign-in, so they keep the default rule (Google and GitHub on the build's own
  server only).
- **A provider's dedicated install** (`dedicated: true`). The deployer's guide is
  `backend/ee/docs/provider-branding.md`; keep it in step when a change moves what it describes (sizes,
  wording, where a value shows). The code is Enterprise (`src/app/ee/`,
  `src/app/ee/docs/dedicated-install.md`); a build without it keeps Stream Vessel's own look, and its
  login page says it has no provider sign-in. What the app does:
  - **Sign-in.** `signIn.mode` `console-session` or `none` puts `ConsoleSignInComponent` in place of
    the login page's methods. Until `CONSOLE_SIGN_IN_START` is given
    (`ee/console-sign-in/console-sign-in.ts`) the console's session pickup URL, `console-session`
    says that signing in through the console is not available yet. With one, the page goes there
    once per minute per tab (`ConsoleSignInAttempt`, injected as `CONSOLE_SIGN_IN_ATTEMPT`); a return
    without a session, or `?error=sign_in_failed`, shows "Sign in didn't complete" with Try again,
    never another redirect. The page itself never navigates inside the app, so the sign-in guards
    reach it once. Signed out, the topbar has no menu button (`BrandingService.dedicated`; hidden,
    not removed, since the layout's outside-click listener reads it).
  - **Branding** is read through `BrandingService`, which checks every value and ignores branding
    on a shared install: a name of at most 60 characters, http(s) URLs without a username or
    password, hex colours. The topbar and the login page show the logo, or the name where there is
    none (a logo carries the name). A logo the browser fails to load is reported (`logoFailed`) and
    left out, so the name shows instead. In the dark scheme a logo sits on a white plate
    (`--p-brand-logo-background`), since one logo serves both schemes. The page title is the name.
  - **Colours.** The primary colour's 50–950 scale comes from `palette()`, and `primaryTheme`
    (`brand-colour.ts`) picks per scheme the first step that keeps text readable at WCAG AA: 600,
    700 or 800 under white text in the light scheme, 400, 300 or 200 on the dark card in the dark
    scheme. `PRIMARY_PAINTER` applies them with `updatePreset`. A colour with no readable step is
    not used (`brandingOf` drops it) and the console says so once. The accent draws no text and is
    set as `--sv-brand-accent` (the card's top line).
  - **Back to console** is the topbar's on every page but the sign-in page, which carries its own,
    and a public link's page, whose visitor did not come from the console. It is an arrow alone
    below 577px.
  - Without branding nothing on the page changes.
- Scoped connections, device S3, WebDAV, GitHub, Google Drive, F5–F8, login and CSRF have no
  server key: the build flag alone decides.

The server also makes a switched-off feature's data inert (shares grant nothing, archive rules do
not run, MCP tokens are refused), so the app need not clean up.

## Turning a flag on or off for a build

Edit the flag in the environment file for that target, then register it if it is new:

| Target | File |
| --- | --- |
| web dev (`pnpm start`) **and every unit test** | `environment.ts` |
| web production | `environment.prod.ts` |
| Chrome extension | `environment.extension.ts` |
| extension dev build | `environment.extension-dev.ts` |
| the e2e extension suite | `environment.extension-e2e.ts` |
| desktop | `environment.electron.ts`, `environment.electron-dev.ts` |

Two traps:

- **The unit-test build has no `fileReplacements`.** Unit tests read `environment.ts` whatever target you have in
  mind, so a flag that is only true in a peer environment is false in every spec. Force it in the
  test and restore it in a `finally`.
- **`environment.extension-e2e.ts` is patched into the built bundle**, not compiled against the app,
  so a flag added elsewhere and forgotten there reads `undefined` in every extension spec while
  production has a value. `src/app/service/feature-flags.spec.ts` is the only guard.

## Turning a flag on or off for one browsing session

A `features` URL parameter overrides the environment defaults, in **every build including
production** — it only enables code that already ships in the bundle:

```
?features=LOG_AGENTS                         on
?features=CONNECTION_SHARING,RECEIVE_SHARED_CONNECTIONS   sharing end to end: granting and receiving
?features=-MAINTENANCE                       off
?features=AUTOMATIONS:soon                   coming soon
?features=-DISABLE_LOGIN                     restore login on a build that hides it (desktop)
?features=                                   clear every override
```

- Names are case-insensitive. A non-empty parameter **replaces** the whole override set rather than
  merging into it, so one link states the full intent.
- The override is resolved once at startup and mirrored into `sessionStorage`, because the parameter
  itself does not survive: `S3ConnectionsComponent` wipes query params after load, and the extension
  runs `HashLocationStrategy` (the parameter is read from the search string *and* from the query
  after the `#`, so `index.html?features=…` and `index.html#/path?features=…` both work). Overrides
  die with the tab.
- Active overrides are logged once with `console.info`.
- A flag missing from an environment can still be forced on.

An override cannot make a server serve anything: a server feature turned on from the URL stays
hidden where the server switches it off.

**A URL or stored override cannot turn a `DISABLE_*` flag on (or make it coming soon).** A link must not be able to remove a
protection or hide login for the life of a tab. Its negated form is allowed because it restores the
protected behavior: `?features=-DISABLE_LOGIN` is how a build that still hides login exposes the
methods already compiled into its bundle. The rule is enforced again while reading
`sessionStorage`, so planting `{"DISABLE_LOGIN":true}` there has no effect.

**Desktop cannot receive the parameter.** `electron/main/window.ts` loads the renderer with
`loadFile` and there is no address bar, so nothing can put a query into `window.location.href`.
Change the environment file and rebuild instead.

## Adding a flag

1. Add it to **all seven** `environment*.ts` files, `'off'` unless you mean otherwise
   (`'coming-soon'` where its entry should show disabled).
2. Add it to the `EnvWithFlags` type in `src/app/service/feature-flags.spec.ts`, so an environment
   that drops it stops compiling; the spec also fails on a value that is not one of the three states. Add an `it(...)` there only for an invariant that must hold for an
   environment not written yet (a target capability, a missing backend), never for a flippable
   default. That spec's `ENVIRONMENTS` array is one entry per environment *file* — a new
   `environment*.ts` goes there, a new flag does not.
3. Read it with `FeaturesService.isEnabled('YOUR_FLAG')` or `state('YOUR_FLAG')`. Never
   `environment.features` directly. If the server can switch it off, add it to `SERVER_FEATURES`
   (`server-features.service.ts`) with its config key and read it through `ServerFeatures` instead.
4. Name it `DISABLE_*` only if it turns a protection off. URL overrides may force it false, never true.
5. Add a row to the table above.

## Where the code lives

- `src/app/service/features.service.ts` — `state()`, `isEnabled()`, and the one read of `environment.features`.
- `src/app/service/server-config/` — the server's answer: `ServerConfigLoader` (asks and keeps it),
  `ServerConfigStateService` (holds it), `ServerFeatures` (build flag and server together).
- `src/app/service/feature-overrides.ts` — parses the parameter, refuses `DISABLE_*` overrides other than off,
  and mirrors overrides into `sessionStorage`.
- `src/app/service/feature-flags.spec.ts` — guards the shipped defaults across environments.
