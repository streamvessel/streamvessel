# Transfers

How bytes move on an upload or a copy, why they move outside the Angular zone, and how links are signed in batches.

## Bytes move in parts, and never through lib-storage

Every transfer that writes to a device connection — an upload, a copy from another device
connection, a copy down from the account — goes through `MultipartPipelineService` over an
`SdkMultipartTransport` (`connectors/s3/extension/sdk-multipart-transport.ts`): one
`PutObject` below the multipart threshold, the SDK's own `CreateMultipartUpload` /
`UploadPart` / `CompleteMultipartUpload` above it. The pipeline is the same one the web
bundle runs over `PresignedMultipartTransport`; only the wire differs. A copy's write to an account
connection mirrors it: `writeThroughPresigned` (`connectors/s3/backend/presigned-multipart-transport.ts`)
sends one presigned PUT at or below the threshold, with the source's attributes signed into its link
(the server's `POST /object/upload-link`; between two account connections `POST /object/relay-links` answers
the source's metadata and GET link too, one backend call per object). It falls back to the pipeline
when the backend cannot sign the attributes, has no such route, or the storage refuses the PUT (its
preflight or its signed headers); once multipart has then succeeded, a missing route is remembered
per connection and a refusal per bucket (a 403 at once, status 0 on the second object). A part body is a
`Blob` slice of the user's file or the bytes of one ranged read, never a stream, so no byte
of a file passes through JavaScript on its way up.

`@aws-sdk/lib-storage`'s `Upload` did stream, and was removed for it. It reads its
source through an async generator shared by its concurrent part uploaders. esbuild lowers
that generator for zone.js (see `build-and-environments.md`), and the lowered form resumes with
`undefined` — the upload dies after a few parts as "Network error" — whenever the SDK's
promise chains run back to back: outside the Angular zone, or inside it with change
detection coalesced. Inside the zone it survived only because Angular's synchronous tick
after every microtask drain perturbs the race, and that tick, once per network chunk, was
the tab freezing during every copy. Measured: a 64-chunk body cost
65 change-detection passes, and a CRC32 in pure JavaScript (the SDK's `WHEN_SUPPORTED`
default, now `WHEN_REQUIRED` in `S3ClientService`) cost 66 ms per 5 MiB part on top.
`e2e/specs/upload-multipart.spec.ts` is the guard: every unit spec passed while `Upload`
corrupted a 40 MiB upload, because the race needs the real client and real timing.

**A part is a Blob, never bytes.** `fetch` and `XMLHttpRequest` take a 16 MiB byte body in
some 200 ms of main-thread time, and the SDK's signer hashes a byte body first (another
50 ms), while a Blob goes in under a millisecond and unsigned, like the slice of a picked
file. So a ranged read collects its chunks into a Blob (`common/read-to-blob.ts`, shared
with the different-connector relay), and the two HttpClient readers wrap their
`arraybuffer` in one. Measured: a 60 MiB device-to-device copy spent 2 s of its 3.5 s in
long tasks with byte parts, which on a real link is the "periodic" stall of every part.

**An SDK command is a pump too**, and so is a run of them. Its middleware crosses several
turns of the event loop (the fetch resolves, the headers land, the body is read), and
inside the zone each turn is a change detection pass: a copy of 300 small objects
measured 6924 passes, 23 per object, and the tab stopped answering. The boundary
therefore sits on the per-object operation, not only on the byte pump inside it:
`uploadParts`, `getMetadata` and `readRange` are each wrapped in `outsideZone(zone)`
(`utils/zone.ts`), which subscribes a source outside the Angular zone and brings its result,
error and completion back in, and `S3LocalService.copyObject` (both branches) in its
caller-zone form, `outsideZoneToSubscriber` (below), as are `PresignedMultipartTransport.put` (a PUT reports progress many times a
second), the read loop in `FileCopyMoveService.relay`, `FileDownloaderService.streamInto`,
and through `relayUploadOutsideZone` (`connectors/upload-progress.ts`, which also throttles
the readings and reports them out there, bringing only the outcome back) the device
write in `FileUploadService`, the web single PUT and `DriveConnector.upload`.

