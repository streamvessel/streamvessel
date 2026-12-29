import { Injectable, NgZone } from '@angular/core';
import { S3Service } from "../../../service/s3-service";
import { catchError, concat, concatMap, defer, EMPTY, from, lastValueFrom, MonoTypeOperatorFunction, Observable, of, OperatorFunction, reduce, Subscription, switchMap, throwError } from 'rxjs';
import { ConnectionScope, scopeRoot } from '../../../common/connection-scope';
import { FileCopiedMoved } from '../../../file-actions/file-copy-move/FileCopiedMoved';
import { ObjectMetadata } from '../../../service/dto/ObjectMetadata';
import { DeletedObjects, DeleteSummary, StopSignal } from '../../../service/dto/delete-summary';
import { FolderPageOptions, ListPage } from '../../../service/dto/list-page';
import { totalFolderDelete } from '../../../service/total-folder-delete';
import { S3Object } from '../../../service/dto/s3-object';
import { UnfinishedUpload, UnfinishedUploadParts } from '../../../service/dto/unfinished-upload';
import { captureResponseHeaders, Credentials, S3ClientService } from "./s3-client.service";
import type { MetricDataResult } from '@aws-sdk/client-cloudwatch';
import mime from 'mime';
import { tabSafeType } from '../../../common/file-types';
import { getFileNameFromPath } from '../../../common/key-path';
import { lastKey } from '../../../common/key-order';

import {
    AbortMultipartUploadCommand,
    BucketLocationConstraint,
    CopyObjectCommand,
    CreateBucketCommand,
    DeleteObjectCommand,
    DeleteObjectCommandInput,
    DeleteObjectsCommand,
    DeleteObjectsCommandInput,
    GetBucketVersioningCommand,
    GetObjectCommand,
    GetObjectCommandInput,
    GetObjectCommandOutput,
    HeadBucketCommand,
    HeadObjectCommand,
    HeadObjectCommandOutput,
    ListBucketsCommand,
    ListMultipartUploadsCommand,
    ListObjectsV2Command,
    ListObjectsV2CommandInput,
    ListObjectsV2CommandOutput,
    ListObjectVersionsCommand,
    ListObjectVersionsCommandOutput,
    ListPartsCommand,
    Part,
    PutObjectCommand,
    PutObjectCommandOutput,
    S3Client
} from '@aws-sdk/client-s3';
import { CredentialsStorageService } from "../../../service/credentials-storage.service";
import { last, map, scan, takeWhile } from "rxjs/operators";
import { MultipartTransferRequest, PartRange } from '../../../service/dto/multipart';
import { BytesMoved, countPartBytes } from '../../../service/bytes-moved';
import { outsideZone, outsideZoneToSubscriber } from '../../../../../utils/zone';
import { readToBlob } from '../../../common/read-to-blob';
import { MultipartPipelineService } from '../multipart-pipeline.service';
import {
    copySourceOf, isNotImplemented, SdkCopyPartTransport, SdkVersionRestoreTransport, sendPinned, sourceChangedOn412, writeThroughSdk,
} from './sdk-multipart-transport';
import { contentEncodingOf, contentLengthOf, eTagOf, objectAttributes } from '../object-attributes';
import {
    COPY_PART_CONCURRENCY, copyPartSize, MAX_SINGLE_COPY_BYTES, RELAY_MAX_OBJECT_BYTES, RELAY_PART_BYTES,
    RELAY_PART_CONCURRENCY,
} from '../../../service/multipart-plan';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { S3Connection } from "../../../service/dto/S3Connection";
import { CreatedBucket } from '../../../service/dto/CreatedBucket';
import { awsEndpointRegion, awsPartition, buildServiceUrl, startingRegion, TestResponseEnvelope } from '@stream-vessel/s3-endpoint-kit';
import { AWS_DEFAULT_REGION } from '../../../common/new-bucket';
import { collapseListingPages } from '../../../common/collapse-listing-pages';
import {
    BucketExposure,
    listingVerdict,
    objectVerdict,
    ProbedKey,
    Reading,
    unaddressable,
    unsupportedReading,
} from '../../../service/dto/bucket-exposure';
import { AnonymousProbe } from '../../../../../service/runtime/anonymous-probe';
import { BucketRegionCacheService } from './bucket-region-cache.service';
import { isAwsConnection, isPlainRegion, listingProbeUrl, objectProbeUrl, probeBaseUrl } from './exposure-probe-url';
import { BucketSizeChunk, BucketMetrics, CHUNK_OBJECTS, CHUNK_PAGES, isInvalidTokenRefusal } from '../../../service/dto/bucket-size';
import { UnsupportedOnTarget } from '../../../service/dto/unsupported-on-target';
import { HistorySizeChunk } from '../../../service/dto/history-size';
import { desktopApp, targetName } from '../../../../../service/target';
import { buildMetricQueries, METRICS_WINDOW_DAYS, readMetricResults } from './cloudwatch-metrics';
import { answersSpan, ByteSpan, RangeNotHonoured, rangeHeader } from '../../../service/dto/byte-span';
import { failureStatus, isWriteConflict, StoredFile, strongEtag, WriteConflict, WrittenFile } from '../../../service/dto/stored-file';
import { sameEtag } from '../../../service/dto/etag';
import {
    BucketVersioningFacts, BucketVersioningStatus, ExpectedCurrent, NULL_VERSION_ID, ObjectVersion, ObjectVersionPage,
    RestoredVersion, UndeleteRequest, UndeleteResult, VersionCursor, VersionRef,
} from '../../../service/dto/object-version';
import { keyHistoryPage } from '../../../common/version-timeline';
import { deletedListingPage, versionCursorOf } from '../../../common/deleted-listing';


/**
 * The SDK names the client's region as the constraint of every CreateBucket outside us-east-1.
 * Where none was asked, that is a region the provider may call by another name (R2's `auto`, a
 * MinIO's own) and refuse, so the constraint is taken back out after it is added, as the
 * backend leaves it out.
 */
function omitLocationConstraint(command: CreateBucketCommand): void {
    command.middlewareStack.addRelativeTo(
        (next: any) => (args: any) => {
            delete args.input.CreateBucketConfiguration;
            return next(args);
        },
        { relation: 'after', toMiddleware: 'locationConstraintMiddleware', name: 'omitLocationConstraint' },
    );
}
const BATCH_SIZE = 1000

/** How long a viewer's link lives. A media element keeps requesting ranges while it plays and
 *  seeks, so the link has to outlast a viewing, not just the first request. */
const VIEW_LINK_SECONDS = 60 * 60;

/** A history page the dialog asks for at a time; it asks again on Load older. */
const VERSION_PAGE_SIZE = 100;

/** Entries a folder's undelete reads per call, as the server's `UNDELETE_PAGE_SIZE`. */
const UNDELETE_PAGE_SIZE = 200;

/** A ListObjectVersions answer's two lists as one list of entries, versions first. */
function versionEntries(output: Pick<ListObjectVersionsCommandOutput, 'Versions' | 'DeleteMarkers'>): ObjectVersion[] {
    return [
        ...(output.Versions ?? []).map(version => ({
            key: version.Key!, versionId: version.VersionId ?? NULL_VERSION_ID, latest: !!version.IsLatest, deleteMarker: false,
            size: version.Size, lastModified: version.LastModified?.toISOString(), etag: version.ETag,
            storageClass: version.StorageClass,
        })),
        ...(output.DeleteMarkers ?? []).map(marker => ({
            key: marker.Key!, versionId: marker.VersionId ?? NULL_VERSION_ID, latest: !!marker.IsLatest, deleteMarker: true,
            lastModified: marker.LastModified?.toISOString(),
        })),
    ];
}

/** The cursor to a ListObjectVersions answer's next page, if it has one. */
function nextVersionCursor(output: ListObjectVersionsCommandOutput): VersionCursor | undefined {
    return output.IsTruncated && output.NextKeyMarker
        ? { keyMarker: output.NextKeyMarker, versionIdMarker: output.NextVersionIdMarker }
        : undefined;
}

/** One page of `key`'s history from a ListObjectVersions answer by `Prefix=key`. */
function keyHistoryOf(key: string, output: ListObjectVersionsCommandOutput): ObjectVersionPage {
    const entries = versionEntries(output);
    return keyHistoryPage(key, entries.filter(entry => !entry.deleteMarker), entries.filter(entry => entry.deleteMarker),
        nextVersionCursor(output));
}

/**
 * Whether the app's page can load a link itself, in an `<img>` or `<video>`. The extension's and
 * the desktop's pages are secure contexts, so Chrome upgrades a plain-http media request to https
 * (mixed content), which an http-only endpoint such as a LAN MinIO does not answer. Loopback is
 * trusted as it is. A link refused here is read through the SDK instead, which reached it before.
 */
export function pageCanLoad(link: string): boolean {
    try {
        const { protocol, hostname } = new URL(link);
        return protocol === 'https:' || hostname === 'localhost' || hostname === '[::1]'
            || /^127\.\d+\.\d+\.\d+$/.test(hostname);
    } catch {
        return false;
    }
}

/** `encodeURIComponent` leaves `'()*` alone, which RFC 8187 does not allow in this value. */
function attachmentNamed(key: string): string {
    const name = encodeURIComponent(getFileNameFromPath(key))
        .replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    return `attachment; filename*=UTF-8''${name}`;
}

function lowercaseHeaders(headers: Record<string, string> | undefined): Record<string, string> {
    if (!headers) return {};
    const out: Record<string, string> = {};
    for (const k of Object.keys(headers)) out[k.toLowerCase()] = headers[k];
    return out;
}

/** ISO strings of one format compare as strings. */
function newestPartTime(current: string | undefined, parts: Part[]): string | undefined {
    return parts.reduce((latest, part) => {
        const at = part.LastModified?.toISOString();
        return at && (!latest || at > latest) ? at : latest;
    }, current);
}

/**
 * Builds a detector envelope from a failed SDK call.
 *
 * Header source differs from the success path: the `captureResponseHeaders` middleware only
 * records when the deserializer resolves, so on failure the headers live on the non-enumerable
 * `$response` smithy attaches in its deserializer catch block.
 */
export function envelopeFromError(err: any): TestResponseEnvelope {
    return {
        headers: lowercaseHeaders(err?.$response?.headers),
        errorCode: err?.Code ?? err?.name,
        errorResource: err?.Resource ?? err?.Error?.Resource,
    };
}

/**
 * A key structurally worth asking a stranger about: not a folder marker (a trailing `/`), and
 * not a key that a `.`/`..` path segment would make `fetch` resolve to somewhere else.
 *
 * A key with a `.` or `..` path segment is skipped because it would not be the key that got
 * asked about. WHATWG URL — which `fetch` applies — resolves dot segments away, so `..`
 * probes the bucket root and `a/../../x` probes `/x`; percent-encoding cannot save it, since
 * `%2E%2E` is normalised the same way. The answer would then be reported against a
 * `probedKey` that was never requested: corroboration still blocks a false `public`, but a
 * confident `private` naming the wrong key is a lie on screen. Skipping can only cost the
 * bucket an `empty` reading, which is honest.
 */
function isProbableKey(key: string | undefined): boolean {
    return !!key
        && !key.endsWith('/')
        && key.split('/').every(segment => segment !== '.' && segment !== '..');
}

