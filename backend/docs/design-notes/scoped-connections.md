# Scoped connections — design notes

A connection may be restricted to one `bucket/prefix/` (`s3_connections.bucket_path`), so credentials
that can reach a whole account are exposed to the app as a single folder. It shares its enforcement
machinery with connection sharing (`docs/design-notes/connection-sharing.md`); what differs is that
the restriction is the owner's own, which is why refusals and caps differ.

Rules first — what a change must not break.

## Rules that are load-bearing

- One string, `bucket/prefix/`, normalised by `BucketPath` on the way in. It mirrors the web app's
  `parseBucketPath`; the two must agree exactly or a stored scope is not the one the user typed.
- Enforcement is `S3ClientProvider#getStorageGateway` wrapping the gateway in
  `ScopedStorageGateway` — the same decorator sharing uses, under `Scoping.OWN_CONNECTION`. Never
  check the scope at a call site: the wrap happens where a gateway is built, so a handler added
  later cannot skip it.
- Out of scope is `403 OUT_OF_SCOPE`, not the 404 an owner-only operation gives a stranger. The
  caller owns the connection; there is nothing to hide from them.
- No presign cap (unlike a share — the owner cannot have their own scope revoked) and CORS on the
  scoped bucket stays allowed, or the connection could not upload from a browser at all. That
  includes `POST`/`GET /connections/{id}/cors?bucket=`; any other bucket is `403 OUT_OF_SCOPE`.
- A scoped connection never calls `ListBuckets`: `getConnectionBuckets` answers from the scope, and
  the connection test probes the scope instead. Its credentials typically cannot list, which is the
  whole reason to scope it.
- That probe leads with `ListObjectsV2` and uses `HeadBucket` only to explain a refusal — never the
  other way round. `HeadBucket` carries no prefix, so a policy granting `s3:ListBucket` under an
  `s3:prefix` condition denies it while allowing the listing the connection needs; and the listing
  answers with a body, so its error code is readable where `HeadBucket`'s is a bare status.
- The probe asks about `BucketPath#canonical`, not the string as typed — `parse` mirrors the web
  app and keeps the prefix unslashed, but `team` and `team/` are different to an `s3:prefix`
  condition, and the stored scope is the slashed one.
- An update that omits `bucketPath` keeps the stored scope; only an explicit empty value clears it.
  Every other field on the DTO overwrites unconditionally — this one is a restriction, so silence
  must not widen it.
- `POST /api/s3/connections/{id}/buckets` (create a bucket) is owner-only like `POST /cors`: a
  stranger or a share recipient gets 404. On a scoped connection it is `403` with `s3ErrorCode:
  ScopedConnection` before any request is made, and `ScopedStorageGateway#createBucket` refuses
  unconditionally as well (the AWS branch's regional gateway, `getRegionalStorageGateway`, is
  wrapped exactly as `getStorageGateway` wraps) — a scope names at most one bucket, so creating another is never inside
  it. A new bucket is CORS-configured when the connection has `corsAllowed` and the request an
  `Origin`; the outcome is reported, never fatal, and the stored flag is left alone.
- **Bucket versioning** (`/connections/{id}/versioning?bucket=`, `BucketVersioningService`). `GET`
  is for the owner or a share recipient and answers `ON`, `SUSPENDED`, `NEVER_ON` or
  `NOT_SUPPORTED` (the provider's 501). `POST {enabled, expireOldVersionsAfterDays}` is owner-only
  (404 for anyone else). Versioning applies to the whole bucket, so on a scoped connection another
  bucket is `403 OUT_OF_SCOPE`, and a scope on a folder is `403` with `errorCode: ScopedConnection`;
  `ScopedStorageGateway` refuses both as well. Turning it on also sets one lifecycle rule,
  `stream-vessel-expire-old-versions`, read-merge-write in the gateway because a write replaces the
  whole configuration: every other rule is kept as read. A provider without lifecycle rules (501)
  still gets versioning (`oldVersionExpiry: NOT_SUPPORTED`); a refused rule answers 200 with
  versioning on, `oldVersionExpiry: FAILED` and the provider's text. Suspending leaves the rule.
  A storage that answers 501 to turning versioning on is `422 VersioningNotSupported`.
- `bucketPath` is the only restriction a connection carries. `bucketList` was a display allowlist
  beside it and is gone (`V014`); an unscoped connection answers the bucket picker from a live
  `ListBuckets`.
