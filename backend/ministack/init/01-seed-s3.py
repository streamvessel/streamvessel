"""Seeds the local S3 backend used by `bootRun --spring.profiles.active=dev`.

MiniStack runs every ready.d script on each start and holds /_ministack/ready at 503 until
they finish, which is what the compose healthcheck waits on. One boto3 process rather than a
shell script driving the AWS CLI: each `aws` invocation costs seconds of interpreter startup,
which a dozen of them turn into a visible delay on every `bootRun`.
"""

import os

import boto3

ENDPOINT = "http://127.0.0.1:" + os.environ.get("GATEWAY_PORT", "4566")
REGION = os.environ.get("MINISTACK_REGION", "us-east-1")

# Dev-only rule, deliberately not the app's own SP_CORS_RULE: CorsService rewrites that one from
# app.web-app.origins, so a seeded copy would only be replaced the first time the app touches it.
CORS = {
    "CORSRules": [
        {
            "ID": "SV_DEV_CORS",
            "AllowedOrigins": ["*"],
            "AllowedMethods": ["GET", "PUT", "POST", "DELETE", "HEAD"],
            "AllowedHeaders": ["*"],
            "ExposeHeaders": ["ETag", "Access-Control-Allowed-Origin", "x-amz-acl"],
            "MaxAgeSeconds": 3000,
        }
    ]
}

README = b"""StreamVessel local dev bucket, seeded by ministack/init/01-seed-s3.py.
Delete anything here freely - only a bucket that no longer exists is re-seeded.
"""

NOTES = b"""# Dev notes

The nested prefixes here exist so the object browser has folders to walk into.
"""

LOGO = b"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">
  <rect width="64" height="64" rx="12" fill="#1f6feb"/>
  <path d="M18 40 L32 18 L46 40 Z" fill="#ffffff"/>
</svg>
"""

BUCKETS = {
    "sv-dev": [
        ("readme.txt", "text/plain", README),
        ("documents/notes.md", "text/markdown", NOTES),
        ("documents/reports/2026-q1.csv", "text/csv", b"quarter,uploads,bytes\n2026-Q1,1284,90112345\n"),
        ("documents/reports/2026-q2.csv", "text/csv", b"quarter,uploads,bytes\n2026-Q2,1571,120884736\n"),
        ("logs/app.log", "text/plain", b"2026-01-02T09:14:11Z INFO started\n"),
    ],
    "sv-dev-media": [
        ("images/logo.svg", "image/svg+xml", LOGO),
        ("samples/1mb.bin", "application/octet-stream", os.urandom(1024 * 1024)),
    ],
    "sv-dev-empty": [],
}


def main():
    s3 = boto3.client(
        "s3",
        endpoint_url=ENDPOINT,
        region_name=REGION,
        aws_access_key_id=os.environ.get("AWS_ACCESS_KEY_ID", "test"),
        aws_secret_access_key=os.environ.get("AWS_SECRET_ACCESS_KEY", "test"),
    )

    # Existence comes from ListBuckets, never HeadBucket: MiniStack answers a HEAD for a missing
    # bucket with no response at all, so the client sits there until its read timeout expires.
    existing = {b["Name"] for b in s3.list_buckets()["Buckets"]}

    for bucket, objects in BUCKETS.items():
        # Objects are written only for a bucket this run created, so a restart never resurrects
        # files deleted while testing (S3_PERSIST=1 keeps the data across restarts).
        if bucket not in existing:
            s3.create_bucket(Bucket=bucket)
            for key, content_type, body in objects:
                s3.put_object(Bucket=bucket, Key=key, ContentType=content_type, Body=body)
            print("created {} with {} object(s)".format(bucket, len(objects)))
        s3.put_bucket_cors(Bucket=bucket, CORSConfiguration=CORS)

    print("seed complete:", ", ".join(sorted(existing | BUCKETS.keys())))


main()