/**
 * The best structurally probable object in a listing page, with what that listing recorded
 * about it.
 *
 * Preferred among survivors: one with a positive size. A zero-byte object that is *not* a
 * folder marker — a stray `.keep`, a placeholder some other tool wrote — proves nothing on a
 * 200: an empty representation answers 416 Range Not Satisfiable to `Range: bytes=0-0`, which
 * `objectVerdict` reads as `unknown`/`status`. Picked first regardless of size, such a key
 * would silently hide a bucket that is NOT listable but DOES serve its real objects — exactly
 * the case the two probes exist to catch. Falling back to the first probable key when every
 * survivor is zero-byte still corroborates: a 200 there matches by ETag, or by size since
 * `0 === 0`.
 *
 * A page with no probable key at all reads `empty` — a deliberately conservative gap. The size
 * and ETag travel with the key because an anonymous 200 is only proof once it matches one of
 * them.
 */
function firstProbableKey(output: ListObjectsV2CommandOutput): ProbedKey | undefined {
    const probable = (output.Contents ?? []).filter(candidate => isProbableKey(candidate.Key));
    const content = probable.find(candidate => (candidate.Size ?? 0) > 0) ?? probable[0];
    return content ? { key: content.Key, size: content.Size, etag: content.ETag } : undefined;
}

function serviceUrl(endpoint: string): string {
    try {
        return buildServiceUrl(endpoint).toLowerCase();
    } catch {
        return '';
    }
}

/**
 * Whether two records certainly dial one server. Any difference at all answers false:
 * certainty here is transport-level, and deciding that two spellings of one provider are
 * one storage would take namespace research this deliberately does not do.
 */
export function sameEndpoint(a: S3Connection, b: S3Connection): boolean {
    // Only AWS may leave this blank; the SDK then derives the host from the region, and
    // bucket names are unique per partition rather than across them.
    if (!a.serviceEndpoint && !b.serviceEndpoint) {
        return awsPartition(a.region) === awsPartition(b.region);
    }
    const urlA = serviceUrl(a.serviceEndpoint);
    return !!urlA && urlA === serviceUrl(b.serviceEndpoint);
}

const gib = (bytes: number) => Math.round(bytes / 1024 ** 3);

const OVER_RELAY_CEILING = (size: number) =>
    `This object is ${gib(size)} GiB. Copying between two device connections goes through this `
    + `browser in ${gib(RELAY_MAX_OBJECT_BYTES)} GiB at most.`;

const ENCODED_ACROSS =
    'This object is stored compressed, and the browser unpacks it on the way through, so the copy '
    + 'would be labelled wrongly at the other end.';

const NO_ETAG_ACROSS =
    'Could not read the source object ETag, so the copy cannot be checked part by part.';

/**
 * S3 answers 403 where GetObject is denied, and for a missing key to a policy without
 * s3:ListBucket on the whole bucket (one scoped to a prefix, or one that requires a delimiter):
 * the folder's own listing may still be allowed, so `describeObject` sends the caller to page it.
 */
function pageInsteadOn403(err: any): unknown {
    return err?.$metadata?.httpStatusCode === 403 ? new UnsupportedOnTarget('describeObject', targetName()) : err;
}

@Injectable({
    providedIn: 'root'
})
export class S3LocalService implements S3Service {

    constructor(private s3ClientService: S3ClientService,
                private credentialsStorageService: CredentialsStorageService,
                private zone: NgZone,
                private pipeline: MultipartPipelineService,
                private anonymousProbe: AnonymousProbe,
                private bucketRegionCache: BucketRegionCacheService,
    ) {
    }

    private async connectionFor(storageDescriptor: ConnectionScope): Promise<S3Connection> {
        const connection = await this.credentialsStorageService.getS3(storageDescriptor.connectionId);
        if (!connection) {
            throw new Error(`Connection ${storageDescriptor.connectionId} no longer exists.`);
        }
        return connection;
    }

    private async clientFor(storageDescriptor: ConnectionScope, bucket: string = storageDescriptor.rootId): Promise<S3Client> {
        const connection = await this.connectionFor(storageDescriptor);
        return this.s3ClientService.getS3Client(connection, bucket);
    }

    private clientFor$(storageDescriptor: ConnectionScope, bucket: string = storageDescriptor.rootId): Observable<S3Client> {
        return defer(() => this.clientFor(storageDescriptor, bucket));
    }

    getBucketsOfConnection(
        connection: S3Connection, sessionToken?: string,
    ): Observable<{ buckets: string[]; headers: Record<string, string>; region: string }> {
        return from(this.runUnscopedProbe(connection, sessionToken)).pipe(catchError(this.handleTypeError));
    }

    private async runUnscopedProbe(
        connection: S3Connection, sessionToken?: string,
    ): Promise<{ buckets: string[]; headers: Record<string, string>; region: string }> {
        const start = startingRegion(connection.serviceEndpoint, connection.region);
        const client = this.testClient(connection, sessionToken, start);
        // A bucket-scoped endpoint answers ListBuckets with 200 + an empty list, so the
        // x-amz-bucket-region header is the only signal that the endpoint is not a service one.
        const sink = captureResponseHeaders(client);
        const output = await client.send(new ListBucketsCommand({}));
        const headers = lowercaseHeaders(sink.headers);
        return {
            buckets: output.Buckets?.map(bucket => bucket.Name || '') || [],
            headers,
            region: headers['x-amz-bucket-region'] ?? await testedRegion(client, start, connection),
        };
    }

    /**
     * The connection test's client, corrected like every device call (`correctingClient`) even
     * under a typed region: the user is watching, and the form adopts the region it ends in.
     * No retries, so a test answers promptly.
     */
    private testClient(connection: S3Connection, sessionToken: string | undefined, region: string): S3Client {
        return this.s3ClientService.correctingClient(
            connection, { accessKey: connection.accessKey, secretKey: connection.secretKey, sessionToken },
            region, undefined, 0);
    }

    /**
     * Built from the connection rather than through `clientFor`: that resolves the bucket's
     * region with GetBucketLocation, which a bucket that does not exist yet cannot answer, and
     * the fallback it caches for the name would then be a guess.
     */
    createBucket(connection: S3Connection, name: string, region?: string): Observable<CreatedBucket> {
        return defer(() => this.createBucketAsync(connection, name, region)).pipe(
            catchError(this.handleTypeError),
            outsideZone(this.zone),
        );
    }

    private async createBucketAsync(connection: S3Connection, name: string, region?: string): Promise<CreatedBucket> {
        const creds = await this.s3ClientService.resolveCredentials(connection);
        const endpoint = (connection.serviceEndpoint ?? '').trim();
        const aws = isAwsConnection(endpoint);
        // A named AWS endpoint is the only host the connection reaches (a FIPS or VPC one kept
        // for a reason), so the bucket goes to the region it names. With none, the SDK derives
        // the host from the region asked. Off AWS the endpoint is what places a bucket.
        const target = aws
            ? (endpoint && awsEndpointRegion(endpoint)) || region || connection.region || AWS_DEFAULT_REGION
            : startingRegion(endpoint, connection.region);
        // No retries: a create the provider took whose answer was lost would retry into
        // BucketAlreadyOwnedByYou, as the web path's noRetry() also avoids. A refusal for the
        // signing region was not taken, so it is corrected as on every other device call.
        const client = this.s3ClientService.signingClient(connection, creds, name, target, 0);
        // us-east-1 is S3's default location and refuses being named as a constraint. Off AWS
        // a region is sent as given: an R2 location hint, or what a server was set up with.
        const constraint = aws ? (target !== AWS_DEFAULT_REGION ? target : undefined) : region?.trim() || undefined;
        const command = new CreateBucketCommand({
            Bucket: name,
            ...(constraint && {
                CreateBucketConfiguration: { LocationConstraint: constraint as BucketLocationConstraint },
            }),
        });
        if (!constraint) {
            omitLocationConstraint(command);
        }
        await client.send(command);
        if (aws) {
            // Fire-and-forget: the bucket exists whether or not the hint is kept.
            void this.bucketRegionCache.set(connection.connectionId, name, target);
        }
        return { name, region: aws ? target : constraint, cors: null };
    }

    probeScopedConnection(
        connection: S3Connection, bucket: string, prefix: string, sessionToken?: string,
    ): Observable<{ result: import('../../../service/dto/TestConnectionResult').TestConnectionResult; envelope: TestResponseEnvelope }> {
        return from(this.runScopedProbe(connection, bucket, prefix, sessionToken));
    }

