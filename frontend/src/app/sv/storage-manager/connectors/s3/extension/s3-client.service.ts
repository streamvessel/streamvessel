import { Injectable, NgZone } from '@angular/core';
import { S3Connection } from "../../../service/dto/S3Connection";
import { GetBucketLocationCommand, ListObjectsV2Command, S3Client, S3ClientConfig } from '@aws-sdk/client-s3';
import { md5Base64 } from "../../../../../utils/utils";
import {
    bucketRegionHeader, buildServiceUrl, parseRegionFromError, startingRegion, statedRegion, targetsAws,
} from "@stream-vessel/s3-endpoint-kit";
import { codeOf } from '../../../common/bucket-creation-error';
import { StsService } from './sts.service';
import { BucketRegionCacheService } from './bucket-region-cache.service';
import { usesAssumeRole } from '../../../common/assume-role';

export interface Credentials {
    accessKey: string;
    secretKey: string;
    sessionToken?: string;
}

/** Receives the response headers of the most recent command sent through a given client. */
export interface ResponseHeaderSink {
    headers: Record<string, string>;
}

/**
 * Installs a middleware on `client` that records each response's raw HTTP headers, and returns
 * the sink they land in.
 *
 * The SDK does not surface response headers: @smithy/types `ResponseMetadata` carries only
 * httpStatusCode/requestId/extendedRequestId/cfId/attempts/totalRetryDelay. Endpoint-bucket
 * detection needs `x-amz-bucket-region` to tell a bucket-scoped endpoint from a service
 * endpoint. Capturing into an app-owned sink rather than writing an invented field onto the
 * vendor's `$metadata` keeps the header surface in this app's own types (no `as any` at the
 * read sites) and keeps the middleware off every upload/download/list — only connection
 * testing opts in.
 *
 * On ordering: `high` places this outside the SDK's own `deserializerMiddleware` (entries sort
 * by descending step weight then descending priority, and `resolve()` wraps the reversed list,
 * so first-in-sorted is outermost), which means `next()` returns the same result object the
 * caller receives. That is a tidiness choice, NOT a correctness requirement — this reads
 * `result.response`, the raw HttpResponse, which propagates through every position in the
 * deserialize step. Verified: flipping to `low` keeps both the unit and e2e suites green.
 *
 * The ordering *was* load-bearing for the earlier implementation, which wrote onto
 * `output.$metadata` and so needed the deserialized `output` to exist when it ran. Reading the
 * response instead is what removed that hazard; don't reintroduce a dependency on `output`.
 */
export function captureResponseHeaders(client: S3Client): ResponseHeaderSink {
    const sink: ResponseHeaderSink = { headers: {} };
    client.middlewareStack.add(
        (next) => async (args) => {
            const result = await next(args);
            const headers = (result as any)?.response?.headers;
            if (headers) {
                sink.headers = headers;
            }
            return result;
        },
        { step: 'deserialize', name: 'captureResponseHeaders', priority: 'high' },
    );
    return sink;
}

@Injectable({
    providedIn: 'root'
})
export class S3ClientService {

    private static readonly DEFAULT_REGION = 'us-east-1';

    private static readonly CLOCK_JUMP_MS = 60_000;
    // The SDK samples the server clock on every response against the midpoint of the request, so a
    // sample is off by up to half of the command's length; one from a longer command is not shared.
    // An offset under a minute is noise in the Date header, shared as none at all.
    private static readonly CLOCK_SAMPLE_MAX_COMMAND_MS = 60_000;
    private static readonly CLOCK_OFFSET_NOISE_MS = 60_000;

    private readonly clockOffsetByEndpoint = new Map<string, { offset: number; wall: number; monotonic: number }>();

    constructor(private stsService: StsService,
                private bucketRegionCache: BucketRegionCacheService,
                private zone: NgZone) {
    }

    async resolveCredentials(connection: S3Connection): Promise<Credentials> {
        if (usesAssumeRole(connection)) {
            const tempCreds = await this.stsService.getCredentials(connection);
            return {
                accessKey: tempCreds.accessKeyId,
                secretKey: tempCreds.secretAccessKey,
                sessionToken: tempCreds.sessionToken,
            };
        }
        return { accessKey: connection.accessKey, secretKey: connection.secretKey, sessionToken: undefined };
    }

    /** One GetBucketLocation (and its confirming call) per connection and bucket at a time. */
    private readonly probes = new Map<string, Promise<string>>();

