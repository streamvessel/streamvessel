# Deploying the transfer worker

How the transfer worker (`docs/design-notes/transfer-engine.md`) runs beside the API.

## Rules that are load-bearing

- **The worker is the API's own image**, started with `SPRING_PROFILES_ACTIVE=worker`. Run it on the
  API's platform, deployed with it (below), or on its own host.
- **Only the API migrates.** The worker runs with `SPRING_FLYWAY_ENABLED=false` and
  `ddl-auto=validate`. A schema change an older worker cannot run beside ships as two migrations,
  expand then contract (see "Flyway").
- **The worker has its own secrets**: the database password and `APP_PASSWORD` are set on the
  component, not inherited from the API.

## Where it runs

Beside the API on a platform such as DigitalOcean App Platform, as a worker component:

- 1 GiB of memory, one instance.
- The root `Dockerfile`'s JVM flags, except a larger heap (`-Xms128m -Xmx512m`, not `-Xms32m -Xmx128m`)
  and metaspace (256m, not 192m).
- Liveness check on `/actuator/health/liveness`, port 8081: 120 s initial delay, restart after nine
  failures.
- 60 s termination grace period.
- No app port and no route. It serves only actuator on 8081, which nothing outside the app reaches.

The `worker` profile (`application-worker.properties`) runs four loops: transfer jobs, the Zoom and
Webex recording archive, automation folder checks and automation deliveries. The automation loops
run only when `APP_AUTOMATIONS_ENABLED` is set on the worker too.

The API and the worker share only the database. The worker reads and writes the tables of all four
loops: `transfer_jobs` and `s3_connections`, the archive rules, items and Zoom and Webex tokens, and
the automation events and deliveries. A migration on any of them can break a running worker.

## Environment

The `worker` profile turns off login and serves no HTTP, email or CORS. Don't copy the API's
environment: a typo in a setting the worker never reads would go unnoticed.

**Needs:**

| Variable | Why |
|---|---|
| `SPRING_PROFILES_ACTIVE=worker` | Claims jobs; turns off login. |
| `SPRING_DATASOURCE_URL` / `_USERNAME` / `_PASSWORD` | The API's Postgres. |
| `APP_PASSWORD` | The master key for stored secrets, exactly the API's value. Handle with care: see "Secrets". |
| `SPRING_FLYWAY_ENABLED=false` | Only the API migrates. |
| `SPRING_JPA_HIBERNATE_DDLAUTO=validate` | The default; set explicitly as the backstop for the Flyway rule. |
| `TRANSFER_WORKER_MAX_CONCURRENT_JOBS` | Jobs at once. Default `2`. Size with the heap. |
| `TRANSFER_WORKER_MAX_ATTEMPTS` | How many times one job may start before it is given up. Default `10`. |
| `APP_ZOOM_PERSONAL_CLIENT_ID` / `_SECRET`, `APP_ZOOM_COMPANY_CLIENT_ID` / `_SECRET`, `APP_WEBEX_CLIENT_ID` / `_SECRET` | The archive refreshes these tokens. Set each kind the API offers: without it, that provider's archive rules are silently never claimed. |
| `APP_ENTERPRISE_ENABLED` | Set as on the API. Company-wide Zoom and Webex connections need it: without it, their archive rules are silently never claimed. |
| `APP_ENTERPRISE_ENABLED`, `PROVIDER_DEDICATED`, `PROVIDER_BRIDGE_ENABLED`, `PROVIDER_BRIDGE_SIGNER_*`, `APP_EMAIL_LOGIN_ENABLED=false` | A provider's dedicated install in bridge mode only: the worker signs tokens for background jobs with the same keys, and runs the same start-up check. Set as on the API. |
| `APP_AUTOMATIONS_ENABLED` (and `APP_WEBHOOKS_ALLOW_PRIVATE_TARGETS` if the API sets it) | Automation loops run only with it set here and on the API. |

**Not needed:** Google and GitHub OAuth credentials, `APP_EMAIL_*`, `APP_FRONTEND_BASEURL`,
`APP_MCP_PUBLICURL`, `APP_SUPPORT_*`, the CORS and extension allowlists, the OTP throttle, the proxy
header setting, `PORT` and session settings. They all belong to the HTTP and login surface.

On App Platform make `APP_PASSWORD` a `SECRET`-typed variable on the component.

## Secrets

Every stored connection secret's encryption key is derived from **`APP_PASSWORD`**.

- It cannot be rotated: changing it makes every stored secret unreadable, and there is no
  re-encryption path. If the worker's host is compromised, treat it as compromised too.
- A new database password does not make a leaked key harmless: with read access to `s3_connections`
  it decrypts every stored secret.

## Flyway

Both processes run the same jar against the same database. On App Platform the old worker keeps
running while the new one starts, and the new API migrates as it boots. So an old worker runs beside
the new schema for a while. If a deployment fails after the API migrated, the old code can stay
beside the new schema until someone acts. How App Platform orders the two components within one
deployment is not verified.

