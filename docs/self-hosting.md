# Self-hosting

This guide runs your own Stream Vessel server with Docker Compose. The [`compose.yaml`](../compose.yaml)
at the root of this repository starts two containers:

- **streamvessel**: the community image, `ghcr.io/streamvessel/streamvessel`. It serves the web
  app and the API on port 8080.
- **postgres**: PostgreSQL 16, which keeps its data in the `postgres-data` volume.

Your files stay in your storage. The database holds accounts and connection details, with secret
keys encrypted by `APP_PASSWORD`.

## What you need

- A machine with Docker and Docker Compose, and about 1.5 GB of memory free for the server and
  its database.
- An address for the server, such as `https://files.example.com`, and a reverse proxy that serves
  it over HTTPS (Caddy, nginx, Traefik or any other).
- An SMTP relay for sign-in email. Users sign in with a code or a link sent by email, so without
  one nobody can sign in.

## Settings

Put the settings in a file named `.env` next to `compose.yaml`. Compose refuses to start while a
required one is missing.

```bash
STREAMVESSEL_VERSION=1.2.0   # the release to run
APP_PASSWORD=                # see below
POSTGRES_PASSWORD=           # any long random string
PUBLIC_URL=https://files.example.com
EMAIL_FROM=streamvessel@example.com
APP_EMAIL_SMTP_HOST=smtp.example.com
```

Any other server setting goes in the same file under its own name, as the sections below show.
The settings `compose.yaml` sets itself win over `.env`: change those in `compose.yaml`.

Keep `.env` readable only by you (`chmod 600 .env`): it holds every secret of the installation.

### `APP_PASSWORD`

The key that encrypts the secret keys of every saved connection. Make it long and random:

```bash
openssl rand -base64 48
```

**Keep a copy somewhere safe, apart from the server.** If you lose it, or change it, every saved
connection becomes unreadable and users have to enter their secret keys again. A database backup
is no use without it.

### Database

`POSTGRES_PASSWORD` is the password of the `streamvessel` database user. Compose passes it to both
containers. It takes effect only when the database is first created: to change it later, change
it inside PostgreSQL as well.

To use a PostgreSQL 16 server of your own instead of the container, remove the
`postgres` service, its volume and the `depends_on` block from `compose.yaml`, and set
`SPRING_DATASOURCE_URL` (for example
`jdbc:postgresql://db.example.com:5432/streamvessel?sslmode=require`),
`SPRING_DATASOURCE_USERNAME` and `SPRING_DATASOURCE_PASSWORD` in the `environment` of the
`streamvessel` service. The user needs
to own the database: the server creates and updates its tables itself.

### Public address

`PUBLIC_URL` is the address users open, with no trailing slash. The server uses it in two ways:

- **Sign-in links** in email start with it (`APP_FRONTEND_BASEURL`). A wrong value breaks
  sign-in.
- **Bucket CORS rules.** The web app talks to your S3 storage straight from the browser, so the
  server writes this origin into the CORS rule of every bucket you connect
  (`APP_WEBAPP_ORIGINS`). If you serve the app from more than one address, set
  `APP_WEBAPP_ORIGINS` to all of them, separated by commas.

### Email

The server sends sign-in codes and links, and share invitations, through your SMTP relay:
`compose.yaml` sets `APP_EMAIL_PROVIDER=smtp`.

| Setting | Meaning |
|---|---|
| `EMAIL_FROM` | The sender address. Your relay must accept it. Required. |
| `APP_EMAIL_SMTP_HOST` | The relay. Required. |
| `APP_EMAIL_SMTP_SECURITY` | `starttls` (default) requires STARTTLS and refuses a relay that does not offer it. `ssl` uses implicit TLS. `none` sends in plain text: use it only for a relay on the same host or a private network. |
| `APP_EMAIL_SMTP_PORT` | Blank picks 587, 465 or 25 to match the security setting. |
| `APP_EMAIL_SMTP_USERNAME`, `APP_EMAIL_SMTP_PASSWORD` | Blank sends without signing in. |
| `APP_EMAIL_FROM_NAME` | The sender's display name (default `Stream Vessel`). Plain words only: a comma or an angle bracket breaks the address. |