    /**
     * A client for `bucket`, signed for the region it needs: a region the user typed on a custom
     * endpoint as typed, otherwise the one `resolveBucketRegion` works out. See `signingClient`.
     */
    async getS3Client(connection: S3Connection, bucket: string): Promise<S3Client> {
        const creds = await this.resolveCredentials(connection);
        const aws = targetsAws(connection.serviceEndpoint);
        const region = connection.region && !aws
            ? connection.region
            : await this.resolveBucketRegion(connection, bucket, creds, aws);
        return this.signingClient(connection, creds, bucket, region);
    }

    /**
     * A client signed for `region`, by the server's rules ("Signing regions on a custom endpoint",
     * backend/docs/design-notes/secrets-and-storage.md):
     *
     * - A region the user typed on a custom endpoint is their choice and is never overridden: a
     *   refusal is reported with the region it asks for (`describeLoadError`).
     * - On AWS the connection's region is only where an account starts; its buckets span
     *   regions, the SDK follows AWS's own 301s, and the region a refusal names is cached.
     * - Otherwise the region is a guess that a refusal naming another corrects (`correctingClient`).
     */
    signingClient(
        connection: S3Connection, creds: Credentials, bucket: string, region: string, retryAttempts: number = null,
    ): S3Client {
        const aws = targetsAws(connection.serviceEndpoint);
        if (!aws && !connection.region) {
            return this.correctingClient(connection, creds, region, bucket, retryAttempts);
        }
        const client = this.createS3Client(
            creds.accessKey, creds.secretKey, connection.serviceEndpoint,
            region, connection.pathStyle, retryAttempts, creds.sessionToken
        );
        if (aws) {
            this.installRegionLearner(client, connection.connectionId, bucket);
        }
        return client;
    }

    /**
     * A client whose signing region is a guess. Its region is read per request (and is what
     * `client.config.region()` answers), so a refusal that names another region switches it on
     * this same client and the command is sent again, once: middleware a caller added stays,
     * and every later command on the client is signed right. A command whose body is a stream
     * is spent and is not sent again; it is reported, and the next one is signed right. The
     * region a refusal names is also cached for the bucket (`installRegionLearner`).
     */
    correctingClient(
        connection: S3Connection, creds: Credentials, region: string, bucket: string | undefined,
        retryAttempts: number = null,
    ): S3Client {
        let current = region;
        const client = this.createS3Client(
            creds.accessKey, creds.secretKey, connection.serviceEndpoint,
            () => Promise.resolve(current), connection.pathStyle, retryAttempts, creds.sessionToken
        );
        this.installRegionLearner(client, connection.connectionId, bucket);
        const send = client.send.bind(client) as (command: any, options?: any) => Promise<any>;
        (client as any).send = async (command: any, options?: any) => {
            const signed = current;
            try {
                return await send(command, options);
            } catch (err) {
                const expected = parseRegionFromError(err);
                if (!expected || expected === signed) {
                    throw err;
                }
                current = expected;
                const body = command?.input?.Body;
                if (body && typeof body.getReader === 'function') {
                    throw err;
                }
                return send(command, options);
            }
        };
        return client;
    }

    /**
     * Region for `bucket`, cheapest source first: the per-bucket cache; on AWS the connection's
     * own region; then GetBucketLocation, signed for the starting region. Concurrent callers
     * share one probe, which runs outside the Angular zone like every other SDK command chain.
     *
     * What is stored: an answer that agrees with the guess; on AWS any answer, which is
     * authoritative there; elsewhere a different answer only once a ListObjectsV2 signed for it
     * confirms it (AWS's imitators accept GetBucketLocation in any region, and some answer with
     * what is no signing region: Ceph a zonegroup name, R2 a location hint); a region a refusal
     * names. A refusal's `x-amz-bucket-region` (AWS and MinIO send it even on a 403) counts as an
     * answer. Anything else keeps the guess for this session only, so a guess is never stored
     * as fact.
     */
    private async resolveBucketRegion(
        connection: S3Connection, bucket: string, creds: Credentials, aws: boolean,
    ): Promise<string> {
        const cached = await this.bucketRegionCache.get(connection.connectionId, bucket);
        if (cached) {
            return cached;
        }
        if (aws && connection.region) {
            return connection.region;
        }
        const key = `${connection.connectionId}:${bucket}`;
        if (!this.probes.has(key)) {
            this.probes.set(key, this.zone.runOutsideAngular(() => this.probeBucketRegion(connection, bucket, creds, aws))
                .finally(() => this.probes.delete(key)));
        }
        return this.probes.get(key);
    }

