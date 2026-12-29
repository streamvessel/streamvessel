# Stream Vessel

A file manager for the storage you already own. Connect an S3-compatible account (AWS S3,
Cloudflare R2, Backblaze B2, Wasabi, DigitalOcean Spaces, MinIO or any other), Azure Blob Storage, a
WebDAV server or Google Drive, then browse, upload, download, preview, copy, move, delete and share
files across all of them from one place. Zip, tar and gzip archives open as folders, and log files open in a
viewer you can filter and query with SQL.

Stream Vessel never stores your files. Uploads and downloads go between your device and your
storage directly. The server holds the connection details, with secret keys encrypted, and passes
file contents only for work it does on your behalf, without keeping them: a copy between two
connections, a text file opened or saved in the web app's editor, an AI client's request, or the files
of an Azure connection saved on the server with a SAS token.

## Ways to run it

| | What it is | Where your connections live |
|---|---|---|
| **Web app** | The app at [app.streamvessel.com](https://app.streamvessel.com), or your own server | On the server, with an account |
| **Chrome extension** | The same app as a browser extension | In the browser, no account needed |
| **Desktop app** | The same app for Windows | On your computer, encrypted by the OS |

The extension and the desktop app talk to your storage straight from your machine, so they work
without any Stream Vessel server. To use an account as well, they sign in to a server you name on
their sign-in page: app.streamvessel.com or your own.

There are two editions. The **community edition** is built from this repository: every `v*` tag
publishes a Docker image (web app and server) to the GitHub Container Registry, and the extension
and the desktop app to a GitHub Release. The community extension loads under one fixed id and
offers email sign-in; the community desktop app is unsigned, so Windows warns before the first
run. The **official edition**, from the Chrome Web Store, the
Microsoft Store and app.streamvessel.com, is the same product with the parts only our hosted
service needs, such as analytics.

Both editions also contain the **Enterprise features**: everyone's Zoom and Webex recordings through
one company-wide connection, and a storage provider's own install, with its sign-in and brand. They
are off until a server turns them on with `APP_ENTERPRISE_ENABLED=true`, and they have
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
pnpm run build:electron     # Windows desktop installer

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
