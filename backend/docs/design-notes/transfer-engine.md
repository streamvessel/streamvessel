# Transfer engine — design notes

Copies or moves objects between two of a user's own connections in the background
(`/api/s3/transfers`), on a worker process separate from the app that serves requests. Rules first —
what a change must not break. The sections after them carry the argument.

## Rules that are load-bearing

- The worker resolves credentials from `job.userId` through `S3ConnectionService`, never from a
  `SecurityContext` — `TransferRunner` runs off the request thread and has none.
- Every gateway comes from `S3ClientProvider#getStorageGateway`, so a **scoped connection**
  (`bucket_path`) is enforced by the same `ScopedStorageGateway` decorator a request goes through,
  and nothing in `transfer/` re-derives it. **Shared connections are out of scope in part 1**:
  `S3ConnectionService#getConnection` is owner-only, so a job naming a connection shared with the
  caller rather than owned by them resolves to 404 at creation. Supporting a shared connection means
  routing through `ConnectionShareService#resolveAccess` and the `ConnectionAccess` overload of
  `getStorageGateway`, the way MCP does.
- A transfer whose source and destination prefixes overlap is refused at creation with 400
  (`TransferService#create`, `requireDistinctTarget`, via `PrefixCopy#prefixesOverlap`) — same
  backend, same bucket, and either prefix nested inside the other, checked in **both** directions.
  `sourcePrefix` and `destinationPrefix` are normalized through `KeyPrefixes.toFolderPrefix` before
  that check runs and before either is persisted, so `"a"` and `"a/"` compare the same way and a
  sibling folder like `"abc/"` can't pass a bare `startsWith` meant for `"a/"`. Destination inside
  source is the direction that looks dangerous: without the check, a same-backend, same-bucket MOVE
  onto its own tree would complete — S3's multipart `uploadPartCopy` allows writing onto the same
  key, unlike a single-shot copy — and then delete the object it had just overwritten onto itself.
  Source inside destination is the one that actually loses data: moving `data/` to the bucket root
  writes `data/data/report.csv` onto `data/report.csv`, a key the walk has already listed and is
  about to move in turn, so the original object's content is overwritten and then deleted, with no
  copy of it left anywhere. `TransferRunner` builds one `PrefixCopy` per job and calls its
  `destinationKeyFor` for every object, rather than re-deriving the prefix substitution by hand.
- "Same backend" for the overlap check above is **not** "same connection id" and **not** "same access
  key" (`TransferService#sameBackend`) — it's the normalized service endpoint plus the bucket name.
  A user can save two connection rows pointing at the same physical bucket under different ids, so an
  id comparison would let an overlapping MOVE between them through undetected. Credentials don't
  identify a backend either: many different IAM keys routinely reach one bucket, and one
  S3-compatible endpoint can expose the same bucket namespace to many credentials, so comparing
  access keys would miss exactly the pair this check exists to catch. The endpoint compares
  case-insensitively with a leading scheme and a trailing slash both ignored, since neither is a
  meaningful difference in a string a user pasted in; the bucket compares exactly. This deliberately
  does not chase provider-specific aliasing (see "What this does not protect against" below).
- `sourceKeys` is capped at 1000 entries and an empty (non-null) list is refused at creation
  (`TransferService#validateKeys`); a null list still means "everything under the prefix". Moving
  nothing was never a caller's intent, so an empty list reads as a mistake rather than a silent no-op.
  A null entry inside the list (`{"sourceKeys": [null]}`) is refused the same way, as 400, rather
  than reaching `key.startsWith(...)` and surfacing as a 500.
- A requested key the listing never returns — never existed, or deleted before the worker got to it
  — is not silently dropped from the filtered result (`TransferRunner#enumerate`,
  `EnumeratedObjects.missingKeys`). It is counted into `objectsTotal`, seeds `objectsFailed`, and
  names itself in `errorText`, so a job asked to move five specific files and finding only three
  finishes `PARTIAL` (or `FAILED`, if none of them exist) rather than `SUCCEEDED` with the other two
  never mentioned anywhere.
- `CreateTransferRequest`'s prefixes and buckets carry `@Size` limits matching the `transfer_jobs`
  columns — 1023 characters for `sourcePrefix`/`destinationPrefix` (`VARCHAR(1024)`, one character
  held back for the trailing slash `KeyPrefixes.toFolderPrefix` adds) and 255 for
  `sourceBucket`/`destinationBucket` (`VARCHAR(255)`). Without them, a prefix at the column's limit
  overflowed once normalized and surfaced as a 500 (`DataIntegrityViolationException`) instead of a
  400 the caller could act on. Each `sourceKeys` entry carries the same kind of limit, 1024 — S3's own
  key length ceiling — for the same reason: a caller-supplied key with no cap could overflow
  `transfer_job_objects.source_key` the same way an unchecked prefix once overflowed `transfer_jobs`.
  `transfer_job_objects.destination_key` is sized 2048, not 1024, because it is
  `destinationPrefix` (up to 1024 once normalized) plus a source key's suffix below `sourcePrefix` (up
  to 1024, since a source key is never longer than that) — up to 2048 combined, not the 1024 either
  half is capped at alone.