    private async probeBucketRegion(
        connection: S3Connection, bucket: string, creds: Credentials, aws: boolean,
    ): Promise<string> {
        const guess = startingRegion(connection.serviceEndpoint);
        const build = (region: string) => this.createS3Client(
            creds.accessKey, creds.secretKey, connection.serviceEndpoint,
            region, connection.pathStyle, null, creds.sessionToken
        );
        let stated: string | undefined;
        try {
            const response = await build(guess).send(new GetBucketLocationCommand({ Bucket: bucket }));
            stated = statedRegion(response.LocationConstraint) ?? guess;
        } catch (err) {
            stated = parseRegionFromError(err);
            if (stated) {
                void this.bucketRegionCache.set(connection.connectionId, bucket, stated);
                return stated;
            }
            stated = bucketRegionHeader(err);
        }
        const learned = !stated ? undefined
            : stated === guess || aws ? stated
                : await this.confirmRegion(build(stated), bucket, stated);
        if (!learned) {
            this.bucketRegionCache.assume(connection.connectionId, bucket, guess);
            return guess;
        }
        void this.bucketRegionCache.set(connection.connectionId, bucket, learned);
        return learned;
    }

    /**
     * `candidate` if a bucket-level call signed for it is accepted, or refused with a plain
     * `AccessDenied` naming no region: that answer came past the signature check, and a scoped
     * key may not list the bucket's root. No provider known refuses a wrong signing region that
     * way; they name the region or answer SignatureDoesNotMatch. Otherwise the region a refusal
     * names, else nothing.
     */
    private async confirmRegion(client: S3Client, bucket: string, candidate: string): Promise<string | undefined> {
        try {
            await client.send(new ListObjectsV2Command({ Bucket: bucket, MaxKeys: 0 }));
            return candidate;
        } catch (err) {
            return parseRegionFromError(err) ?? (codeOf(err) === 'AccessDenied' ? candidate : undefined);
        }
    }

    /**
     * Caches the region a failure names. Must sit in `deserialize`: outside the SDK's deserializer
     * (only there does the error carry `$response`) and inside the `initialize`-step redirect
     * middleware, which would otherwise swallow the 301 with nothing left to learn.
     */
    private installRegionLearner(client: S3Client, connectionId: string, bucket: string | undefined): void {
        client.middlewareStack.add(
            (next) => async (args) => {
                try {
                    return await next(args);
                } catch (err) {
                    // Cache-only, so any refusal's bucket-region header counts, as AWS's does on a
                    // bodiless 400 HEAD; whether to retry is decided by the strict parser.
                    const learned = parseRegionFromError(err) ?? bucketRegionHeader(err);
                    if (learned) {
                        // The command's own bucket, not the one the client was built for: a
                        // same-connection copy sends CopyObject for the DESTINATION bucket down
                        // the source bucket's client, and that region belongs to the destination.
                        const target = (args as any)?.input?.Bucket ?? bucket;
                        // Fire-and-forget: a cache write must never mask the real error.
                        void this.bucketRegionCache.set(connectionId, target, learned);
                    }
                    throw err;
                }
            },
            { step: 'deserialize', name: 'learnBucketRegion', priority: 'high' },
        );
    }

