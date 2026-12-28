/**
 * The one rule for a region that may reach a signature, a stored hint or a message, wherever it
 * came from: letters, digits and hyphens, so nothing that could steer a host or a path. Case is
 * kept, as the server keeps it; only a host is lowercased (`endpointRegion`), hosts being case-insensitive.
 */
const PLAIN_REGION = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,30}[A-Za-z0-9])?$/;

export function plainRegion(region: string | undefined | null): string | undefined {
    const trimmed = region?.trim();
    return trimmed && PLAIN_REGION.test(trimmed) ? trimmed : undefined;
}

/** The only statuses a region refusal is sent with; anything else is not read at all. */
const REFUSAL_STATUSES = new Set([301, 400, 401, 403]);

/** Codes whose `Region` element and `x-amz-bucket-region` header are about the region refused. */
const REGION_CODES = new Set(['AuthorizationHeaderMalformed', 'AuthorizationQueryParametersError', 'PermanentRedirect']);

// A quoted region is taken whole and judged by plainRegion; a bare one must end at a separator,
// so `expecting evil.example.com` is no answer rather than `evil`.
const REGION = `(?:'([^']*)'|"([^"]*)"|([A-Za-z0-9_-]+)(?=[\\s;,]|\\.(?:\\s|$)|$))`;
const EXPECTING = new RegExp(`is wrong;\\s*expecting\\s+${REGION}`, 'i');
const SIGNED = new RegExp(`region\\s+${REGION}\\s+is wrong`, 'i');

export interface RegionMismatch {
    /** The region the request was signed for, when the refusal names it. */
    signedRegion?: string;
    expectedRegion: string;
}

/**
 * A refusal for the signing region, and the region it asks for; undefined for any other error.
 * Mirrors the server's `WrongRegion`. The phrase AWS and its imitators put in the message is read
 * first, under any code (RunPod sends it as a 401 `AccessDenied`) and loosely: MinIO leaves out
 * the refused region, Oracle drops the quotes, and quotes can arrive as entities. Then the
 * `Region` element (which the SDK copies onto the error) and the `x-amz-bucket-region` header,
 * only on a refusal that is about the region: AWS and MinIO send that header on every answer, a
 * HEAD's bodiless 400 included.
 *
 * A 301 carries the header only on `$response`, the raw HttpResponse the deserializer attaches
 * when it throws; `$metadata` never holds headers.
 */
export function regionMismatchFromError(err: any): RegionMismatch | undefined {
    const status = err?.$metadata?.httpStatusCode ?? err?.$response?.statusCode;
    if (status !== undefined && !REFUSAL_STATUSES.has(status)) return undefined;

    const message = String(err?.message ?? '')
        .replace(/&#39;/g, "'").replace(/&apos;/g, "'").replace(/&quot;/g, '"');
    const expecting = EXPECTING.exec(message);
    if (expecting) {
        const expectedRegion = quotedOrBare(expecting);
        if (!expectedRegion) return undefined;
        const signed = SIGNED.exec(message);
        const signedRegion = signed ? quotedOrBare(signed) : undefined;
        // Refused for the very region it asks for: the provider's own error, not a mismatch.
        return signedRegion === expectedRegion ? undefined : { signedRegion, expectedRegion };
    }
    const code = err?.Code ?? err?.name;
    if (!REGION_CODES.has(code) && status !== 301) return undefined;
    const expectedRegion = plainRegion(err?.Region) ?? plainRegion(err?.$response?.headers?.['x-amz-bucket-region']);
    return expectedRegion ? { expectedRegion } : undefined;
}

/**
 * The `x-amz-bucket-region` header of any failed response, AWS's bodiless 400 HEAD included:
 * AWS sends it on every answer and it always states the bucket's real region, so it is worth
 * caching. Not evidence that the request was refused for its region; that is
 * {@link regionMismatchFromError}, which decides what to retry or report.
 */
export function bucketRegionHeader(err: any): string | undefined {
    return plainRegion(err?.$response?.headers?.['x-amz-bucket-region']);
}

/** The region a refusal asks for, or undefined; see {@link regionMismatchFromError}. */
export function parseRegionFromError(err: any): string | undefined {
    return regionMismatchFromError(err)?.expectedRegion;
}

function quotedOrBare(m: RegExpExecArray): string | undefined {
    return plainRegion(m[1] ?? m[2] ?? m[3]);
}

/**
 * A `GetBucketLocation` answer as a region: AWS answers none for us-east-1, and its legacy `US`
 * and `EU`. Anything that is no plain region name is no answer; one that is but signs nothing
 * (R2's `WNAM`, Ceph's zonegroup) is weeded out by the call that confirms it.
 */
export function statedRegion(location: string | undefined | null): string | undefined {
    if (!location || location === 'US') return 'us-east-1';
    if (location === 'EU') return 'eu-west-1';
    return plainRegion(location);
}
