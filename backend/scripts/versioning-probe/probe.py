#!/usr/bin/env python3
"""Probe how an S3-compatible provider handles bucket versioning.

Usage:
    AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=... \
        python3 probe.py <endpoint-url> [--bucket NAME] [--region us-east-1] [--virtual-host]

Optional, for the refusal cases (keys that lack s3:GetBucketVersioning and
s3:ListBucketVersions / s3:GetObjectVersion on the bucket):
    PROBE_LIMITED_ACCESS_KEY_ID, PROBE_LIMITED_SECRET_ACCESS_KEY, PROBE_LIMITED_SESSION_TOKEN

The probe creates the bucket (or reuses an empty one named with --bucket),
turns versioning on, and leaves it there: versioning can never be turned off
again, so point it at a throwaway bucket. Keys are read from the environment
only and are never printed.
"""
import argparse
import json
import os
import re
import sys
import time
import urllib.request

import boto3
import botocore
from botocore.config import Config

ap = argparse.ArgumentParser()
ap.add_argument('endpoint', nargs='?', default=None,
                help='endpoint URL; omit for AWS itself')
ap.add_argument('--bucket', default='vtest-%d' % int(time.time()))
ap.add_argument('--region', default=os.environ.get('AWS_REGION', 'us-east-1'))
ap.add_argument('--virtual-host', action='store_true',
                help='virtual-host addressing (default: path-style)')
ap.add_argument('--archive-class', default='GLACIER',
                help='storage class for the archived-version case')
args = ap.parse_args()

cfg = Config(s3={'addressing_style': 'virtual' if args.virtual_host else 'path'},
             retries={'max_attempts': 1}, connect_timeout=5, read_timeout=20)


def client(prefix='AWS'):
    key = os.environ.get(f'{prefix}_ACCESS_KEY_ID')
    if not key:
        return None
    return boto3.client('s3', endpoint_url=args.endpoint, region_name=args.region, config=cfg,
                        aws_access_key_id=key,
                        aws_secret_access_key=os.environ.get(f'{prefix}_SECRET_ACCESS_KEY'),
                        aws_session_token=os.environ.get(f'{prefix}_SESSION_TOKEN'))


s3 = client('AWS')
if s3 is None:
    sys.exit('Set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY')
limited = client('PROBE_LIMITED')
R = {}


def status_and_code(e):
    return f"{e.response['ResponseMetadata']['HTTPStatusCode']} {e.response['Error'].get('Code')}"


def pick(answer, *keys):
    return tuple(answer.get(k) for k in keys)


def t(name, fn):
    print('..', name, flush=True, file=sys.stderr)
    try:
        R[name] = ('OK', fn())
    except botocore.exceptions.ClientError as e:
        R[name] = ('ERR', f"{status_and_code(e)}: {e.response['Error'].get('Message', '')[:80]}")
    except Exception as e:
        R[name] = ('EXC', repr(e)[:120])
    return R[name]


B = args.bucket
try:
    if args.region == 'us-east-1':
        s3.create_bucket(Bucket=B)
    else:
        s3.create_bucket(Bucket=B, CreateBucketConfiguration={'LocationConstraint': args.region})
except botocore.exceptions.ClientError as e:
    if e.response['Error'].get('Code') != 'BucketAlreadyOwnedByYou':
        raise

t('01 GetBucketVersioning (new bucket)',
  lambda: {k: v for k, v in s3.get_bucket_versioning(Bucket=B).items() if k != 'ResponseMetadata'})
s3.put_object(Bucket=B, Key='pre.txt', Body=b'before')
t('02 PutBucketVersioning Enabled',
  lambda: s3.put_bucket_versioning(Bucket=B, VersioningConfiguration={'Status': 'Enabled'})['ResponseMetadata']['HTTPStatusCode'])
t('03 GetBucketVersioning', lambda: s3.get_bucket_versioning(Bucket=B).get('Status'))


def put_v(i):
    body = f'v{i}'.encode()
    if i == 1:
        try:
            return s3.put_object(Bucket=B, Key='a.txt', Body=body, StorageClass='STANDARD_IA').get('VersionId')
        except botocore.exceptions.ClientError as e:
            # Some providers refuse the class; carry on in STANDARD and say so.
            R['04a PutObject StorageClass=STANDARD_IA'] = ('ERR', f'{status_and_code(e)} (wrote STANDARD instead)')
    return s3.put_object(Bucket=B, Key='a.txt', Body=body).get('VersionId')