- A copy runs server-side only when source and destination name **the same connection row**
  (`TransferRunner`'s `sameConnection`): S3's `CopyObject` is one call to the destination carrying
  `x-amz-copy-source`, so the single credential making that call has to be able to both read the
  source and write the destination. Widening this to two rows holding identical credentials needs
  both scopes satisfied first.
- The claim (`TransferWorker#claim`) runs inside a `TransactionTemplate`, not `@Transactional`. A
  self-invoked `@Transactional` method never reaches Spring's proxy, so without an explicit
  transaction the `SKIP LOCKED` row lock (`claimCandidates`) would release before the row is marked
  `RUNNING`, and a second poll would claim the same job.
- MOVE is refused up front unless the source scope grants `FULL` (`refuseUndeletableMove`):
  `ScopedStorageGateway.deleteObject` requires `FULL` where a write needs only `WRITE`. Without the
  check, a WRITE-scoped MOVE would copy the whole prefix and only then fail every delete, leaving a
  duplicated folder behind and reporting a bare permission error.
- MOVE deletes a source object only after that object's destination write returns (`moveOne`). A
  failure partway through a job leaves that object's source in place rather than losing it.
- **`moveOne`'s own delete failing after its `SUCCEEDED` row was just flushed must never turn into a
  `FAILED` row overwriting it.** `moveAll`'s per-object catch decides whether to write a failure
  record off `prior` — the `priorSuccesses` lookup taken before the loop began — but `prior` is always
  null on `moveOne`'s own path by construction: `moveOne` only ever runs for a key `priorSuccesses`
  does not contain. A snapshot taken before the row existed cannot know it was written seconds later
  in the same run, so trusting `prior` alone here brings back the false "missing" report through a different door: a delete
  that fails — including an `apiCallTimeout` abort that fires *after* the request actually
  landed, which a fast, idempotent delete makes more likely, not less — would delete-then-replace the
  correct `SUCCEEDED` row with `FAILED`, and a keyed retry then reports the key as never having
  existed. `moveOne` first re-checks `source.doesObjectExist` the same way `resumeInterruptedDelete`
  already does: an absent source credits the move as finished, no row rewritten, no exception thrown.
  A source still present is a genuine, established failure, but one that says the delete did not
  happen, never that the copy did not — so it throws `PendingSourceDeleteException` instead of letting
  the raw failure propagate, and `moveAll`'s catch checks for that type explicitly rather than relying
  on `prior`. The row survives untouched, exactly as a `SUCCEEDED` row does for every other failure
  that establishes nothing about it (see the invariant below), and a later attempt's own
  `resumeInterruptedDelete` is what finishes the delete.

  **The `doesObjectExist` confirmation call is itself wrapped, not just the delete.** A throttled or
  unreachable provider is the *likeliest* reason the delete failed at all, not an edge case, so the
  confirmation check right after it fails the same way disproportionately often — and an unguarded
  call there reopens the exact bug this rule exists to close, through a different exception type:
  a raw `StorageException` escaping the confirmation reaches `moveAll`'s catch with `prior` still
  null, and gets written as a `FAILED` row over the `SUCCEEDED` one regardless of how carefully the
  delete's own failure was handled. Any exception from the confirmation call is folded into the same
  `PendingSourceDeleteException` as a genuine delete failure — nothing was established either way, so
  the row must be left alone exactly as the invariant below requires — with the confirmation's own
  exception attached via `addSuppressed` rather than discarded.

  **`PendingSourceDeleteException` carries its cause**, via `super(message, cause)` rather than
  folding the cause's message into its own string and dropping the exception object — the one
  irreversible path in this class had been logging no stack trace at all for the underlying provider
  failure. Its message still names the underlying reason where one exists (`cause.getMessage()`),
  but falls back to the exception's class name when it does not: some exceptions carry no message,
  and a string ending in the literal text "null" is worse than naming the type.
- A retried job never trusts anything it finds at the *destination* key — it never inspects the
  destination at all, on either COPY or MOVE. An earlier round gave the skip real-looking provenance
  (destination length matching the source, and a last-modified time at or after the job's
  `createdAt`), which was enough to tell a died attempt's truncated write from a finished one but not
  enough to tell *this job's* output from an unrelated object of the same size written after the job
  started by something else entirely — a wrong skip on COPY reports success over the wrong bytes, and
  on MOVE it deletes the correct source on top of them. `alreadyAtDestination` stayed gone for exactly
  that reason.
- **A retry re-copies an object only when `transfer_job_objects` holds no `SUCCEEDED` row for its
  source key from this same job** — `TransferRunner#priorSuccesses` reads every such row once,
  by job id, before `moveAll` looks at a single object, and `moveOne` is never called for a key that
  lookup contains. This is sound where the earlier heuristic was not: the row is this job's own
  durable record of what it actually wrote, not an inference from what happens to be sitting at a key.
  It says nothing about content identity, though — a key trusted this way is trusted because *this
  job* already succeeded on it, not because the current listing's object still holds the same bytes it
  did then; see "What this does not protect against" below. A `SUCCEEDED` row is therefore never
  revisited to attempt a re-copy: `moveOne` only ever runs for a key with no such row yet. What a
  found-and-already-succeeded key does instead depends on the mode: COPY never deletes a source, so
  `skipAlreadyMoved` is a pure credit into `objectsDone`/`bytesDone`/`serverSideBytes` with no I/O at
  all, and never turns that row into anything but `SUCCEEDED`. MOVE's row proves only that the copy
  landed, not that the delete meant to follow it did too, so it runs `resumeInterruptedDelete` instead
  — which *can* replace that row with `FAILED`, deliberately, the one case a `SUCCEEDED` row is ever
  rewritten rather than left alone; see below.
- **On MOVE, a key already `SUCCEEDED` still needs its delete confirmed or finished, not just
  skipped.** `flushOne` writes the row before `deleteObject` runs (below), so a `SUCCEEDED` row alone
  never proves the delete happened — a worker killed outright in that gap leaves the row committed
  and the source untouched. `TransferRunner#resumeInterruptedDelete` is what a MOVE runs instead of
  `skipAlreadyMoved` for such a key, found in this attempt's listing or turned up by `resolvedMissing`
  alike: `source.doesObjectExist` first — absent means the delete already landed (or ran and only its
  confirmation was lost), crediting success with no further I/O; present means the key is HEADed and
  compared, via `sameRevision` itself, against the exact revision `moveOne` recorded on the row when
  it originally wrote it. A match finishes the delete; a mismatch, or a row with no stored revision at
  all (written before this existed), refuses it and fails the object with a named error — exactly
  `moveOne`'s own pre-delete outcome, never a weaker stand-in. Nothing is written to the row on
  success: it already correctly says `SUCCEEDED`, and only a genuine mismatch replaces it with a new
  `FAILED` row through the same delete-then-insert every other outcome change already uses.
- **The stored revision is recorded for MOVE rows only, at the same point `moveOne` already holds the
  value.** `succeededRecord`'s `sourceRevision` parameter is the `ObjectMeta` read for
  `sourceBeforeDelete` — the HEAD `sameRevision` was about to check the delete against anyway — passed
  straight through for MOVE and `null` for COPY, which never deletes a source and so never needs one;
  a 100,000-object COPY pays nothing for a column it has no use for. Serialized as JSON, roughly a few
  hundred bytes per MOVE row for the object's headers and any user metadata — the same fields `moveOne`
  already reads for the live check, just persisted instead of discarded once the delete has run.
- **The stored revision is rendered to a `Map<String, String>`, not `ObjectMeta#rawMetadata`'s own
  `Map<String, Object>`, so JSON round-trips it exactly.** An untyped JSON round trip cannot tell a
  stored `Date` or `Long` apart from a stored string, so comparing a freshly-read `ObjectMeta` against
  one rebuilt from storage would either compare unlike types or need `sameRevision` itself weakened —
  both of which reopen exactly the hole a named-field comparison already reopened once, per the
  revision-check rule below. `TransferRunner#stringifyRawMetadata` renders every header to its string
  form before storage, and the same rendering is applied to a fresh HEAD before the two are ever
  compared, so `sameRevision` sees the identical representation on both sides regardless of which one
  came from storage. `Last-Modified` alone renders to its epoch millis rather than `Date#toString`,
  since `ObjectMeta#lastModified()`'s own `instanceof Date` check is what `sameRevision` calls to
  decide the stored side is confirmed at all; `TransferRunner#widenForComparison` parses it back into
  a real `Date` before either `ObjectMeta` reaches `sameRevision`, on both the decoded baseline and the
  freshly stringified live HEAD alike.
- **The read of prior successes, which the retry skip, the missing-key resolution and the
  resumed-delete check above rely on, must happen before
  anything seeds a missing-key record or runs a batch replace.** `TransferRunner#run` calls
  `priorSuccesses` immediately after enumeration and before `recordTotals` or `moveAll` see the
  result, so both already know which requested-but-missing keys this job moved itself before either
  can act on them. Reordering this after either would report a key this job already moved as missing: `moveAll`'s
  missing-key seeding used to run first, and the batch flush's unconditional
  `deleteByJobIdAndSourceKeyIn`-then-insert would delete the earlier attempt's `SUCCEEDED` row for that
  key before anything ever read it back.
- The read itself (`TransferJobObjectRepository#findSucceededByJobId`) is one query per run, projected
  to `PriorSuccess` — source key, bytes, server-side flag and the stored revision — never a
  `TransferJobObject` entity per row. Do not read it as free because enumeration is bigger: on a
  retried MOVE the two trade places. The keys already moved are exactly the ones the listing no
  longer returns, so late in a large job `found` is nearly empty while this map holds almost every
  key — at the 100,000 ceiling, with each MOVE row's revision string running a few hundred bytes,
  that is tens of megabytes resident for the whole run, per concurrent job. Bounded by the same
  ceiling as enumeration, so not a correctness problem, but size a worker for both at once rather
  than for whichever is larger. COPY rows carry no revision string, so a COPY job's map pays only
  the three plain fields.
- **`resolvedMissing` is derived the same way for COPY and MOVE alike: every `priorSuccesses` key
  absent from this attempt's own enumeration, never `EnumeratedObjects#missingKeys`.** `missingKeys`
  is populated only for a keyed job — a prefix job's listing has no such thing as a key it expected
  but did not find, since it never named any keys up front — so keying COPY's derivation off it, as
  an earlier version of this code did, left a prefix COPY retry unable to find a key its own earlier
  attempt had already succeeded on: the source gone (deleted by the user, or a lifecycle rule, after
  a worker recorded the copy and then crashed) reported as "0 of 0" rather than crediting the bytes
  this job genuinely copied. Comparing against the enumerated keys instead works for a keyed job too
  — a wanted-but-not-found key with a prior success is, by construction, absent from what a keyed
  job's enumeration actually matched — so one derivation now covers both shapes of job and both
  modes; only the *crediting* below still branches on mode.
- A MOVE with a `resolvedMissing` key does not credit it in `recordTotals` the way COPY does:
  COPY never deletes a source, so an earlier success is the whole story and is credited immediately,
  but a MOVE's row proves only that the copy landed, not that its delete did too. `recordTotals`
  deliberately leaves a MOVE's `resolvedMissing` entries off every counter, and `moveAll` runs them
  through the same `resumeInterruptedDelete` a found-and-already-succeeded key uses, crediting or
  failing each one only once its source's live state is actually known.
- MOVE re-verifies both ownership and the source object's identity immediately before the delete,
  not only at the top of the object loop (`moveOne`). A single copy or multipart completion can block
  past `heartbeatTimeout`, so by the time it returns this worker may already have lost the job or been
  told to cancel; the recheck stops it from deleting anyway. Separately, `moveOne` captures the
  source's metadata before the copy starts and re-reads it right before the delete — another client
  writing to the source key in between would otherwise mean deleting content this transfer never
  actually copied anywhere. **The comparison is every header the HEAD reported plus the user
  metadata, not a chosen few**, and a difference anywhere in it, or a HEAD that fails on either read,
  counts as an unconfirmed change rather than "probably fine": the delete is refused and the object
  fails. ETag and last-modified alone are not enough, which is why the rule is "all of it". A
  metadata-only replacement (another client's `replaceObjectMetadata` self-copy) leaves the payload,
  and so the ETag, untouched; last-modified usually moves, but it has one-second resolution, so a
  replacement landing in the same second as the object's previous write does not move that either.
  Narrowing this back to a named list of fields reopens that hole for whichever field the list
  leaves out — it has already been narrowed and widened twice. Storage class stays out deliberately:
  a lifecycle transition changes it with nobody touching the object.
- `statusAction`'s `CONTINUE` requires `workerId` **and** `attempt` to still match this worker's own
  claim (`TransferJobRepository#findOwnershipById`), not status alone. The reaper can reassign a job
  to a second worker while the first is still mid-copy; the row reads `RUNNING` again immediately,
  under the new claim. A worker that only checked status would read that bare `RUNNING` as "keep
  going" and, on a MOVE, delete a source that by then belongs to someone else's attempt. A row this
  worker no longer owns is always `STOP`, whatever its status says — including `CANCELLING`, which is
  the new owner's to act on.
- A multipart copy pins every part to the source's ETag as read once before the first part
  (`ObjectMover#multipart`), passed unchanged to every `uploadPartCopy`
  (`x-amz-copy-source-if-match`) and ranged `getObjectRange` (`If-Match`) call for that object, on
  both COPY and MOVE. Without this, `uploadPartCopy` and the streamed ranged read each independently
  read whatever is current when their part runs: a source overwritten mid-transfer hands two parts of
  the same object back from two different revisions, which still assemble into one destination object
  with no error at all — corruption, not a failure, and ordinary concurrent use triggers it. The
  provider's own precondition now fails whichever part reads the changed source next, which the
  existing abort-and-rethrow path turns into a failed object with the upload cleaned up. The
  single-call server-side `copyObject` pins the same way, to the ETag the storage-class HEAD (see
  below) already reads before it runs: passed as `copySourceIfMatch`, so the provider itself refuses
  the copy if the source changed between that HEAD and the call. Before that HEAD existed this call
  read metadata and bytes in one request and had nothing for a second read to disagree with; adding
  the HEAD reopened exactly the gap the pin now closes.
- `streamWhole` — the single-PUT path for a small cross-connection object — pins its one read the same
  way, to `meta.eTag()`, even though it reads the source exactly once. The risk there is not two reads
  of the body disagreeing with each other; it is that read disagreeing with the metadata HEAD (`meta`)
  taken just before it, which supplies the attributes the multipart paths also carry. Unpinned, a
  replacement landing between that HEAD and the GET would write the new bytes and
  length under the old attributes — a hybrid object, part one revision and part another, that no
  single request failed on. Pinning the GET makes the provider refuse it outright on a mismatch,
  which surfaces as a failed object instead of a silently wrong one.
- **Which path `ObjectMover#copy` takes at all — single-shot server-side, single-PUT cross-connection,
  or multipart — is decided from `meta.contentLength()`, never from `ObjectCopy.size()`.** The same
  HEAD that reads the storage class to carry (see above) already has a current size in hand, so
  the cutoff comparisons use it, falling back to the enumerated `ObjectCopy.size()` only when the
  backend reports none. Deciding from the enumerated figure instead — which can be hours stale on a
  large job — let an object that grew past a cutoff after being listed still take the path sized for
  the smaller figure: past `serverSideCopyLimitBytes` (1 GiB), a single-shot `copyObject` running long
  enough to risk the timeout budget that cutoff exists to protect; past S3's own 5 GiB `CopyObject`
  ceiling, failing outright when the multipart path would have handled it without issue. `multipart`
  itself already read the current size this way for its own ranging (below); `currentSizeOf` is the
  one place both now share, so the two cannot drift apart again.
- The ranges a multipart copy walks come from `meta.contentLength()` — the same HEAD that captured
  the pinned ETag — never from `ObjectCopy.size()`, which is the size `TransferRunner` saw at
  enumeration and can already be stale by the time that HEAD runs. Pinning identity is not pinning if
  the size that identity's conditioning covers still comes from somewhere else: a source enlarged
  between enumeration and the HEAD identifies a revision every conditional part happily reads from
  (they all fall well within the larger object), so ranging over the stale, shorter size would still
  publish a truncated destination with no error at all — and on a MOVE, the pre-delete recheck
  observes the same later revision on both sides and deletes the complete source out from under the
  truncated copy. A disagreement between the two sizes is not treated as a failure: the pinned
  revision is transferred in full, whatever size it turns out to be, since that is the whole point of
  pinning to an identity rather than a size. Progress counters (`bytesDone`, `bytesTotal`,
  `serverSideBytes`) still add the enumerated size, not this HEAD's — deliberately: `bytesTotal` is
  fixed from enumeration for every object, so re-deriving one object's contribution from a
  later-checked value would make `bytesDone` drift from what it is a fraction of, for no benefit to a
  progress percentage.
- Multipart part size grows with the object (`partSizeFor`) so an upload never needs more parts than
  `MultipartRules.MAX_PART_NUMBER` (10,000), but the ceiling it grows to differs by path. The streamed
  path (`streamOnePart`) reads a part into a `byte[]`, so its ceiling is
  `TransferProperties.maxPartSizeBytes` (64 MiB by default) — a heap bound, not just a cast-limit
  problem — putting the streamed path's per-object ceiling at 625 GiB (64 MiB × 10,000 parts). The
  server-side path (`uploadPartCopy`) buffers nothing, so it is bounded only by S3's own per-part
  maximum, `MultipartRules.MAXIMUM_PART_BYTES` (5 GiB), reaching about 48.8 TiB per object. An object
  too large even at its own path's max part size is refused outright rather than growing the part
  size further; the refusal message names which path's limit it hit, since the two ceilings no longer
  agree.
- `V2StorageGateway.uploadPart` wraps its `byte[]` in `RequestBody.fromInputStream`, never
  `RequestBody.fromBytes`. `fromBytes` defensively clones the array and holds the clone for the
  whole upload, which would double peak memory per in-flight part on top of the ceiling above, for no
  benefit — the caller builds this buffer fresh per part and never reuses it.
- `TransferDto.percentComplete` divides before it multiplies (`done / total * 100` as a `double`),
  never `done * 100 / total` as a `long`. The naive order overflows a `long` once `done` passes
  roughly 92 PB — reachable within the 100,000-object enumeration ceiling on the server-side path,
  which buffers nothing per object — and silently reports a negative percentage.
- Every path but the server-side `copyObject` writes a new object, and every one of them now carries
  the source's content type, user metadata, content-encoding, content-language, cache-control and
  content-disposition the same way, through `ObjectMover#attributesOf`
  and the `ObjectAttributes` overload of `StorageGateway#putObject`. That single-PUT overload used to
  be the odd one out: the small-object stream for a cross-connection move (`streamWhole`) called the
  bare `putObject(bucket, key, content, contentType, length)`, which has no metadata parameter, and
  silently dropped a source object's `x-amz-meta-*` values with no error either way. It now builds the
  same `ObjectAttributes` the multipart paths always used. The two `putObject` overloads still differ
  by more than a metadata parameter: a `null` content type resolves to either one, so a caller meaning
  "no attributes" must cast it, `(String) null`, to pick the narrower overload — see the seed data in
  `S3CopyObjectsIT`.
- **The `ObjectAttributes` overload of `putObject` now shares the bare overload's own 5 GB single-PUT
  ceiling and multipart fallback, and carries the same long-running timeout override.** It used to
  have neither: a `contentLength` past `V2StorageGateway.PART_SIZE_BYTES` (16 MiB) went straight to a
  single `PutObjectRequest` regardless of size, which S3 rejects outright past 5 GB. Bounded in
  practice only because `streamWhole` — this overload's one caller — is itself gated at
  `partSizeBytes` (16 MiB by default), which happened to match; a differently configured
  `partSizeBytes`, or the current-size cutoff fix above choosing this path for a source that grew
  between enumeration and the copy, could each independently put an object here larger than the
  internal constant expects.
  `V2StorageGateway#putMultipart` now takes the full `ObjectAttributes`, not just a bare content type,
  so the fallback carries every field `createMultipartUpload`'s own gateway method already does —
  content type, encoding, language, cache control, disposition, user metadata and storage class —
  rather than silently dropping them, which a fallback keyed only on content type would have done.
- **A same-connection write now carries the source's storage class to the destination; a
  cross-connection one never does.** `ObjectMover` reads the source's metadata before
  branching and passes `meta.storageClass()` through only on the routes that stay on one connection:
  the server-side `copyObject` (its new overload) and the server-side `uploadPartCopy` multipart path
  (via the `storageClass` field `ObjectAttributes` gained). The streamed single-PUT and streamed
  multipart routes — `!serverSideEligible`, meaning a different connection and possibly a different
  provider — build their `ObjectAttributes` with `storageClass` forced to `null` regardless of what
  the source reports. **This split is deliberate and load-bearing, not an oversight to "complete"
  later:** the two routes run only when source and destination are the *same* connection, so
  carrying a class there is inherently safe — the destination is the same provider, the same class
  vocabulary. The streamed routes are the ones that can cross providers, where a source's class name
  may mean nothing, or something else, on the destination; sending it there turned a working MOVE
  that silently demoted the class (the original bug) into one that fails every object outright the
  moment the destination does not recognize the string — a strictly worse outcome for the common
  case of moving data between different providers. Demotion on a cross-connection MOVE therefore
  remains a real, known limitation after this fix, accepted because guessing at a class vocabulary
  this app has no data on is worse than a class this app cannot express.

  Reading the metadata at all costs one HEAD the same-connection `copyObject` branch used to skip
  entirely for a COPY job. A MOVE pays nothing extra for it: `TransferRunner#moveOne` already HEADs
  the source into `sourceBeforeCopy` for its own pre-delete check, and passes that same `ObjectMeta`
  into `ObjectMover#copy` (its `knownSourceMeta` parameter) instead of letting `copy` read it a second
  time. `copy`'s own checkpoint flush (`blockingCallFinished`) right after `abandonIfResuming` is
  conditional on that call having actually attempted an abort (`resumeFrom != null`) rather than
  firing unconditionally — the common case is no stale checkpoint at all, where an unconditional call
  would be a wasted ownership SELECT plus progress UPDATE with no blocking provider call behind it to
  justify one.

  When the destination rejects a same-connection class outright — a provider that does not implement
  it, or a class that does not exist there — the object fails with the provider's own error, the same
  as any other write failure; nothing here falls back to a default silently, which was the
  original bug. `ObjectMover`'s own checkpoint-resume comparison now also requires the storage class to
  match before continuing a paused upload, deliberately: parts already sent are tied to the class
  `createMultipartUpload` opened with, so a class moved by a lifecycle transition between attempts
  means starting a fresh upload, not completing the old one under a class the source no longer has.
  This is a different question from `sameRevision`'s pre-delete check below, which still excludes
  storage class on purpose — that check asks whether it is safe to delete the source, and a lifecycle
  transition alone should not block a delete nobody's edit caused.

  **A checkpoint written before this deploys has no storage class in its stored `ObjectAttributes`.**
  The first attempt to resume it after deploy computes a fresh, non-null class for a same-connection
  object and finds it does not match the stored `null`, so the checkpoint is discarded and that
  upload restarts from part one — bounded and one-time per in-flight upload, but a real cost for a
  paused multi-terabyte same-connection upload from a non-`STANDARD` source that happens to be open
  exactly at deploy.
- Heartbeats and cancel checks are both time-gated (`TransferRunner.TimeGate`), never a count of
  objects or parts — with one deliberate exception, the per-part checkpoint write itself, covered
  below. The loop's only heartbeat used to be a flush every 25 objects, and the multipart per-part
  callback was the only thing that could ever fire between two flushes — an object moved by a single
  server-side `copyObject`, or a single small streamed `putObject`, produced no heartbeat at all in
  between. Ten 3 GiB server-side copies is roughly twenty minutes of silence against the default
  5-minute `heartbeatTimeout`: long enough for the reaper to requeue a still-healthy worker and hand
  the job to a second one, with both then racing a delete against a read on a MOVE. The per-part
  checkpoint write (`RunnerCheckpoint#partCompleted`) still shares the object loop's own heartbeat
  gate for its batch flush of finished-object rows, so whichever boundary — object or part — next
  crosses the interval is the one that flushes that batch; a fixed part count would still be wrong on
  its own, since part size grows with the object and a 5 TiB object's parts (grown to stay under S3's
  10,000-part ceiling) can each represent gigabytes.
- **`TransferRunner#workerGateway` no longer builds a fresh `S3Client` per call.**
  `S3ClientProvider` caches and reuses the client for a given connection, endpoint and
  `ClientTimeouts`, so a worker that runs for days no longer accumulates one client (and its
  connection pool) per job. See `docs/design-notes/secrets-and-storage.md` for the cache itself;
  what matters here is that the rule below — the worker's own `ClientTimeouts`, distinct from the
  API's — is exactly what keeps the worker's cached client from ever being the one an API request
  gets for the same connection, or the reverse. A job's own two gateways (`source`/`destination` in
  `TransferRunner#run`) are held for the whole job, sometimes hours, but the client behind them is
  leased fresh per call and released the moment it returns — never pinned to the gateway for the
  job's lifetime — which is what lets the cache evict and close an idle client at any point without
  ever racing a part upload or a copy already in flight. A job that outlives an eviction of its own
  connection's entry simply leases the client rebuilt in its place on the next call; nothing in this
  class needs to know that happened.
