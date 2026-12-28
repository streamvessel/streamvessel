# Versioning probe results

Run on 17 Dec 2026 with `probe.py` from this folder.

## Summary

| Case | AWS | MiniStack 1.6.2 | RustFS 1.0.6 |
|---|---|---|---|
| Versions on, ids, read/head/presign/copy by `versionId`, restore by copy | yes | same | same |
| `null` version of a file written before versioning | readable | same | same |
| `If-Match` / `If-None-Match` on PUT and copy | 412 | same | same |
| Delete markers stack; removing both undeletes; read of a marker | 405 | same | same |
| A deleted version | 404 `NoSuchVersion` | same | same |
| A malformed version id | 400 `InvalidArgument` | 404 `NoSuchVersion` | same as AWS |
| A copy's storage class (source STANDARD_IA) | STANDARD | keeps the source's | STANDARD (the class is refused, see below) |
| `STANDARD_IA` and `GLACIER` on PUT | accepted | accepted | 400 `InvalidStorageClass` |
| Copy from a GLACIER version | 403 `InvalidObjectState` | succeeds | not run (no GLACIER) |
| Read of a GLACIER version | 403 `InvalidObjectState` | same | not run |
| `HeadObject` reports `StorageClass` | for non-STANDARD | yes | never |
| Paging `ListObjectVersions` (`MaxKeys=3` over 8) | 3 pages | same | same |
| `Delimiter='/'` gives `CommonPrefixes`; a prefix counts toward `MaxKeys` | yes | same | same |
| Put, put, delete in one second: listed newest first, the marker `IsLatest` | yes | same | same |
| Suspended: writes and deletes keep one `null` entry | yes | same | same |
| `Status=Disabled` | 400 | 400 `MalformedXML` | 400 `InvalidArgument` |
| Noncurrent-version lifecycle rule | round trips | same | same |
| Refusals with keys lacking the version permissions | 403 | not run (MiniStack checks no permissions) | 403, see below |

MiniStack 1.5.46 answered every call as 1.6.2 does. RustFS 1.0.7 (`rustfs/rustfs:latest` on this
date) answered every call as 1.0.6 does; 1.0.6 is the digest the RustFS ITs pin.

Not run, because they need the user's own accounts: AWS, Wasabi, DigitalOcean Spaces, IDrive e2,
Backblaze B2, Cloudflare R2. The README says how to run them.

## RustFS: what traded keys may do

The question: do keys a RustFS console user gets from RustFS's STS carry `s3:ListBucketVersions`
and `s3:GetObjectVersion` by default?

They carry exactly the policies the token names, nothing more. RustFS 1.0.6 (the pinned digest),
configured as `RustFsSupport#trusting` configures it, traded a token from a throwaway OpenID issuer
with `AssumeRoleWithWebIdentity`. The policy claim named:

| Policy claim | `GetBucketVersioning` | `ListObjectVersions` | `GetObject` current | `GetObject` by version id | `ListObjectsV2` |
|---|---|---|---|---|---|
| `readonly` (built in: `GetObject` only) | 403 | 403 | OK | 403 | 403 |
| `readwrite` (built in: `s3:*`) | OK | OK | OK | OK | OK |
| `consoleAdmin` (built in) | OK | OK | OK | OK | OK |
| custom: `ListBucket`, `GetObject` | 403 | 403 | OK | 403 | OK |
| custom: the above plus `ListBucketVersions`, `GetObjectVersion`, `GetBucketVersioning` | OK | OK | OK | OK | OK |

`AssumeRole` with a console user's own keys gave the same answers for `readonly` and `readwrite`.

So RustFS checks the version actions apart from `ListBucket` and `GetObject`, as AWS does. Only
the wildcard policies (`readwrite`, `consoleAdmin`) include them. A provider whose console users
hold a narrower custom policy must add the three version actions, or history will be refused.

## Raw output

### MiniStack 1.6.2

