# Versioning probe

`probe.py` checks how an S3-compatible provider handles bucket versioning: each call the versioning
work relies on, with what AWS answers beside it where they differ. It prints one line per call:
`[OK]` with the answer, or `[ERR]` with the status, code and message. `RESULTS.md` holds the runs
so far.

## What it checks

- Turning versioning on and suspending it, and refusing `Disabled`.
- Version ids from `PutObject`, the `null` id of a file written before versioning.
- Reading, heading, presigning and copying by `versionId`, and restoring an old version by copying
  it on top. Also whether the copy keeps the source's storage class (AWS makes it STANDARD).
- `If-Match` and `If-None-Match` on `PutObject` and `CopyObject` (412).
- Delete markers: a plain delete adds one, a second stacks another, removing both brings the file
  back, a read of a marker's id answers 405.
- Deleting a version for good, then reading it (404 `NoSuchVersion`), and a malformed id (400).
- `ListObjectVersions`: paging with `MaxKeys`, `Delimiter='/'` (folders as `CommonPrefixes`), and
  the order of two writes and a delete made in the same second.
- An archived storage class (`--archive-class`, default `GLACIER`): listed, headed, and refused on
  read and copy (AWS: 403 `InvalidObjectState`).
- With keys that lack the versioning permissions: `GetBucketVersioning`, `ListObjectVersions` and
  a read by version id refused (403), the current file still readable.
- A noncurrent-version lifecycle rule round trip.

## Running it

Point it at a throwaway bucket. Versioning can never be turned off again, and the probe leaves
objects, versions and a lifecycle rule behind.

```bash
python3 -m venv .venv && .venv/bin/pip install boto3
export AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=...   # never commit these
.venv/bin/python probe.py https://s3.example.com --bucket my-probe-bucket --region us-east-1
```

- Omit the endpoint for AWS itself. Addressing is path-style; pass `--virtual-host` for a provider
  that needs virtual-host style (AWS outside us-east-1, Cloudflare R2 works either way).
- Without `--bucket` it creates `vtest-<time>`. With it, the bucket may already exist and be yours.
- For the refusal cases, also set `PROBE_LIMITED_ACCESS_KEY_ID` and
  `PROBE_LIMITED_SECRET_ACCESS_KEY` (and `PROBE_LIMITED_SESSION_TOKEN` for traded keys) to keys
  that hold `s3:GetObject` on the bucket and none of `s3:ListBucketVersions`,
  `s3:GetObjectVersion` or `s3:GetBucketVersioning`. Without them those cases are skipped.
- Pass `--archive-class` for a provider whose archive tier has another name, or one it accepts.

Locally, against the MiniStack that `compose.yaml` pins (any key works), from the project root:

```bash
docker compose up -d --wait ministack
AWS_ACCESS_KEY_ID=test AWS_SECRET_ACCESS_KEY=test python3 scripts/versioning-probe/probe.py http://127.0.0.1:4566 --bucket vtest
```

Against RustFS, use its root keys on its S3 port.

Keys come only from the environment and are never printed. Add a provider's results to
`RESULTS.md` with the date, the provider and its version or region.
