# The Zoom and Webex connectors

Account connections to cloud recordings, on one shared base.

## Zoom

Zoom (`connectors/zoom/`, flag `ZOOM`, `ServerFeatures.shown('zoom')`; coming soon on desktop) is an **account connection
only**: the backend holds the tokens and every read goes through `/be/api/zoom/**` (the server's
`ZoomController`; its rules are in `backend/docs/design-notes/zoom-connector.md`).
Each root is a Zoom user (`me` on a personal connection), and the ids encode `recordings|trash /
year / month / <encoded meeting uuid> / <file name>` (`recordings/recording-id.ts`; a file is named, not keyed by its
Zoom id, so a meeting copied as a folder lands under readable names). Delete moves to Zoom's trash:
`capabilities().trash` is what turns the menus, toolbar and confirmation to "Move to Zoom trash" (`trashNameFor`), and
the `restore` capability with the optional `Connector.restore` adds Restore under Trash. Rows are
stamped `FULL` under Recordings (so `canDelete` offers the trash) and `READ` elsewhere;
`writeControlsShown` leaves Upload and New folder out where a never-writing connector's level would
allow them, and the viewer reads the same `write: false` to keep every file read-only. Every write
gate asks it, not the level alone: the drop directive refuses a drop on any surface of such a
connection, and the New folder and Paste keys and Copy/Move to another pane refuse it there with
`readOnlyReasonAt`'s one reason ("This Zoom connection is read-only…", or an archive's
`ARCHIVE_READ_ONLY`), carried as `Destination.readOnlyReason` and given before the level's, which
only a grant could change; a greyed toolbar control (`locationDenyReason`) and item-menu write say
the same. A 409 `ZoomReauthorize` becomes the user-facing
`RecordingsReauthorizeRequired` (named `ZoomReauthorizeRequired`), answered by the row's Sign in
again; the row's Archive opens
`RecordingsArchiveComponent`, whose copying runs on the backend worker, never in the browser.

An archive writes to an S3 or Azure connection on the account that the user owns (`archiveDestinations`), and the
dialog calls its bucket what that storage does (`rootNoun`).

## Webex

Webex (`connectors/webex/`, flag `WEBEX`, `ServerFeatures.shown('webex')`; coming soon on desktop) is the Zoom connector
with a different backend route, `/be/api/webex/**` (the server's `WebexController`, rules in
`backend/docs/design-notes/webex-connector.md`). Both are thin subclasses of `connectors/recordings/`:
`RecordingsApiService` (the routes' one shape), `RecordingsAuthService` (the backend-run sign-in),
`RecordingsConnector` (Recordings and Trash › year › month › meeting › files, `recording-id.ts`). A
provider sets only its route, its 409 code (`WebexReauthorize`) and two switches. What differs:

- **A Webex folder is one recording, and it moves to the recycle bin whole** (`perFileTrash: false`):
  Delete and Restore are offered on the folder alone, and the connector refuses them on a file.
- **A month's listing names only the video** (`listingHasAllFiles: false`): the folder's files come
  from `GET /meeting`, so the connector never answers a file from the listing it remembered.
  The recycle bin is the exception: `GET /meeting` reads active recordings only, so a recording
  there is found in its month's trash listing and shows its video alone. Webex calls every file of
  it `deleted`, which is shown by name, not as processing; Restore acts on the whole recording.
- Audio and transcript sizes are unknown until downloaded (the backend sends 0); a row shows no size.
- Its trash is "the Webex recycle bin" (`ConnectionTypeInfo.trashName`, read everywhere through
  `trashNameOf`), its kinds VIDEO, AUDIO and TRANSCRIPT.
- **The archive's trash choice copies every kind** (`trashesWholeRecordings`): binning a recording
  bins all its files, so the dialog checks and locks every kind while that choice is on, and the
  backend refuses the rule otherwise.

The connect and archive dialogs are shared by every provider (`component/recordings-connect/`,
`component/recordings-archive/`, test ids `recordings-connect-*` and `recordings-archive-*`):
`RecordingsConnectData.connector` and the archived connection's
`connector` pick its services and words from `RECORDINGS_PROVIDERS` (`component/recordings-provider.ts`).

**Company-wide connections are an Enterprise feature.** The server decides: it offers the `company`
kind only with its Enterprise features on, and answers any use of a saved company connection with 409
`<Provider>CompanyOff` while they are off (`RecordingsCompanyOff`, never the sign-in-again error, which
would not help). The dialogs reach the web app's part through `COMPANY_RECORDINGS`
(`extension-points/company-recordings.ts`), which `src/app/ee/company-recordings/` provides: the
company choice in the connect dialog and the archive's "Whose recordings". A build without it offers
only the personal kind, and saves an archive rule with the users it already had. Signing a company
connection in again where the kind is not offered says so instead of offering the personal kind.
The archive rule's users travel as `userIds` and are sent as `zoomUserIds` as well, which a backend
older than Webex reads.
