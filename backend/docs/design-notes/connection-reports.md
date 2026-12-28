# Connection-report endpoint — design notes

`POST /be/support/connection-report` lets the browser extension file a connection-failure report
with no session and no MCP token.

Flow: `SupportController` → `ConnectionReportValidator` (envelope shape) → `ConnectionReportService`
(idempotency, the three ceilings) → `ConnectionReportRepository` / `ConnectionReportMailer`.

Rules first — what a change must not break. The sections after them carry the argument.

## Rules that are load-bearing

Off unless `app.support.report.enabled` is true (`APP_SUPPORT_REPORT_ENABLED`): off, it answers 404
`{"error":"not_found"}` from `SwitchedOffEndpointFilter`, which takes the size filter's place so
nothing reads the body (a check in the handler would come after `@RequestBody` and the size
filter, and answer 400, 413 or 415 instead). Reports go to one operator's support inbox, so a
self-hosted server opts in. `app.support.inbox` (`APP_SUPPORT_INBOX`) is blank by default; blank,
a report is still stored and answered 202, and only the mail is skipped, with a WARN. The share
alarms read the same inbox and log instead of mailing when it is blank.

Public, unauthenticated and
CSRF-exempt on purpose — it creates no session and grants nothing. The `application/json` requirement
lives in the handler, **not** in `consumes`: a `consumes` mismatch is raised before any handler is
bound, so the controller-local `@ExceptionHandler` never sees it and the 415 loses the uniform
`{"error": …}` shape. It is also a CSRF control — a cross-site `fetch` sending `text/plain` skips
preflight.

## Invariants that are expensive to rediscover

**Public, unauthenticated, CSRF-exempt — the opposite call from the OTP endpoints, on purpose.**
Those are `permitAll()` but deliberately keep CSRF, because exempting them would open login CSRF: an
attacker's page planting their own authenticated session in the victim's browser. This endpoint
creates no session and grants nothing, so a forged cross-site POST buys an attacker only a support
ticket they could have sent directly. `OAuthSecurityConfig`'s catch-all chain has no `anyRequest()`
rule, so the `permitAll()` entry is load-bearing rather than belt-and-braces — without it the request
never reaches MVC at all.

**The `application/json` requirement lives in the handler, not in `consumes`, and the reason is
precise.** It's a security control either way — a cross-site `fetch` sending `text/plain` is a CORS
*simple request* that skips preflight, so without it an attacker's page could spend its visitors' IP
budgets filling the table — but a `consumes` mismatch is raised at handler *mapping* time, before
any handler is bound, so a controller-local `@ExceptionHandler` never sees it and the 415 would carry
Boot's default error JSON instead of the uniform `{"error": …}` shape.

A malformed (unparseable) `Content-Type` is a third case: it fails later, during `@RequestBody`
argument resolution, where the handler *is* bound — which is why a controller-local
`@ExceptionHandler(HttpMediaTypeNotSupportedException.class)` catches only that one and still returns
the same shape. An **empty body** is the fourth, failing in the same place as
`HttpMessageNotReadableException` → 400 `invalid_body`. The type test is
`APPLICATION_JSON.includes(parsed)`, not `isCompatibleWith`, which would also admit `application/*`
and `*/*`.

**`reportId` is an idempotency key, not a record of one report per submission.** The client generates
it when the dialog opens, and **Try again** resends the same id, so a duplicate arriving means the
client never saw our 202 — never that there are two reports. Second arrival: no row, no mail, 202
with the echoed id. A 409 was rejected in review — the extension has no branch for it and would show
a failure for a report that did arrive.

**The race the dedupe check alone can't close needs `saveAndFlush` plus a `REQUIRES_NEW`
redeclaration** on `ConnectionReportRepository`, mirroring `LoginChallengeRepository`. A
unique-constraint violation aborts the transaction it runs in, so sharing a caller's would make the
service's catch run while the commit still throws.

The catch itself is narrow on purpose: it re-checks `existsByReportId` and rethrows when the row is
absent. The validator refuses, pre-insert, every value known to reach it and fail — NULs and lone
surrogates in string values *and* object keys, and numbers outside Postgres `numeric`'s range — and
the IP clamp below bounds the only other caller-controlled column. What the catch guards is
therefore the *next* violation, the one nobody anticipated: reported as an accepted report it would
answer 202 for something never stored and never mailed, a failure nobody would detect. Two such
cases were found after this endpoint shipped, which is the argument for keeping the catch narrow
rather than against it.