- **The worker's gateway carries its own, wider `S3ClientProvider.ClientTimeouts`, derived from
  `heartbeatTimeout`, never `ClientTimeouts.API`.** Every other caller of `S3ClientProvider`
  — REST, MCP, connection tests — does short calls (presigning is local except for resolving an AWS
  bucket's region, which still issues `GetBucketLocation`/`HeadBucket`; HEAD, list, CORS; the
  kilobyte-scale MCP reads/writes) and gets the fixed, short `API` bound, so a hung admin call fails
  fast rather than tying up a request thread. Two of those API calls are a deliberate exception —
  see `ClientTimeouts.API_LONG_RUNNING_CALL` below. The worker moves bytes: a `partSizeBytes` part
  or a `serverSideCopyLimitBytes` `copyObject` can legitimately run for seconds to tens of seconds,
  so the API's short bound would fail ordinary transfers outright. `TransferRunner#workerGateway` is
  the one place this worker builds a gateway, and it always passes `TransferProperties#apiCallTimeout()`
  / `#apiCallAttemptTimeout()` explicitly — reaching for the bare `getStorageGateway(connection,
  bucket)` overload instead would silently fall back to the API's much shorter bound and start
  failing legitimate multipart parts and copies.

  `apiCallAttemptTimeout` (one HTTP attempt) is a quarter of `heartbeatTimeout`, and `apiCallTimeout`
  (the call as a whole, retries included) is half of it — both expressed as multiples of the same
  quarter the progress heartbeat and cancel-check cadence already fire on
  (`TransferProperties.HEARTBEAT_FRACTION`), so the SDK bound and the job's own liveness cadence
  cannot drift apart, and deliberately at most half of `apiCallTimeout`: an attempt-timeout failure
  is retried by the SDK, and a retry cut to less than half the overall budget is close to useless —
  it only ever has time left to repeat the same kind of stall the first attempt just hit. At the
  5-minute default this is 75s per attempt and 150s overall.

  **`apiCallTimeout` alone does not guarantee this worker's own failure beats the reaper — an
  unconditional heartbeat write immediately before the one unchecked call in each risky path does
  the rest, and both together are what actually closes the gap.** The naive argument — "leave one
  quarter of `heartbeatTimeout` unused by `apiCallTimeout`, so even a heartbeat that was already
  stale by that much still has room" — assumes exactly one blocking call happens between two
  heartbeat writes. That is false on the MOVE path: `moveOne` reads the source's metadata (a HEAD)
  *before* calling `mover.copy`, and neither that HEAD nor `mover.copy`'s own first blocking call
  (another HEAD, then a single-shot `copyObject`/`streamWhole`, or `createMultipartUpload` before
  its first part ever checkpoints itself) writes a heartbeat of its own. Worked example at defaults
  (`heartbeatTimeout` 300s, gate interval 75s, `apiCallTimeout` 225s under the three-quarters
  formula this replaced): the last heartbeat write lands at H; the gate is not yet due at H+70; the
  pre-copy HEAD takes 40s against a throttling provider, returning at H+110; `copyObject` starts
  there and stalls, so the SDK aborts it at H+110+225 = H+335 — after the reaper's own H+300
  cutoff. That is the unbounded stall again, in a state the arithmetic alone made look closed. Multipart
  parts already avoid this: `RunnerCheckpoint#partCompleted` (and `#uploadStarted`) call
  `flushProgress` unconditionally, on every part, not gated by the object loop's own `TimeGate` — so
  once a multipart upload has checkpointed its first part, every later call is preceded by a fresh
  write. The gap is only the calls before that first checkpoint, and the equivalent gap on the
  delete side: `moveOne` writes its `succeededRecord` (via `flushOne`) immediately before its own
  delete, but `resumeInterruptedDelete` — the path a resumed or already-`SUCCEEDED` MOVE takes —
  has no row of its own to write there, since the existing row already says everything it needs to.

  `moveOne` and `resumeInterruptedDelete` each force an unconditional `flushProgress` write
  immediately before the one call in their path that is not already checkpointed — right before
  `mover.copy` in `moveOne`, and right before the delete in `resumeInterruptedDelete`, outside its
  `try` so a lost claim propagates as one rather than being read as "the delete failed". That reduces
  the staleness a risky call can begin with to (near) zero, so its own `apiCallTimeout` is what
  determines how stale `heartbeatAt` gets before the call fails on its own — comfortably under
  `heartbeatTimeout` at half of it, with the other half genuinely spare. Re-running the worked
  example with this in place: the flush right before `copyObject` resets `heartbeatAt` to H+110
  regardless of how long the preceding HEAD took, so the call's own 150s (`apiCallTimeout` under the
  new, halved formula) carries it to at most H+260 before the SDK aborts it — before the reaper's
  H+410 cutoff (300s from the fresh H+110 write), with 150s to spare. This bound and that write
  together are what close the gap; neither alone is enough, and neither is documented as sufficient
  on its own anywhere in this file.

  **`ClientTimeouts.API_LONG_RUNNING_CALL` is the API-role exception, applied per request rather
  than at the client level, to `copyObject`, `replaceObjectMetadata`'s self-copy,
  `completeMultipartUpload`, `putObject` (its own internal multipart fallback included) and
  `uploadPartCopy`.** A same-connection `POST /api/s3/object/copy` or
  the MCP prefix-copy tool reaches `gw.copyObject` on objects up to S3's own 5 GiB `CopyObject`
  ceiling, and a browser-driven multipart upload's `completeMultipartUpload` can be assembling up to
  10,000 parts; a file uploaded through the API directly falls back to `putObject`'s own internal
  multipart driver, sending 16 MiB parts from this process rather than the browser — all of them
  routinely exceed `ClientTimeouts.API`'s bound even when nothing is wrong, and S3's whitespace
  keep-alive on these calls does nothing for an SDK-side timer built on wall-clock time.
  `uploadPartCopy` is the same shape of call — a server-side copy of up to 5 GiB entirely on the
  provider's own time — and belongs in this set for the same reason, whether or not a request-serving
  caller reaches it today: the transfer worker is the only caller today, but the override costs
  nothing when unused and its absence would be a silent trap for the first REST or MCP caller that
  does start using it. Never applied on the transfer worker's own gateway (`V2StorageGateway`'s
  `longRunningCallTimeouts` is `null` there): the worker's client-level bound already governs these
  same calls for reasons tied to `heartbeatTimeout`, and layering a wider per-request override on top
  would reopen the exact race the call timeout closes.

  A timeout surfaces the same way any other `SdkClientException` already does — `translated()` turns
  it into a `Kind.CLIENT` `StorageException` carrying the SDK's own readable message ("Client
  execution did not complete before the specified timeout configuration: N millis"), which the
  existing per-object catch in `moveAll`/`moveOne` records as a normal failed object, not as
  something indistinguishable from a lost claim or a cancel. A `completeMultipartUpload` that times
  out client-side can still have landed at the provider — the SDK gives up waiting, it does not know
  whether the request was ever received — so a later attempt's own `ListParts` can find `NoSuchUpload`
  for an upload that actually completed, which `ObjectMover#resumeIfPossible` already treats as "no
  longer open; start fresh", re-copying the whole object rather than discovering it already finished.
  That is a real, if rare, added cost of bounding this call at all, worth naming rather than hiding.