```
01 GetBucketVersioning (new bucket): [OK] {}
02 PutBucketVersioning Enabled: [OK] 200
03 GetBucketVersioning: [OK] "Enabled"
04 PutObject returns VersionId: [OK] ["e4b7c373-3802-40b4-a52c-ccf9b5d84674", "d4598192-df69-4ab6-9c02-113243dd6b78", "3c41fa40-e560-43d1-af6b-6717b6b4fa65"]
05 ListObjectVersions Prefix=a.txt: [OK] {"Versions": [["a.txt", "3c41fa40-e560-43d1-af6b-6717b6b4fa65", true, "STANDARD"], ["a.txt", "d4598192-df69-4ab6-9c02-113243dd6b78", false, "STANDARD"], ["a.txt", "e4b7c373-3802-40b4-a52c-ccf9b5d84674", false, "STANDARD_IA"], ["a.txt.bak", "2e66e661-2fc9-494b-8b4b-3f2bebece767", true, "STANDARD"]], "DeleteMarkers": [], "CommonPrefixes": null, "IsTruncated": false, "NextKeyMarker": null, "NextVersi
06 pre-versioning object has null id: [OK] {"Versions": [["pre.txt", "null", true, "STANDARD"]], "DeleteMarkers": [], "CommonPrefixes": null, "IsTruncated": false, "NextKeyMarker": null, "NextVersionIdMarker": null}
07 GetObject versionId=v1: [OK] "v1"
08 HeadObject versionId=v1 (VersionId, StorageClass): [OK] ["e4b7c373-3802-40b4-a52c-ccf9b5d84674", "STANDARD_IA"]
09 GetObject versionId=null: [OK] "before"
10 Presigned GET with versionId: [OK] "v1"
11 CopyObject from ?versionId=v1 (restore): [OK] "e196c322-efd7-4f61-879a-3ce86156724b"
12 after restore, current content: [OK] "v1"
13 restored copy storage class (source was STANDARD_IA): [OK] "STANDARD_IA"
14 CopyObject dest If-Match wrong ETag (expect 412): [ERR] "412 PreconditionFailed: At least one of the pre-conditions you specified did not hold"
15 CopyObject dest If-None-Match * on existing (expect 412): [ERR] "412 PreconditionFailed: At least one of the pre-conditions you specified did not hold"
16 PutObject If-Match wrong (expect 412): [ERR] "412 PreconditionFailed: At least one of the pre-conditions you specified did not hold"
17 DeleteObject (plain) -> marker: [OK] [true, "e8aee393-c5d9-4045-a96b-1eea90c09701"]
18 GetObject after delete (expect 404): [ERR] "404 NoSuchKey: The specified key does not exist."
19 ListObjectsV2 hides deleted key: [OK] ["a.txt.bak", "pre.txt"]
20 second plain delete stacks a marker: [OK] [["a.txt", "3c59844a-9b36-40f8-8ce0-c888e0330606", true], ["a.txt", "e8aee393-c5d9-4045-a96b-1eea90c09701", false]]
21 GetObject on marker versionId (AWS: 405): [ERR] "405 MethodNotAllowed: The specified method is not allowed against this resource."
22 HeadObject on marker versionId (AWS: 405 + x-amz-delete-marker): [ERR] "405 405: Method Not Allowed"
23 removing both markers undeletes: [OK] "v1"
24 DeleteObject versionId=v2 (permanent): [OK] [false, false, false, false]
25 GetObject deleted version (expect 404 NoSuchVersion): [ERR] "404 NoSuchVersion: The specified version does not exist."
26 GetObject bad version id (AWS: 400 InvalidArgument): [ERR] "404 NoSuchVersion: The specified version does not exist."
27 paging MaxKeys=3 over 8 versions: [OK] [[3, ["p/x.txt:fdea10", "p/x.txt:6539dc", "p/x.txt:1dea72"], true, "p/x.txt", "1dea72"], [3, ["p/x.txt:638217", "p/x.txt:7baa7c", "p/y.txt:952dae"], true, "p/y.txt", "952dae"], [2, ["p/y.txt:045cd9", "p/y.txt:44f0fb"], false, null, ""]]
28 delimiter=/ at root: [OK] [{"Prefix": "p/"}]
29 Suspend: [OK] 200
30 GetBucketVersioning after suspend: [OK] "Suspended"
31 put while suspended -> id: [OK] [null, null, [["s.txt", "null", true, "STANDARD"]]]
32 delete while suspended -> null marker: [OK] {"Versions": [], "DeleteMarkers": [["s.txt", "null", true]], "CommonPrefixes": null, "IsTruncated": false, "NextKeyMarker": null, "NextVersionIdMarker": null}
33 Unversion (Status off) refused?: [ERR] "400 MalformedXML: The XML you provided was not well-formed or did not validate against our publish"
34 MFADelete reported: [OK] {"Status": "Suspended"}
35 lifecycle noncurrent expiry round trip: [OK] [{"ID": "nc", "Filter": {"Prefix": ""}, "Status": "Enabled", "NoncurrentVersionExpiration": {"NoncurrentDays": 30}}]
36 same second: put, put, delete -> listing order: [OK] {"sent (oldest first)": [["put", "cbdb9ad8"], ["put", "2f634d58"], ["del", "daba7d28"]], "took_s": 0.007, "versions order": ["2f634d58", "cbdb9ad8"], "IsLatest": [["del", "daba7d28"]], "latest is the delete marker": true, "versions newest first": true, "LastModified": ["2026-12-17T07:57:16.429000+00:00", "2026-12-17T07:57:16.431000+00:00", "2026-12-17T07:57:16.433000+00:00"]}
37 PutObject StorageClass=GLACIER: [OK] "5428c4d3-6534-454a-bbcd-4f0ec435358d"
38 ListObjectVersions reports the archived class: [OK] [["ced77079", "STANDARD"], ["5428c4d3", "GLACIER"]]
39 GetObject archived version (AWS: 403 InvalidObjectState): [ERR] "403 InvalidObjectState: The operation is not valid for the object's storage class"
40 HeadObject archived version (StorageClass): [OK] "GLACIER"
41 CopyObject from archived version (AWS: 403 InvalidObjectState): [OK] "9b80cbbf-8f23-4d9c-a83c-049570ef786d"
42 ListObjectVersions Prefix=d/ Delimiter=/: [OK] {"Versions": [["d/top.txt", true]], "CommonPrefixes": [{"Prefix": "d/sub/"}]}
43 ListObjectVersions Prefix=d/ Delimiter=/ MaxKeys=1 (prefix counts toward MaxKeys): [OK] {"Versions": [], "CommonPrefixes": [{"Prefix": "d/sub/"}], "IsTruncated": true, "NextKeyMarker": "d/sub/"}
44-47 limited keys: [SKIP] "set PROBE_LIMITED_ACCESS_KEY_ID / _SECRET_ACCESS_KEY to run the refusal cases"
```

