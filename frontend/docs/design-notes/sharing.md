# Sharing

The Share dialog, and public links for owners and visitors.

## The Share dialog

Every way to share goes through one dialog (`share/`, `ShareDialogService.open(scope, items)`),
reached from the item menu's **Share…**, the toolbar's Share and the viewer's Share button. It shows
three ways side by side: **Invite people** (`ManageAccessComponent` embedded, its scope fixed to
the folder), **Public link** (`PublicLinkPanelComponent`) and **Pre-signed link**
(`PresignedLinkPanelComponent` for one file, `PresignedLinksPanelComponent` for several).
`share-options.ts` is the one place that decides which ways a selection gets, and why not:

- A way the build lacks (flag off, desktop) is left out. A way that exists but not here (a
  device connection, one shared with you, a file for an invite, several items for a public link)
  shows disabled with its reason and, where there is one, a fix that re-targets the dialog (share
  the file's folder instead) or leads to Connections.
- **The menu shows Share… only where the connector signs links** (`capabilities().share ===
  'presigned'`: S3 and Azure). Zoom, Webex, GitHub, Drive, WebDAV and an archive's contents get no
  entry rather than a dialog of refusals; nor do folders alone where only pre-signed links exist.
- It opens on the way the item is already shared with, else Invite people for a folder, Public
  link for a file and Pre-signed link for several.
- **Several files are signed only when asked, one at a time**: `Connector.shareBatch` emits each
  result as it lands and starts the next file only after the previous answers, so a large
  selection is no burst of requests and Stop takes effect before the next file. At most 1000 per
  run. Changing the expiry afterwards signs nothing until "Create links again".
- Pre-signed links default to 7 days (the most S3 signs, and the app's own limit for Azure), public links
  to Never. A link can end sooner than asked (`SignedLink.expirationMinutes`), and the panel then says when.

## History on a share

Each invite carries a History setting beside its level (`history` on the share DTOs, the server
`docs/design-notes/connection-sharing.md`): `NONE`, `SEE` (old versions and deleted files, and
restore or undelete where the level writes) or `PURGE` (also delete versions for good). The
choices, labels, badges and clamp live in `access-level.ts`, the wire type in `history-access.ts`.

- **The level decides what history it can hold**, as the backend clamps it: Upload only none, Read
  only and Read and write up to `SEE`, Full anything. Lowering the level lowers the history with it,
  in the form and in the PUT a row sends; asking for more than the level holds is a 400.
- **An older backend leaves `history` out, and then no History control shows and nothing is sent.**
  The control appears once a share answer this session has named it (`carriesHistory` on the
  loaded list, or `ConnectionShareService.servesHistory()` for any list, grant or update). There is
  no server feature for it, so a first invite on an empty connection shows no History until a share
  answer has named it.
- Upload only greys the select with its reason rather than hiding it: another level would offer it.
- Shared access badges a share holding `SEE` ("History") or `PURGE` ("History, delete for good").

## Public links

An owner publishes a file or folder of an **account connection they own, S3 or Azure** (`canManageAccess`) as
a link anyone can open: the Share dialog's Public link panel (`public-link/panel/`, flag `PUBLIC_LINKS`,
`ServerFeatures.shown('publicLinks')`, off on desktop), listed and revoked on the Public links page
(`public-links`). The backend rules live in `backend/docs/design-notes/public-links.md`.

The visitor's page is `/p/<token>` (`public-link/page/`), the one route under the root route a
signed-out visitor reaches: `signedInOrPublicLinkGuard` lets it past the sign-in check, and
`signedInOrPublicLinkChildGuard` asks again on every move between the route's children (its
`canActivate` alone would not re-run, so a visitor who came in signed out would roam). It has
no flag, so a link already handed out keeps working. A shared folder is one narrow tree on every
screen (folders open in place, each read the first time it opens, Load more per folder); nothing
about where the visitor is goes into the URL. Files open in the app's own viewer window through
`PublicLinkConnector` (registry id `public`, scope `connectionId` = the token), which views and
downloads and refuses everything else. `public` is a `ConnectorId` but not a
`ConnectionConnectorId`: no saved connection is ever one, so `CONNECTION_TYPES` and the
add-connection picker never see it. A packaged build hands out the web app's address
(`publicLinkUrl`), since its own pages are no address anyone else can open. A password is traded
for a grant kept in `sessionStorage` for the tab and sent as `X-Link-Grant`.

**Viewing and downloading never need an account.** Signed out, the page also shows what one adds
(`LOCKED_ACTIONS`: Search, Copy to my storage, Use with MCP), each answering with sign-in; those
are the product's own features and show in every build with login. The invitations to sign up
are the hosted service's, so they live in `cloud/engagement/public-link/` and reach the page
through two seams: `PUBLIC_LINK_PANELS` (drawn under the content, and in place of a link that
cannot open) and `TOPBAR_ITEMS`. Both read the page through `PublicLinkVisit`
(`extension-points/public-link-visit.ts`), where the page publishes what it shows and what the
visitor did (`view`, `download`). Sign-in from any of them returns to the same link
(`AuthService.login(router.url, …)`), counted as `public_link` and `public_link_invite`.

**Signed in, a folder link can be added to the account** (`PublicLinkApiService.add`, the server
`POST /api/public-links/added`): it becomes a read-only shared connection under Shared with me,
so search, copying and, on S3, MCP work on it as on any shared connection, with nothing new behind them.
A visitor who signs in from a locked action has it added on their return (the token is kept in
`sessionStorage` for that one step). The owner sees who added it on Shared access (a share with
`publicLinkId`, "Added from a public link") and how many on Public links (`addedCount`); revoking
the link, or its expiry, ends every added copy. A file link cannot be added: a share covers a
folder.