- The heartbeat gate and the cancel gate are two separate `TimeGate`s, not one doing both jobs, and
  they must never be merged. The heartbeat gate fires once per quarter of `heartbeatTimeout` (75
  seconds by default) — far too slow a cadence for a user waiting on a cancel. The cancel gate fires
  on its own fixed two-second interval (`CANCEL_CHECK_INTERVAL`), checked at the object loop's top and
  enumeration's page boundary: a per-object round trip to the database is pure overhead on a job with
  many small objects, and two seconds is still short enough not to meaningfully delay a cancel on a
  job with a few huge ones. A huge object's own parts no longer share this gate, or any gate, at all:
  every completed part's own checkpoint write is itself a fenced, ownership-checked call, so a
  cancel or a lost claim mid-multipart is caught on the very next part — tighter than the two-second
  gate this used to share with the object loop, not merely as tight.
- `streamOnePart` never sneaky-throws, and aborts rather than closes a failed read. An `IOException`
  escaping it would slip past `multipart()`'s `catch (RuntimeException)`, skip the abort, and strand
  an upload the provider keeps billing for. And `StoredObjectContent.close()` drains whatever is left
  of the body to keep the connection poolable — on a connection that just died mid-part that is
  pointless and slow, so a failed read calls `content.abort()` instead.
- **Any write built from a job read outside that write's own transaction is a conditional update
  targeted at the columns that changed, never a whole-row `repository.save`.** The entity goes
  detached the moment its own read transaction closes, so nothing refreshes it afterwards; a plain
  save carries whatever it still remembers — a stale status, stale counters — back over whatever
  changed that row in the meantime, silently undoing the change. This exact shape hit six call sites
  before it became a rule: the runner's progress flush, the reaper, both branches of
  `TransferService#cancel`, the save right after enumeration, and the terminal `finalise` — all
  below. Treat any new write path the same way from the start.
- Progress writes (`TransferJobRepository#recordProgress`) and the totals write right after
  enumeration (`#recordTotals`) both match `workerId`, `attempt` **and** `status = RUNNING`, never a
  whole-row `repository.save(job)`, and both return the row count. `TransferRunner` holds its `job`
  unrefreshed for the whole run, so a whole-row save on a mid-run flush would carry a stale,
  in-memory `RUNNING` back over a `CANCELLING` the control plane set in between. The `workerId`/
  `attempt` match exists because the reaper's `requeueIfUnchanged` clears `workerId` and raises
  `attempt` on a job it takes back from a worker that stopped reporting, and a second worker's claim
  then sets a new `workerId` on that raised attempt — a stale first worker's write must not match
  that row any more, or it would overwrite the new attempt's counters and refresh `heartbeatAt` so
  the new attempt looks alive while the stale worker is the one still writing. The `status = RUNNING`
  match exists separately: once the reaper has settled a stale `CANCELLING` job to `CANCELLED`, the
  same stalled worker's `workerId`/`attempt` still match, so without this it would keep reporting
  progress — and, on a MOVE, keep deleting sources — on a job the API already reports finished.
  **Zero rows means this worker no longer owns a `RUNNING` row, for either reason, and it stops
  immediately: no further `ObjectMover` or `deleteObject` call, and no finalising** — the row belongs
  to someone else, or is already settled, and there is nothing left for this worker to do with it.
  `recordTotals` also resets `objectsDone`, `objectsFailed`, `bytesDone`, `serverSideBytes` and
  `errorText` to zero/null — every attempt re-enumerates and recounts from scratch, so without the
  reset a retry that succeeds everywhere still reports `PARTIAL` with a stale error message and bytes
  double-counted from the earlier attempt.
- Enumeration heartbeats through the same fenced `recordTotals` write at every page boundary where
  another page is still coming (skipped on the last page, since the caller's own totals write right
  after `enumerate` returns would otherwise repeat it), and checks for a pending cancel there too, on
  the two-second cancel gate. Without the heartbeat, a prefix large or throttled enough to outlast
  `heartbeatTimeout` on its own gets its worker reaped mid-listing — and since every attempt restarts
  enumeration from the first page, the job would use up its attempts and fail without ever
  transferring a single object. Without the separate cancel check,
  refreshing `heartbeatAt` at each page is exactly what stops the reaper from ever settling a
  `CANCELLING` job while the listing looks healthy, so a cancel requested during a long listing would
  otherwise wait for every remaining page.
- The runner reads the job's status as one of three actions, never a binary "is it CANCELLING"
  (`TransferRunner.StatusAction`: `CONTINUE`, `CANCEL`, `STOP`) — checked at the object loop's top,
  the per-part callback, enumeration's page boundary, and wherever a fenced write above returns zero
  rows. `CANCEL` means finalise as `CANCELLED`; `STOP` means everything else abnormal — a terminal
  status the reaper or a newer attempt already wrote, or a row that can't even be read — and is
  treated exactly like a lost claim, never as license to continue. The old check asked only "is it
  CANCELLING" and read anything else, `CANCELLED` included, as "carry on"; that let a worker whose
  `CANCELLING` job the reaper had since settled to `CANCELLED` keep copying, and on a MOVE keep
  deleting sources, after the job was already finished.
- The terminal write goes through `TransferJobRepository#finalizeIfOwned`, never `save`, conditioned
  on `workerId`, `attempt` **and** `status = RUNNING` all still matching. The `workerId`/`attempt`
  guard is the same one described above; the `status = RUNNING` guard exists because a cancel can
  land after this worker's last check — say, while its final object is still copying — and without it
  this write would replace `CANCELLING` with this worker's own outcome. Zero rows here means either
  race, and the two are told apart by re-reading the status: `CANCELLING` routes to the fallback
  write, `TransferJobRepository#finalizeCancelledIfOwned`, which is keyed the same way but requires
  `status = CANCELLING` and always writes `CANCELLED`; anything else means this worker no longer owns
  the job at all, and there is nothing left to do but log it.
- **`transfer_job_objects` (`V021`) is one row per object as the worker finishes it — copied or
  failed — unique on `(job_id, source_key)`.** A requeued job can still reprocess a key it failed
  before (the retry skip only ever applies to a `SUCCEEDED` row — see above), so the same key can
  finish more than once across attempts; the unique constraint is what makes a retry's row *replace*
  the earlier one rather than duplicate it or fail the job outright. That replacement write itself
  still never reads the row back to decide it: every flush deletes whatever is there for the keys it
  is about to write (`TransferJobObjectRepository#deleteByJobIdAndSourceKeyIn`) and inserts the fresh
  batch unconditionally, which needs no read this write's own transaction would otherwise have to
  trust — see the fenced-write rule above. `priorSuccesses` does read this table, but earlier and
  separately: before `moveAll` decides whether to reprocess a key at all, never as part of writing a
  key's outcome once that decision is made. Rows carry an `ON DELETE CASCADE` foreign
  key to `transfer_jobs`, the one table in this schema that does, because unlike a `connection_shares`
  row these rows have no meaning once their job is gone.
