# Features

What Stream Vessel does, and which app does it.

- **Yes**: works in this app.
- **Account**: works once you sign in, on a connection saved in your account.
- **Soon**: shown in the app as Coming soon, and does not work yet.
- **No**: not in this app.

The web app always needs an account. In the extension and the desktop app it is optional.
The desktop app is for Windows and Linux (x86-64) and macOS (Apple silicon and Intel). A self-hosted server can switch some features off; the
[configuration guide](../backend/docs/configuration.md) lists the switches.

## Storage you can connect

| | Web app | Extension | Desktop |
|---|---|---|---|
| AWS S3, Cloudflare R2, Backblaze B2, Wasabi, DigitalOcean Spaces, MinIO, Ceph | Yes | Yes | Yes |
| Any other S3-compatible endpoint | Yes | Yes | Yes |
| Azure Blob Storage | Yes | Yes | Yes |
| WebDAV: Nextcloud, ownCloud, a NAS or another server | Soon | Yes | Yes |
| This PC: your computer's own files | No | No | Windows |
| Zoom and Webex recordings | Yes | Account | Soon |
| Google Drive: import files from it and send files to it, without browsing it | Official edition | Official edition | No |

On your own server, recordings also need
[a Zoom app or a Webex integration that you register](../backend/docs/configuration.md).

## Connections

| | Web app | Extension | Desktop | Storage |
|---|---|---|---|---|
| Save a connection on this device, without an account | No | Yes | Yes | S3, Azure, WebDAV |
| Save a connection in your account and use it on any computer | Yes | Account | Account | S3, Azure, Zoom, Webex |
| Limit a connection to one bucket or folder | Yes | Yes | Yes | S3, Azure (one container) |
| Connect by assuming a role (AWS, MinIO, Ceph and other endpoints) | Yes | Yes | Yes | S3 |
| Export and import the connections saved on this device | No | Yes | Yes | S3 |
| Create buckets | Yes | Yes | Yes | S3 |

## Browse and move files

| | Web app | Extension | Desktop | Storage |
|---|---|---|---|---|
| Several panes side by side, each on its own connection | Yes | Yes | Yes | All |
| Upload files and folders, also by drag and drop | Yes | Yes | Yes | S3, Azure, WebDAV |
| Copy, move, rename and delete files and folders | Yes | Yes | Yes | S3, Azure, WebDAV |
| Copy between two connections, also on different providers | Yes | Yes | Yes | All, into S3, Azure or WebDAV |
| Undo a move, a rename or a delete for a few seconds | Yes | Yes | Yes | S3, Azure, WebDAV |
| Choose Replace, Skip or Keep both when a name is taken | Yes | Yes | Yes | S3, Azure, WebDAV |
| Download a whole folder | Chrome and Edge | Yes | Yes | All |
| Search by name in a bucket or folder | Yes | Yes | Yes | S3, Azure, WebDAV |
| Use F5 to F8 to copy, move, create a folder and delete | No | No | Yes | S3, Azure, WebDAV |

In the desktop app on Windows you can also copy, move, rename and edit files on This PC. Deleted files go to the
Recycle Bin.

## Open and edit files

| | Web app | Extension | Desktop | Storage |
|---|---|---|---|---|
| View PDF, images, video and audio | Yes | Yes | Yes | All |
| View Word documents and Excel or OpenDocument spreadsheets, up to 25 MB | Yes | Yes | Yes | All |
| View Markdown as a page, and CSV as a table | Yes | Yes | Yes | All |
| Edit text and code, with a warning if someone else saved the file first | Yes | Yes | Yes | S3, Azure, WebDAV |
| Compare two files side by side | Yes | Yes | Yes | All |
| Open archives as read-only folders | Yes | Yes | Yes | S3, Azure, This PC |
| Open the file inside a `.gz` or `.zst` | Yes | Yes | Yes | All |
| Open a file in the computer's default program, as a read-only copy | No | No | Yes | All |