    createS3Client(accessKey: string, secretKey: string, serviceEndpoint: string, region: string | (() => Promise<string>), pathStyle: boolean, retryAttempts: number = null, sessionToken?: string): S3Client {
        const clientConfig: S3ClientConfig = {
            region: region ? region : S3ClientService.DEFAULT_REGION,
            endpoint: buildServiceUrl(serviceEndpoint),
            // The SDK's standard retry strategy, with the caller's attempt count when it gives one;
            // 0 means no retries, which the SDK spells as one attempt.
            maxAttempts: retryAttempts === null ? undefined : Math.max(1, retryAttempts),
            // Off by default. Retries a wrong-region request in the region `x-amz-bucket-region`
            // names — the only correction covering upload/download/delete/copy/head. Re-targets
            // the host only when the SDK derives it (AWS, no explicit endpoint).
            followRegionRedirects: true,

            credentials: {
                accessKeyId: accessKey,
                secretAccessKey: secretKey,
                ...(sessionToken && { sessionToken })
            },
            forcePathStyle: pathStyle,
            // A client is built per operation, so the offset the SDK learns from a wrong
            // device clock would die with it and every operation would be refused once first.
            systemClockOffset: this.clockOffsetFor(serviceEndpoint),
            // Both default to WHEN_SUPPORTED, which runs a CRC32 in pure JavaScript over every
            // part uploaded and every byte downloaded through this client — measured at 66 ms
            // per 5 MiB part in V8, on the main thread, so a copy onto a device connection at
            // 40 MB/s spent half of every second hashing. TLS already covers the wire, and the
            // one operation S3 requires a checksum for (DeleteObjects) still gets it.
            requestChecksumCalculation: 'WHEN_REQUIRED',
            responseChecksumValidation: 'WHEN_REQUIRED',
            requestHandler: {
                httpsAgent: {
                    keepAlive: true
                }
            }
        };

        const client: S3Client = new S3Client(clientConfig);
        client.middlewareStack.add(
            (next) => async (args) => {
                const before = client.config.systemClockOffset;
                const started = performance.now();
                let refused = false;
                try {
                    return await next(args);
                } catch (err) {
                    refused = !!(err as any)?.$metadata?.clockSkewCorrected;
                    // A client with no retries would otherwise learn the right time and still fail.
                    if (refused && client.config.systemClockOffset !== before) {
                        return await next(args);
                    }
                    throw err;
                } finally {
                    // Only what this command learned: the client's older value may predate another's.
                    const learned = client.config.systemClockOffset;
                    const precise = refused || performance.now() - started <= S3ClientService.CLOCK_SAMPLE_MAX_COMMAND_MS;
                    if (learned !== before && precise) {
                        this.shareClockOffset(serviceEndpoint, learned);
                    }
                }
            },
            { step: 'initialize', name: 'shareClockOffset' },
        );
        // to be compatible with old s3 services that requires Content-MD5 header
        // https://github.com/aws/aws-sdk-js-v3/blob/main/supplemental-docs/MD5_FALLBACK.md
        // Define the middleware function
        const md5Middleware = (next, context) => async (args) => {
            // Check if this is a DeleteObjects command
            const isDeleteObjects = context.commandName === "DeleteObjectsCommand";

            if (!isDeleteObjects) {
                return next(args);
            }

            const headers = args.request.headers;

            // Remove any checksum headers added by default middleware
            // This ensures our Content-MD5 is the primary integrity check
            /*Object.keys(headers).forEach((header) => {
                const lowerHeader = header.toLowerCase();
                if (lowerHeader.startsWith("x-amz-checksum-") || lowerHeader.startsWith("x-amz-sdk-checksum-")) {
                    delete headers[header];
                }
            });*/

            // Add Content-MD5 header
            if (args.request.body) {
                headers["Content-MD5"] = md5Base64(args.request.body)
            }

            return await next(args);
        };

        client.middlewareStack.add(md5Middleware, {
            step: "build",
            name: "addMD5ChecksumForDeleteObjects", // Optional: Name it whatever you'd like
            tags: ["MD5_FALLBACK"],
            priority: "low"
        });

        // Add the middleware relative to the flexible checksums middleware
        // This ensures it runs after default checksums might be added, but before signing
        /*client.middlewareStack.addRelativeTo(md5Middleware, {
            relation: "after",
            toMiddleware: "",
            name: "addMD5ChecksumForDeleteObjects", // Optional: Name it whatever you'd like
            tags: ["MD5_FALLBACK"],
        });*/

        return client;
    }

    /** An offset is measured against the device clock it was learned on; once that clock jumps it is wrong. */
    private shareClockOffset(endpoint: string, learned: number): void {
        const offset = Math.abs(learned) < S3ClientService.CLOCK_OFFSET_NOISE_MS ? 0 : learned;
        if (offset === 0 && !this.clockOffsetByEndpoint.has(endpoint)) return;
        if (this.clockOffsetByEndpoint.get(endpoint)?.offset === offset) return;
        this.clockOffsetByEndpoint.set(endpoint, { offset, wall: Date.now(), monotonic: performance.now() });
    }

    private clockOffsetFor(endpoint: string): number {
        const learned = this.clockOffsetByEndpoint.get(endpoint);
        if (!learned) return 0;
        const drift = (Date.now() - learned.wall) - (performance.now() - learned.monotonic);
        if (Math.abs(drift) > S3ClientService.CLOCK_JUMP_MS) {
            this.clockOffsetByEndpoint.delete(endpoint);
            return 0;
        }
        return learned.offset;
    }
}