### RustFS 1.0.6

```
01 GetBucketVersioning (new bucket): [OK] {}
02 PutBucketVersioning Enabled: [OK] 200
03 GetBucketVersioning: [OK] "Enabled"
04 PutObject returns VersionId: [OK] ["a61a3511-c224-48f8-968e-6dcd83aec90c", "2ae92c7c-ae20-47dd-b0f2-db080f298f92", "b99e179d-dd30-450b-9b5e-83635cbbb142"]
04a PutObject StorageClass=STANDARD_IA: [ERR] "400 InvalidStorageClass (wrote STANDARD instead)"
05 ListObjectVersions Prefix=a.txt: [OK] {"Versions": [["a.txt", "b99e179d-dd30-450b-9b5e-83635cbbb142", true, "STANDARD"], ["a.txt", "2ae92c7c-ae20-47dd-b0f2-db080f298f92", false, "STANDARD"], ["a.txt", "a61a3511-c224-48f8-968e-6dcd83aec90c", false, "STANDARD"], ["a.txt.bak", "1a63a7b8-3963-4326-b254-0b1e6c6f263d", true, "STANDARD"]], "DeleteMarkers": [], "CommonPrefixes": null, "IsTruncated": false, "NextKeyMarker": null, "NextVersionI
06 pre-versioning object has null id: [OK] {"Versions": [["pre.txt", "null", true, "STANDARD"]], "DeleteMarkers": [], "CommonPrefixes": null, "IsTruncated": false, "NextKeyMarker": null, "NextVersionIdMarker": null}
07 GetObject versionId=v1: [OK] "v1"
08 HeadObject versionId=v1 (VersionId, StorageClass): [OK] ["a61a3511-c224-48f8-968e-6dcd83aec90c", null]
09 GetObject versionId=null: [OK] "before"
10 Presigned GET with versionId: [OK] "v1"
11 CopyObject from ?versionId=v1 (restore): [OK] "fce3ce5f-512d-49c3-8832-84690d498072"
12 after restore, current content: [OK] "v1"
13 restored copy storage class (source was STANDARD_IA): [OK] "STANDARD"
14 CopyObject dest If-Match wrong ETag (expect 412): [ERR] "412 PreconditionFailed: At least one of the pre-conditions you specified did not hold"
15 CopyObject dest If-None-Match * on existing (expect 412): [ERR] "412 PreconditionFailed: At least one of the pre-conditions you specified did not hold"
16 PutObject If-Match wrong (expect 412): [ERR] "412 PreconditionFailed: At least one of the pre-conditions you specified did not hold"
17 DeleteObject (plain) -> marker: [OK] [true, "a4a5e932-306f-40e7-a942-8677457ebd0c"]
18 GetObject after delete (expect 404): [ERR] "404 NoSuchKey: The specified key does not exist."
19 ListObjectsV2 hides deleted key: [OK] ["a.txt.bak", "pre.txt"]
20 second plain delete stacks a marker: [OK] [["a.txt", "48c88856-4fe8-4011-a2f0-72f14eb6880c", true], ["a.txt", "a4a5e932-306f-40e7-a942-8677457ebd0c", false]]
21 GetObject on marker versionId (AWS: 405): [ERR] "405 MethodNotAllowed: The specified method is not allowed against this resource."
22 HeadObject on marker versionId (AWS: 405 + x-amz-delete-marker): [ERR] "405 405: Method Not Allowed"
23 removing both markers undeletes: [OK] "v1"
24 DeleteObject versionId=v2 (permanent): [OK] [false, false, false, false]
25 GetObject deleted version (expect 404 NoSuchVersion): [ERR] "404 NoSuchVersion: The specified version does not exist."
26 GetObject bad version id (AWS: 400 InvalidArgument): [ERR] "400 InvalidArgument: Invalid argument"
27 paging MaxKeys=3 over 8 versions: [OK] [[3, ["p/x.txt:30f388", "p/x.txt:02984a", "p/x.txt:1a9458"], true, "p/x.txt", "1a9458"], [3, ["p/x.txt:b99508", "p/x.txt:d1c0f4", "p/y.txt:826376"], true, "p/y.txt", "826376"], [2, ["p/y.txt:ec2d6f", "p/y.txt:4896d5"], false, null, ""]]
28 delimiter=/ at root: [OK] [{"Prefix": "p/"}]
29 Suspend: [OK] 200
30 GetBucketVersioning after suspend: [OK] "Suspended"
31 put while suspended -> id: [OK] [null, null, [["s.txt", "null", true, "STANDARD"]]]
32 delete while suspended -> null marker: [OK] {"Versions": [], "DeleteMarkers": [["s.txt", "null", true]], "CommonPrefixes": null, "IsTruncated": false, "NextKeyMarker": null, "NextVersionIdMarker": null}
33 Unversion (Status off) refused?: [ERR] "400 InvalidArgument: bucket versioning configuration has an invalid status"
34 MFADelete reported: [OK] {"Status": "Suspended"}
35 lifecycle noncurrent expiry round trip: [OK] [{"ID": "nc", "Filter": {"Prefix": ""}, "Status": "Enabled", "NoncurrentVersionExpiration": {"NoncurrentDays": 30}}]
36 same second: put, put, delete -> listing order: [OK] {"sent (oldest first)": [["put", "39c12022"], ["put", "daff5d5c"], ["del", "2e44b542"]], "took_s": 0.012, "versions order": ["daff5d5c", "39c12022"], "IsLatest": [["del", "2e44b542"]], "latest is the delete marker": true, "versions newest first": true, "LastModified": ["2026-12-17T08:14:46.908000+00:00", "2026-12-17T08:14:46.912000+00:00", "2026-12-17T08:14:46.916000+00:00"]}
37 PutObject StorageClass=GLACIER: [ERR] "400 InvalidStorageClass: The storage class you specified is not valid."
42 ListObjectVersions Prefix=d/ Delimiter=/: [OK] {"Versions": [["d/top.txt", true]], "CommonPrefixes": [{"Prefix": "d/sub/"}]}
43 ListObjectVersions Prefix=d/ Delimiter=/ MaxKeys=1 (prefix counts toward MaxKeys): [OK] {"Versions": [], "CommonPrefixes": [{"Prefix": "d/sub/"}], "IsTruncated": true, "NextKeyMarker": "d/sub/"}
44-47 limited keys: [SKIP] "set PROBE_LIMITED_ACCESS_KEY_ID / _SECRET_ACCESS_KEY to run the refusal cases"
```