- A row has no `attempt` column, so it cannot say which attempt produced it — decided deliberately,
  not an oversight. Adding the column alone would not fix the sharper problem it might look like it
  fixes: replace-on-retry erases an earlier attempt's `SUCCEEDED` row when a later attempt fails the
  same key, since the unique constraint is `(job_id, source_key)` specifically so a retry's row
  replaces rather than duplicates one left over from a previous attempt. The retry skip closes
  most of that gap without needing the column: `moveOne` never runs for a key `priorSuccesses` already
  contains, so nothing in this class re-copies over a `SUCCEEDED` row's evidence, or turns a COPY's
  `SUCCEEDED` row into `FAILED`, on a later attempt of the same job. A MOVE's `SUCCEEDED` row is the
  one deliberate exception: `resumeInterruptedDelete` can still replace it with `FAILED` when the
  source no longer matches the revision that row recorded — a real, current-attempt finding, not a
  guess, and exactly what the row should say once that is known. It still replaces for a plain
  `FAILED` row too: a key that failed once and fails again on retry replaces its row with an
  identical-looking `FAILED` row, with nothing distinguishing the two attempts.

  **The invariant a future editor must preserve: a `SUCCEEDED` row is only ever replaced when
  something has been established about it.** That is `SourceUnfitForDeleteException` alone — the
  source is not the object this job copied, or nothing records what that object was. Every other
  failure on that path proves nothing about the object: a refused HEAD, a dropped connection, a
  provider returning 503 to the existence check. Replacing the row on those discards the only record
  that the object moved, and once the source is gone that record cannot be re-derived from anywhere
  — the retry calls the key missing and reports it so permanently. So those failures fail the
  object and leave the row alone. Any new path that reprocesses a key already in `priorSuccesses`
  has to keep that distinction.
- `TransferJobObject` declares the `(job_id, source_key)` unique constraint itself
  (`@Table(uniqueConstraints = ...)`), not only `V021`. Hibernate `validate` ignores unique
  constraints on prod, so this changes nothing there — but the H2 unit tier generates its schema from
  the entity, not from `V021`, so without it H2 has no unique index to violate and cannot reproduce a
  collision at all; only a real-Postgres IT can.
- `GET /{id}/objects`' two queries share one `Sort` (`finishedAt DESC, id`) whether or not `outcome`
  filters them, so `V021` carries two indexes shaped to match: `(job_id, finished_at DESC, id)` for the
  unfiltered default, `(job_id, outcome, finished_at DESC, id)` for the filtered one. A single index
  with `outcome` sitting between the equality column and the sort columns cannot serve the unfiltered
  query — the columns after whatever a query filters on have to line up with its `ORDER BY` for the
  index to serve the sort directly, and `outcome` isn't filtered in the default case.
- A missing requested key's row does not get its `finishedAt` at the moment `moveAll` discovers it —
  that is before a single real object has even been attempted, so on a job that runs long enough to
  move anything afterward, sorting by `finished_at DESC` would bury it under every real outcome that
  follows. `TransferRunner#stampPending` gives it a timestamp only when `flushBatch` actually writes
  it, keeping it near the top of a keyed job's failure list — where a caller asking "what failed" needs
  to see it, since they named that key specifically.
- **Object rows are batched in memory and flushed at the same cadence as the job's own progress
  heartbeat, in the same database transaction as that heartbeat's fenced write, capped at
  `MAX_PENDING_OBJECTS` (1,000) as well as by time** — `TransferRunner#flushBatch`, wrapping
  `TransactionTemplate.execute` around both the object-row delete-and-insert and whichever of
  `recordProgress`, `finalizeIfOwned` or `finalizeCancelledIfOwned` the caller is making. A job may
  move up to 100,000 objects, so a round trip per object is a real cost on small files; flushing only
  as often as the heartbeat already fires keeps that cost bounded without changing the heartbeat's own
  cadence. A crash between two flushes loses at most that interval's rows — no worse than it already
  loses that interval's counters — and a retried job re-derives and rewrites every row regardless. The
  row-count cap exists independently of the time gate: `deleteByJobIdAndSourceKeyIn` binds one
  parameter per pending key, PostgreSQL refuses a statement past 65,535 of them, and a fast worker
  moving many small objects can fill a batch that large well inside one `heartbeatTimeout` interval.
  The single transaction is what lets a batch that fails its ownership fence (`fencedWrite` returning
  zero rows) roll back whole, object rows included, through `TransactionStatus#setRollbackOnly`,
  rather than leaving rows behind for a job this worker no longer owns. A `DataAccessException` from
  the object-row write itself — not the ownership fence, the write throwing outright — is caught
  inside `flushBatch` and never allowed to reach `run()`'s own `catch (RuntimeException)`: recording
  what happened must not be able to change what happened, so a batch that fails to persist logs a
  warning, leaves `pending` untouched for the next flush to retry, and still makes the fenced write on
  its own, in a fresh transaction — the job's real status and counters are never sacrificed to a
  row-recording problem. `pending` entries that make it into a rolled-back attempt have their
  `GenerationType.UUID` id reset to `null` afterward; left alone, a retried `saveAll` would see a
  non-null id already assigned to what is really still a brand-new row and take the `merge()` branch,
  adding a needless SELECT per row on a path that is already a retry. `saveAll` batching the JDBC
  round trips at all — rather than one per row regardless of batch size — needs
  `hibernate.jdbc.batch_size` set (`application.properties`), which no entity in this codebase had
  needed before; every other `@GeneratedValue(strategy = GenerationType.UUID)` entity is
  batch-compatible the same way `TransferJobObject` is, so this is a global setting, not one scoped to
  transfers.
- **On MOVE, the object's row is written before `deleteObject`, fenced the same way a batch flush is
  fenced, but as its own single-row flush rather than added to the batch** (`TransferRunner#flushOne`,
  called from `moveOne` immediately after the pre-delete revision check and before the delete call).
  The delete is the one irreversible act in this whole system, so its record has to be durable before
  it happens, not up to a heartbeat interval afterwards — batching the write, as COPY does, would mean
  a crash between flushes loses exactly the rows whose source objects are already gone, with no way to
  tell which those were. This costs one extra round trip per object on a path already doing a copy,
  two HEADs and a delete, and it deliberately gives up batching on MOVE: correctness of the destructive
  path wins over throughput here. COPY keeps batching — losing an interval of unflushed rows there only
  costs a re-copy on retry, never data no longer recoverable from the source. The single-row flush uses
  its own throwaway list, never `moveAll`'s shared `pending`: on the failure path (the fence lost, or a
  bookkeeping error), the record must not linger anywhere a later, unrelated flush could replay it as
  though the delete had already happened. If the fence is lost here, `moveOne` throws before
  `deleteObject` ever runs, so a claim this worker no longer holds can delete nothing.
- **A worker that discovers it is genuinely `STOP` — not merely told to `CANCEL` — discards its
  pending object-row batch rather than flushing it.** `moveAll`'s cancel-gate `STOP` branch and the
  `LostOwnershipException` catches return through `stopped(job)` without calling `flushBatch` at all;
  `handleUnownedFinalise`'s fallthrough (the job belongs to a new attempt entirely, not merely
  `CANCELLING`) does the same. This mirrors "no further `ObjectMover` or `deleteObject` call" above,
  extended to object-row writes: once a worker knows for certain it no longer owns the job, it makes no
  further write of any kind against it, pending object rows included. A worker that is merely told
  `CANCEL` still owns the job and still flushes — those objects really were moved before the cancel was
  noticed, and the flush lands in the same transaction as the `CANCELLED` finalize.
- **A job may start at most `transfer.worker.max-attempts` times (10).** When its worker stops
  reporting on the last of them, `TransferWorker#requeueStale` ends it instead of queueing it again:
  `PARTIAL` if any attempt recorded a `SUCCEEDED` object, else `FAILED`. The `errorText` tells the
  user to start a new transfer for the rest, and the job's open uploads are abandoned. Without a
  ceiling, a job that kills its worker is claimed again for ever and takes the worker's other jobs
  down each time. The ceiling is well above one because an attempt says only that a worker stopped,
  not why: a deploy or a restart that outlasts the shutdown wait uses one up too, and so does a job
  that merely shared a worker with the one that killed it. What earlier attempts moved is kept
  either way, so ten is ten resumptions, not ten full runs.
- The reaper's three transitions (`TransferJobRepository#requeueIfUnchanged`, `#giveUpIfUnchanged`,
  `#cancelIfUnchanged`) are conditional on the `heartbeatAt` value the reaper actually read, not a
  plain save of the row it fetched, **and** on the status it read (`RUNNING` for the first two,
  `CANCELLING` for the third). A worker that commits its own heartbeat or finishes the job in the
  gap between the reaper's read and its write must win on the heartbeat guard — without it, a job
  still running could be demoted back to `QUEUED` for a second worker to claim and run again, or a
  live progress write could be lost underneath the reaper's stale copy. The status guard exists
  separately because cancelling a job does not touch `heartbeatAt`: without it, a user cancelling in
  that same gap would still match on heartbeat alone, and the reaper would silently requeue (or
  resume) a job that had just been cancelled.
- Those queries compare `heartbeatAt` with `is not distinct from`, not
  `(:x is null and heartbeatAt is null) or heartbeatAt = :x`. PostgreSQL cannot infer a bind
  parameter's type from an `is null`-only comparison, and the OR form failed at runtime with
  `could not determine data type of parameter` for any job whose heartbeat was still null — H2 never
  shows this, so the failure only surfaces against a real Postgres.
- A queued job is cancelled through a conditional update (`TransferJobRepository#cancelIfQueued`) — no
  worker will ever claim it to act on the request, and the reaper only looks at jobs that started. A
  running job is moved to `CANCELLING` through another (`#cancelIfRunning`); the worker notices on its
  next cancel check and finishes it. Either update reaching zero rows means the job moved on in
  the gap since `TransferService#cancel` read it, so it re-reads and decides again rather than
  trusting the stale copy; a successful `cancelIfRunning` also re-reads, so the response carries
  whatever counters the runner has recorded since, not the ones from before the request started. A
  `CANCELLING` job whose worker stops reporting is finished as `CANCELLED` by the reaper, never
  requeued — requeueing it would silently undo the cancel.
- `GET /api/s3/transfers` answers at most 200 jobs (`TransferService#list`) and reads them without
  `sourceKeys` (`TransferJobSummary`), which can hold a megabyte per job; loading it for every job a
  user ever made could exhaust the heap. The query puts running and queued jobs ahead of finished ones
  before it cuts, so a job still running is listed however old it is; the answer is newest first. A user with more than 200 unfinished jobs
  does not see the oldest queued ones, nor any finished one.
- `TransferWorker#pollForWork` releases its semaphore permit on every exit path, including a thrown
  claim, not only the path that hands the permit off to an async job. Spring's scheduler logs and
  continues past an exception from a `@Scheduled` method, so a leaked permit on a transient failure
  would drain the worker's capacity one poll at a time while it kept looking healthy.
- Shutdown (`@PreDestroy`, `TransferWorker#stopAcceptingWork`) waits up to 30 seconds for jobs already
  claimed to finish before returning, instead of abandoning every in-flight job to the reaper
  immediately. A routine deploy would otherwise cost every job in flight the full `heartbeatTimeout`
  before the reaper even notices it needs to act.
- `PARTIAL` is a terminal status. A requeued job re-enumerates the whole prefix every time — `attempt`
  exists to raise the counter, reset progress, and fence stale writes from an earlier try. It re-copies
  every object it enumerates, except the ones `priorSuccesses` already proves this job wrote — see
  the retry-skip rule above; nothing here skips on anything weaker than that job's own record.
