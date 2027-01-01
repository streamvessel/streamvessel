# Stream Vessel

**Work with your files where they already are.**

Stream Vessel is a workspace for the files in your own storage. Connect S3-compatible storage, Azure
Blob Storage, a WebDAV server such as Nextcloud or a NAS, or your Zoom and Webex recordings. There is
nothing to migrate. The workspace has these tools built in:

- **File manager**: work in several panes side by side, and copy between providers.
- **Viewers and editor**: open documents, images, video, code and archives, and edit text.
- **Log viewer**: filter and search logs, or query them with SQL.
- **Sharing**: invite people with the access you choose, or send a public link.
- **MCP server**: let Claude, ChatGPT or any other AI agent that supports MCP work with the files you
  choose.
- **AI assistant**: ask for work on your files in a chat, using your own AI service. *Web and desktop apps,
  off by default.*
- **Recordings archive**: copy Zoom and Webex recordings to your storage on a schedule.
- **Bucket care**: restore old versions, find public buckets and clean up unfinished uploads.

It runs as a web app, a Chrome extension and a desktop app for Windows, macOS and Linux. The
[table below](#ways-to-run-it) shows what each one can do. The quickest way to start is
[Stream Vessel Cloud](#stream-vessel-cloud), the web app we host. You can also run it on your own
server.

Stream Vessel does not store your files. Uploads and downloads go directly between your device and
your storage. [Where your files go](#where-your-files-go) lists the few cases where a server passes
file contents on.

![Two panes side by side, each on its own storage connection](docs/images/explorer.png)

## Ways to run it

| | Web app | Chrome extension | Desktop app (Windows, macOS, Linux) |
|---|---|---|---|
| **Where** | [app.streamvessel.com](https://app.streamvessel.com) or your own server | In your browser | On your computer |
| **Account** | Required | Optional | Optional |
| **Where connections are saved** | On the server, secret keys encrypted | In the browser, or in your account | On your computer, encrypted by the OS, or in your account |
| **S3-compatible storage** (AWS S3, Cloudflare R2, Backblaze B2, Wasabi, DigitalOcean Spaces, MinIO, Ceph and others) | Yes | Yes | Yes |
| **Azure Blob Storage** | Yes | Yes | Yes |
| **WebDAV** | No | Yes | Yes |
| **This PC**, your computer's own files | No | No | Windows |
| **Invites, public links, AI access** | Yes | With an account | With an account |
| **Zoom and Webex recordings** | Yes | With an account | No |

The extension and the desktop app talk to your storage straight from your machine, so they work
without any Stream Vessel server. To use an account in either, sign in to app.streamvessel.com, the
default, or to your own server.

## Stream Vessel Cloud

[Stream Vessel Cloud](https://streamvessel.com/cloud) is the hosted service at
[streamvessel.com](https://streamvessel.com). We run the server, so there is nothing to install.
[Sign in](https://app.streamvessel.com) with Google, GitHub or a code sent to your email, add your
storage, and you can:

- **Work from any device.** Open your storage in a browser on a computer, tablet or phone. Your
  connections are saved in your account, so you enter your keys once.
- **Skip the bucket setup.** Stream Vessel can add the CORS rules a browser needs to your buckets.
  With a few providers you add them by hand.
- **Share with other people.** Invite them by email to a connection, a bucket or a folder. They never
  see your keys.
- **Connect your AI agents.** Add `https://mcp.streamvessel.com` to Claude, ChatGPT or any other AI
  agent that supports MCP. You choose what each one can reach.
- **Archive meeting recordings.** Copy new Zoom and Webex recordings to your own S3 or Azure
  storage. The copy runs on our server, so your computer can be off.
- **Use Google Drive.** Import files from Drive, or send files to it.

Your files stay in your storage. We store your connection details, with secret keys encrypted. If
your keys must not leave your computer, use the Chrome extension or the desktop app without an
account.

Working with your files, sharing and AI access are free. The recordings archive is free during its
beta, with limits, and will have paid plans later. The [pricing page](https://streamvessel.com/pricing)
has the details.

## Features

This is the short list. [All features](docs/features.md) goes through them by category and says where
each one works.

### Browse and move files

- **Side-by-side panes.** Open several places at once and drag files between them, also between
  different providers. You can undo a move, a rename or a delete for a few
  seconds.
- **Whole folders.** Upload, download, copy, move or delete a folder with everything in it. When a
  name is taken, choose Replace, Skip or Keep both.
- **Azure Blob Storage.** Connect a storage account with its account key or a SAS token.
- **WebDAV.** Connect Nextcloud, ownCloud, a NAS or any other WebDAV server. *Extension and desktop
  app only.*
- **This PC.** Browse your computer's own files beside your storage, and copy between the two.
  *Desktop app on Windows only.*
- **Google Drive.** Import files from Drive into your storage, or send files to Drive. You cannot
  browse Drive as a connection. *Web app and extension, official edition only.*

### Open files in the app

- **Viewers.** Preview PDF, Word, Excel, CSV, Markdown, images, video and audio.
- **Text editor.** Edit text and code files and save them back to your storage.
- **Archives.** Archives open as read-only folders: zip, tar (also `.tar.gz` and `.tar.zst`), and
  packages that are zips inside, such as `.jar`, `.apk` and `.whl`. *S3 and Azure connections, and
  This PC in the desktop app.*
- **Log viewer.** Open a log file or a folder of logs, then filter, search or query it with SQL. The
  queries run on your device.
- **Compare.** See the differences between any two text files, even from different connections.

![The log viewer with a chart of requests, warnings and errors over an hour](docs/images/log-viewer.png)

### Share files and give access

*Invites, public links and AI access need an account and an S3 or Azure connection saved in it.*

- **Invites.** Give someone access to a connection or one folder: Read only, Upload only, Read and
  write, or Full. They never see your keys.
- **Public links.** Share a file or folder with anyone, with an optional expiry and password.
- **Pre-signed links.** Create temporary links to files on S3 or Azure. These work in all three apps,
  without an account. An Azure connection saved on your device needs the account key for them.
- **AI access.** Stream Vessel has an MCP server, so Claude, ChatGPT or any other AI agent that
  supports MCP can work with your files without seeing your keys. Each access token has its own
  permissions, can be limited to the folders you choose, and expires. It can also allow old versions and
  deleted files, on S3 and Azure. An activity log shows what each client did.
- **AI assistant.** Chat with an assistant that can list, open and change your files. It runs on your
  own AI service: Anthropic, or one that is compatible with OpenAI. *Web and desktop apps, off by default.*

| Invite people | Connect AI apps |
|---|---|
| ![Inviting people to a folder with an access level](docs/images/share-people.png) | ![Creating a key that lets Claude Code read one folder](docs/images/share-ai-apps.png) |

### Look after your buckets

*S3 connections only, except version history, which Azure has too.*

- **Version history.** List, open, compare and restore old versions of a file, and bring deleted
  files back. The bucket, or the Azure storage account, must have versioning turned on.
- **Maintenance.** See which buckets strangers can read, how much each one holds, and which unfinished
  uploads you are still paying for.

![The version history of a file, with an older version open and ready to restore](docs/images/version-history.png)

### Archive Zoom and Webex recordings

Browse your Zoom and Webex meeting recordings and copy them to your S3 or Azure storage automatically. *Web
app and extension, with an account. On your own server, you first
[register a Zoom app or a Webex integration](backend/docs/configuration.md).*

## Where your files go

File contents go straight between your device and your storage. A copy between two connections in the
app passes through your device. The server passes file contents on only when it:

- opens or saves a text file from a connection in your account;
- answers a request from an AI client;
- moves files of an Azure connection that is saved in an account with a SAS token;
- archives a recording to your storage;
- runs a background copy that was started through its API.

It does not keep those contents. For connections in your account, it stores the connection details,
with secret keys encrypted.

## Editions

The **community edition** is built from this repository: every `v*` tag
publishes a Docker image (web app and server) to the GitHub Container Registry, and the extension
and the desktop app to a GitHub Release. The community extension loads under one fixed id and
offers email sign-in; the community desktop app is unsigned, so Windows warns before the first
run. The **official edition**, from the Chrome Web Store, the
Microsoft Store and app.streamvessel.com, is the same product with the parts only our hosted
service needs, such as analytics, and with Google Drive set up.

Both editions also contain the **Enterprise features**: everyone's Zoom and Webex recordings through
one company-wide connection, and a branded install for a storage provider, with the provider's own
sign-in. They are off until a server turns them on with `APP_ENTERPRISE_ENABLED=true`, and they have
[a license of their own](#license).

## Self-hosting

The image serves the web app and the API on port 8080. It needs a PostgreSQL database, an SMTP
relay for sign-in email, the address users open, and `APP_PASSWORD`, the key that encrypts stored
secret keys: make it long and random, and keep it, because losing it makes every saved connection
unreadable.

[`docs/self-hosting.md`](docs/self-hosting.md) walks through it with a `compose.yaml` that runs the
server and its database together, and
[`backend/docs/configuration.md`](backend/docs/configuration.md) describes every setting.

## Building from source

The repository has two parts:

- [`frontend/`](frontend) — the Angular app, built for the web, the Chrome extension and Electron.
  Needs Node.js (the version in `package.json`) and pnpm
  (`corepack enable` once).
- [`backend/`](backend) — the Spring Boot server. Needs Java 25. Its integration tests need
  Docker.

```bash
# Frontend
cd frontend
pnpm install
pnpm start                  # dev server on http://localhost:4200
pnpm run build              # web app
pnpm run build-extension-community   # community extension, in dist/extension-community
pnpm run build:electron     # desktop app, for the system you build on

# Backend
cd backend
cp src/main/resources/application-dev.properties.example src/main/resources/application-dev.properties
./gradlew bootRun --args='--spring.profiles.active=dev'   # starts its services in Docker; see compose.yaml
./gradlew test
```

Each folder's `AGENTS.md` goes further.

## Contributing

Bug reports, proposals and storage provider requests are welcome as
[issues](https://github.com/streamvessel/streamvessel/issues/new/choose). We do not accept pull
requests yet, though we are working on it; [`CONTRIBUTING.md`](CONTRIBUTING.md) says more.
Security problems go privately, as [`SECURITY.md`](SECURITY.md) describes.

## License

Stream Vessel is licensed under the [GNU Affero General Public License](LICENSE_AGPL), version 3
only. Enterprise features are under the [Stream Vessel Enterprise License](LICENSE_ENTERPRISE): their
source is public, but they are not open source. They are free in production for up to 10 users; more
users need a paid license. With the features off, there is no limit. [`LICENSE.md`](LICENSE.md)
says which files are under which license, and [`NOTICE`](NOTICE) lists the third-party components.