**The client IP is clamped to 45 characters exactly once, before any use of it in `submit()`**, and
that same value feeds the per-IP count query, the entity and the logs. `RemoteIpValve` populates
`getRemoteAddr()` from a caller-supplied header without validating it's an address, so the value is
untrusted in length — and clamping at only one of the two sites would be worse than not clamping:
the stored rows would never match their own count query again, permanently bypassing the per-IP
limit for that caller.

**Three ceilings, each defending something different**: per-IP storage (`maxPerIpPerHour`, bounds one
reporter), global storage (`maxPerHour`, bounds an attacker who rotates addresses — a single IPv6
/64 supplies effectively unlimited ones), and the global mail budget (`maxEmailsPerHour`, bounds the
shared support inbox, which the per-IP limit does nothing for).

Past the mail budget the row is still stored and the request still answered 202 — only the
notification is suppressed — and the first suppression in a window sends one digest, because
suppression alone would let an attacker hold the budget exhausted and silence every legitimate
report. The digest's window advances only after it is delivered, or one provider blip reinstates the
silence it exists to break. Every refusal line here is repeatable by an anonymous caller, so each
goes through `LogThrottle` — one line a minute per condition, the rest at DEBUG, a gate per condition
so one storm cannot hide another's first line.

**The notification carries two attachments, and the first is built from the raw request bytes, never
re-read from the `payload` column**, because `jsonb` reorders keys, drops duplicates and
canonicalizes numbers — a re-serialization is not the artifact support needs when a provider's exact
error shape is the subject of the ticket. The second is that same content indented, purely to be
read: the client sends one unbroken line. Rendering it is best-effort — a payload that resists
re-serialization still reaches support with the faithful copy alone, because losing the report to a
formatting failure would be absurd.

`ConnectionReportValidator`'s storability walk visits object *keys* as well as string values for the
same reason: jsonb stores keys as text too and rejects a NUL in either with `22P05`, so a values-only
walk would leave an attacker-controllable 500 on the insert.

**That walk only holds because the body is strictly decoded to UTF-8 exactly once**, and the same
String is what gets parsed *and* what gets stored. Jackson auto-detects the charset, so parsing the
bytes while storing a separate `new String(raw, UTF_8)` let a UTF-16 body clear the walk as a clean
tree and then reach Postgres full of U+0000 — the very 500 the walk exists to prevent, anonymous and
bounded by no ceiling, since a failed insert stores no row and no count rises. Undecodable bytes
answer 400 `invalid_body`; the attachment still carries the raw bytes.

The walk covers two further values Jackson parses and jsonb refuses. A **lone surrogate** is the one
that hurts real users, not attackers: the client shortens oversized strings by UTF-16 code unit, so a
cut through an emoji leaves one half and `JSON.stringify` emits it as a well-formed `\udXXX` escape —
that report then failed on every retry and was lost for good. A **number outside `numeric`'s range**
is the second, and is why `SupportController` parses floats as BigDecimal: as a double `1e-17000`
folds to `0.0`, indistinguishable from a legitimate zero, while the stored literal still fails the
insert with `22003`. Both answer 400 `invalid_payload`; `1e400` and an emoji stay accepted.

**`ConnectionReportSizeLimitFilter` bounds concurrency as well as size**: a `Semaphore`
(`max-concurrent`, default 16) taken before the body is read, refusing with 503 `{"error":"busy"}`
and released in a `finally`. The cap bounds one request, nothing bounded their sum — virtual threads
mean the request pool is no ceiling, and all three rate limits run *after* the body is buffered, so
even a request headed for a 429 costs ~2 MB of transient heap on a 512 MB instance — and a
report that is actually notified costs more again, since the indented copy and its base64 are two
further copies of the payload. A leaked permit would be a permanent outage rather than one failed
request, which is what the `finally` and its test are for.

**`app.chrome-extension.id` unset means no CORS mapping is registered at all** — the default,
and safe. Setting it to anything other than the reporting build's extension id is
the only way to make this endpoint 403; worth stating because the naive assumption runs the other way.

## Open follow-ups

- Retention and erasure — rows are kept indefinitely, and the global ceiling is what bounds acute
  growth for now.
- Every per-IP limit trusts the header the client address is read from (`x-forwarded-for` by
  default). Select one that the proxy in front of the server overwrites, such as `CF-Connecting-IP`
  behind Cloudflare.