v = [put_v(i) for i in range(1, 4)]
s3.put_object(Bucket=B, Key='a.txt.bak', Body=b'bak')
t('04 PutObject returns VersionId', lambda: v)


def lv(c=None, **kw):
    r = (c or s3).list_object_versions(Bucket=B, **kw)
    return {'Versions': [(x['Key'], x['VersionId'], x['IsLatest'], x.get('StorageClass')) for x in r.get('Versions', [])],
            'DeleteMarkers': [(x['Key'], x['VersionId'], x['IsLatest']) for x in r.get('DeleteMarkers', [])],
            'CommonPrefixes': r.get('CommonPrefixes'), 'IsTruncated': r.get('IsTruncated'),
            'NextKeyMarker': r.get('NextKeyMarker'), 'NextVersionIdMarker': r.get('NextVersionIdMarker')}


t('05 ListObjectVersions Prefix=a.txt', lambda: lv(Prefix='a.txt'))
t('06 pre-versioning object has null id', lambda: lv(Prefix='pre.txt'))
t('07 GetObject versionId=v1', lambda: s3.get_object(Bucket=B, Key='a.txt', VersionId=v[0])['Body'].read().decode())
t('08 HeadObject versionId=v1 (VersionId, StorageClass)',
  lambda: pick(s3.head_object(Bucket=B, Key='a.txt', VersionId=v[0]), 'VersionId', 'StorageClass'))
t('09 GetObject versionId=null', lambda: s3.get_object(Bucket=B, Key='pre.txt', VersionId='null')['Body'].read().decode())


def presigned_get(version_id):
    url = s3.generate_presigned_url('get_object', Params={'Bucket': B, 'Key': 'a.txt', 'VersionId': version_id})
    if not url.startswith(('http://', 'https://')):
        raise ValueError('presigned URL is not http(s): ' + url.split(':', 1)[0])
    # Security: the URL is the SDK's own presigned link to the endpoint given on the command line,
    # and its scheme is checked to be http(s) above, so urllib cannot be pointed at a file.
    # nosemgrep: python.lang.security.audit.dynamic-urllib-use-detected.dynamic-urllib-use-detected
    return urllib.request.urlopen(url, timeout=5).read().decode()


t('10 Presigned GET with versionId', lambda: presigned_get(v[0]))
t('11 CopyObject from ?versionId=v1 (restore)', lambda: s3.copy_object(
    Bucket=B, Key='a.txt', CopySource={'Bucket': B, 'Key': 'a.txt', 'VersionId': v[0]}, MetadataDirective='COPY').get('VersionId'))
t('12 after restore, current content', lambda: s3.get_object(Bucket=B, Key='a.txt')['Body'].read().decode())
t('13 restored copy storage class (source was STANDARD_IA)',
  lambda: s3.head_object(Bucket=B, Key='a.txt').get('StorageClass', 'STANDARD'))
t('14 CopyObject dest If-Match wrong ETag (expect 412)', lambda: s3.copy_object(
    Bucket=B, Key='a.txt', CopySource={'Bucket': B, 'Key': 'a.txt', 'VersionId': v[1]}, IfMatch='"deadbeef"'))
t('15 CopyObject dest If-None-Match * on existing (expect 412)', lambda: s3.copy_object(
    Bucket=B, Key='a.txt', CopySource={'Bucket': B, 'Key': 'a.txt', 'VersionId': v[1]}, IfNoneMatch='*'))
t('16 PutObject If-Match wrong (expect 412)', lambda: s3.put_object(Bucket=B, Key='a.txt', Body=b'x', IfMatch='"deadbeef"'))
t('17 DeleteObject (plain) -> marker',
  lambda: pick(s3.delete_object(Bucket=B, Key='a.txt'), 'DeleteMarker', 'VersionId'))
t('18 GetObject after delete (expect 404)', lambda: s3.get_object(Bucket=B, Key='a.txt'))
t('19 ListObjectsV2 hides deleted key', lambda: [o['Key'] for o in s3.list_objects_v2(Bucket=B).get('Contents', [])])
def second_delete():
    s3.delete_object(Bucket=B, Key='a.txt')
    return lv(Prefix='a.txt')['DeleteMarkers']


def delete_v2_for_good():
    s3.delete_object(Bucket=B, Key='a.txt', VersionId=v[1])
    return [x[1] == v[1] for x in lv(Prefix='a.txt')['Versions']]