    private async runScopedProbe(
        connection: S3Connection, bucket: string, prefix: string, sessionToken?: string,
    ): Promise<{ result: import('../../../service/dto/TestConnectionResult').TestConnectionResult; envelope: TestResponseEnvelope }> {
        const start = startingRegion(connection.serviceEndpoint, connection.region);
        const client = this.testClient(connection, sessionToken, start);
        const sink = captureResponseHeaders(client);
        try {
            await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix || undefined, MaxKeys: 1 }));
            // The SDK follows a 301 itself on a derived host, so the signed region can be
            // stale while the header names the region that answered.
            const headers = lowercaseHeaders(sink.headers);
            return {
                result: {
                    mode: 'scoped' as const, bucket, prefix,
                    region: headers['x-amz-bucket-region'] ?? await testedRegion(client, start, connection),
                },
                envelope: { headers },
            };
        } catch (listErr) {
            // On the same client, so the advisory HeadBucket runs in the region the list ended in.
            throw await this.refineProbeError(listErr as Error, client, bucket);
        }
    }

    // ListObjectsV2 is authoritative; HeadBucket is advisory and only consulted to refine
    // the message when the list fails (distinguishing missing bucket / bucket-level deny /
    // prefix-level deny). The component's handleError maps the resulting name+phase.
    private async refineProbeError(listErr: Error, client: S3Client, bucket: string): Promise<Error> {
        if (listErr.name === 'TypeError') {
            listErr.name = 'HostNameError';
            listErr.message = "Can't connect to host";
            return listErr;
        }
        if (listErr.name === 'NoSuchBucket') {
            return listErr; // name alone drives the NoSuchBucket message
        }
        try {
            await client.send(new HeadBucketCommand({ Bucket: bucket }));
            listErr['phase'] = 'list-objects'; // bucket reachable, prefix listing denied -> PrefixForbidden
        } catch (headErr: any) {
            listErr['probe'] = { headBucket: headErr };
            if (headErr?.name === 'NoSuchBucket') {
                listErr.name = 'NoSuchBucket';
            } else {
                listErr['phase'] = 'head-bucket'; // can't see the bucket at all -> BucketForbidden
            }
        }
        return listErr;
    }

    listFilesWithCommonPrefixPaged(
        storageDescriptor: ConnectionScope,
        prefix: string,
        startToken?: string,
    ): Observable<ListPage> {
        return this.clientFor$(storageDescriptor)
            .pipe(
                switchMap(s3Client => this.listPagesWith(s3Client, storageDescriptor, prefix, startToken)),
            );
    }

    // One emission per S3 page, then completes — see the JSDoc on S3Service.listFilesWithCommonPrefixPaged.
    private listPagesWith(
        s3Client: S3Client,
        storageDescriptor: ConnectionScope,
        prefix: string,
        startToken?: string,
    ): Observable<ListPage> {
        return this.listAllObjectsWithPrefixPrivate(s3Client, storageDescriptor.rootId, prefix, null, startToken)
            .pipe(
                map((response: ListObjectsV2CommandOutput) => ({
                    files: (response.Contents ?? []).map(content => ({
                        bucket: storageDescriptor.rootId,
                        key: content.Key,
                        size: content.Size,
                        lastModified: content.LastModified?.toString(),
                    } as S3Object)),
                    nextContinuationToken: response.NextContinuationToken,
                })),
            );
    }

    /** One ListObjectsV2 request, never a drain: the view asks for the next page as it scrolls. */
    listFolderPage(storageDescriptor: ConnectionScope, path: string,
                   options: FolderPageOptions = {}): Observable<ListPage> {
        const bucket = storageDescriptor.rootId;
        if (options.includeDeleted) {
            const cursor = versionCursorOf(options.token);
            return this.clientFor$(storageDescriptor).pipe(
                switchMap(s3Client => from(s3Client.send(new ListObjectVersionsCommand({
                    Bucket: bucket,
                    Prefix: this.createPrefixFromPath(path),
                    Delimiter: '/',
                    MaxKeys: BATCH_SIZE,
                    ...(cursor ? { KeyMarker: cursor.keyMarker, VersionIdMarker: cursor.versionIdMarker } : {}),
                })))),
                map(output => {
                    const next = nextVersionCursor(output);
                    return deletedListingPage(bucket, {
                        entries: versionEntries(output),
                        folders: (output.CommonPrefixes ?? []).map(commonPrefix => commonPrefix.Prefix!),
                        ...(next ? { next } : {}),
                    }, options.foldersOnly);
                }),
            );
        }
        return this.clientFor$(storageDescriptor).pipe(
            switchMap(s3Client => from(s3Client.send(new ListObjectsV2Command({
                Bucket: bucket,
                Prefix: this.createPrefixFromPath(path),
                Delimiter: '/',
                MaxKeys: BATCH_SIZE,
                ContinuationToken: options.token,
            })))),
            map((response: ListObjectsV2CommandOutput) => {
                const folders: S3Object[] = (response.CommonPrefixes ?? [])
                    .map(commonPrefix => ({ bucket, key: commonPrefix.Prefix } as S3Object));
                const files: S3Object[] = options.foldersOnly ? [] : (response.Contents ?? []).map(content => ({
                    bucket,
                    key: content.Key,
                    size: content.Size,
                    lastModified: content.LastModified?.toString(),
                } as S3Object));
                return {
                    files: [...files, ...folders],
                    ...(response.IsTruncated && response.NextContinuationToken
                        ? { nextContinuationToken: response.NextContinuationToken } : {}),
                };
            }),
        );
    }

    listFilesAndSubfolders(storageDescriptor: ConnectionScope, path: string): Observable<S3Object[]> {
        const prefix = this.createPrefixFromPath(path);
        return this.clientFor$(storageDescriptor)
            .pipe(
                switchMap(s3Client => this.listAllObjectsWithPrefixPrivate(s3Client, storageDescriptor.rootId, prefix, "/")),
                map((response: ListObjectsV2CommandOutput) => {
                    const result = []
                    // Add objects (files)
                    result.push(...response.Contents
                        ? response.Contents.map(content => {
                            return {
                                bucket: storageDescriptor.rootId,
                                key: content.Key,
                                size: content.Size,
                                lastModified: content.LastModified.toString()
                            }
                        })
                        : [])
                    // Add common prefixes (subfolders)
                    result.push(...response.CommonPrefixes
                        ? response.CommonPrefixes.map(commonPrefix => {
                            return {
                                bucket: storageDescriptor.rootId,
                                key: commonPrefix.Prefix
                            }
                        })
                        : []
                    )
                    return result;
                }),
                collapseListingPages(),
            )
    }

    listSubfolders(storageDescriptor: ConnectionScope, path: string): Observable<S3Object[]> {
        const prefix = this.createPrefixFromPath(path);
        return this.clientFor$(storageDescriptor)
            .pipe(
                switchMap(s3Client => this.listAllObjectsWithPrefixPrivate(s3Client, storageDescriptor.rootId, prefix, "/")),
                map((response: ListObjectsV2CommandOutput) => {
                    const result = []
                    // Add objects (files)

                    // Add common prefixes (subfolders)
                    result.push(...response.CommonPrefixes
                        ? response.CommonPrefixes.map(commonPrefix => {
                            return {
                                bucket: storageDescriptor.rootId,
                                key: commonPrefix.Prefix
                            }
                        })
                        : []
                    )
                    return result;
                }),
                collapseListingPages(),
            )
    }

    listAllObjectsWithPrefixPrivate(
        s3Client: S3Client,
        bucketName: string,
        prefix: string,
        delimiter: string = null,
        startToken: string | undefined = undefined,
    ): Observable<ListObjectsV2CommandOutput> {
        return new Observable<ListObjectsV2CommandOutput>(subscriber => {
            let isCompleted = false;

            const fetchNextBatch = async (continuationToken: string | undefined = startToken) => {
                if (isCompleted) {
                    return;
                }
                try {
                    const params: ListObjectsV2CommandInput = {
                        Bucket: bucketName,
                        Prefix: prefix,
                        MaxKeys: BATCH_SIZE,
                        ContinuationToken: continuationToken,
                    };
                    if (delimiter) {
                        params.Delimiter = delimiter;
                    }

                    const command = new ListObjectsV2Command(params);
                    const response = await s3Client.send(command);
                    if (isCompleted) {
                        return;
                    }
                    subscriber.next(response);

                    if (response.IsTruncated && response.NextContinuationToken) {
                        setTimeout(() => void fetchNextBatch(response.NextContinuationToken), 0);
                    } else {
                        isCompleted = true;
                        subscriber.complete();
                    }
                } catch (error) {
                    isCompleted = true;
                    subscriber.error(error);
                }
            };

            void fetchNextBatch();

            return () => {
                isCompleted = true;
            };
        });
    }

    async getS3BucketObjectsListPromise(storageDescriptor: ConnectionScope, prefix: string): Promise<S3Object[]> {
        const s3client = await this.clientFor(storageDescriptor);

        const result: S3Object[] = [];
        let nextContinuationToken: string | undefined;

        do {
            const input: ListObjectsV2CommandInput = {
                Bucket: storageDescriptor.rootId,
                ContinuationToken: nextContinuationToken,
                Delimiter: '/',
                Prefix: this.createPrefixFromPath(prefix)
            };

            const command = new ListObjectsV2Command(input);
            const response: ListObjectsV2CommandOutput = await s3client.send(command);

            nextContinuationToken = response.NextContinuationToken;

            // Add common prefixes (directories)
            if (response.CommonPrefixes) {
                result.push(...response.CommonPrefixes.map(prefix => ({
                    bucket: storageDescriptor.rootId,
                    key: prefix.Prefix!,
                    size: undefined,
                    lastModified: undefined
                })));
            }

            // Add object summaries (files)
            if (response.Contents) {
                result.push(...response.Contents.map(summary => ({
                    bucket: storageDescriptor.rootId,
                    key: summary.Key!,
                    size: summary.Size,
                    lastModified: summary.LastModified.toString()
                })));
            }

        } while (nextContinuationToken);
        return result;
    }

    /**
     * Writes an object here part by part: one PutObject below the multipart threshold, the
     * pipeline over the SDK's own commands above it. `body` yields each part as a Blob slice
     * or bytes — never a stream, see writeThroughSdk.
     */
    uploadParts(request: MultipartTransferRequest): Observable<S3Object> {
        return this.writeParts(request).pipe(this.perObject());
    }

    /**
     * uploadParts delivering in the caller's zone, for a copy relayed in parts from another
     * connector: the copy queue asks from outside the zone, and its outcome stays there.
     */
    uploadPartsToCaller(request: MultipartTransferRequest): Observable<S3Object> {
        return this.writeParts(request).pipe(this.perObjectToCaller());
    }

    /**
     * One per-object operation's boundary: the SDK's TypeError becomes a readable failure,
     * and the run of commands is hidden from Zone.js — a folder copy is one of these per
     * object, and each turn of each command's wire would otherwise be a change detection
     * pass. Composed from the unwrapped internals (writeParts, readPart, metadataOf) and
     * applied once, at the top: a wrapped step in the middle delivers inside the zone and
     * drags everything after it back in.
     */
    private perObject<T>(): MonoTypeOperatorFunction<T> {
        return source => source.pipe(catchError(this.handleTypeError), outsideZone(this.zone));
    }

    /**
     * perObject delivering in the caller's zone (`outsideZoneToSubscriber`), for the copy queue's
     * device copies. Not for a step another chain composes and expects the zone back from.
     */
    private perObjectToCaller<T>(): MonoTypeOperatorFunction<T> {
        return source => source.pipe(catchError(this.handleTypeError), outsideZoneToSubscriber(this.zone));
    }

    /** uploadParts without the zone boundary, for a chain that draws its own. */
    private writeParts(request: MultipartTransferRequest): Observable<S3Object> {
        return this.clientFor$(request.scope).pipe(
            switchMap(s3Client => writeThroughSdk(s3Client, this.pipeline, request)),
        );
    }

    /** Range's end is INCLUSIVE on the wire; `PartRange`'s is not. The part comes back as a
     *  Blob: see readToBlob for why never as bytes. */
    readRange(storageDescriptor: ConnectionScope, key: string, range: PartRange,
              eTag: string): Observable<Blob> {
        return this.readPart(storageDescriptor, key, range, eTag).pipe(
            // The body is collected chunk by chunk, and Zone.js would answer every chunk with
            // a change detection pass.
            outsideZone(this.zone),
        );
    }

    /** readRange without the zone boundary; see perObject. */
    private readPart(storageDescriptor: ConnectionScope, key: string, range: PartRange,
                     eTag: string): Observable<Blob> {
        const expected = range.end - range.start;
        return this.clientFor$(storageDescriptor).pipe(
            switchMap(s3Client => new Observable<Blob>(observer => {
                const controller = new AbortController();
                const reading = new Subscription();
                s3Client.send(new GetObjectCommand({
                    Bucket: storageDescriptor.rootId,
                    Key: key,
                    Range: `bytes=${range.start}-${range.end - 1}`,
                    IfMatch: eTag,
                }), { abortSignal: controller.signal })
                    .then(
                        // One observable owns the request and the read of its body: the
                        // abort below must not land while the body is still being read, or
                        // the read fails with "BodyStreamBuffer was aborted".
                        (output: GetObjectCommandOutput) => reading.add(
                            readToBlob(output.Body!.transformToWebStream()).subscribe(observer)),
                        error => observer.error(error),
                    );
                return () => {
                    reading.unsubscribe();
                    controller.abort();
                };
            })),
            map(part => {
                // An endpoint that ignores Range answers 200 with the whole object, and every
                // part would then be the whole file — assembled without a single error.
                if (part.size !== expected) {
                    throw new Error(`Asked for ${expected} bytes of ${key} and got ${part.size}.`);
                }
                return part;
            }),
            sourceChangedOn412(),
        );
    }

    generatePresignedLink(storageDescriptor: ConnectionScope, key: string, durationSeconds: number): Observable<{ presignedLink: string }> {
        return this.signGet(storageDescriptor, key, durationSeconds).pipe(this.perObject());
    }

    /**
     * A signed GET. `answer` overrides the headers the bucket answers it with, for this link only:
     * the stored object, and every other link to it, keep their own.
     */
    private signGet(storageDescriptor: ConnectionScope, key: string, durationSeconds: number,
                    answer: Pick<GetObjectCommandInput, 'ResponseContentType' | 'ResponseContentDisposition' | 'VersionId'> = {},
    ): Observable<{ presignedLink: string }> {
        return this.clientFor$(storageDescriptor)
            .pipe(
                switchMap(s3Client => from(getSignedUrl(
                    s3Client,
                    new GetObjectCommand({ Bucket: storageDescriptor.rootId, Key: key, ...answer }),
                    // The presigner ignores the client's learned clock offset unless given the date.
                    { expiresIn: durationSeconds, signingDate: new Date(Date.now() + s3Client.config.systemClockOffset) },
                ))),
                map(presignedLink => ({ presignedLink })),
            );
    }

    /**
     * Signed here, not read: the viewer's media element streams the object from the bucket and
     * seeks with Range, where the object URL `getInternalPresignedLink` makes holds the whole
     * file in memory before anything plays. Getting the client can still cross the wire
     * (an assumed role's STS call), so it runs outside the zone like any other SDK command.
     */
    getViewLink(storageDescriptor: ConnectionScope, key: string): Observable<string | undefined> {
        return this.signGet(storageDescriptor, key, VIEW_LINK_SECONDS).pipe(
            map(({ presignedLink }) => pageCanLoad(presignedLink) ? presignedLink : undefined),
            this.perObject(),
        );
    }

    /**
     * Shown, never saved, for a passive file, typed by its name whatever the object was stored
     * with: a photo uploaded as application/octet-stream downloaded instead of opening. Forcing
     * the type is also what keeps a "photo.jpg" holding HTML from running. Anything else is an
     * attachment, as the backend signs it: a plain link answered with the stored text/html ran an
     * HTML file's scripts on the bucket's origin. A top-level tab loads http too, so unlike
     * `getViewLink` it is always a link.
     */
    getTabLink(storageDescriptor: ConnectionScope, key: string): Observable<string> {
        const type = tabSafeType(key);
        return this.signGet(storageDescriptor, key, VIEW_LINK_SECONDS, type
            ? { ResponseContentDisposition: 'inline', ResponseContentType: type }
            : { ResponseContentDisposition: attachmentNamed(key) }).pipe(
            map(({ presignedLink }) => presignedLink),
            this.perObject(),
        );
    }

    /** Chrome warns about a download over plain http, or refuses it, so such a server gets no link. */
    getSaveLink(storageDescriptor: ConnectionScope, key: string): Observable<string | undefined> {
        return this.signGet(storageDescriptor, key, VIEW_LINK_SECONDS, { ResponseContentDisposition: attachmentNamed(key) }).pipe(
            map(({ presignedLink }) => pageCanLoad(presignedLink) ? presignedLink : undefined),
            this.perObject(),
        );
    }

    getInternalPresignedLink(storageDescriptor: ConnectionScope, key: string): Observable<any> {
        return this.getGetObjectCommandOutput(storageDescriptor, key).pipe(
            switchMap(async (output: GetObjectCommandOutput) => {
                // Convert ReadableStream to a Blob
                const response = new Response(output.Body as unknown as ReadableStream);
                const rawBlob = await response.blob();
                const blob = new Blob([rawBlob], { type: output.ContentType });
                // Create a blob URL and return it wrapped in an object to match backend service format
                return { presignedLink: URL.createObjectURL(blob) };
            })
        );
    }

    getInternalUploadPresignedLink(storageDescriptor: ConnectionScope, key: string): Observable<any> {
        throw new Error('Method not implemented.');
    }

    getObjectContent(storageDescriptor: ConnectionScope, key: string): Observable<string> {
        throw new Error('Method not implemented.');
    }

    getObjectRange(storageDescriptor: ConnectionScope, key: string, span: ByteSpan): Observable<ReadableStream<Uint8Array>> {
        return this.clientFor$(storageDescriptor).pipe(
            switchMap(s3Client => s3Client.send(new GetObjectCommand({
                Bucket: storageDescriptor.rootId,
                Key: key,
                Range: rangeHeader(span),
            }))),
            map((output: GetObjectCommandOutput) => {
                if (!answersSpan(span, output.$metadata.httpStatusCode, output.ContentLength)) {
                    void output.Body?.transformToWebStream().cancel();
                    throw new RangeNotHonoured();
                }
                return output.Body!.transformToWebStream() as ReadableStream<Uint8Array>;
            }),
            this.perObject(),
        );
    }

    getObjectStream(storageDescriptor: ConnectionScope, key: string): Observable<ReadableStream> {
        return this.getGetObjectCommandOutput(storageDescriptor, key).pipe(
            map(output => output.Body as unknown as ReadableStream),
        );
    }

    private getGetObjectCommandOutput(storageDescriptor: ConnectionScope, key: string): Observable<GetObjectCommandOutput> {
        const getObjectCommand = new GetObjectCommand({
            Bucket: storageDescriptor.rootId,
            Key: key
        })
        return this.clientFor$(storageDescriptor)
            .pipe(
                switchMap(s3Client => {
                    return s3Client.send(getObjectCommand);
                }),
                catchError(this.handleTypeError)
            )
    }

    /** Bytes, never `transformToString`, which decodes as UTF-8 and drops a BOM. */
    getObjectFile(storageDescriptor: ConnectionScope, key: string): Observable<StoredFile> {
        return this.clientFor$(storageDescriptor).pipe(
            switchMap(s3Client => s3Client.send(new GetObjectCommand({
                Bucket: storageDescriptor.rootId,
                Key: key,
            }))),
            switchMap(async (output: GetObjectCommandOutput) => ({
                bytes: output.Body ? await output.Body.transformToByteArray() : new Uint8Array(0),
                etag: strongEtag(output.ETag),
            })),
            this.perObject(),
        );
    }

    saveObject(storageDescriptor: ConnectionScope, key: string, content: string | Blob, ext: string,
               ifMatch?: string): Observable<WrittenFile> {
        return defer(() => this.saveObjectAsync(storageDescriptor, key, content, ext, ifMatch))
            .pipe(this.perObject())
    }

    /**
     * `IfMatch` is honoured by AWS and most S3-compatible stores, ignored by some (the write then
     * goes through, with no check) and refused outright by a few with 501, which
     * is answered by writing without it: the save the user asked for still happens.
     */
    async saveObjectAsync(storageDescriptor: ConnectionScope, key: string, content: string | Blob, ext: string,
                          ifMatch?: string): Promise<WrittenFile> {
        const s3Client = await this.clientFor(storageDescriptor);
        const put = (condition: string | undefined) => s3Client.send(new PutObjectCommand({
            Bucket: storageDescriptor.rootId,
            Key: key,
            Body: content,
            ContentType: mime.getType(ext),
            ...(condition ? { IfMatch: condition } : {}),
        }));

        let output: PutObjectCommandOutput;
        try {
            output = await put(ifMatch);
        } catch (error) {
            if (!ifMatch) {
                throw error;
            }
            if (isWriteConflict(error)) {
                throw new WriteConflict();
            }
            if (!isNotImplemented(error)) {
                throw error;
            }
            output = await put(undefined);
        }

        return {
            bucket: storageDescriptor.rootId,
            key: key,
            lastModified: new Date().toString(),
            size: output.Size ?? (typeof content === 'string' ? undefined : content.size),
            etag: output.ETag,
        } as WrittenFile
    }

    deleteObject(storageDescriptor: ConnectionScope, key: string): Observable<Object> {
        return this.clientFor$(storageDescriptor)
            .pipe(
                switchMap(s3Client => {
                    const deleteParams: DeleteObjectCommandInput = {
                        Bucket: storageDescriptor.rootId,
                        Key: key,
                    };

                    const command = new DeleteObjectCommand(deleteParams);
                    return from(s3Client.send(command));
                })
            )
    }

    deleteObjectsWithPrefix(storageDescriptor: ConnectionScope, keyPrefix: string,
                            onDeleted?: DeletedObjects, stop?: StopSignal): Observable<DeleteSummary> {
        return defer(() => {
            let stopped = false;
            const going = () => {
                stopped ||= !!stop?.requested;
                return !stopped;
            };
            return this.clientFor$(storageDescriptor).pipe(
                switchMap(s3Client => this.listPagesWith(s3Client, storageDescriptor, keyPrefix).pipe(
                    takeWhile(going),
                    // concatMap buffers its source value; keep this map ahead of it.
                    map(page => page.files.map(file => file.key)),
                    // Asked again as each buffered page comes up: the listing runs ahead of the deletes.
                    concatMap(keys => going() ? this.deleteBatch(s3Client, storageDescriptor.rootId, keys) : EMPTY),
                )),
                totalFolderDelete(onDeleted, () => stopped),
            );
        })
    }

    private deleteBatch(s3Client: S3Client, bucket: string, keys: string[]): Observable<DeleteSummary> {
        if (!keys.length) {
            return EMPTY;
        }
        const deleteParams: DeleteObjectsCommandInput = {
            Bucket: bucket,
            Delete: {
                Objects: keys.map(Key => ({ Key }))
            }
        };
        return from(s3Client.send(new DeleteObjectsCommand(deleteParams))).pipe(
            map(output => ({
                deleted: output.Deleted?.length ?? 0,
                keys: (output.Deleted ?? []).flatMap(deleted => deleted.Key ? [deleted.Key] : []),
                errors: (output.Errors ?? []).map(error => ({ key: error.Key ?? '', code: error.Code ?? '' })),
            })),
        );
    }

    listUnfinishedUploads(storageDescriptor: ConnectionScope): Observable<UnfinishedUpload[]> {
        const prefix = scopeRoot(storageDescriptor) || undefined;
        return this.clientFor$(storageDescriptor).pipe(
            switchMap(s3Client => this.unfinishedUploadPages(s3Client, storageDescriptor.rootId, prefix)),
            reduce((all, page) => all.concat(page), [] as UnfinishedUpload[]),
            this.perObject(),
        );
    }

    /** One emission per page, recursing on the two markers S3 hands back while truncated. */
    private unfinishedUploadPages(s3Client: S3Client, bucket: string, prefix: string | undefined,
                                  keyMarker?: string, uploadIdMarker?: string): Observable<UnfinishedUpload[]> {
        return defer(() => s3Client.send(new ListMultipartUploadsCommand({
            Bucket: bucket, Prefix: prefix, MaxUploads: BATCH_SIZE,
            KeyMarker: keyMarker, UploadIdMarker: uploadIdMarker,
        }))).pipe(
            concatMap(response => {
                const page = (response.Uploads ?? []).map(upload => ({
                    bucket,
                    key: upload.Key,
                    uploadId: upload.UploadId,
                    // No date reads as age zero, never as 1970: age decides what the bulk abort takes.
                    initiated: upload.Initiated?.toISOString() ?? '',
                    storageClass: upload.StorageClass,
                    initiator: upload.Initiator?.DisplayName ?? upload.Initiator?.ID,
                } as UnfinishedUpload));
                const more = response.IsTruncated && (response.NextKeyMarker || response.NextUploadIdMarker)
                    ? this.unfinishedUploadPages(s3Client, bucket, prefix, response.NextKeyMarker, response.NextUploadIdMarker)
                    : EMPTY;
                return concat(of(page), more);
            }),
        );
    }

    measureUnfinishedUpload(storageDescriptor: ConnectionScope, key: string, uploadId: string): Observable<UnfinishedUploadParts> {
        return this.clientFor$(storageDescriptor).pipe(
            switchMap(s3Client => this.partPages(s3Client, storageDescriptor.rootId, key, uploadId)),
            reduce((total, parts) => ({
                partCount: total.partCount + parts.length,
                bytes: total.bytes + parts.reduce((sum, part) => sum + (part.Size ?? 0), 0),
                lastPartAt: newestPartTime(total.lastPartAt, parts),
            }), { partCount: 0, bytes: 0, lastPartAt: undefined } as UnfinishedUploadParts),
            this.perObject(),
        );
    }

    private partPages(s3Client: S3Client, bucket: string, key: string, uploadId: string,
                      marker?: string): Observable<Part[]> {
        return defer(() => s3Client.send(new ListPartsCommand({
            Bucket: bucket, Key: key, UploadId: uploadId, MaxParts: BATCH_SIZE, PartNumberMarker: marker,
        }))).pipe(
            concatMap(response => concat(
                of(response.Parts ?? []),
                response.IsTruncated && response.NextPartNumberMarker !== undefined
                    ? this.partPages(s3Client, bucket, key, uploadId, response.NextPartNumberMarker)
                    : EMPTY,
            )),
        );
    }

    abortMultipartUpload(storageDescriptor: ConnectionScope, key: string, uploadId: string): Observable<void> {
        return this.clientFor$(storageDescriptor).pipe(
            switchMap(s3Client => from(s3Client.send(new AbortMultipartUploadCommand({
                Bucket: storageDescriptor.rootId, Key: key, UploadId: uploadId,
            })))),
            map(() => undefined),
            // Already gone is the outcome the caller wanted.
            catchError(error => error?.name === 'NoSuchUpload' ? of(undefined) : throwError(() => error)),
            this.perObject(),
        );
    }

    /**
     * Two unsigned requests — one listing, one ranged read of a real object — asking the bucket
     * what a stranger can read. See the contract on `S3Service.checkExposure`: only a connection
     * that no longer exists errors; every way the probe can fail to reach the bucket is a
     * reading with a reason.
     *
     * Wrapped once, here at the top, in `outsideZone`: the authenticated listing is an SDK
     * command and each probe is a promise-returning fetch, and every turn of each one's wire
     * would otherwise be a change detection pass — across up to 25 buckets per run.
     *
     * A plain `defer(() => promise)` has no teardown a subscriber's unsubscribe could reach — a
     * later connection choice superseding this one (`S3ConnectionsComponent`, `MaintenanceComponent`),
     * a deleted connection — so the SDK listing and both anonymous probes would run to completion
     * anyway, including the region-cache write past whatever cleared it. The `AbortController`
     * built here is that teardown: its `signal` rides along through `exposureOf` into the one SDK
     * call and both probes, and unsubscribing aborts it.
     */
    checkExposure(storageDescriptor: ConnectionScope): Observable<BucketExposure> {
        return new Observable<BucketExposure>(subscriber => {
            const controller = new AbortController();
            this.exposureOf(storageDescriptor, controller.signal).then(
                value => { subscriber.next(value); subscriber.complete(); },
                error => subscriber.error(error),
            );
            return () => controller.abort();
        }).pipe(outsideZone(this.zone));
    }

    /**
     * One bounded piece of a count: every object under the scope's prefix, no delimiter, summed
     * until `CHUNK_OBJECTS` objects have been seen or the listing ends. See the contract on
     * `S3Service.measureBucketChunk`.
     *
     * Wrapped once, here at the top, via `perObject()`: a chunk is up to fifty SDK commands, each
     * crossing several turns of the event loop, and inside the zone every one of those turns is a
     * change detection pass — for a counter that redraws once per chunk. `perObject()` is also
     * what remaps a dead host's `TypeError` to `HostNameError` before it leaves the zone boundary,
     * same as every other SDK listing in this file — `DynamicS3Service`'s grant-recovery path
     * pre-filters on that name, so a count against a revoked host grant needs it too.
     */
    measureBucketChunk(storageDescriptor: ConnectionScope, resumeFrom?: string): Observable<BucketSizeChunk> {
        return this.clientFor$(storageDescriptor).pipe(
            switchMap(client => this.countChunk(client, storageDescriptor, resumeFrom)),
            this.perObject(),
        );
    }

    /**
     * One chunk of the bucket's history: ListObjectVersions pages until `CHUNK_OBJECTS` entries,
     * `CHUNK_PAGES` pages or the end, each summed and dropped. The server's walk counts the same way.
     * A provider whose markers do not move ends the walk rather than repeating a page.
     */
    measureHistoryChunk(storageDescriptor: ConnectionScope, start?: VersionCursor): Observable<HistorySizeChunk> {
        return this.clientFor$(storageDescriptor).pipe(
            switchMap(client => from(this.countHistoryChunk(client, storageDescriptor, start))),
            this.perObject(),
        );
    }

    private async countHistoryChunk(client: S3Client, scope: ConnectionScope, start?: VersionCursor): Promise<HistorySizeChunk> {
        const chunk: HistorySizeChunk = { noncurrentBytes: 0, noncurrentVersions: 0, deleteMarkers: 0, entries: 0 };
        let cursor = start;
        for (let pages = 0; chunk.entries < CHUNK_OBJECTS && pages < CHUNK_PAGES; pages++) {
            const output = await client.send(new ListObjectVersionsCommand({
                Bucket: scope.rootId,
                Prefix: scopeRoot(scope) || undefined,
                MaxKeys: Math.min(1000, CHUNK_OBJECTS - chunk.entries),
                ...(cursor ? { KeyMarker: cursor.keyMarker, VersionIdMarker: cursor.versionIdMarker } : {}),
            }));
            for (const version of output.Versions ?? []) {
                chunk.entries++;
                if (!version.IsLatest) {
                    chunk.noncurrentVersions++;
                    chunk.noncurrentBytes += version.Size ?? 0;
                }
            }
            chunk.deleteMarkers += (output.DeleteMarkers ?? []).length;
            chunk.entries += (output.DeleteMarkers ?? []).length;
            const next = output.IsTruncated && output.NextKeyMarker
                ? { keyMarker: output.NextKeyMarker, ...(output.NextVersionIdMarker ? { versionIdMarker: output.NextVersionIdMarker } : {}) }
                : undefined;
            if (!next || (next.keyMarker === cursor?.keyMarker && next.versionIdMarker === cursor?.versionIdMarker)) {
                return chunk;
            }
            cursor = next;
        }
        return { ...chunk, next: cursor };
    }

    /**
     * `takeWhile(..., true)` is what bounds the walk: the predicate says "keep going", the
     * inclusive flag emits the page that crossed the bound, and completing there unsubscribes
     * the drain — whose teardown stops it before the next page is requested. A `nextToken` of
     * `undefined` ends the chunk whatever the object count, because the listing itself ended.
     */
    private countChunk(
        client: S3Client, storageDescriptor: ConnectionScope, resumeFrom?: string, restarted = false,
    ): Observable<BucketSizeChunk> {
        const bucket = storageDescriptor.rootId;
        const seed = { bytes: 0, objects: 0, pages: 0, nextToken: undefined as string | undefined };
        return this.listAllObjectsWithPrefixPrivate(client, bucket, scopeRoot(storageDescriptor), null, resumeFrom).pipe(
            scan((acc, page: ListObjectsV2CommandOutput) => ({
                bytes: acc.bytes + (page.Contents ?? []).reduce((sum, o) => sum + (o.Size ?? 0), 0),
                objects: acc.objects + (page.Contents ?? []).length,
                pages: acc.pages + 1,
                nextToken: page.IsTruncated ? page.NextContinuationToken : undefined,
            }), seed),
            // Two bounds, not one. The object count is what a chunk is measured against; the page
            // budget is what stops a sparse prefix — or a provider repeating a token — from
            // walking for ever inside one chunk while counting almost nothing.
            takeWhile(acc => acc.objects < CHUNK_OBJECTS && acc.pages < CHUNK_PAGES && !!acc.nextToken, true),
            last(null, seed),
            map(acc => ({
                bucket, bytes: acc.bytes, objects: acc.objects, nextToken: acc.nextToken,
                ...(restarted ? { restarted: true } : {}),
            })),
            catchError(error => (resumeFrom && isInvalidTokenRefusal(error))
                // The one failure that earns a restart, and only when we supplied a position:
                // the count begins again from the beginning and says so, and the loop above
                // drops its accumulator rather than double-counting.
                ? this.countChunk(client, storageDescriptor, undefined, true)
                : throwError(() => error)),
        );
    }

    /**
     * Amazon's own daily figure for this bucket, which counts what a walk cannot see: noncurrent
     * versions, delete markers and the parts of incomplete multipart uploads. One
     * `GetMetricData` call, not thousands of listings.
     *
     * Refused outright on desktop for now. CORS is not the obstacle: Electron does not
     * CORS-check the `file://` renderer (no `Origin`, e2e/specs/electron-s3.spec.ts; no
     * preflight, e2e/specs/electron-webdav.spec.ts). But no desktop run has called
     * `monitoring.<region>.amazonaws.com`, so the answer is not to guess until one has.
     * Refused off an AWS endpoint, and refused when the bucket's region is not known: signing at a guessed host would read as an unpublished
     * bucket rather than as the mistake it is.
     *
     * Asks for no host permission. An AWS connection already holds `https://*.amazonaws.com/*`
     * (`connectionToOrigins`), which is what makes every listing on it work, and a Chrome
     * `*.host` pattern matches `monitoring.<region>.amazonaws.com` too. Requesting here would
     * also fail on its own terms: `chrome.permissions.request` needs a user gesture that the
     * `await` above has already spent.
     *
     * The region comes from `BucketRegionCacheService`, falling back to the connection's own
     * region: `resolveBucketRegion` returns early on `connection.region` and never writes the
     * cache for a connection that names one, so the cache alone would refuse almost every
     * bucket. A connection with neither is refused rather than guessed at.
     *
     * Wrapped once, at the top, in `outsideZone`: a `GetMetricData` call is one SDK command, but
     * it is still a command whose middleware crosses several turns of the event loop before it
     * answers, each one a change-detection pass if left inside the zone.
     */
    readBucketMetrics(storageDescriptor: ConnectionScope): Observable<BucketMetrics> {
        return defer(() => this.metricsOf(storageDescriptor)).pipe(outsideZone(this.zone));
    }

    private async metricsOf(storageDescriptor: ConnectionScope): Promise<BucketMetrics> {
        if (desktopApp()) {
            throw new UnsupportedOnTarget('readBucketMetrics', 'desktop');
        }
        const connection = await this.connectionFor(storageDescriptor);
        const bucket = storageDescriptor.rootId;
        if (!isAwsConnection(connection.serviceEndpoint)) {
            throw new UnsupportedOnTarget('readBucketMetrics', targetName());
        }
        // The cache first, then the connection's own region — the same chain `exposureOf` uses,
        // and for the same reason: `S3ClientService.resolveBucketRegion` returns early on
        // `connection.region` and never writes the cache for it, so a cache-only read would
        // refuse every bucket on an ordinary AWS connection. A region that turns out wrong
        // produces an empty datapoint list, which is exactly why the message below names the
        // region that was queried instead of asserting a cause.
        const region = await this.bucketRegionCache.get(storageDescriptor.connectionId, bucket)
            || connection.region;
        if (!region) {
            throw new UnsupportedOnTarget('readBucketMetrics', targetName());
        }
        const creds = await this.s3ClientService.resolveCredentials(connection);
        const results = await this.queryBucketMetrics(region, creds, bucket);
        const metrics = readMetricResults(results, bucket);
        if (!metrics) {
            // Naming the region rather than guessing a cause: an unpublished bucket and a wrong
            // region produce an identical empty response from here.
            throw Object.assign(
                new Error(`CloudWatch has no figure for this bucket in ${region}.`), { name: 'NoMetricData' });
        }
        return metrics;
    }

    /**
     * The one `GetMetricData` call `readBucketMetrics` needs, isolated to its own method so a
     * spec can answer it without dialing AWS. The CloudWatch SDK package stays behind this
     * single dynamic import, which keeps it out of the explorer's chunk until a reading is
     * actually asked for.
     */
    private async queryBucketMetrics(region: string, creds: Credentials, bucket: string): Promise<MetricDataResult[]> {
        const { CloudWatchClient, GetMetricDataCommand } = await import('@aws-sdk/client-cloudwatch');
        const client = new CloudWatchClient({
            region,
            credentials: {
                accessKeyId: creds.accessKey, secretAccessKey: creds.secretKey, sessionToken: creds.sessionToken,
            },
        });
        const now = Date.now();
        const response = await client.send(new GetMetricDataCommand({
            MetricDataQueries: buildMetricQueries(bucket),
            StartTime: new Date(now - METRICS_WINDOW_DAYS * 86_400_000),
            EndTime: new Date(now),
        }));
        return response.MetricDataResults ?? [];
    }

    private async exposureOf(storageDescriptor: ConnectionScope, signal: AbortSignal): Promise<BucketExposure> {
        const connection = await this.connectionFor(storageDescriptor);
        const bucket = storageDescriptor.rootId;

        // Asked before anything else: a target that cannot ask anonymously makes no request at
        // all, so a structurally impossible probe is never mistaken for a bucket that refused.
        if (!this.anonymousProbe.available) {
            return this.exposure(bucket, unsupportedReading, unsupportedReading);
        }

        const cachedRegion = await this.bucketRegionCache.get(storageDescriptor.connectionId, bucket);
        const { probed, regionHint } = await this.selectProbeKey(
            connection, storageDescriptor, cachedRegion || startingRegion(connection.serviceEndpoint, connection.region), signal);

        // The header wins over the cache, as runScopedProbe also has it: resolveBucketRegion
        // keeps a guess for the session whenever GetBucketLocation is denied — the
        // least-privilege connection this check exists to serve — so the cache can hold a guess
        // while the response that just arrived holds the truth. Probing the guessed host would read
        // unknown/blocked for every bucket outside us-east-1 on such a connection.
        //
        // An AWS connection never goes through buildServiceUrl, and never guesses: the region is
        // one of those two, or there is no host to ask.
        const region = isAwsConnection(connection.serviceEndpoint) ? regionHint || cachedRegion : undefined;
        // The one write this read-only check makes, and only of what it accepted and used
        // itself: the cache is shared with S3ClientService.resolveBucketRegion, which reads it
        // ahead of connection.region to build the SIGNED client for every upload, download, copy
        // and share link on this bucket. A header off the wire that the probe refused, or one a
        // non-AWS endpoint handed back for a URL this branch never builds from, would be junk
        // persisted on a feature's behalf — across 25 buckets in one maintenance pass.
        if (region && region === regionHint && isPlainRegion(region)) {
            void this.bucketRegionCache.set(storageDescriptor.connectionId, bucket, region);
        }
        const base = probeBaseUrl(connection, bucket, region);
        if (!base) {
            return this.exposure(bucket, unaddressable, unaddressable);
        }

        if (!probed) {
            const listing = listingVerdict(await this.anonymousProbe.get(listingProbeUrl(base), undefined, signal));
            return this.exposure(bucket, listing, { verdict: 'unknown', reason: 'empty' });
        }

        // Concurrently: each probe has its own five-second timeout, so a bucket that is timing
        // out costs one wait, not two. The two are independent — the objects probe's key came
        // from the authenticated listing above, never from this anonymous listing probe — so
        // there is no ordering between them to preserve.
        const [listingAnswer, objectAnswer] = await Promise.all([
            this.anonymousProbe.get(listingProbeUrl(base), undefined, signal),
            this.anonymousProbe.get(objectProbeUrl(base, probed.key), { Range: 'bytes=0-0' }, signal),
        ]);
        const listing = listingVerdict(listingAnswer);
        return this.exposure(bucket, listing, objectVerdict(objectAnswer, probed), probed.key);
    }

    /**
     * The check's one authenticated request: ten keys, for a real object to ask about and for
     * the region its response names.
     *
     * A failure here is not an exposure reading. AccessDenied is the common case, and it leaves
     * the objects reading `empty` while the listing probe still answers for itself — S3 names a
     * bucket's region on a refusal too, so step 2 is left something to read either way.
     */
    private async selectProbeKey(
        connection: S3Connection, storageDescriptor: ConnectionScope, region: string, signal: AbortSignal,
    ): Promise<{ probed?: ProbedKey; regionHint?: string }> {
        try {
            // Resolved, not connection.accessKey/secretKey: an assume-role connection's
            // long-term keys commonly have no S3 rights of their own, and listing with them
            // would silently cost those accounts key selection — the ones most likely to be
            // running the restrictive policies this check exists to audit.
            const creds = await this.s3ClientService.resolveCredentials(connection);
            // signingClient rather than clientFor$: the response's x-amz-bucket-region header is
            // the cold-cache region source and only captureResponseHeaders surfaces it, while a
            // custom endpoint's guessed region is still corrected as on every other device call.
            const client = this.s3ClientService.signingClient(connection, creds, storageDescriptor.rootId, region, 0);
            const sink = captureResponseHeaders(client);
            const output = await client.send(new ListObjectsV2Command({
                Bucket: storageDescriptor.rootId,
                Prefix: scopeRoot(storageDescriptor) || undefined,
                MaxKeys: 10,
            }), { abortSignal: signal });
            return {
                probed: firstProbableKey(output),
                regionHint: lowercaseHeaders(sink.headers)['x-amz-bucket-region'],
            };
        } catch (listErr) {
            return { regionHint: envelopeFromError(listErr).headers['x-amz-bucket-region'] };
        }
    }

    /** Undefined reasons are left off rather than written as keys: what is stored and compared
     *  is then the reading itself, not which absences happened to be spelled out. */
    private exposure(bucket: string, listing: Reading, objects: Reading, probedKey?: string): BucketExposure {
        const exposure: BucketExposure = {
            bucket,
            listing: listing.verdict,
            objects: objects.verdict,
            checkedAt: new Date().toISOString(),
        };
        if (listing.reason) {
            exposure.listingReason = listing.reason;
        }
        if (objects.reason) {
            exposure.objectsReason = objects.reason;
        }
        if (probedKey) {
            exposure.probedKey = probedKey;
        }
        return exposure;
    }

    createFolder(storageDescriptor: ConnectionScope, keyPrefix: string): Observable<S3Object> {
        return from(this.createFolderAsync(storageDescriptor, keyPrefix)).pipe(
            catchError(this.handleTypeError)
        );

    }

    async createFolderAsync(storageDescriptor: ConnectionScope, keyPrefix: string): Promise<S3Object> {
        let prefix = keyPrefix.replace(/^\/+/, ""); // remove any leading '/'
        if (!prefix.endsWith("/")) {
            prefix += "/";
        }
        const putObjectCommand = new PutObjectCommand({
            Bucket: storageDescriptor.rootId,
            Key: prefix,
            Body: new Uint8Array(), // zero bytes
        })

        const s3Client = await this.clientFor(storageDescriptor);

        try {
            await s3Client.send(new HeadObjectCommand({ Bucket: storageDescriptor.rootId, Key: prefix }));
            throw { error: new Error("Folder already exists") }
        } catch (err: any) {
            if (err?.$metadata?.httpStatusCode !== 404) {
                // Some error other than "not found"
                throw err;
            }
        }

        await s3Client.send(putObjectCommand);

        return {
            bucket: storageDescriptor.rootId,
            key: prefix,
            lastModified: undefined,
            size: undefined,
        } as S3Object
    }

        getMetadata(storageDescriptor: ConnectionScope, key: string): Observable<ObjectMetadata> {
            return this.metadataOf(storageDescriptor, key).pipe(this.perObject());
        }

        /**
         * A HEAD, and only when no object answers, one ListObjectsV2 of `<key>/` with MaxKeys 1 to
         * tell a folder from nothing. Unstamped, like every row this target lists: a device
         * connection has no sharing, so its level is the connection's own. Wrapped once, here:
         * the two commands are one operation's run.
         */
        describeObject(storageDescriptor: ConnectionScope, key: string): Observable<S3Object | undefined> {
            return defer(() => this.describeAsync(storageDescriptor, key)).pipe(this.perObject());
        }

        private async describeAsync(storageDescriptor: ConnectionScope, key: string): Promise<S3Object | undefined> {
            const bucket = storageDescriptor.rootId;
            const bare = key.replace(/\/$/, '');
            if (!bare) { return undefined; }
            // A slashed key names the folder alone: no HEAD, so an object `docs` is never the answer.
            const object = key.endsWith('/') ? undefined : await this.objectAt(storageDescriptor, bare);
            if (object) { return object; }
            const s3Client = await this.clientFor(storageDescriptor);
            // Delimited, as the folder's own listing is: a policy may require s3:delimiter "/".
            const listing = await s3Client.send(new ListObjectsV2Command({
                Bucket: bucket,
                Prefix: bare + '/',
                Delimiter: '/',
                MaxKeys: 1,
            })).catch(err => { throw pageInsteadOn403(err); });
            return listing.KeyCount || listing.Contents?.length || listing.CommonPrefixes?.length
                ? { bucket, key: bare + '/', size: 0, lastModified: undefined }
                : undefined;
        }

        /** The object at `key` from its HEAD, or undefined where none is. */
        private async objectAt(storageDescriptor: ConnectionScope, key: string): Promise<S3Object | undefined> {
            try {
                const head = await this.headOf(storageDescriptor, key);
                return {
                    bucket: storageDescriptor.rootId,
                    key,
                    size: head.ContentLength ?? 0,
                    lastModified: head.LastModified?.toString(),
                };
            } catch (err: any) {
                if (err?.$metadata?.httpStatusCode !== 404 && err?.name !== 'NotFound') {
                    throw pageInsteadOn403(err);
                }
                return undefined;
            }
        }

        /** getMetadata without the zone boundary. Deferred, so the command is issued where
         *  the subscriber is, not where the observable was made. */
        private metadataOf(storageDescriptor: ConnectionScope, key: string): Observable<ObjectMetadata> {
            return defer(() => this.getMetadataAsync(storageDescriptor, key));
        }

        /** The one HEAD behind the Properties dialog and `describeObject`; with `versionId`, of that version. */
        private async headOf(storageDescriptor: ConnectionScope, key: string, versionId?: string): Promise<HeadObjectCommandOutput> {
            const s3Client = await this.clientFor(storageDescriptor);
            return s3Client.send(new HeadObjectCommand({
                Bucket: storageDescriptor.rootId,
                Key: key,
                ...(versionId ? { VersionId: versionId } : {}),
            }));
        }

        async getMetadataAsync(storageDescriptor: ConnectionScope, key: string, versionId?: string): Promise<ObjectMetadata> {
            return headMetadata(await this.headOf(storageDescriptor, key, versionId));
        }

    saveMetadata(storageDescriptor: ConnectionScope, key: string, objectMetadata: ObjectMetadata): Observable<ObjectMetadata> {
        return from(this.saveMetadataAsync(storageDescriptor, key, objectMetadata)).pipe(
            catchError(this.handleTypeError)
        );
    }

    async saveMetadataAsync(storageDescriptor: ConnectionScope, key: string, objectMetadata: ObjectMetadata): Promise<ObjectMetadata> {
        const systemMetadata = Object.fromEntries(
            objectMetadata.metadata.map(({ key, value }) => [key, value])
        );
        // HeadObject hands Expires over as a Date and the SDK serializes it from nothing else, so
        // an edited one, which arrives as text, goes back as a Date too.
        const expires = systemMetadata['Expires'];
        if (typeof expires === 'string' && !isNaN(Date.parse(expires))) {
            systemMetadata['Expires'] = new Date(expires);
        }

        const userMetadata = Object.fromEntries(
            objectMetadata.userMetadata.map(({ key, value }) => [key, value])
        );

        const s3Client = await this.clientFor(storageDescriptor);

        // You must copy the object onto itself to update metadata
        const command = new CopyObjectCommand({
            Bucket: storageDescriptor.rootId,
            CopySource: copySourceOf(storageDescriptor.rootId, key),
            Key: key,
            Metadata: userMetadata, // user metadata only
            MetadataDirective: "REPLACE", // required to overwrite metadata
            ...systemMetadata, // spread system metadata like ContentType, etc.
        });

        await s3Client.send(command);
        return objectMetadata;
    }

    copyObject(storageDescriptor: ConnectionScope, sourceObject: S3Object, destinationBucket: string, destinationKey: string, deleteAfterCopy: boolean, destinationStorageDescriptor?: ConnectionScope, onProgress?: BytesMoved): Observable<FileCopiedMoved> {
        if (destinationStorageDescriptor
            && destinationStorageDescriptor.connectionId !== storageDescriptor.connectionId) {
            return this.copyAcross(storageDescriptor, sourceObject,
                { ...destinationStorageDescriptor, rootId: destinationBucket },
                destinationKey, deleteAfterCopy, onProgress);
        }
        if (destinationBucket === sourceObject.bucket && destinationKey === sourceObject.key) {
            return of({ sourceObject, destinationObject: sourceObject, moved: false, skipped: true });
        }
        if (sourceObject.size > MAX_SINGLE_COPY_BYTES) {
            return this.copyInParts(storageDescriptor, sourceObject, destinationBucket, destinationKey,
                deleteAfterCopy, onProgress).pipe(this.perObjectToCaller());
        }
        return new Observable<FileCopiedMoved>(observer => {
            // A Promise ignores unsubscription, so without this the SDK work would run to
            // completion after the user pressed Stop.
            const controller = new AbortController();
            this.copyObjectAsync(storageDescriptor, sourceObject, destinationBucket, destinationKey,
                deleteAfterCopy, controller).then(
                result => { observer.next(result); observer.complete(); },
                error => observer.error(error),
            );
            return () => controller.abort();
        }).pipe(this.perObjectToCaller());
    }

    /**
     * A copy within this connection past S3's 5 GiB CopyObject ceiling: the pipeline over
     * UploadPartCopy, so it still runs entirely on the storage side. Unsubscribing aborts the
     * upload, as does any failure, and a move deletes the source only once the upload completes.
     */
    private copyInParts(scope: ConnectionScope, sourceObject: S3Object, destinationBucket: string,
                        destinationKey: string, deleteAfterCopy: boolean,
                        onProgress?: BytesMoved): Observable<FileCopiedMoved> {
        const destination: ConnectionScope = { ...scope, rootId: destinationBucket };
        return this.metadataOf(scope, sourceObject.key).pipe(
            switchMap(metadata => {
                const size = contentLengthOf(metadata) ?? sourceObject.size;
                const eTag = eTagOf(metadata);
                if (!eTag) {
                    return throwError(() => new Error(NO_ETAG_ACROSS));
                }
                return this.clientFor$(destination).pipe(
                    switchMap(client => this.pipeline.run({
                        scope: destination,
                        key: destinationKey,
                        size,
                        partSize: copyPartSize(size),
                        concurrency: COPY_PART_CONCURRENCY,
                        // Unlike a relay, nothing here decodes the bytes, so the encoding is kept
                        // as a CopyObject would keep it.
                        attributes: { ...objectAttributes(metadata), contentEncoding: contentEncodingOf(metadata) },
                        onProgress: onProgress && countPartBytes(onProgress),
                    }, new SdkCopyPartTransport(client, { bucket: sourceObject.bucket, key: sourceObject.key, eTag }))),
                );
            }),
            this.finishCopy(scope, sourceObject, deleteAfterCopy),
        );
    }

    /** A move deletes its source only once the write has landed; a failed write never reaches it. */
    private finishCopy(scope: ConnectionScope, sourceObject: S3Object,
                       deleteAfterCopy: boolean): OperatorFunction<S3Object, FileCopiedMoved> {
        return written => written.pipe(
            switchMap(destinationObject => deleteAfterCopy
                ? this.deleteObject(scope, sourceObject.key).pipe(map(() => destinationObject))
                : of(destinationObject)),
            map(destinationObject => ({ sourceObject, destinationObject, moved: deleteAfterCopy })),
        );
    }

    /**
     * Neither connection can see the other, so the object comes through the browser: read in
     * ranges pinned to the source ETag, written part by part. Nothing streams — see
     * writeThroughSdk for why lib-storage's Upload could not do this job.
     */
    private copyAcross(source: ConnectionScope, sourceObject: S3Object, destination: ConnectionScope,
                       destinationKey: string, deleteAfterCopy: boolean,
                       onProgress?: BytesMoved): Observable<FileCopiedMoved> {
        return defer(() => from(this.resolvesToOneObject(source, sourceObject, destination, destinationKey))).pipe(
            switchMap(same => same
                ? of({ sourceObject, destinationObject: sourceObject, moved: false, skipped: true } as FileCopiedMoved)
                : this.metadataOf(source, sourceObject.key).pipe(
                    switchMap(metadata => {
                        // The browser decodes on the way in, so a ranged read of a stored gzip
                        // never matches the span it asked for.
                        if (contentEncodingOf(metadata)) {
                            return throwError(() => new Error(ENCODED_ACROSS));
                        }
                        const size = contentLengthOf(metadata) ?? sourceObject.size;
                        if (!Number.isFinite(size) || size < 0) {
                            return throwError(() => new Error('Could not read the size of the source object.'));
                        }
                        if (size > RELAY_MAX_OBJECT_BYTES) {
                            return throwError(() => new Error(OVER_RELAY_CEILING(size)));
                        }
                        const eTag = eTagOf(metadata);
                        if (!eTag && size > 0) {
                            return throwError(() => new Error(NO_ETAG_ACROSS));
                        }
                        return this.writeParts({
                            scope: destination,
                            key: destinationKey,
                            size,
                            partSize: RELAY_PART_BYTES,
                            concurrency: RELAY_PART_CONCURRENCY,
                            attributes: objectAttributes(metadata),
                            body: range => this.readPart(source, sourceObject.key, range, eTag!),
                            onProgress: onProgress && countPartBytes(onProgress),
                        });
                    }),
                    this.finishCopy(source, sourceObject, deleteAfterCopy),
                )),
            this.perObjectToCaller(),
        );
    }

    /** Two connections can dial one server: then a copy of an object onto itself is nothing. */
    private async resolvesToOneObject(source: ConnectionScope, sourceObject: S3Object,
                                      destination: ConnectionScope, destinationKey: string): Promise<boolean> {
        if (destination.rootId !== sourceObject.bucket || destinationKey !== sourceObject.key) {
            return false;
        }
        const [sourceConnection, destinationConnection] = await Promise.all([
            this.connectionFor(source), this.connectionFor(destination),
        ]);
        return sameEndpoint(sourceConnection, destinationConnection);
    }

    async copyObjectAsync(storageDescriptor: ConnectionScope, sourceObject: S3Object, destinationBucket: string, destinationKey: string, deleteAfterCopy: boolean, controller?: AbortController): Promise<FileCopiedMoved> {
        const sourceConnection = await this.connectionFor(storageDescriptor);

        const sameObject = destinationBucket === sourceObject.bucket && destinationKey === sourceObject.key;
        if (sameObject) {
            return { sourceObject, destinationObject: sourceObject, moved: false, skipped: true };
        }

        const sourceS3Client = await this.s3ClientService.getS3Client(sourceConnection, storageDescriptor.rootId);

        // Same storage copy: use efficient CopyObjectCommand
        const copyCommand = new CopyObjectCommand({
            Bucket: destinationBucket,
            CopySource: copySourceOf(sourceObject.bucket, sourceObject.key),
            Key: destinationKey,
        });
        await sourceS3Client.send(copyCommand, { abortSignal: controller?.signal });

        // If deleteAfterCopy is true, delete the source object (move operation)
        if (deleteAfterCopy) {
            // Do not start deleting a source whose copy is about to be reported as
            // not-done. The signal below narrows the same window for a delete already in
            // flight; it cannot close it, since S3 may have processed the request already.
            if (controller?.signal.aborted) {
                throw new Error('Transfer cancelled');
            }
            const deleteCommand = new DeleteObjectCommand({
                Bucket: sourceObject.bucket,
                Key: sourceObject.key,
            });
            await sourceS3Client.send(deleteCommand, { abortSignal: controller?.signal });
        }

        // Create destination object with current timestamp
        const destinationObject: S3Object = {
            bucket: destinationBucket,
            key: destinationKey,
            size: sourceObject.size,
            lastModified: new Date().toString()
        };

        return {
            sourceObject,
            destinationObject,
            moved: deleteAfterCopy
        };
    }

    private handleTypeError = (error: Error) => {
        if (error.name === 'TypeError') {
            error.name = 'HostNameError';
            error.message = "Can't connect to host";
        }
        throw (error);
    }

    private createPrefixFromPath(path: string): string {
        let prefix: string;
        if (!path || path.trim() === '') {
            prefix = '';
        } else if (!path.endsWith('/')) {
            prefix = path + '/';
        } else {
            prefix = path;
        }
        return prefix;
    }

    // ── a file's history, straight from the bucket ───────────────────────────────────────────────

    /** A provider without versioning answers 501 (NotImplemented): a status, not a failure. */
    getBucketVersioning(storageDescriptor: ConnectionScope): Observable<BucketVersioningStatus> {
        return this.readBucketVersioning(storageDescriptor).pipe(map(read => read.status));
    }

    /**
     * A device connection is the owner's own key: everything but the toggle, which is the provider's
     * console's. MFA delete is read too, since a version delete then needs a code this app cannot send.
     */
    getBucketVersioningFacts(storageDescriptor: ConnectionScope): Observable<BucketVersioningFacts> {
        return this.readBucketVersioning(storageDescriptor).pipe(
            map(read => ({ status: read.status, canChange: false, deletedFiles: true,
                ...(read.mfaDelete ? { mfaDelete: true } : {}) })));
    }

    private readBucketVersioning(storageDescriptor: ConnectionScope): Observable<{ status: BucketVersioningStatus; mfaDelete: boolean }> {
        return this.clientFor$(storageDescriptor).pipe(
            switchMap(client => from(client.send(new GetBucketVersioningCommand({ Bucket: storageDescriptor.rootId })))),
            map(output => ({
                status: (output.Status === 'Enabled' ? 'ON' : output.Status === 'Suspended' ? 'SUSPENDED' : 'NEVER_ON') as BucketVersioningStatus,
                mfaDelete: output.MFADelete === 'Enabled',
            })),
            catchError(error => isNotImplemented(error)
                ? of({ status: 'NOT_SUPPORTED' as BucketVersioningStatus, mfaDelete: false }) : throwError(() => error)),
            this.perObject(),
        );
    }

    undelete(storageDescriptor: ConnectionScope,
             request: UndeleteRequest): Observable<UndeleteResult> {
        return defer(() => from(this.undeleteAsync(storageDescriptor, request))).pipe(this.perObjectToCaller());
    }

    /**
     * The server's undelete (`ObjectVersionService#undelete`) against the bucket: each file's delete
     * markers above its newest version are removed, newest first, and a folder is one page of
     * UNDELETE_PAGE_SIZE entries at a time.
     */
    private async undeleteAsync(scope: ConnectionScope,
                                request: UndeleteRequest): Promise<UndeleteResult> {
        const client = await this.clientFor(scope);
        const result: UndeleteResult = { restored: [], nothingToRestore: [], notDeleted: [] };
        const record = async (key: string) => {
            const outcome = await this.undeleteKey(client, scope, key);
            result[outcome].push(key);
        };
        if ('keys' in request) {
            for (const key of request.keys) { await record(key); }
            return result;
        }
        const page = await client.send(new ListObjectVersionsCommand({
            Bucket: scope.rootId, Prefix: request.prefix, MaxKeys: UNDELETE_PAGE_SIZE,
            ...(request.keyMarker ? { KeyMarker: request.keyMarker } : {}),
        }));
        const deleted = (page.DeleteMarkers ?? []).filter(marker => marker.IsLatest).map(marker => marker.Key!);
        for (const key of deleted) { await record(key); }
        const entries = versionEntries(page);
        if (page.IsTruncated && entries.length) {
            result.nextKeyMarker = lastKey(entries.map(entry => entry.key));
        }
        return result;
    }

    private async undeleteKey(client: S3Client, scope: ConnectionScope, key: string): Promise<'restored' | 'nothingToRestore' | 'notDeleted'> {
        const markers: string[] = [];
        let cursor: VersionCursor | undefined;
        for (;;) {
            const page = await client.send(new ListObjectVersionsCommand({
                Bucket: scope.rootId, Prefix: key, MaxKeys: VERSION_PAGE_SIZE,
                ...(cursor ? { KeyMarker: cursor.keyMarker, VersionIdMarker: cursor.versionIdMarker } : {}),
            }));
            const history = keyHistoryOf(key, page);
            for (const entry of history.versions) {
                if (!entry.deleteMarker) {
                    if (markers.length === 0) { return 'notDeleted'; }
                    return this.removeMarkers(client, scope, key, markers);
                }
                markers.push(entry.versionId);
            }
            if (!history.next) {
                return markers.length ? 'nothingToRestore' : 'notDeleted';
            }
            cursor = history.next;
        }
    }

    /**
     * Removes the markers newest first, each only while it is still the key's newest entry, as the server
     * does: a save made since then stays on top. The file counts as restored once one is gone.
     */
    private async removeMarkers(client: S3Client, scope: ConnectionScope, key: string,
                                markers: string[]): Promise<'restored' | 'notDeleted'> {
        let removed = 0;
        for (const versionId of markers) {
            const newest = await client.send(new ListObjectVersionsCommand({ Bucket: scope.rootId, Prefix: key, MaxKeys: 1 }));
            const top = newest.DeleteMarkers?.[0];
            if (top?.Key !== key || !top.IsLatest || (top.VersionId ?? NULL_VERSION_ID) !== versionId) { break; }
            await client.send(new DeleteObjectCommand({ Bucket: scope.rootId, Key: key, VersionId: versionId }));
            removed++;
        }
        return removed ? 'restored' : 'notDeleted';
    }

    deleteObjectVersion(storageDescriptor: ConnectionScope, ref: VersionRef): Observable<void> {
        return this.clientFor$(storageDescriptor).pipe(
            switchMap(client => from(client.send(new DeleteObjectCommand({
                Bucket: storageDescriptor.rootId, Key: ref.key, VersionId: ref.versionId,
            })))),
            map(() => undefined),
            this.perObjectToCaller(),
        );
    }

    listObjectVersions(storageDescriptor: ConnectionScope, key: string, cursor?: VersionCursor): Observable<ObjectVersionPage> {
        return this.clientFor$(storageDescriptor).pipe(
            switchMap(client => from(client.send(new ListObjectVersionsCommand({
                Bucket: storageDescriptor.rootId,
                Prefix: key,
                MaxKeys: VERSION_PAGE_SIZE,
                ...(cursor ? { KeyMarker: cursor.keyMarker, VersionIdMarker: cursor.versionIdMarker } : {}),
            })))),
            map(output => keyHistoryOf(key, output)),
            this.perObject(),
        );
    }

    getVersionFile(storageDescriptor: ConnectionScope, ref: VersionRef): Observable<StoredFile> {
        return this.clientFor$(storageDescriptor).pipe(
            switchMap(client => client.send(new GetObjectCommand({
                Bucket: storageDescriptor.rootId, Key: ref.key, VersionId: ref.versionId,
            }))),
            switchMap(async (output: GetObjectCommandOutput) => ({
                bytes: output.Body ? await output.Body.transformToByteArray() : new Uint8Array(0),
            })),
            this.perObject(),
        );
    }

    getVersionStream(storageDescriptor: ConnectionScope, ref: VersionRef): Observable<ReadableStream> {
        return this.clientFor$(storageDescriptor).pipe(
            switchMap(client => client.send(new GetObjectCommand({
                Bucket: storageDescriptor.rootId, Key: ref.key, VersionId: ref.versionId,
            }))),
            map(output => output.Body!.transformToWebStream() as ReadableStream),
            this.perObject(),
        );
    }

    /** Like `getTabLink` when `inline`, else like `getSaveLink`: no link where the page cannot load it over http. */
    getVersionLink(storageDescriptor: ConnectionScope, ref: VersionRef, inline: boolean): Observable<string | undefined> {
        const type = inline ? tabSafeType(ref.key) : undefined;
        const name = encodeURIComponent(getFileNameFromPath(ref.key));
        return this.signGet(storageDescriptor, ref.key, VIEW_LINK_SECONDS, {
            VersionId: ref.versionId,
            ...(type
                ? { ResponseContentDisposition: 'inline', ResponseContentType: type }
                : { ResponseContentDisposition: `attachment; filename*=UTF-8''${name}` }),
        }).pipe(map(({ presignedLink }) => inline || pageCanLoad(presignedLink) ? presignedLink : undefined), this.perObject());
    }

    getVersionMetadata(storageDescriptor: ConnectionScope, ref: VersionRef): Observable<ObjectMetadata> {
        return defer(() => this.getMetadataAsync(storageDescriptor, ref.key, ref.versionId)).pipe(this.perObject());
    }

    /**
     * Copies the version on top, keeping its storage class (a copy that names none is STANDARD) and
     * its content type and user metadata (CopyObject's default). The caller's pins are compared
     * with a HEAD first, since a device cannot know whether its provider honours If-Match; the ETag
     * is still sent, so one that does closes the gap. Over 5 GiB the copy goes in parts, as
     * `copyInParts` copies a file, with the version on every part.
     */
    restoreVersion(storageDescriptor: ConnectionScope, ref: VersionRef, expected?: ExpectedCurrent): Observable<RestoredVersion> {
        return defer(() => from(this.restoreVersionAsync(storageDescriptor, ref, expected))).pipe(this.perObjectToCaller());
    }

    private async restoreVersionAsync(scope: ConnectionScope, ref: VersionRef, expected?: ExpectedCurrent): Promise<RestoredVersion> {
        const client = await this.clientFor(scope);
        const version = await this.headOf(scope, ref.key, ref.versionId);
        const current = await this.headOf(scope, ref.key).catch(error => {
            if (failureStatus(error) === 404 || (error as Error)?.name === 'NotFound') { return undefined; }
            throw error;
        });
        // A file saved before versioning answers HEAD with no version id; the listing calls it "null".
        // A deleted file's current version is the delete marker on top, as the listing showed it.
        const currentVersionId = current
            ? current.VersionId ?? NULL_VERSION_ID
            : expected?.versionId ? await this.latestDeleteMarker(client, scope, ref.key) : undefined;
        if (expected?.versionId && expected.versionId !== currentVersionId) {
            throw new WriteConflict();
        }
        if (expected?.etag && !sameEtag(expected.etag, current?.ETag)) {
            throw new WriteConflict();
        }
        const replaced = current ? currentVersionId : undefined;
        const restored = (written: { versionId?: string; etag?: string; lastModified?: Date }): RestoredVersion => {
            // A copy that itself wrote the "null" version overwrote a "null" current: nothing to undo
            // to, as the server answers. On a bucket versioning again, a "null" current survives the copy.
            const overwritten = replaced === NULL_VERSION_ID && (written.versionId ?? NULL_VERSION_ID) === NULL_VERSION_ID;
            const replacedVersionId = overwritten ? undefined : replaced;
            return {
                key: ref.key, versionId: written.versionId, etag: written.etag, size: version.ContentLength,
                lastModified: written.lastModified?.toISOString(), restoredFromVersionId: ref.versionId,
                ...(replacedVersionId ? { replacedVersionId } : {}),
            };
        };
        if ((version.ContentLength ?? 0) > MAX_SINGLE_COPY_BYTES) {
            const written = await this.restoreInParts(scope, ref, version, expected?.etag);
            return restored({ ...written, lastModified: new Date() });
        }
        const copy = (ifMatch: string | undefined) => from(client.send(new CopyObjectCommand({
            Bucket: scope.rootId,
            Key: ref.key,
            CopySource: copySourceOf(scope.rootId, ref.key, ref.versionId),
            ...(version.StorageClass ? { StorageClass: version.StorageClass } : {}),
            ...(ifMatch ? { IfMatch: ifMatch } : {}),
        })));
        const output = await lastValueFrom(sendPinned(expected?.etag, copy));
        return restored({ versionId: output.VersionId, etag: output.CopyObjectResult?.ETag,
            lastModified: output.CopyObjectResult?.LastModified });
    }

    /** The delete marker that hides a deleted file, or undefined when the key has no history. */
    private async latestDeleteMarker(client: S3Client, scope: ConnectionScope, key: string): Promise<string | undefined> {
        const page = await client.send(new ListObjectVersionsCommand({ Bucket: scope.rootId, Prefix: key, MaxKeys: 1 }));
        return page.DeleteMarkers?.find(marker => marker.Key === key && marker.IsLatest)?.VersionId;
    }

    /**
     * Over 5 GiB: the version copied onto its own key in parts, with the version on every part,
     * keeping its storage class, Content-Disposition and the rest a copy keeps, and the completion
     * pinned to `currentETag`. Answers the version the completion wrote.
     */
    private async restoreInParts(scope: ConnectionScope, ref: VersionRef, version: HeadObjectCommandOutput,
                                 currentETag: string | undefined): Promise<{ versionId?: string; etag?: string }> {
        const metadata = headMetadata(version);
        const size = version.ContentLength ?? 0;
        const client = await this.clientFor(scope);
        const transport = new SdkVersionRestoreTransport(client, {
            bucket: scope.rootId, key: ref.key, eTag: version.ETag ?? '', versionId: ref.versionId,
        }, {
            storageClass: version.StorageClass,
            contentDisposition: version.ContentDisposition,
            completionIfMatch: currentETag,
        });
        await lastValueFrom(this.pipeline.run({
            scope,
            key: ref.key,
            size,
            partSize: copyPartSize(size),
            concurrency: COPY_PART_CONCURRENCY,
            attributes: { ...objectAttributes(metadata), contentEncoding: contentEncodingOf(metadata) },
        }, transport));
        return { versionId: transport.written?.versionId, etag: transport.written?.eTag };
    }
}

/** A HEAD's answer as the metadata Properties shows: its system headers, then x-amz-meta-*. */
function headMetadata(response: HeadObjectCommandOutput): ObjectMetadata {
    const headers = ['ETag', 'ContentType', 'ContentLength', 'LastModified', 'CacheControl', 'ContentDisposition',
        'ContentEncoding', 'ContentLanguage', 'Expires', 'StorageClass', 'WebsiteRedirectLocation', 'VersionId'] as const;
    const metadata = headers.filter(header => !!response[header]).map(header => ({ key: header, value: response[header] }));
    const userMetadata = response.Metadata
        ? Object.entries(response.Metadata).map(([key, value]) => ({ key, value }))
        : [];
    return { metadata, userMetadata } as ObjectMetadata;
}

/**
 * The region a connection test reports for the form to adopt: the one it ended in when it had to
 * learn one, else the one typed. A guess it started from and kept is not reported, so a blank
 * Region stays blank and keeps being corrected rather than becoming the user's choice.
 */
async function testedRegion(client: S3Client, start: string, connection: S3Connection): Promise<string | undefined> {
    const current = await client.config.region();
    return current !== start ? current : connection.region || undefined;
}

