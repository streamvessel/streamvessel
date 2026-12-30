# Self-hosting

On DigitalOcean, [the Droplet image](digitalocean.md) does the steps below for you.

This guide runs your own Stream Vessel server with Docker Compose. The [`compose.yaml`](../compose.yaml)
at the root of this repository starts two containers:

- **streamvessel**: the community image, `ghcr.io/streamvessel/streamvessel`. It serves the web
  app and the API on port 8080.
- **postgres**: PostgreSQL 16, which keeps its data in the `postgres-data` volume.

Your files stay in your storage. The database holds accounts and connection details, with secret
keys encrypted by `APP_PASSWORD`.

**Contents:** [What you need](#what-you-need) · [Install](#install) · [Who can sign in](#who-can-sign-in) ·
[Settings](#settings) · [Features](#features) · [Connecting storage](#connecting-storage) ·
[AI apps](#ai-apps-mcp) · [The background worker](#the-background-worker) ·
[The management port](#the-management-port) · [Backups](#backups) ·
[Upgrades](#upgrades) · [Building the image yourself](#building-the-image-yourself) ·
[Troubleshooting](#troubleshooting)

## What you need

- A machine with Docker and Docker Compose v2 (`docker compose version`), and about 1.5 GB of memory free for the server and
  its database. The published image is for x86-64 (`linux/amd64`); on ARM,
  [build it yourself](#building-the-image-yourself).
- A domain name for the server, such as `files.example.com`, and a reverse proxy that serves it over
  HTTPS (Caddy, nginx, Traefik or any other).
- An SMTP relay for sign-in email. Users sign in with a code or a link sent by email, so without
  one nobody can sign in.

## Install

The commands below run in one directory on the server, such as `/opt/streamvessel`.

### Step 1: Get `compose.yaml`

Pick a version from the [releases](https://github.com/streamvessel/streamvessel/releases) and
download the `compose.yaml` that belongs to it:

```bash
VERSION=1.0.1   # the release to run, without the "v"
curl -fsSLO "https://raw.githubusercontent.com/streamvessel/streamvessel/v$VERSION/compose.yaml"
```

To run your own changes, [build the image](#building-the-image-yourself) instead.

### Step 2: Write the settings

This creates a file named `.env` next to `compose.yaml`, with a new key and database password in it.
Run it once: running it again would replace both. It uses `VERSION` from step 1, so set that again if you
opened a new shell.

```bash
(umask 077; cat > .env <<EOF
STREAMVESSEL_VERSION=$VERSION
APP_PASSWORD=$(openssl rand -base64 48 | tr -d '\n')
POSTGRES_PASSWORD=$(openssl rand -hex 32)
APP_SESSION_JDBC_ENABLED=true

PUBLIC_URL=https://files.example.com
EMAIL_FROM=streamvessel@example.com
APP_EMAIL_SMTP_HOST=smtp.example.com
APP_EMAIL_SMTP_USERNAME=
APP_EMAIL_SMTP_PASSWORD=
EOF
)
```

Then open `.env` and put your own values in the lower half. [Settings](#settings) explains each one.

**Copy `APP_PASSWORD` somewhere safe now, away from this server.** It encrypts the secret key of
every saved connection. Without it a database backup cannot be used.

### Step 3: Start it

```bash
docker compose up -d --wait
```

The first start creates the database tables. The command returns once the server is ready, usually
within a minute or two. If it fails, `docker compose logs streamvessel` says why.

### Step 4: Put HTTPS in front

The server listens on `127.0.0.1:8080`, which only the machine itself can reach. Point your reverse
proxy there. The proxy must:

- keep the `Host` header and set `X-Forwarded-Proto`, so links and sign-in use your address;
- set or remove `X-Forwarded-Host`, never pass on a visitor's own: the server would take it for its address;
- set `X-Forwarded-For`, so the limit on sign-in emails counts each visitor on their own.

With **Caddy**, which also gets the certificate, this is the whole configuration:

```
files.example.com {
    rewrite /.well-known/oauth-authorization-server/be /be/.well-known/oauth-authorization-server
    reverse_proxy 127.0.0.1:8080
}
```

With **nginx**:

```nginx
server {
    listen 443 ssl;
    server_name files.example.com;
    ssl_certificate     /etc/ssl/files.example.com/fullchain.pem;
    ssl_certificate_key /etc/ssl/files.example.com/privkey.pem;

    client_max_body_size 25m;

    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;
    proxy_read_timeout 300s;

    location = /.well-known/oauth-authorization-server/be {
        proxy_pass http://127.0.0.1:8080/be/.well-known/oauth-authorization-server;
    }

    # Files of an Azure connection with a SAS token: any size, and the address itself gives access,
    # so it stays out of the log.
    location /be/azure/blob/ {
        proxy_pass http://127.0.0.1:8080;
        access_log off;
        client_max_body_size 0;
        proxy_request_buffering off;
        proxy_http_version 1.1;
    }

    location / {
        proxy_pass http://127.0.0.1:8080;
    }
}
```

Whatever the proxy, keep addresses under `/be/azure/blob/` out of its access log: each one gives access to
a file until it expires.

The `/.well-known/` rule lets [AI apps](#ai-apps-mcp) sign in. Without it everything else still works.

If the proxy runs in a container of its own, `127.0.0.1` there is the proxy itself. Put it on the
same Docker network and point it at `streamvessel:8080` instead.

### Step 5: Sign in and connect storage

Check that the server answers, then open `PUBLIC_URL` in a browser:

```bash
curl -fsS https://files.example.com/be/api/install/config
```

Enter your email address and sign in with the code or the link you receive. The first sign-in asks for
your name and for acceptance of the terms of service. Then [connect your storage](#connecting-storage).

The terms and privacy links in the community web app open the ones of `streamvessel.com`, which cover
our hosted service, not your server. To link to your own, change `legal` in
`frontend/src/environments/environment.prod.ts` (an empty value removes the link) and
[build the image yourself](#building-the-image-yourself).

### Trying it on your own machine

Set `PUBLIC_URL=http://localhost:8080`, skip step 4 and open that address. Sign-in email still needs
a relay. A mail catcher such as [Mailpit](https://mailpit.axllent.org) will do: it keeps every message
and shows it on a web page. Save this as `compose.override.yaml` next to `compose.yaml`:

```yaml
services:
  mail:
    image: axllent/mailpit
    ports:
      - "127.0.0.1:8025:8025"
```

set these in `.env`, and read the codes at `http://localhost:8025`:

```bash
APP_EMAIL_SMTP_HOST=mail
APP_EMAIL_SMTP_PORT=1025
APP_EMAIL_SMTP_SECURITY=none
```

## Who can sign in

**By default, anyone who can open the server and receive email can create an account.** The first
sign-in with an address creates it.

To keep strangers out, set these in `.env`:

```bash
APP_SIGN_UP_ENABLED=false
APP_OWNER_EMAIL=you@example.com
```

Then only the owner and people someone has shared storage with can create an account. People who already
have one keep it. The owner has no other special rights: there is no administrator account.

Accounts are separate: each user sees only their own connections and what others share with them. To
hide the server altogether, put it on a private network or VPN, or behind your proxy's own access
control. Public links and AI apps do not get past such a control either, unless you let them.

The Chrome extension can use your server too: enter `PUBLIC_URL` as the server on its sign-in page. It
signs in by email only. The desktop app has no sign-in, so it does not use a server.

## Settings

Settings live in `.env`. Compose refuses to start while a required one is missing. After a change,
apply it with:

```bash
docker compose up -d --wait
```

Any server setting can go in `.env` under its own name. Those that `compose.yaml` sets in its
`environment` block win over `.env`: change them in `compose.yaml`. Put a value that contains `$`, `#`
or spaces in single quotes.

Keep `.env` readable only by you (`chmod 600 .env`): it holds every secret of the installation.

| Setting | Meaning |
|---|---|
| `STREAMVESSEL_VERSION` | The release to run. Required. |
| `APP_PASSWORD` | The key that encrypts stored secrets. Required. |
| `POSTGRES_PASSWORD` | The password of the `streamvessel` database user. Required. |
| `PUBLIC_URL` | The address users open, with no trailing slash. Required. |
| `EMAIL_FROM` | The sender of every email. Required. |
| `APP_EMAIL_SMTP_HOST` | Your SMTP relay. Required, unless `APP_EMAIL_PROVIDER` is not `smtp`. |
| `APP_SIGN_UP_ENABLED`, `APP_OWNER_EMAIL` | [Who can sign in](#who-can-sign-in). |
| `APP_SESSION_JDBC_ENABLED` | `true` keeps users signed in when the server restarts. The default, `false`, signs everyone out on every restart and upgrade. |

### `APP_PASSWORD`

Make it long and random, as step 2 does. If you lose or change it, every saved connection becomes
unreadable, and users have to enter their secret keys again. There is no way to change it and keep them.

### `PUBLIC_URL`

The server uses it in two ways:

- **Sign-in links** in email start with it. A wrong value breaks them.
- **Bucket CORS rules.** The web app talks to your S3 storage straight from the browser, so the server
  allows this origin in the CORS rule of every bucket you connect. If you serve the app from more than
  one address, set `APP_WEBAPP_ORIGINS` to all of them, separated by commas.

### Database

`POSTGRES_PASSWORD` takes effect only when the database is first created. To change it later, change
it inside PostgreSQL as well.

To use a PostgreSQL 16 server of your own, remove the `postgres` service, its volume and the
`depends_on` block from `compose.yaml`. In the `environment` of the `streamvessel` service, change
`SPRING_DATASOURCE_URL` (for example `jdbc:postgresql://db.example.com:5432/streamvessel?sslmode=require`)
and `SPRING_DATASOURCE_USERNAME`. The password stays in `.env`, as `POSTGRES_PASSWORD`. The user must own
the database: the server creates and updates its tables itself. Back it up with that server's own tools:
the commands under [Backups](#backups) are for the `postgres` container.

### Email

| Setting | Meaning |
|---|---|
| `APP_EMAIL_PROVIDER` | `smtp` (default), `resend` for [Resend](https://resend.com) with its key in `APP_EMAIL_RESEND_APIKEY`, or `logging`, which writes every email, sign-in links included, to the server's log instead of sending it. |
| `APP_EMAIL_SMTP_SECURITY` | `starttls` (default) requires STARTTLS and refuses a relay that does not offer it. `ssl` uses implicit TLS. `none` sends in plain text: use it only for a relay on the same host or a private network. |
| `APP_EMAIL_SMTP_PORT` | Blank picks 587, 465 or 25 to match the security setting. |
| `APP_EMAIL_SMTP_USERNAME`, `APP_EMAIL_SMTP_PASSWORD` | Blank sends without signing in. |
| `APP_EMAIL_FROM_NAME` | The sender's display name (default `Stream Vessel`). Plain words only: a comma or an angle bracket breaks the address. |
| `APP_EMAIL_NOTIFICATIONS_FROM` | The sender of share invitations (default: `EMAIL_FROM`). |
| `APP_EMAIL_LOGOURL` | The logo in emails: a PNG at a public address. By default mail apps load it from `streamvessel.com`. |

### Sign-in with GitHub or Google

Optional, and only in the web app. Register an OAuth app with the provider, with the callback URL
`<PUBLIC_URL>/be/login/oauth2/code/github` or `<PUBLIC_URL>/be/login/oauth2/code/google`, and set both
values:

```bash
SPRING_SECURITY_OAUTH2_CLIENT_REGISTRATION_GITHUB_CLIENTID=
SPRING_SECURITY_OAUTH2_CLIENT_REGISTRATION_GITHUB_CLIENTSECRET=

SPRING_SECURITY_OAUTH2_CLIENT_REGISTRATION_GOOGLE_CLIENTID=
SPRING_SECURITY_OAUTH2_CLIENT_REGISTRATION_GOOGLE_CLIENTSECRET=
```

Add only the pair you use: the server does not start with an empty client ID. The button appears on the
sign-in page as soon as the client ID is set, right or wrong, so try it.

### Every other setting

[`backend/docs/configuration.md`](../backend/docs/configuration.md) describes every server setting with
its default. Use the name in capitals where it gives one. A setting named only with dots
(`app.email.smtp.host`) is set in capitals with underscores (`APP_EMAIL_SMTP_HOST`).

## Features

These are on by default. Set one to `false` to switch it off for everyone:

| Setting | Feature |
|---|---|
| `APP_SHARE_ENABLED` | Sharing a folder with another user of this server |
| `APP_PUBLIC_LINKS_ENABLED` | Links that anyone can open |
| `APP_MCP_ENABLED` | Access for [AI apps](#ai-apps-mcp) |
| `APP_MAINTENANCE_ENABLED` | Bucket checks: unfinished uploads, size, public access |

**Webex recordings** need an integration of your own, registered at
[developer.webex.com](https://developer.webex.com). Give it the redirect URI
`<PUBLIC_URL>/assets/oauth2-callback.html` and the scopes `spark:people_read`,
`meeting:recordings_read` and `meeting:recordings_write`, then set:

```bash
APP_WEBEX_CLIENT_ID=
APP_WEBEX_CLIENT_SECRET=
APP_WEBEX_REDIRECT_URIS=https://files.example.com/assets/oauth2-callback.html
```

**Zoom recordings** need an app of your own: a user-managed OAuth app, registered at
[marketplace.zoom.us](https://marketplace.zoom.us). Give it the same redirect URI, and the scopes to read
the signed-in user and to list, delete and recover that user's cloud recordings. Until Zoom approves the
app, only people in your own Zoom account can use it. Then set:

```bash
APP_ZOOM_PERSONAL_CLIENT_ID=
APP_ZOOM_PERSONAL_CLIENT_SECRET=
APP_ZOOM_REDIRECT_URIS=https://files.example.com/assets/oauth2-callback.html
```

**Not in the community web app yet:** Google Drive and GitHub repositories. The server also has
settings for features the web app does not show yet, such as automations and the assistant; they are
off by default.

**Enterprise features** are company-wide Webex and Zoom connections, and a storage provider's own
install. They stay off until you set `APP_ENTERPRISE_ENABLED=true`, which accepts the
[Enterprise License](../LICENSE_ENTERPRISE): free in production for up to 10 users, paid above that.
Everything else is under the AGPL, with no limit on users.

## Connecting storage

Add a connection in the web app with the storage's endpoint, access key and secret key. The server
checks it, then adds a CORS rule to the buckets so the browser can reach them. Upload, download and
preview go directly between the browser and the storage, so **the storage must be reachable from
users' browsers as well as from the server**, and over HTTPS when the web app is.

**Connect the owner's storage from `.env`.** Useful for scripted installs: at start-up the server creates
the owner's account and the connection, sets the CORS rules and stores the key encrypted. Remove the
lines after that start: the server no longer needs them, and a connection the owner deletes would come
back at the next one.

```bash
APP_OWNER_EMAIL=you@example.com
APP_OWNER_STORAGE_ENDPOINTS=https://fra1.digitaloceanspaces.com
APP_OWNER_STORAGE_ACCESS_KEY=
APP_OWNER_STORAGE_SECRET_KEY=
APP_OWNER_STORAGE_NAME=My storage
```

**Storage on a private network**, such as MinIO on your LAN: by default an endpoint must resolve to a
public address, so users cannot point the server at its own network. To allow private ones, set
`APP_STORAGE_ALLOW_PRIVATE_ENDPOINTS=true`. Everyone who can sign in can then reach that network
through the server, and by default [anyone can sign up](#who-can-sign-in): do this only on a server that
strangers cannot open.

**Storage on the same machine:** do not use `localhost` in the endpoint. For the server, which runs in a
container, that is the container itself. Use the machine's network address, such as
`http://192.168.1.10:9000`, make sure the storage listens on it, and allow private addresses as above.
A plain `http` address works only while the web app is on `http` too, as in a local trial. Behind HTTPS,
give the storage an HTTPS address as well, or browsers block it.

**When the access key may not change CORS**, set the rule on the bucket yourself:

```json
[
  {
    "AllowedOrigins": ["https://files.example.com"],
    "AllowedMethods": ["GET", "PUT", "POST", "DELETE", "HEAD"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["ETag", "x-amz-acl", "Content-Range"]
  }
]
```

This is the form the AWS console takes. The AWS command line wants it inside `{"CORSRules": …}`.

## AI apps (MCP)

Claude, ChatGPT, Codex, Cursor and other apps can work with the connected storage through the
server's MCP address:

```
https://files.example.com/be/mcp
```

The **AI apps** page in the web app shows each app's setup steps and creates keys. An app with a key needs
nothing more. An app that signs in instead, such as ChatGPT or Claude, also needs the `/.well-known/`
rule from [step 4](#step-4-put-https-in-front).

An app that runs in its maker's cloud, as ChatGPT and Claude do on the web, calls your server from
there, so the server must be reachable from the internet, with no bot check in front of `/be`.

## The background worker

The server has two parts, turned on by `SPRING_PROFILES_ACTIVE`:

- **`server`**: the web app, the API, sign-in, email and AI apps. Everything you copy, move, upload or
  download in the web app needs only this part: that work runs in your browser.
- **`worker`**: jobs that run with no browser open:
  - the archive of Zoom and Webex recordings to your storage, on the schedule a user sets;
  - copies and moves between connections started through the API (`/be/api/s3/transfers`), two at a time
    (`TRANSFER_WORKER_MAX_CONCURRENT_JOBS`). The web app does not start these yet;
  - automations, when `APP_AUTOMATIONS_ENABLED=true`: watching folders and sending new files to other
    apps.

`compose.yaml` runs both in one container (`server,worker`), which suits most installations. Without a
worker the web app works, but these jobs wait until one runs.

### Running it in its own container

Do this when these jobs move a lot of data: they then cannot slow the web app down, and a restart of the
server does not interrupt them. It takes about 400 MB more memory. Add this to
`compose.override.yaml` next to `compose.yaml` (Docker Compose 2.24.4 or later). If you already have that
file, put these services under its one `services:` line:

```yaml
services:
  streamvessel:
    environment:
      SPRING_PROFILES_ACTIVE: server
    # The image's own command, with the small heap that is enough without the worker.
    entrypoint: !reset null

  worker:
    extends:
      file: compose.yaml
      service: streamvessel
    # The worker serves no pages.
    ports: !reset []
    environment:
      SPRING_PROFILES_ACTIVE: worker
      # Only the server updates the database tables, so the worker waits for it.
      SPRING_FLYWAY_ENABLED: "false"
    depends_on:
      streamvessel:
        condition: service_healthy
```

Then run `docker compose up -d --wait`. The worker uses the same image, database and `.env`, so both
always have the same `APP_PASSWORD` and features. `docker compose logs worker` says
`Transfer worker … started` when it is ready.

When the worker stops, a running copy or move gets 30 seconds to finish. One that does not is picked up
again once a worker runs and five minutes have passed since it was cut off. It skips what it already copied.

[`backend/docs/worker-deployment.md`](../backend/docs/worker-deployment.md) covers memory and
running the worker on another machine.

## The management port

The server also listens on port **8081** for health checks and metrics. Both answer without
signing in, and that port is the only thing protecting them. **Never publish port 8081**, and
never route your proxy to it.

`compose.yaml` publishes only 8080. If you write your own Compose file, `docker run` command or
Kubernetes manifest, publish 8080 alone. To look at the health from the machine itself:

```bash
docker compose exec streamvessel curl -fsS http://127.0.0.1:8081/actuator/health
```

## Backups

Back up two things:

- **`APP_PASSWORD`**, once, somewhere other than the server. Better still, the whole `.env`.
- **The database**, regularly:

  ```bash
  docker compose exec -T postgres pg_dump -U streamvessel -Fc streamvessel > streamvessel-$(date +%F).dump
  ```

Keep the dumps as private as `.env`, and apart from it: they hold accounts and signed-in sessions. Your
files are not on the server, so there is nothing else to back up.

To restore, stop the server, replace the database with an empty one, load the dump, then start
the server again. This deletes what the database holds now:

```bash
docker compose stop streamvessel   # and worker, if it has its own container
docker compose exec -T postgres dropdb -U streamvessel streamvessel
docker compose exec -T postgres createdb -U streamvessel streamvessel
docker compose exec -T postgres pg_restore -U streamvessel -d streamvessel < streamvessel-2026-01-31.dump
docker compose up -d --wait
```

On a new machine, copy `compose.yaml`, `.env` and any `compose.override.yaml` there, start only the database with
`docker compose up -d --wait postgres`, and run the same commands. The restored server needs the
`APP_PASSWORD` of the one that made the backup.

## Upgrades

1. Read the [release notes](https://github.com/streamvessel/streamvessel/releases) of the new version.
2. Back up the database, as above.
3. Compare your `compose.yaml` with the new version's, and take over what changed.
4. Set `STREAMVESSEL_VERSION` in `.env` to the new version, then:

   ```bash
   docker compose pull streamvessel
   docker compose up -d --wait
   ```

   If the [worker has its own container](#running-it-in-its-own-container), run
   `docker compose stop worker` before `up`, so the old version does not work on the new tables. `up`
   starts it again.

The server updates the database tables when it starts. That cannot be undone by running the old
image again. To go back, set `STREAMVESSEL_VERSION` to the old version, put your old `compose.yaml` back
if you changed it, and [restore](#backups) the backup from step 2.

Stay on PostgreSQL 16: a newer major version cannot read the old one's data volume.

## Building the image yourself

Do this to run your own changes, or on a processor the published image does not cover. The releases are
built and checked on x86-64 only, so ARM is untested. The build needs Git, a few GB of memory and about
10 GB of disk space.

```bash
git clone https://github.com/streamvessel/streamvessel.git
cd streamvessel
docker build -t ghcr.io/streamvessel/streamvessel:local .
```

Then run `VERSION=local` and follow [Install](#install) from step 2 in this directory, which already has
`compose.yaml`. To upgrade, back up the database, run `git pull`, build again and run
`docker compose up -d --wait`; leave out `docker compose pull`, which would look for the image online. Stop
a separate worker before `up`, as in [Upgrades](#upgrades).

If others use a server with your own changes, the [AGPL](../LICENSE_AGPL) asks you to offer them its
source code.

## Troubleshooting

`docker compose logs --tail 200 streamvessel` shows the server's log. `docker compose ps` shows whether
both containers are healthy.

| What you see | What to check |
|---|---|
| Compose says `set … in .env` | That setting is missing or empty in `.env`. |
| `password authentication failed for user "streamvessel"` | `POSTGRES_PASSWORD` changed after the database was created. Put the old one back, or change it in PostgreSQL too. |
| No sign-in email | The web app does not say when sending fails; the log does. Check the relay's address, port, security setting and login, and that it accepts `EMAIL_FROM`. |
| The sign-in link opens the wrong address | `PUBLIC_URL`. |
| Sign-in with Google or GitHub reports a wrong redirect address | The callback URL registered with the provider, and that the proxy keeps `Host` and sets `X-Forwarded-Proto`. |
| Sign-in email stops for everyone after some 20 requests in an hour, and the log says `per-IP rate limit` | The proxy does not set `X-Forwarded-For`, so everyone counts as one visitor. The limit itself is `APP_OTP_MAX_REQUESTS_PER_IP_PER_HOUR`. |
| A connection is refused because its address is not public | [Storage on a private network](#connecting-storage). |
| A connection to storage on `localhost` fails | The server runs in a container: use the machine's network address. See [Connecting storage](#connecting-storage). |
| Folders open, but uploads or previews fail | The browser cannot reach the storage, or the bucket's CORS rule lacks your address. See [Connecting storage](#connecting-storage). |
| Saved connections ask for their secret key again | `APP_PASSWORD` is not the one they were saved with. |
| Everyone is signed out after a restart | Set `APP_SESSION_JDBC_ENABLED=true`. |

Found a problem in Stream Vessel or in this guide? Open an
[issue](https://github.com/streamvessel/streamvessel/issues/new/choose). Report security problems
privately, as [`SECURITY.md`](../SECURITY.md) describes.