**The worker never migrates.** That doesn't protect a worker already running: Hibernate checks the
schema once, at boot, and a running worker keeps issuing its old SQL until restarted.

**So a change an old worker can't survive ships as two migrations:**

1. **Expand.** Add the column or table in a shape the old worker ignores: nullable or defaulted,
   never `NOT NULL` without a default, never a rename (to old code a rename is a drop).
2. **Contract.** Once every worker runs the new code, ship the drop, the `NOT NULL`, or whatever
   was deferred. On App Platform: the deployment has finished and the worker runs the new code
   (the deployment's details in the dashboard, or the worker's boot log).

A change that can't be split needs the worker stopped first. App Platform has no tested way to pause
one component, so split it. (On a host of its own: stop the worker, confirm it drained, merge the migration, then deploy the new worker.)

`ddl-auto=validate` is only a partial backstop. A removed, renamed or narrowed column makes the
worker refuse to start, with a clear error. A `NOT NULL` column with no default is invisible to old
entities: the worker boots and fails at the first `INSERT`, mid-job.

A worker started against a database the API never migrated crash-loops. That is expected.

## Sizing

1 GiB with `-Xmx512m`, 256 MB metaspace, 64 MB code cache and two jobs leaves little room for
thread stacks and off-heap buffers.

The API runs on `-Xmx128m` because it never reads object bytes. The worker does: a copy between two
connections passes through it, one part at a time, in memory.

- A part is 16 MiB, growing only for objects over about 160 GiB (64 MiB near 625 GiB). Reading one
  costs about twice its size: about 30 MB per part in flight, one per job, so 60 MB for two jobs.
- Listing holds the source prefix in one list of up to 100,000 entries, about 25–35 MB per job, plus a
  set of keys for a job that names them.
- A retried job also holds its prior successes and open multipart uploads for the whole run. For a
  100,000-object MOVE that is tens of MB; a COPY's is much smaller.
- S3 clients are never closed, so connection pools pile up over time. Keep margin.

Running out shows as a restart, not a failed job: `-XX:+ExitOnOutOfMemoryError` ends the JVM, and the
platform kills an instance over its memory. If that happens, raise the instance and heap together, or
lower `TRANSFER_WORKER_MAX_CONCURRENT_JOBS` or `TRANSFER_WORKER_PART_SIZE_BYTES`.

## Deploys and rollbacks

On shutdown the old worker gets SIGTERM, stops claiming, waits up to 30 s for running jobs and up to
30 s more for cleanup. That is the whole 60 s grace period, with no margin. A job cut off stays
`RUNNING` until the reaper requeues it after 5 minutes. The retry lists the source again, skips
objects already copied and resumes open multipart uploads.

Each cut-off uses up one of the job's starts (`TRANSFER_WORKER_MAX_ATTEMPTS`), whatever the cause.
A job cut off on its last start is not requeued: it ends `PARTIAL` if anything was transferred, else
`FAILED`. Raise the limit if transfers run across many deploys.

A dashboard rollback redeploys an earlier deployment; it has not been tried. Migrations do not roll
back, so a clean boot after a rollback does not prove it is safe.

## Checking it

- A deployment's details list its components: check the worker reached active, not only the API.
- Logs: the component in the dashboard, or `doctl apps logs <app id> <worker>`. A healthy boot logs
  `Transfer worker <uuid> started, N concurrent jobs`.
- App Platform restarts the instance after nine failed liveness checks in a row.
- A job's row (`objects_done`, `bytes_done`, `status`) is the truth: `GET /api/s3/transfers/{id}`, or
  the query below. A stuck job stays `RUNNING` with `objects_done` not moving. If its worker stopped
  reporting, the reaper requeues it after 5 minutes and logs `Requeueing transfer <id>, worker <id> stopped reporting`, or, after its last start,
  ends it and logs `Giving up transfer <id> after <n> attempts, worker <id> stopped reporting`.

`GET /api/s3/transfers` shows only your own transfers. For every running job, query the table
from an address the database accepts:

```sql
SELECT id, user_id, mode, objects_done, bytes_done, worker_id, heartbeat_at
FROM transfer_jobs
WHERE status = 'RUNNING'
ORDER BY heartbeat_at DESC;
```

## Known limitations

- **A stalled write can land after a retry.** Ownership is checked around every storage call,
  but no check can recall a request already sent. The worker's SDK client fails a call that blocks
  past half the 5-minute heartbeat, so most stalls become a retried object before the reaper acts. A call
  already sent when the client gives up can still land after the reaper handed the job to a second
  worker. That worker redoes the object (and on a MOVE deletes the source), so the late write puts
  older bytes over newer ones. Details: the transfer engine note's "What this
  does not protect against".
- **One instance, no failover.** If its path to a provider is slow, the requeued job runs on the same
  instance again.