Two rules of composition. **An operation wrapped in `outsideZone` delivers inside the zone, so
everything downstream of it runs there** (`outsideZoneToSubscriber` delivers in the caller's zone
instead): a chain that draws its own boundary composes the unwrapped
internals (`S3LocalService.writeParts`, `readPart`, `metadataOf`) and wraps once, at the
top; calling `uploadParts` from inside `copyAcross` would drag the write back into the
zone. And **a backend call may run outside the zone: the interceptors enter it for what they
draw.** A 401 sends the user to sign in (`NotAuthorizedInterceptor`) or ends a packaged app's
session (`AuthTokenInterceptor`), and each does that inside `zone.run`, whichever zone the call
was made from; the rest of a response draws nothing. An interceptor that comes to draw
something on an answer enters the zone the same way. `callInsideZone(zone)`, the mirror of
`outsideZone`, predates this and still starts a few reads inside (the account-side range read
of an account-to-device copy, `MixedConnectionCopyService.rangeReader`; `readHead`; the
multi-file download), which is correct but costs a pass each; Drive's sign-in is started inside
with it. Host-grant recovery
keeps the zone the same way, and `CredentialsStorageService` serves a record it has read
from memory (dropped on its own writes and on any change the store reports), because a
folder copy asked the store for the same two records once per object, each a round trip
inside the zone and a pass.