- `server` and `worker` are roles, and only `server` owns `server.port`. `application.properties`
  sets it to `-1`, `application-server.properties` turns it on, and `application-worker.properties`
  never mentions it. That is what makes the two compose: `server,worker` runs both in one container
  whichever order they are listed, and `worker` alone serves no API at all rather
  than one that is merely firewalled. Give the worker profile a port of its own and composition
  silently depends on profile ordering, since the profile listed last wins.
- `spring.profiles.default=server`, so a process naming no profile serves the API exactly as it
  always did. An active profile REPLACES that default rather than adding to it, which is why
  `spring.profiles.group.dev=server` exists — without it `gradle bootRun --args=…dev` would come up
  with no API. Any future profile that needs the API must join that group or name `server` itself.
- The process stays a servlet application in every role, rather than setting
  `spring.main.web-application-type=none`. Actuator is served over HTTP on its own port and a worker
  needs it for health probes and metrics; the security chain guarding that port needs a servlet
  context too, and `SecurityConfig`'s `.cors(withDefaults())` needs a `CorsConfigurationSource` that
  only Spring MVC supplies. The management container is also the non-daemon thread holding the JVM
  open — `@Scheduled` work and `TransferWorker`'s executor run on virtual threads, which are always
  daemons — so `spring.main.keep-alive` is unnecessary.
- **A multipart upload still in progress is checkpointed in its own table,
  `transfer_job_object_uploads` (`V023`), never as a new state on `transfer_job_objects`.**
  That table is documented as one row per object *as the worker finishes it*, and its two
  finished-object indexes, unique-replace-on-retry semantics, and the public `GET /{id}/objects`
  endpoint reading straight from it are all built around every row meaning exactly that. An
  in-progress row would either leak into that endpoint's listing or need every reader of the table
  taught to filter it back out; a separate table with the same (job\_id, source\_key) unique-replace
  shape needs neither, at the cost of one more table to keep in sync.
- **The checkpoint records the upload id, the exact part size, source ETag and attributes it was
  opened with, and the growing manifest of completed parts** (`ObjectMover.UploadCheckpoint`, written
  by `TransferRunner.RunnerCheckpoint`, read back by `TransferRunner#checkpointFor` before `moveOne`
  ever calls `mover.copy`). `ObjectMover#resumeIfPossible` decides whether to actually continue it:
  the checkpoint's own part size, pinned ETag, *and* pinned attributes (content type, encoding,
  language, cache control, disposition, user metadata) must all exactly match what this attempt just
  computed from a fresh HEAD, or the upload is discarded (aborted) and a new one opened — parts
  already uploaded against a stale part size, a moved source revision, or different attributes can
  never be mixed with a fresh one. Attributes are compared separately from the ETag because the ETag
  alone cannot catch every change that matters: it comes from the payload, so a metadata-only
  replacement of the source (another client's self-copy, or a `replaceObjectMetadata` call) leaves it
  untouched, and resuming under stale attributes would publish an object with the wrong content type
  or user metadata with no error at all — the same hole the pre-delete revision check already had to
  close for the same reason. A checkpoint that *does* match on every field is still not simply
  trusted: `ListParts` is called regardless, and its answer — not the checkpoint's own stored
  manifest — is what `ObjectMover` actually resumes from. This closes the one gap the checkpoint's own
  write cadence cannot: a part that landed on the provider but crashed before this job's own record of
  it committed is still recovered, because the provider, not this job's database row, is what
  `ListParts` asks.
- **Abandoning a checkpoint's upload — a stale one `resumeIfPossible` is about to replace, or one
  `abandonIfResuming` finds this object no longer needs at all — classifies the abort into exactly
  three outcomes (`ObjectMover.AbortOutcome`), never a bare boolean, because the two failure shapes
  need different treatment.** Only `NoSuchUpload` is `CONFIRMED_GONE` — the same proof terminal
  cleanup requires — and needs no further tracking. A call that reaches the provider and simply
  returns is `NOT_CONFIRMED`: not proof, since a part already on the wire when it ran can still land
  afterward and reopen the upload, but not a reason to fail the object either, since the object is
  proceeding by a different path regardless of whether that confirmation ever lands — failing it here
  would only trade a leaked upload for a lost object, and the reaper does not requeue a `PARTIAL` or
  `FAILED`-with-no-later-attempt job on its own, so "let a retry confirm it" is not a real recovery
  path for this specific write the way it is for a whole failed object. The id is instead recorded
  into `abandonedUploadIds` (below) so terminal cleanup can still find and re-abort it once this key's
  checkpoint row would otherwise be cleared on success. A call that does not reach the provider
  cleanly at all — a thrown failure — is `FAILED`: unlike `NOT_CONFIRMED` this says nothing about
  whether the upload is open, but does suggest whatever is wrong (revoked credentials, a network
  problem) would just as likely break the very next write this attempt is about to make, so this case
  alone still fails the object outright with the checkpoint row untouched, the same way it always did.
- **A checkpoint row now carries `abandonedUploadIds` (`V025`, nullable text, a JSON array of
  strings) alongside its live `uploadId`, so a `NOT_CONFIRMED` abort's id is never simply lost.**
  Before this column existed, superseding a checkpoint's upload — or finding it no longer needed at
  all — with only a `NOT_CONFIRMED` abort to show for it had no way to keep both properties at once:
  proceeding without recording the old id lost it the moment this key's row was overwritten or
  cleared, and failing the object to protect the id (the previous, incorrect fix) only traded that
  leak for a lost object, since a `NOT_CONFIRMED` abort is the *ordinary* case for a checkpoint whose
  upload really is still open with parts landed. The column lets both properties hold: the object
  proceeds, and the id survives in the row that replaces (`resumeIfPossible`) or keeps (`abandonIfResuming`)
  it, for `TransferRunner#abandonOpenUploads` to still find. `ObjectMover.UploadCheckpoint` and
  `MultipartCheckpoint.uploadStarted` both carry the list end to end — read back from storage, merged
  with any newly `NOT_CONFIRMED` id via `ObjectMover#withAdded` (deduplicated, since a checkpoint can
  be superseded more than once across retries), and passed to whichever of `uploadStarted` or the new
  `abandonedWithoutReplacement` callback actually persists it. Nullable rather than defaulted: an old
  worker's insert, written before this column existed, has nothing to put here, and every reader
  treats a null the same as an empty list.
- **`clearFinishedCheckpoints` now deletes a `SUCCEEDED` key's checkpoint row only when
  `abandonedUploadIds` is also empty** (`TransferJobObjectUploadRepository#deleteFinishedByJobIdAndSourceKeyIn`,
  a conditional counterpart to the unconditional bulk delete every other caller still uses). A row
  still naming a `NOT_CONFIRMED` id must survive its own object's success, or nothing would ever abort
  that id again — such a row is left for `abandonOpenUploads` to find once the job itself goes
  terminal, exactly like a row for an object that failed outright already was.
- **`TransferRunner#abandonOpenUploads` aborts every id a row names — the live `uploadId` and every
  entry in `abandonedUploadIds`, deduplicated (`abandonOpenUploads#idsOf`) — and deletes the row only
  once every single one of them is confirmed gone**, never keyed off the live id alone. An id already
  confirmed gone on an earlier sweep is simply re-checked here rather than pruned from the stored
  list the moment it clears — harmless and far simpler than trimming a row down to only what remains
  outstanding, since the abort itself is cheap and idempotent against an id the provider has already
  discarded.
- **The checkpoint is rewritten on every part, not batched to the object loop's own heartbeat
  cadence** (`TransferRunner.RunnerCheckpoint#partCompleted`). The two costs are wildly different: a
  lost part re-transfers at most one part's worth of bytes (16 MiB by default, up to
  `maxPartSizeBytes`/`MultipartRules.MAXIMUM_PART_BYTES` on the largest objects), while gating the
  write to the heartbeat's own quarter-of-`heartbeatTimeout` cadence (75 seconds by default) could
  lose several minutes of a slow transfer's progress on every crash — reintroducing most of the
  restart cost this feature exists to remove. **This is not free at the ceiling, and the honest cost
  is worth stating rather than waved away as "one small blob": each write rewrites the whole manifest
  from scratch, so a 10,000-part upload's manifest grows to roughly 400 KB by its last part, and the
  sum of every rewrite along the way is on the order of 2 GB of total write volume for that one
  object** — still milliseconds of database I/O against the hours such an object takes to move over
  the network, but a real number, not a rounding error, and the reason this is a deliberate trade
  rather than an obviously free one.
- **Every checkpoint write — the upload opening, a resumed upload's reconciled manifest, and each
  completed part — is fenced through the same `flushProgress` conditional update every other write in
  this class uses, and preceded by the same `requireContinuing` read every other pre-write check
  uses** (`TransferRunner.RunnerCheckpoint`). This runs on every part, unlike the object loop's own
  cancel check, which is still gated on `CANCEL_CHECK_INTERVAL`: a huge object's own parts no longer
  share any gate for this at all, so a cancel or a lost claim mid-multipart is caught on the very next
  part rather than waiting up to two seconds for a shared gate to come due. A worker that has lost its
  claim stops before uploading another part or completing the upload, exactly as it must stop before
  any other write once ownership is gone.
- **`ObjectMover#multipart` no longer aborts the upload on every failure — only when
  `MultipartCheckpoint#abandonOn` says so**, which `TransferRunner.RunnerCheckpoint` answers true for
  exactly two cases: an explicit cancel (nothing will ever resume a cancelled job), and the
  provider's own precondition rejecting a part because the pinned source revision moved (parts
  already uploaded against it can never be mixed with a new one, so nothing is salvageable). Every
  other failure — a lost claim included — leaves the upload and its checkpoint alone for a later
  attempt to resume. Resuming needs this: aborting unconditionally, as this code always
  did before, destroyed the very state resumption depends on the moment anything went wrong,
  transient failures included — exactly the failures a retry exists to shrug off.
- **An upload whose own row was never written is not recoverable, and that is deliberate.** The
  window is narrow — `createMultipartUpload` returns, and the row naming it fails to commit — and it
  is now bounded further: that first write is the one checkpoint write required to be durable, and a
  failure aborts the upload while it is still empty. What cannot be done is finding such an upload
  afterwards. `ListMultipartUploads` can show an empty upload at the destination key, but empty does
  not mean ours: a concurrent transfer's freshly opened upload looks exactly the same, and neither
  adopting it (completing it publishes our bytes under attributes it was opened with, which nothing
  can read back) nor aborting it (breaking a stranger's transfer with a `NoSuchUpload` nobody can
  interpret) is safe. S3 offers no way to tag an upload with the job that created it, so there is no
  evidence to decide on. An earlier design tried a time window plus uniqueness plus an emptiness
  check; each guard was individually reasonable and the combination still could not tell the two
  cases apart. A transfer therefore never touches an upload it has no row for.
