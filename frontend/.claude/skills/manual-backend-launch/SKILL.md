---
name: manual-backend-launch
description: >-
  Run the server backend locally so the web app or extension can be exercised manually. Use for
  requests such as "start the backend", "run BE and FE for manual verification", or "test login
  against a real backend". Covers the dev-profile launch, nginx single-origin setup, MiniStack port
  clashes, logged email codes, extension CORS, and orphaned Java processes.
---

# Running the server locally for manual verification

## Overview

The backend is in `backend/` at this repository's root; run the commands below there. Its dev profile starts its own
Docker services, so one command brings up Postgres, MiniStack, an nginx reverse proxy and the
Spring app:

```bash
cd backend   # from the repository's root
MINISTACK_PORT=4570 APP_EMAIL_PROVIDER=logging ./gradlew bootRun --args='--spring.profiles.active=dev'
```

Run it with `run_in_background: true` — it never exits.

Both env-var overrides are load-bearing. Read "The four traps" before dropping either.

## What comes up

| Service | Where | Notes |
|---|---|---|
| Spring app | `:8080`, context path `/be` | management on `:8081` |
| Postgres | `:5432` | Flyway migrates on boot |
| MiniStack | `:4566` by default | S3 + STS emulator; not needed for auth flows |
| nginx | `:80` | the single origin — see below |

`backend/compose.yaml` is started automatically by `spring.docker.compose.*` in
`application-dev.properties`. `bootRun` waits for the health checks, so the app boots against an
already-seeded backend.

## Use `http://localhost`, not `localhost:4200`

`backend/proxy/nginx.conf` routes `/` → `host.docker.internal:4200` (the Angular dev server) and
`/be` → `host.docker.internal:8080`. That single origin is what makes cookies and CSRF work.

The **web** build calls the backend at the relative path `/be` (`backendBase()` returns
`environment.backEndPrefix` on the web target), so it only works through nginx. Opening
`localhost:4200` directly gives you a frontend whose `/be` calls 404.

The **extension** build is the opposite: `backendBase()` returns `backendOrigin() + '/be'`,
and `environment.extension-dev.ts` points that at `http://localhost:8080` — straight to Tomcat,
bypassing nginx entirely. Which is why the CORS trap below bites the extension and not the web app.

Start the frontend from whichever checkout you want to exercise:

```bash
cd <worktree-or-main-checkout>
pnpm start
```

`pnpm start` binds the dev server to 127.0.0.1 with its host check on. Docker Desktop (Windows,
macOS) forwards `host.docker.internal` to the host's loopback, so nginx reaches it as is. On Linux
`host.docker.internal` is the bridge gateway, which a loopback-only server does not answer: run
`pnpm run start:docker` there, which also exposes it to your network. Keep the host check — nginx
forwards `Host: localhost:80`, which passes it.

Only one checkout can own `:4200`. If a web page behaves unexpectedly, confirm which one is serving
before believing the result.

## The four traps

### 1. MiniStack port clash — `MINISTACK_PORT`

`compose.yaml` publishes MiniStack on `4566`, and the web app's e2e stacks routinely leave containers
behind on that port (`e2e-ministack-1` from a raw `docker compose` run, plus per-worktree
`sv-e2e-<hash>-ministack-1` containers). `docker compose up --wait` then fails and the app never
boots.

The compose file anticipates this: `"${MINISTACK_PORT:-4566}:4566"`. Set `MINISTACK_PORT=4570`.

**Do not stop the container that holds 4566** to free it — it may belong to another agent's e2e run.
Check with `docker ps --format '{{.Names}}\t{{.Ports}}'` if you want to know who owns it.

Nothing in the server's properties pins 4566, so moving it is free for auth work.

### 2. Sign-in emails vanish — `APP_EMAIL_PROVIDER`

`app.email.provider` defaults to `resend` (`application.properties`). Without
`APP_EMAIL_RESEND_APIKEY` the send fails, and the failure is logged rather than surfaced to the
caller — the endpoint still returns `202`. You get no code and no error, which reads exactly like a
broken flow.

Set `APP_EMAIL_PROVIDER=logging`. `LoggingEmailSender` then logs the whole email, body included.

**The code is not on the `[email] to=` line.** That line ends with `attachments=[]`; the HTML body
follows on subsequent lines. Grep forward from it:

```bash
BE=<the bootRun output file>
LAST=$(grep -n '\[email\] to=' "$BE" | tail -1 | cut -d: -f1)
sed -n "${LAST},\$p" "$BE" | grep -oE '\b[0-9]{6}\b' | head -1
```

A naive `grep '[email]' | tail` shows the address and subject only, and looks like the body was
never logged.