t('20 second plain delete stacks a marker', second_delete)
markers = [m[1] for m in lv(Prefix='a.txt')['DeleteMarkers'] if m[0] == 'a.txt']
if markers:
    t('21 GetObject on marker versionId (AWS: 405)', lambda: s3.get_object(Bucket=B, Key='a.txt', VersionId=markers[0]))
    t('22 HeadObject on marker versionId (AWS: 405 + x-amz-delete-marker)',
      lambda: s3.head_object(Bucket=B, Key='a.txt', VersionId=markers[0]))
for marker in markers:
    s3.delete_object(Bucket=B, Key='a.txt', VersionId=marker)
t('23 removing both markers undeletes', lambda: s3.get_object(Bucket=B, Key='a.txt')['Body'].read().decode())
t('24 DeleteObject versionId=v2 (permanent)', delete_v2_for_good)
t('25 GetObject deleted version (expect 404 NoSuchVersion)', lambda: s3.get_object(Bucket=B, Key='a.txt', VersionId=v[1]))
t('26 GetObject bad version id (AWS: 400 InvalidArgument)', lambda: s3.get_object(Bucket=B, Key='a.txt', VersionId='nope'))
for i in range(5):
    s3.put_object(Bucket=B, Key='p/x.txt', Body=str(i).encode())
for i in range(3):
    s3.put_object(Bucket=B, Key='p/y.txt', Body=str(i).encode())


def page_all():
    out = []
    km = vm = None
    for _ in range(6):
        kw = {'Prefix': 'p/', 'MaxKeys': 3}
        if km:
            kw['KeyMarker'] = km
        if vm:
            kw['VersionIdMarker'] = vm
        r = s3.list_object_versions(Bucket=B, **kw)
        out.append((len(r.get('Versions', [])) + len(r.get('DeleteMarkers', [])),
                    [x['Key'] + ':' + x['VersionId'][:6] for x in r.get('Versions', [])],
                    r.get('IsTruncated'), r.get('NextKeyMarker'), (r.get('NextVersionIdMarker') or '')[:6]))
        if not r.get('IsTruncated'):
            return out
        km, vm = r.get('NextKeyMarker'), r.get('NextVersionIdMarker')
    out.append('STOPPED after 6 pages: never finished')
    return out


t('27 paging MaxKeys=3 over 8 versions', page_all)
t('28 delimiter=/ at root', lambda: lv(Delimiter='/')['CommonPrefixes'])


# Same second: two writes and a delete, as fast as the client can send them.
# AWS lists a key's entries newest first, versions and markers interleaved by
# time; SDKs split them into two lists, so the order must be rebuilt.
def same_second():
    t0 = time.time()
    ids = [('put', s3.put_object(Bucket=B, Key='ss.txt', Body=b'1').get('VersionId')),
           ('put', s3.put_object(Bucket=B, Key='ss.txt', Body=b'2').get('VersionId')),
           ('del', s3.delete_object(Bucket=B, Key='ss.txt').get('VersionId'))]
    took = round(time.time() - t0, 3)
    r = s3.list_object_versions(Bucket=B, Prefix='ss.txt')
    entries = ([('put', x['VersionId'], x['IsLatest'], x['LastModified'].isoformat()) for x in r.get('Versions', [])] +
               [('del', x['VersionId'], x['IsLatest'], x['LastModified'].isoformat()) for x in r.get('DeleteMarkers', [])])
    latest = [e[:2] for e in entries if e[2]]
    return {'sent (oldest first)': [(k, i[:8] if i else i) for k, i in ids], 'took_s': took,
            'versions order': [x['VersionId'][:8] for x in r.get('Versions', [])],
            'IsLatest': [(k, i[:8]) for k, i in latest],
            'latest is the delete marker': latest == [('del', ids[2][1])],
            'versions newest first': [x['VersionId'] for x in r.get('Versions', [])] == [ids[1][1], ids[0][1]],
            'LastModified': sorted({e[3] for e in entries})}


t('36 same second: put, put, delete -> listing order', same_second)


# Archived storage class: a version in GLACIER cannot be read or copied
# without a restore (AWS: 403 InvalidObjectState).
def archived():
    vid = s3.put_object(Bucket=B, Key='cold.txt', Body=b'cold', StorageClass=args.archive_class).get('VersionId')
    s3.put_object(Bucket=B, Key='cold.txt', Body=b'warm')
    return vid