- **A checkpoint is looked up only for an object that would actually go multipart**
  (`ObjectMover#isMultipart`, mirroring `copy`'s own branching so the two cannot disagree), **or for
  one that already has a checkpoint row.** Without the first half, a job of many small files pays a
  per-object lookup that can never find anything. Without the second, an object that went multipart
  on an earlier attempt but no longer needs to — a source replaced by a smaller one, a reconfigured
  part size — would never see its old upload, succeed by another path, and have its row cleared on
  success, leaving parts nothing could ever abort. The map is already in memory, so the second check
  costs nothing.
- **Reading the checkpoints is one query per run, and it is not defended against failure.** They are
  read alongside `priorSuccesses` before enumeration; if that read fails, the job fails before
  anything moves, exactly as `priorSuccesses`' own read does. There is no per-object lookup and
  therefore no per-object fallback — an earlier design had one, along with a catch that treated any
  failure as "no checkpoint", and both went when recovery did.
  What *is* deliberately lenient is the other direction: a checkpoint whose stored JSON will not
  parse fails that one object rather than the job. And the checkpoint *reconciliation* inside
  `ObjectMover#resumeIfPossible` is deliberately strict: once a checkpoint has matched and this
  attempt is resuming real, possibly large progress, a non-`NoSuchUpload` failure from that
  `ListParts` call fails the object outright rather than falling back to a fresh upload — discarding
  a huge object's landed parts over one transient failure costs far more than letting a later attempt
  retry the resume.
- **A checkpoint row is deleted only when the object it tracks finishes `SUCCEEDED`**
  (`TransferRunner#clearFinishedCheckpoints`, run inside the same transaction as that outcome's own
  row write), **never on `FAILED`**: a key that fails this attempt is exactly the key a later attempt
  needs to find the checkpoint for and resume, not restart. The delete rides in the same transaction
  as the outcome row itself, so the two are atomic: a crash before that transaction commits leaves
  neither behind, and the next attempt finds no `SUCCEEDED` row and no checkpoint either —
  `ObjectMover` opens a fresh upload and the object is recopied, wastefully but correctly, since the
  provider discards an upload id's identity the moment `completeMultipartUpload` consumes it.
- **A checkpoint left behind when its job goes terminal is a real, billed leak, not a harmless one a
  lifecycle rule will quietly clean up — most users have none configured, and the parts are billed
  either way.** `TransferRunner#abandonOpenUploads` is the backstop: called once a terminal write for
  the job has actually landed — `finalise`'s own success, the `CANCELLING → CANCELLED` fallback in
  `handleUnownedFinalise`, and the one path neither ever sees, `TransferWorker#requeueStale` settling
  a dead worker's job itself (`CANCELLING` to `CANCELLED`, or `RUNNING` to `FAILED` on its last
  attempt) — it reads a page of open uploads still
  left for that job (`TransferJobObjectUploadRepository#findOpenUploads`), aborts each one, and
  clears the rows. This exists because "leave it for a later attempt" (the whole point of every rule
  above) is false the instant there is no later attempt: `SUCCEEDED`, `PARTIAL`, `FAILED` and
  `CANCELLED` are all terminal, and nothing ever requeues a terminal job — an object that failed
  mid-multipart for a transient reason, deliberately leaving its checkpoint alone expecting a resume
  that will now never come, would otherwise leak its already-landed parts forever, invisible to a
  normal object listing.
  Never called when this worker turns out not to own the job after all (`finalizeIfOwned`/
  `finalizeCancelledIfOwned` matching zero rows): a newer attempt may still be depending on those exact
  checkpoints, and this worker no longer gets a say in what happens to them. Best-effort and never
  lets a cleanup failure read as the transfer itself having failed, since the job's own outcome is
  already durably written by the time it runs.

## What this does not protect against

The rules above narrow several races to one network round trip; none of them close to zero. A reader
changing this code should expect the following to still be true.

- **Endpoint aliasing.** `sameBackend` compares normalized endpoint strings, not resolved routing.
  `s3.amazonaws.com` and `s3.us-east-1.amazonaws.com` can address the same bucket but normalize to
  different strings, so a MOVE between two connections naming the same bucket through different
  regional AWS hostnames is not recognized as overlapping, and is not refused. Closing this would mean
  reimplementing `S3ClientProvider`'s own endpoint resolution inside a safety check that has no
  business guessing at routing behaviour — deliberately left undone rather than done partially.
- **Check-then-delete.** MOVE's pre-delete guard is two ownership checks bracketing one metadata HEAD,
  not one check before it: ownership (`workerId`, `attempt`, status) is reverified immediately before
  that HEAD and again immediately after it returns, and the source's ETag plus last-modified are read
  once, by that same HEAD, and compared against what was captured before the copy. Immediately after
  that second recheck, the object's own row-write (`flushOne`) is a third, stronger check — a real
  conditional database UPDATE, not just a read — sitting as close to the delete as this class can put
  it. This narrows two distinct gaps to one round trip each — it closes neither. A status change (a
  cancel, a reaper revocation) landing between that write and the delete call itself is one gap; a
  content change (another client overwriting the source, or replacing only its metadata) landing
  between the HEAD and the delete call is the other, wider one, since nothing re-reads the source's
  identity between that HEAD and the delete. Whichever check runs last, the delete is still a separate
  call after it: there is no conditional delete on the S3-compatible backends this app targets (no
  "delete this key only if its ETag still matches", or "only if this worker still owns the job"), so
  checking and deleting can never be one atomic operation. A write landing in either gap is possible,
  just far less likely than the windows these rechecks replaced. Closing either would mean a real
  conditional delete — a new `StorageGateway` primitive backed by a provider-side precondition, or a
  versioned delete, which needs bucket versioning this app does not turn on or control — and no
  S3-compatible backend this app targets exposes the former for `DeleteObject`.
- **Revision pinning is prevention, not proof against every re-read.** Once a pinned request lands —
  a multipart part, or `streamWhole`'s single GET — a changed source fails it outright; this is a
  closed door, not a narrowed one, for every path that carries an ETag pin. What remains open is the
  gap before that request: the source can change, then change back to the exact ETag read at the
  start, between the metadata HEAD and any pinned request's landing. Vanishingly unlikely with a real
  hash, and not the failure mode ordinary concurrent use produces, but not provably zero either.