Two consequences follow for what sits above. A progress callback (`BytesMoved`,
`MultipartTransferRequest.onProgress`) may be raised outside the zone, and whatever redraws
on it redraws only itself without entering the zone: both progress panels extend
`ProgressPanelHost` (`common/progress-panel/`), whose `PanelRedraw` runs the panel's own
`detectChanges` at most every 250 ms on an animation frame, outside the zone, so a reading
costs the panel's bindings and never a check of the page. Upload readings never
travel on a stream: `Connector.upload(scope, file, onProgress)` calls its `UploadProgress`
where the bytes move and emits the outcome alone (`UploadOutcome`), every
connector splitting its own events at its boundary with `reportReadings`. The copy relay
hands the callback to `objectProgress`, the upload executor to `UploadProgressData.reading`,
and both models announce a reading on a `bytes$` of their own rather than re-emitting rows. And a dialog a
relay can open from out there (`DialogHostGrantPrompter`) enters the zone itself, or it is
not drawn until something else runs change detection. The measurements live in
`s3-local.service.spec.ts` § "moves objects outside the Angular zone" (passes must not
depend on how many turns a command's wire takes), `file-upload.service.spec.ts` and
`mixed-connection-copy.zone.spec.ts` (SDK commands outside, account reads inside).

**The upload and copy queues run outside the zone, and a transfer's outcome is delivered to
the caller's zone.** An outcome brought in was one whole-page pass per object, and every pass
checked each row the explorer had gained so far: 1000 small uploads cost 7.5 s of
`ApplicationRef.tick` and 2.6 s of zone task bookkeeping, against 0.9 s of `fetch`; a copy of
500 objects, 0.9 s of each. `FileUploadActionExecutorService.queue` and
`FileCopyMoveService.queue` feeds its queue outside the zone, and the boundaries they
reach use `outsideZoneToSubscriber`, which delivers inside only to a subscriber that subscribed
from inside: `relayUploadOutsideZone`, the WebDAV upload and copy, the device-to-
device branches of `S3LocalService.copyObject` (`perObjectToCaller`; `perObject` stays for steps
another chain composes, such as a mixed copy's device write), and the relay's `readToBlob`.
`MultipartUploadService` delivers in its subscriber's zone (`inSubscribersZone`). An account S3
upload, copy and read run where they are asked, backend calls included (see the interceptors
above), so an account upload of small files costs no pass either. Still a pass per object or
more: a large file's parts (`PresignedMultipartTransport.put` brings each part in, because the
cross-connection and mixed copies compose it and expect the zone back), a copy between two
connections that is relayed (`CrossConnectionCopyService`, `MixedConnectionCopyService`).
Drive asks for its token inside the zone (`callInsideZone`, for its sign-in) and runs the rest
where it is asked. Every
`Connector.downloadStream` runs in the zone it is asked from, as `upload` does, and the copy relay
asks from outside.

What a finished object changes on the page waits in `PageFlush` (`common/page-flush.ts`), one
root queue for both, and enters the zone in one pass at most every `PAGE_FLUSH_MS` (500 ms), on
the next turn when nothing was drawn for that long, so the first file of a transfer shows as it lands:
`result$`, `changes$`, folders left, toasts, the paste executor's `itemSucceeded$`, and each copy
batch's settling (its `copyMove` promise, whose `then` callbacks were registered inside the zone).
A copy batch settles once, when its listing has ended and every job it queued has reported; a
job's outcome is counted, never a promise of its own. It is drawn at once when an upload batch
settles, when the last item of a paste settles, when the copy queue has nothing running, and on Stop, which so settles a finished batch
as done rather than abandoning it. A delete or rename calls `PageFlush.now()`
before it reports, or a row kept there could come back after it was removed. The panels redraw
themselves. Measured in `file-upload-action-executor.service.spec.ts` § "change detection" (at
most 4 passes for 5 files or 100, against 2 per file before), `file-copy-move.service.spec.ts` §
"change detection" (at most 3 for a folder or a paste of 5 objects or 60, against 1 per object
within a connector and 3 relayed) and with `pnpm run e2e:bench`, which times uploads and a folder copy
(`FOLDER_COPY_BENCH_CASES`) and whose `BENCH_PROFILE=<dir>` writes a CPU profile per case.

## Folders a move emptied

A folder moves object by object. Where the storage keeps the folder after its last object has left (Azure with a
hierarchical namespace), `FileCopyMoveService` has the connector remove it (`Connector.removeEmptiedFolders`).

- **It names only folders an object moved out of**, up to the moved folder. A folder that was empty before the move
  was not copied, so it is not named. A loose file's folder is never named.
- **It asks when the folder's objects have settled, after a Stop, and after a retry.** The connector keeps every
  folder that still holds something: a file that failed, was skipped or stopped, or arrived meanwhile.
- **A Stop can leave an emptied folder behind** on an account connection: a move the server had already begun may
  finish after the folder was asked for, and nothing asks again.
- **The source side is published after the removal**, so no view lists the folder in between. It is named gone only
  when the storage did not keep it. A failed removal does not fail the move.
- It is not done on `releaseBatch`, as This PC does (`this-pc.md`): a batch does not say which folder was moved, so
  a loose file's folder could go too.

## Upload and relay links are signed a hundred at a time

On web, a small file's single PUT takes its link from a `BatchedLinkSource` per batch, which signs
the next queued keys `UPLOAD_LINKS_PER_REQUEST` at a time (`POST /api/s3/object/upload-links`): a
500-file folder costs 5 signing requests, not 500. The executor tells the connector what it queues
through `Connector.uploadsQueued`; the source's own doc says how it handles expiry, cancelled files
and failures. The extension and the desktop app write through the SDK and queue nothing.

A copy between two account connections does the same with relay links: the copy queue names each
listed page's objects and destination keys through `Connector.copiesQueued` before the first of
them starts, and `CrossConnectionCopyService` signs them `RELAY_LINKS_PER_REQUEST` at a time (`POST
/api/s3/object/relay-links/batch`), released through `releaseBatch`. The first request signs 8 and
the next 100 go out once fewer than 50 links are left (`LinkBatching`). A backend without the route
answers 404 and each object falls back to the single `relay-links` call, as does a retried copy.

The copy queue runs objects of at most 1 MiB copied within one connector in a lane of their own,
6 at once (`SMALL_OBJECT_COPY_CONCURRENCY`), beside the 3 for everything else: a small object
waits on round trips, not bytes. A copy between two connectors stays at 3, because it is
relayed through the browser whole and a listed size can understate it (GitHub lists an LFS file
as its pointer). The one pair that is not relayed whole is a source with `Connector.readRange` and a
destination with `Connector.uploadParts` (This PC to S3, `this-pc.md`): the destination's pipeline
asks the source for each part's span, both run in the zone they are asked from, and
`relayInParts` wraps the pair once, in `outsideZoneToSubscriber`. `file-copy-move.service.spec.ts` §
"a copy in parts" holds its passes flat in the number of parts. Measured with `e2e:bench:copy` (300 files of 1 KiB, 50 ms round trips), 19.8 s
with a relay call per object and 3 at once, 12.1 s batched, 6.4 s batched with 6 at once.