status, cold = t('37 PutObject StorageClass=' + args.archive_class, archived)
if status == 'OK' and cold:
    t('38 ListObjectVersions reports the archived class',
      lambda: [(x[1][:8], x[3]) for x in lv(Prefix='cold.txt')['Versions']])
    t('39 GetObject archived version (AWS: 403 InvalidObjectState)',
      lambda: s3.get_object(Bucket=B, Key='cold.txt', VersionId=cold)['Body'].read().decode())
    t('40 HeadObject archived version (StorageClass)',
      lambda: s3.head_object(Bucket=B, Key='cold.txt', VersionId=cold).get('StorageClass'))
    t('41 CopyObject from archived version (AWS: 403 InvalidObjectState)', lambda: s3.copy_object(
        Bucket=B, Key='cold.txt', CopySource={'Bucket': B, 'Key': 'cold.txt', 'VersionId': cold}).get('VersionId'))

# Delimiter: folders come back as CommonPrefixes, the root's files as entries.
s3.put_object(Bucket=B, Key='d/sub/f.txt', Body=b'1')
s3.put_object(Bucket=B, Key='d/sub/f.txt', Body=b'2')
s3.put_object(Bucket=B, Key='d/top.txt', Body=b'1')


def folder_view(*paging, **kw):
    r = lv(Prefix='d/', Delimiter='/', **kw)
    return {'Versions': [(x[0], x[2]) for x in r['Versions']], 'CommonPrefixes': r['CommonPrefixes'],
            **{k: r[k] for k in paging}}


t('42 ListObjectVersions Prefix=d/ Delimiter=/', folder_view)
t('43 ListObjectVersions Prefix=d/ Delimiter=/ MaxKeys=1 (prefix counts toward MaxKeys)',
  lambda: folder_view('IsTruncated', 'NextKeyMarker', MaxKeys=1))

# Refusals, with keys that lack the versioning permissions.
if limited:
    t('44 limited keys: GetBucketVersioning (expect 403 AccessDenied)',
      lambda: limited.get_bucket_versioning(Bucket=B).get('Status'))
    t('45 limited keys: ListObjectVersions (expect 403 AccessDenied)', lambda: lv(limited, Prefix='a.txt'))
    t('46 limited keys: GetObject versionId=v1 (expect 403 AccessDenied)',
      lambda: limited.get_object(Bucket=B, Key='a.txt', VersionId=v[0])['Body'].read().decode())
    t('47 limited keys: GetObject current (expect OK if s3:GetObject held)',
      lambda: limited.get_object(Bucket=B, Key='a.txt')['Body'].read().decode())
else:
    R['44-47 limited keys'] = ('SKIP', 'set PROBE_LIMITED_ACCESS_KEY_ID / _SECRET_ACCESS_KEY to run the refusal cases')

# Suspended, last: it changes what every write above would have done.
t('29 Suspend', lambda: s3.put_bucket_versioning(
    Bucket=B, VersioningConfiguration={'Status': 'Suspended'})['ResponseMetadata']['HTTPStatusCode'])
t('30 GetBucketVersioning after suspend', lambda: s3.get_bucket_versioning(Bucket=B).get('Status'))
t('31 put while suspended -> id', lambda: [s3.put_object(Bucket=B, Key='s.txt', Body=b'1').get('VersionId'),
                                         s3.put_object(Bucket=B, Key='s.txt', Body=b'2').get('VersionId'),
                                         lv(Prefix='s.txt')['Versions']])


def delete_while_suspended():
    s3.delete_object(Bucket=B, Key='s.txt')
    return lv(Prefix='s.txt')


def lifecycle_round_trip():
    s3.put_bucket_lifecycle_configuration(Bucket=B, LifecycleConfiguration={'Rules': [
        {'ID': 'nc', 'Status': 'Enabled', 'Filter': {'Prefix': ''}, 'NoncurrentVersionExpiration': {'NoncurrentDays': 30}}]})
    return s3.get_bucket_lifecycle_configuration(Bucket=B)['Rules']


t('32 delete while suspended -> null marker', delete_while_suspended)
t('33 Unversion (Status off) refused?', lambda: s3.put_bucket_versioning(
    Bucket=B, VersioningConfiguration={'Status': 'Disabled'}))
t('34 MFADelete reported', lambda: {k: v for k, v in s3.get_bucket_versioning(Bucket=B).items() if k != 'ResponseMetadata'})
t('35 lifecycle noncurrent expiry round trip', lifecycle_round_trip)

for k in sorted(R, key=lambda n: (int(re.match(r'\d+', n).group()), n)):
    st, val = R[k]
    print(f"{k}: [{st}] {json.dumps(val, default=str)[:400]}")