- **A storage call already on the wire cannot be recalled.** Ownership is verified immediately
  before and immediately after `mover.copy`, but neither check can cancel a request in flight. If a
  single write blocks past `heartbeatTimeout` the reaper hands the job to a second worker, which
  copies the object and — for a MOVE — deletes the source; the first worker's write can then land
  last and overwrite the destination with the older revision, with the source already gone. **The
  stall is now bounded, not eliminated:** the worker's gateway carries `apiCallTimeout` and
  `apiCallAttemptTimeout`, both derived from `heartbeatTimeout`, and `moveOne`/
  `resumeInterruptedDelete` each force an unconditional heartbeat write immediately before the one
  call in their path that no checkpoint already protects (see the load-bearing rule above) — the
  bound and the write together, not either alone, are what make a call that would otherwise block
  indefinitely fail on its own, as an honest recorded object failure, before the reaper's own
  threshold can fire. That narrows "unbounded" down to "at most `apiCallTimeout` past a
  near-fresh heartbeat," not to zero: a call can still land inside that narrower window and race a
  second worker's attempt exactly as before, and the arithmetic still leaves genuine margin (half
  of `heartbeatTimeout`) rather than none. It also does not help a legitimately huge call that
  itself needs longer than `apiCallAttemptTimeout` to finish honestly: `serverSideCopyLimitBytes`
  (1 GiB, deliberately far below S3's own 5 GiB `CopyObject` ceiling — see `TransferProperties`) is
  what keeps the single-call `copyObject` path's own worst case small enough to fit; an object
  above it goes through `uploadPartCopy` instead, in parts individually protected by their own
  checkpoint, so this ceiling is what actually matters for the single unguarded call, not S3's own
  much larger one. A provider running unusually slowly even on a 1 GiB copy could still exceed the
  bound, in which case the object now fails and retries rather than eventually succeeding late;
  seen as a fair trade, since the alternative was letting it run long enough to risk the exact data
  loss this section describes. Closing the window outright needs a fencing token the storage layer
  honours, which S3 does not offer.
- **Neither `apiCallTimeout` nor `apiCallAttemptTimeout` bounds a streaming response body already
  handed back to the caller — only its initiation.** The SDK's own timeout tracker is cancelled the
  moment `execute()` returns a streaming result, which for `GetObject`/`GetObjectRange` is before a
  single byte of the body has been read; `ObjectMover#streamOnePart`'s later `readNBytes` call, and
  `streamWhole`'s pass-through, run entirely outside that tracker's window. The only bound left on
  that read is the SDK's own default socket-level read timeout (30s, from
  `SdkHttpConfigurationOption`'s defaults, not something this codebase configures), which fires only
  on a truly idle connection — a source that trickles bytes slowly but steadily can still occupy
  this read for far longer than `apiCallAttemptTimeout` with no heartbeat write anywhere in that
  window either. The blast radius is smaller than the write-side gap the call timeout closes, not zero:
  both workers would be reading the same pinned (ETag-conditioned) revision, so a second worker's
  copy is not reading different bytes, and MOVE's delete is still fenced immediately before it runs
  regardless of which read was slow. This path is not covered by the call timeout and left open deliberately,
  not by oversight.
- **A resumed MOVE delete's check-then-delete gap is one check narrower than `moveOne`'s own.**
  `resumeInterruptedDelete` re-verifies ownership immediately before and after its HEAD, the same
  shape `moveOne` uses, but has no write-based check to place immediately before the delete call the
  way `moveOne` does: `moveOne` always has a new row to write, so `flushOne`'s conditional database
  UPDATE sits right there as a third, stronger check; a resumed delete does not, since the existing row
  already correctly says `SUCCEEDED` and nothing about it changes on this path's success. Its last
  check before the delete call is therefore the same in-memory ownership read every other site in this
  class uses, not `flushOne`'s write-based fence. A status change (a cancel, a reaper revocation)
  landing after that last read and before the delete call is this path's own version of the gap
  `moveOne` narrows one round trip further.
- **The per-part checkpoint write narrows the ownership-loss window to one part, not to zero.**
  `RunnerCheckpoint#partCompleted` re-verifies ownership (`requireContinuing`) immediately before
  checkpointing a landed part, and the checkpoint write itself is a second, write-based fence right
  behind it — but a status change landing after both and before the *next* part's upload call is
  already in flight is the same one-round-trip gap every other check in this class leaves open. See
  "Check-then-delete" above for the same shape on the MOVE side.
- **Every route to a terminal status aborts the uploads its checkpoints still name, and a sweeper
  covers the routes that cannot.** `TransferRunner#abandonOpenUploads` runs at a terminal finalise
  and when the reaper settles a cancelled job whose worker stopped reporting. Cancelling a *queued*
  job is settled by the control plane, which has no gateway to abort anything with, so
  `TransferWorker#abandonUploadsOfTerminalJobs` sweeps terminal jobs still holding checkpoints on the
  poll interval, bounded per tick at `TERMINAL_SWEEP_LIMIT` (20) jobs. A terminal job is never
  claimed again, so without the sweep those parts bill until someone removes them by hand.

  **The sweep's own body runs off the shared `@Scheduled` thread, on its own executor, never inline
  on the scheduled method.** Spring dispatches every `@Scheduled` method in `TransferWorker` from one
  shared scheduling thread by default, so a job-count bound alone does not stop a sweep from crowding
  out claiming: up to 20 jobs, each aborting up to a page's worth of uploads against a real provider,
  can still add up to a long, unpredictable tick — and a provider that is merely slow, not down, has
  no timeout here to cut it short. Run inline, that tick blocks `pollForWork` and `requeueStale` for
  as long as it runs, since all three share the one thread: the worker stops claiming new jobs and
  stops reaping stale ones, however healthy the jobs it is actually running. Dispatching the sweep's
  body to its own executor (`TransferWorker#cleanup`) means a slow or hung provider call only ever
  delays the next sweep, never claiming; an `AtomicBoolean` skips starting a new tick while one is
  still in flight rather than piling a second one on top of a slow provider, and the `@Scheduled`
  method itself returns immediately either way so it never occupies the shared thread. Only rows
  whose uploads are confirmed gone are deleted, and **only `NoSuchUpload` counts as proof**. An abort
  that merely returned does not: a part already on the wire when it ran can land afterwards and
  reopen the upload, and once the row is gone nothing would ever name it again. So a successful abort
  leaves the row, and the next sweep aborts again and sees `NoSuchUpload`. One extra cycle per job,
  self-correcting. Cleanup also reads a page of rows at a time, without the parts manifest — a job
  may hold a checkpoint per object, each running to hundreds of kilobytes at the part ceiling, and
  loading them all before aborting the first is how cleanup exhausts a worker's heap and leaves every
  upload open.

  **`TransferWorker#requeueStale`'s own `abandonOpenUploads` call — for a `CANCELLING` job whose
  worker stopped reporting — runs off `cleanup` too, the same way and for the same reason.** It makes
  the identical real provider aborts the terminal sweep was moved off the shared thread to avoid, and
  shares that thread with `pollForWork`: reaping several stale `CANCELLING` jobs in one tick could
  stall claiming exactly as an inline sweep could, just triggered by the reaper's own loop instead of
  the sweep's. Submitted with `TransferWorker#submitToCleanup`, which logs and swallows a rejected
  submission rather than letting it propagate — losing this one abandon call to a shutdown race is
  nothing worth failing `requeueStale`'s own loop over, unlike the sweep, which has its own
  `sweeping` flag to keep consistent instead (below).

  **`sweeping` is reset in a `catch` around the `cleanup.submit` call itself, not only inside the
  submitted task.** `compareAndSet` sets it true before `submit` runs; if `submit` itself throws —
  `cleanup` rejecting new work once shut down is the real case — the task that would have cleared the
  flag in its own `finally` never starts, and without this the flag would stay stuck true for the
  rest of this worker's life, silently disabling every later sweep. `stopAcceptingWork` also now
  awaits `cleanup`'s own termination, up to the same `SHUTDOWN_GRACE_SECONDS` `jobs` already gets,
  rather than firing `shutdown()` and returning immediately: a sweep or an abandon call still using
  the repository and connection pool as the surrounding context tears them down is worse than the
  extra wait, and neither is remotely as slow as an actual transfer job.
- **An upload orphaned between `CreateMultipartUpload` and its own row committing is never cleaned
  up.** The identity write is durable and a failure aborts the upload — though that compensating
  abort can itself fail, which is the same leak needing two failures rather than a process death. So
  this needs either the process to die in the gap between the two — narrow, but real. Nothing can find it afterwards: an empty upload
  at the destination key is indistinguishable from a concurrent transfer's freshly opened one, and
  S3 offers no way to tag an upload with the job that created it. Its parts bill until a lifecycle
  rule removes them, and most buckets have none. Aborting incomplete multipart uploads after some
  age is worth configuring on any bucket this engine writes to.

- **Listing a resumed upload's parts paginates with no heartbeat between pages.** The claim
  is refreshed before the listing and after it, but `listParts` pages inside the gateway, so on a
  heavily throttled provider ten pages together can outlast the heartbeat and the reaper reassigns
  mid-listing. The next attempt restarts the same listing: a livelock, not data loss. Needs an object
  over 16 GiB at the default part size to reach a second page at all. `TransferRunner#enumerate`
  already solves the same shape by paginating in the caller and heartbeating per page; closing this
  means giving `listParts` that shape too.

## The cost model

Users connect their own storage accounts. Bytes leaving the source bucket are billed to the user's
own cloud account, never to us — we pay only for bytes that cross our compute. So the whole design
answers one question: keep bytes off our compute, and where that isn't possible, route them through
hardware whose egress is cheap. A same-connection copy takes the server-side path below precisely
because those bytes never leave the provider's own network in the first place; when this process has
to carry bytes itself, running the worker on cheap-egress hardware rather than the request-serving
app is what part 2 is for.

## Why we move bytes ourselves, not rclone

The obvious alternative was to shell out to `rclone` and let it do the transfer. Four things ruled
that out for part 1:

- **Credentials stay in the JVM.** Driving rclone would mean handing a decrypted access key and
  secret to a subprocess or a config file on disk. Moving the bytes inline keeps them inside the same
  process that already decrypts them for every other operation.
- **The connection boundary is already enforced.** `ScopedStorageGateway` narrows what a scoped or
  shared connection can reach, and everything built through `S3ClientProvider` gets it for free.
  Driving rclone from outside that gateway would mean re-deriving the same boundary a second time, in
  a tool that has never heard of `bucket_path` or connection sharing.
- **The per-object record.** Part 3 needed a row per object — what moved, what failed, why — for
  resume and retry below the whole-job granularity this part ships. rclone keeps its own transfer log
  capped at its last 100 entries; building the record on top of that would have meant parsing that log
  rather than writing rows as the work happens.
- **Most of the multipart machinery already existed.** `StorageGateway` already had
  `createMultipartUpload`/`uploadPart`/`uploadPartCopy`/`completeMultipartUpload` for the browser
  upload path (`/api/s3/object/multipart`). `ObjectMover` is mostly new wiring over methods that were
  already there.

What that gives up: non-S3 backends (rclone speaks dozens of providers; this speaks only the one
interface `StorageGateway` already speaks) and rclone's own tuning for moving many small files fast.
`StorageGateway` is the seam — an rclone-backed implementation, if one is ever justified, plugs in
there rather than rewriting `transfer/`.

## When a copy is server-side

S3's `CopyObject` is a single request to the *destination*, carrying `x-amz-copy-source`, so the one
set of credentials making that call has to be able to both read the source key and write the
destination key. `ObjectMover.copy` takes that path only when `TransferRunner` finds the same
connection row on both ends of the job — the only case where the gateway already built for the
destination is guaranteed to hold credentials that can read the source too.

Two different connection rows that happen to hold identical credentials still stream through this
process today: nothing here decrypts and compares secrets to notice that, and doing so would be its
own hazard. Making that case take the server-side path needs both connections' scopes checked before
the copy runs, which is what `feat/sts-assume-role` works out.

## What part 1 deliberately leaves undone

- **Fixed ceilings, not configuration.** The streamed multipart path tops out at 625 GiB per object
  (`TransferProperties.maxPartSizeBytes` at its 64 MiB default, times S3's 10,000-part limit), and
  enumeration is capped at 100,000 objects per job (`TransferRunner.MAX_ENUMERATED_OBJECTS`). The
  object ceiling is a hardcoded constant rather than a `TransferProperties` field, to avoid colliding
  with other in-flight work on that class — it should become configurable later. Hitting either
  ceiling on a real transfer means raising a number in code and redeploying, not turning a knob.
- **Concurrency.** Objects move one at a time within a job, and parts within an object in sequence.
  Part 3 adds both, along with the per-object rows that make concurrent bookkeeping safe.
- **Shared connections.** A job may only name connections the caller owns; naming one shared with
  them resolves to 404, the same as any other owner-only lookup.
- **Metadata the storage seam does not model.** Every path now carries content type, user metadata,
  content-encoding, content-language, cache-control and content-disposition identically, and the
  pre-delete revision check compares all of them. Anything the seam does not model is dropped by the
  paths that write the object themselves, and a MOVE then loses it. The server-side `copyObject` is
  the exception: it sets no `metadataDirective`, so the provider defaults to copying the object's
  stored metadata across, and a same-connection move under the server-side size limit keeps even the
  unmodelled fields. Which route a transfer takes therefore decides what survives: `ObjectMeta` and
  `ObjectAttributes` carry a fixed set of fields, and
  what a HEAD reports beyond that is dropped on the way through. Known today: `Expires`,
  `websiteRedirectLocation`, and the three Object Lock fields (mode, retain-until, legal hold). The
  revision check cannot see an edit that touches only these either, since the HEAD never surfaces
  them to compare. Treat the list as what has been found, not as complete — the rule is that the
  seam carries what it models. Widening it is still to do, as is the same gap that loses
  `Expires` and `websiteRedirectLocation` through the metadata editor. Storage class is carried on a
  same-connection write now — see the load-bearing rule above, including why a
  cross-connection MOVE still demotes it deliberately. It is left out of the revision check either
  way, since a lifecycle transition changes it with nobody touching the object, and failing a
  transfer over that would be wrong.
- **An archived source object may not be transferable at all, on any path, and carrying the storage class does not change
  this.** A `GLACIER` or `DEEP_ARCHIVE` object — or one in `INTELLIGENT_TIERING`'s archive access
  tiers — is not readable until it is restored: AWS's own `CopyObject` documentation states this
  applies to the server-side path too, not only a `GetObject`, so both the server-side `copyObject`
  and the streamed/multipart paths (which read the source with `getObject`/`getObjectRange`) already
  fail such an object today, before this change and after it. This worker does not restore an object
  on a caller's behalf, so a job that touches archived data fails those objects with the provider's
  own "not in the active tier" error rather than transferring them — a named limitation, not a
  regression. `GLACIER_IR` is not affected: unlike the other archive classes, it stays immediately
  readable, so it transfers on every path exactly like any other class.
- **`S3Service#copyObject(gw, sourceBucket, sourceKey, destinationBucket, destinationKey)` also carries
  storage class now, not only the worker.** This one method is
  the REST `POST /object/copy` (plain copy and, with `deleteAfterCopy`, the browser's move) and both
  MCP `copy_object` and `move_object` — one gateway, so always the same connection, with none of the
  cross-connection risk the worker's streamed routes carry. The browser move and `move_object` are
  exactly the unrecoverable case that justified fixing the worker at all: a MOVE deletes the source,
  so a demoted class was gone for good. Left out: the bulk `copyObjectsByPrefixPaged` (prefix copy,
  which also supports a move) still calls `StorageGateway#copyObject`'s bare overload directly and
  does not carry a class — reading one HEAD per
  object across a bulk operation that can touch many objects is a different cost decision than one
  HEAD on a single-object request, and is not made here. Same gap, same same-connection safety,
  left for a follow-up rather than fixed quietly alongside the single-object path.
- **Live progress.** Clients poll `GET /{id}`. Server-sent progress is part 4.
- **Preflight estimate.** `bytesTotal` reads 0 until the worker has enumerated the prefix. Part 4
  adds an estimate endpoint.
- **Deployment.** The worker runs beside the API or on its own host
  (`docs/worker-deployment.md`). One thing a rollout needs to know, found by actually booting the profile rather
  than by reading the code: the process binds no app port at all (`server.port=-1`) — only the
  internal management port, which actuator's health and metrics endpoints need a servlet container to
  serve, and which `ManagementSecurityConfig` guards exactly as on the API. It needs no OAuth2
  client credentials: the login surface belongs to the `server` role (`OAuthSecurityConfig`,
  `docs/configuration.md`), so a worker-only rollout carries none of that environment.
- **Cross-account server-side copy.** Two connection rows always stream, even holding identical
  credentials — see above. `feat/sts-assume-role` is the mechanism that would make the
  wider case safe.