Archives that open as folders: `.zip`, `.tar`, `.tar.gz`, `.tgz`, `.tar.zst` and `.tzst`, and packages that
are zips inside: `.jar`, `.war`, `.ear`, `.aar`, `.apk`, `.whl`, `.nupkg`, `.vsix` and `.xpi`.

## Logs

| | Web app | Extension | Desktop | Storage |
|---|---|---|---|---|
| Open a log file, or a folder of logs, plain or compressed | Yes | Yes | Yes | S3, Azure, WebDAV |
| Filter by level, field and time, and search all fields | Yes | Yes | Yes | S3, Azure, WebDAV |
| Query logs with SQL, on your device | Yes | Yes | Yes | S3, Azure, WebDAV |
| Follow a folder and load new files as they arrive | Yes | Yes | Yes | S3, Azure, WebDAV |

It reads JSON lines and text logs, and knows the file layouts of Cloudflare Logpush and Datadog
archives.

## Share

| | Web app | Extension | Desktop | Storage |
|---|---|---|---|---|
| Pre-signed links to files, valid for up to 7 days | Yes | Yes | Yes | S3, Azure |
| Invite people: Read only, Read and write, Full or Upload only | Yes | Account | Account | S3, Azure |
| Public links to a file or folder, with an optional expiry and password | Yes | Account | Account | S3, Azure |
| Let invited people see and restore old versions | Yes | Account | Account | S3, Azure |

People you invite need an account. Anyone can open a public link without one. For pre-signed links, an
Azure connection saved on this device needs the account key.

## AI apps and assistant

| | Web app | Extension | Desktop | Storage |
|---|---|---|---|---|
| Connect an AI app through the MCP server | Yes | Account | Account | S3, Azure |
| Give each app its own permissions, and limit it to a connection, bucket or folder | Yes | Account | Account | S3, Azure |
| Let an AI app see and restore old versions and deleted files, or delete versions forever | Yes | Account | Account | S3, Azure |
| Activity log of what each app did, with a CSV download | Yes | Account | Account | S3, Azure |
| Chat with the built-in assistant, on your own AI service (Anthropic or OpenAI-compatible) | Off by default | No | Account, off by default | S3, Azure |

There are setup steps for ChatGPT, Claude, Claude Code, Codex, Cursor, VS Code, Gemini CLI and
others. An access key always expires, after a year at most.

On Azure, AI apps cannot change a file's access tier, find unfinished uploads or check
whether strangers can read a container. They see old versions there only if the storage account keeps them,
and Azure does not tell the app whether it does.

## Look after your buckets

| | Web app | Extension | Desktop | Storage |
|---|---|---|---|---|
| See, open, compare and restore old versions of a file | Yes | Yes | Yes | S3, Azure |
| Show deleted files and bring them back | Yes | Yes | Yes | S3, Azure |
| Turn versioning on, or suspend it | Yes | Account | Account | S3 |
| Check whether strangers can read a bucket | Yes | Yes | Yes | S3 |
| Find unfinished uploads and discard them | Yes | Yes | Yes | S3 |
| Measure how much a bucket holds | Yes | Yes | Yes | S3 |
| View a file's properties and edit its metadata | Yes | Yes | Yes | S3 |

Old versions and deleted files need a bucket that keeps versions. Some providers, such as
Cloudflare R2, do not offer that. On Azure, versioning is turned on for the whole storage account in the
Azure portal; an account with a hierarchical namespace cannot keep versions.

## Meeting recordings

| | Web app | Extension | Desktop |
|---|---|---|---|
| Browse, play and download Zoom and Webex recordings | Yes | Account | Soon |
| Archive Zoom and Webex recordings to your S3 or Azure storage on a schedule | Yes | Account | Soon |
| Everyone's recordings through one company-wide connection | Enterprise | Enterprise | No |

Enterprise features are off until a server turns them on, and have
[a license of their own](../LICENSE.md).