A failed send is written to the server log, not shown to the user, so check the log if a sign-in
email does not arrive.

### Other settings

- **Storage on a private network.** By default a connection's endpoint must resolve to a public
  address, so users cannot point the server at its own network. If your storage lives on a
  private network, such as MinIO on your LAN, set `APP_STORAGE_ALLOW_PRIVATE_ENDPOINTS=true`.
  Everyone who can sign in can then reach that network through the server.
- **Sign-in with GitHub or Google.** Optional; email sign-in works without them. Register an
  OAuth app with the provider, with the callback URL `<PUBLIC_URL>/be/login/oauth2/code/github`
  (or `.../google`). For GitHub, set `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`; for Google,
  `SPRING_SECURITY_OAUTH2_CLIENT_REGISTRATION_GOOGLE_CLIENTID` and
  `SPRING_SECURITY_OAUTH2_CLIENT_REGISTRATION_GOOGLE_CLIENTSECRET`.

## The management port

The server also listens on port **8081** for health checks and metrics. Both answer without
signing in, and that port is the only thing protecting them. **Never publish port 8081**, and
never route your proxy to it.

`compose.yaml` publishes only 8080. If you write your own Compose file, `docker run` command or
Kubernetes manifest, publish 8080 alone. Inside the container, health is at
`http://localhost:8081/actuator/health`.

## First run

1. Copy `compose.yaml` to a directory on the server and create `.env` there, as above.
2. Start it:

   ```bash
   docker compose up -d --wait
   ```

   The first start creates the database tables. The command returns once the server is ready,
   which can take a minute or two; `docker compose logs streamvessel` shows why if it fails.
3. Point your reverse proxy at `127.0.0.1:8080`. It must keep the `Host` header and set
   `X-Forwarded-For` and `X-Forwarded-Proto`. Without the client's address, the limit on
   sign-in emails per IP address (`APP_OTP_MAX_REQUESTS_PER_IP_PER_HOUR`) applies to all users
   together. With Caddy, the whole configuration is:

   ```
   files.example.com {
       reverse_proxy 127.0.0.1:8080
   }
   ```

   With nginx, also turn off `proxy_buffering` and raise `client_max_body_size` and
   `proxy_read_timeout`.
4. Open `PUBLIC_URL`, enter your email address and sign in with the code you receive. The first
   sign-in creates your account; so does anyone else's. To keep the server to yourself, keep it
   off the public internet or behind your proxy's own access control.
5. Connect your storage. For S3 storage, the server sets the bucket's CORS rule for you when
   the access key allows it.

The Chrome extension can use your server too: enter `PUBLIC_URL` on its sign-in page. The desktop
app has no sign-in, so it does not use a server.

To try it on your own machine without a proxy, set `PUBLIC_URL=http://localhost:8080`.

## Backups

Back up two things:

- **`APP_PASSWORD`**, once, somewhere other than the server.
- **The database**, regularly:

  ```bash
  docker compose exec -T postgres pg_dump -U streamvessel -Fc streamvessel > streamvessel-$(date +%F).dump
  ```

Your files are not on the server, so there is nothing else to back up.

To restore, stop the server, replace the database with an empty one, load the dump, then start
the server again:

```bash
docker compose stop streamvessel
docker compose exec -T postgres dropdb -U streamvessel streamvessel
docker compose exec -T postgres createdb -U streamvessel streamvessel
docker compose exec -T postgres pg_restore -U streamvessel -d streamvessel < streamvessel-2026-01-31.dump
docker compose up -d --wait
```

The restored server needs the same `APP_PASSWORD` as the one that made the backup.

## Upgrades

1. Read the release notes of the new version.
2. Back up the database, as above.
3. Set `STREAMVESSEL_VERSION` in `.env` to the new version, then:

   ```bash
   docker compose pull streamvessel
   docker compose up -d --wait streamvessel
   ```

The server updates the database tables when it starts. That cannot be undone by running the old
image again: to go back, restore the backup you took in step 2 and start the old version.

## Reference

Every server setting, with its default, is described in
[`backend/docs/configuration.md`](../backend/docs/configuration.md). Settings named there with
dots (`app.email.smtp.host`) are set as environment variables in capitals with underscores
(`APP_EMAIL_SMTP_HOST`).