### 3. Extension gets 403 on every backend call — `app.chrome-extension.id`

Symptom: the extension console shows `POST http://localhost:8080/be/... 403 (Forbidden)`, while the
same request over curl succeeds. It looks like CSRF. It is CORS.

`application-dev.properties` ships `app.chrome-extension.id=*`, and
`AppConfiguration.java` builds the mapping as:

```java
.allowedOrigins("chrome-extension://" + chromeExtensionId)
```

`allowedOrigins` matches **literally** — only a bare `*` is a wildcard, so `chrome-extension://*`
matches no origin at all and Spring's CORS filter rejects the request with 403 before it reaches the
controller.

Fix: pin the real id of the unpacked build.

```bash
# get the id from the launcher's output, then:
sed -i 's|^app.chrome-extension.id=.*|app.chrome-extension.id=<the-id>|' \
    src/main/resources/application-dev.properties
```

`application-dev.properties` is gitignored (it holds real secrets), so this is a local-only edit.
Restart the app afterwards — `bootRun` serves properties from `build/resources/main`, so editing
`src` does not hot-reload.

Two things to remember:

- **The extension id is derived from the load path.** `dist/extension-dev`, `dist/extension` and
  each worktree's copy all get different ids, so switching builds means re-pinning.
- **Production is unaffected.** There the property is blank, `AppConfiguration` registers no CORS
  mapping at all, no `Origin` check runs, and the extension's granted host permission carries the
  request. The `*` value only ever "worked" for callers that send no `Origin` header — which is why
  curl passes and the browser does not.

Confirm the fix without a browser:

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST http://localhost:8080/be/auth/token/otp/request \
  -H 'Content-Type: application/json' \
  -H 'Origin: chrome-extension://<the-id>' \
  -d '{"email":"probe@example.com"}'      # 202 = fixed, 403 = still mismatched
```

This is the extension's client-token OTP endpoint. It is intentionally CSRF-exempt because a
packaged client has no cookie session or CSRF bootstrap. The web app uses `/auth/otp/request`
instead and must send a CSRF token, as shown below.

Sending it **without** the `Origin` header always returns 202 and proves nothing — that is the trap.

The durable fix in the server would be `allowedOriginPatterns` (which does support
`chrome-extension://*`) instead of `allowedOrigins`. That is a CORS security change in another repo;
raise it, do not make it in passing.

### 4. Restarting leaves an orphan on 8080

Killing the `bootRun` background task does **not** kill the Java child. The next start then fails to
bind. Always verify:

```bash
netstat -ano | grep -E ':8080\s' | grep LISTENING
# if anything is listed, kill by PID:
powershell -NoProfile -Command "Stop-Process -Id <pid> -Force"
```

## Verifying the stack before handing it over

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://localhost/be/auth   # 200
curl -s -o /dev/null -w '%{http_code}\n' http://localhost/          # 200 (FE through nginx)

COOKIE_JAR=$(mktemp)
CSRF=$(curl -s -c "$COOKIE_JAR" http://localhost/be/csrf \
  | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')
curl -s -i -X POST http://localhost/be/auth/otp/request \
  -b "$COOKIE_JAR" -H "X-XSRF-TOKEN: $CSRF" \
  -H 'Content-Type: application/json' -d '{"email":"probe@example.com"}' | head -1   # 202
rm -f "$COOKIE_JAR"
```

Wait for the app with a condition, not a fixed sleep:

```bash
until grep -qE 'Started .*Application in |APPLICATION FAILED|BUILD FAILED' "$BE"; do sleep 5; done
```

A cold start with a fresh Postgres takes ~60s (Flyway plus container health checks); a restart
against warm containers is ~15s.

## Which frontend to run against it

- **Web app** — `pnpm start`, then browse `http://localhost`. Exercises the cookie/session login.
- **Extension** — build `extension-dev`, use the `manual-extension-launch` skill, and open
  `#/login?features=-DISABLE_LOGIN`. Extension and standalone builds hide every login method by
  default; the negative override restores login for this manual session. Keep `DISABLE_CSRF=true`:
  extension login uses the CSRF-exempt client-token endpoints by design.

## Common mistakes

- **Opening extension login without `?features=-DISABLE_LOGIN`.** The default build redirects home
  because login of every type is intentionally hidden there.
- **Believing a curl probe that omits `Origin`.** It bypasses the CORS filter entirely; see trap 3.
- **Editing `application-dev.properties` and expecting a hot reload.** Restart the app.
- **Stopping another checkout's MiniStack** to free 4566 instead of setting `MINISTACK_PORT`.
- **Committing `application-dev.properties`.** It is gitignored and holds real secrets. Check with
  `git check-ignore -q <path>` before editing if you are unsure.
