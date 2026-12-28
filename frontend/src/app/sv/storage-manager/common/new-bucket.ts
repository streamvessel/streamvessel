import {
    AWS_S3_REGIONS, R2_LOCATION_HINTS, RegionChoice, awsEndpointRegion, awsPartition, endpointRegion, extractUrlParts,
    getProviderTemplate, hostSuffixMatches, inferProviderFromEndpoint, targetsAws,
} from '@stream-vessel/s3-endpoint-kit';
import { S3Connection } from '../service/dto/S3Connection';

/** Where S3 puts a bucket given no constraint, and so the one region a create may not name. */
export const AWS_DEFAULT_REGION = getProviderTemplate('aws').defaultRegion;

const IPV4_RE = /^(\d{1,3}\.){3}\d{1,3}$/;
const AWS_REGION_RE = /^[a-z]{2}(-[a-z]+)+-\d+$/;

/**
 * Why `name` cannot be a bucket, or '' when it can. The same grammar `bucketPathValidator`
 * enforces, told as the sentence for the rule that failed: the provider is the next to say no,
 * and a sentence now beats its error code later.
 */
export function bucketNameProblem(name: string): string {
    if (!name) {
        return '';
    }
    if (name.length < 3 || name.length > 63) {
        return 'Use 3 to 63 characters.';
    }
    if (!/^[a-z0-9.-]+$/.test(name)) {
        return 'Use lowercase letters, digits, dots and dashes only.';
    }
    if (!/^[a-z0-9]/.test(name) || !/[a-z0-9]$/.test(name)) {
        return 'Start and end with a letter or a digit.';
    }
    if (name.includes('..')) {
        return 'Two dots cannot be next to each other.';
    }
    if (IPV4_RE.test(name)) {
        return 'A bucket name cannot look like an IP address.';
    }
    return '';
}

/**
 * A region of the commercial AWS partition. GovCloud, China and the European Sovereign Cloud
 * sit behind other endpoints and partitions, which the backend does not address, so they are
 * refused on every target rather than working on a device only.
 */
export function isCommercialAwsRegion(region: string): boolean {
    return AWS_REGION_RE.test(region) && awsPartition(region) === 'aws';
}

/**
 * How the create dialog asks for a region. `choose` is a list that also takes a typed value,
 * `fixed` shows the region the connection's endpoint names and cannot be changed, `free` is an
 * optional box for a provider we know nothing about, and `none` asks nothing.
 */
export type RegionField = 'choose' | 'fixed' | 'free' | 'none';

/** What the create dialog asks of a connection's region; null where it cannot create at all. */
export interface RegionOffer {
    field: RegionField;
    /** The value the field starts with; '' leaves the choice to the provider. */
    region: string;
    choices?: readonly RegionChoice[];
    /** An AWS region, checked against the commercial partition. */
    aws?: boolean;
    /** One sentence under the field: what the region means on this provider. */
    help: string;
}

/**
 * Whether the dialog sends the field's value. A fixed region off AWS is shown only: the endpoint
 * alone places the bucket, and the provider refuses a constraint naming any other.
 */
export function sendsRegion(offer: RegionOffer): boolean {
    return offer.field !== 'fixed' || !!offer.aws;
}

function fixedBy(provider: string, region: string): RegionOffer {
    return { field: 'fixed', region,
        help: `Set by this connection's endpoint: ${provider} creates a bucket in the endpoint's region.` };
}

const NO_REGION_FIELD: RegionOffer = { field: 'none', region: '', help: '' };

/** "Europe (Ireland) · eu-west-1" for a region among `choices`, the bare code for any other. */
export function regionLabel(region: string, choices: readonly RegionChoice[] = []): string {
    const choice = choices.find(c => c.id === region);
    return choice ? (choice.id ? `${choice.name} · ${choice.id}` : choice.name) : region;
}

/**
 * On AWS a connection with no endpoint of its own browses every region, so the region is a
 * choice, starting from its own. A connection that names an endpoint sends every request to that
 * host, and S3's region redirect is followed only on a host the SDK derived, so its region is the
 * endpoint's. Backblaze, Wasabi and Spaces put a bucket in their endpoint's region and refuse
 * any other (Spaces refuses naming one at all), so theirs is shown and not sent. R2 takes a
 * location hint; any other server, whatever region it was set up with, or none.
 * Null for AWS where that region cannot be read (Transfer Acceleration) or lies outside the
 * commercial partition, where no create could be opened afterwards.
 */
export function regionOffer(connection: S3Connection): RegionOffer | null {
    const endpoint = (connection.serviceEndpoint ?? '').trim();
    const host = endpoint ? extractUrlParts(endpoint).host.toLowerCase() : '';
    // AWS China answers under its own suffix, which the commercial grammar does not cover; read
    // as any other provider, it would be sent a create its partition refuses.
    if (host && hostSuffixMatches(host, 'amazonaws.com.cn')) {
        return null;
    }
    if (targetsAws(endpoint)) {
        const region = endpoint ? awsEndpointRegion(endpoint) : connection.region?.trim() || AWS_DEFAULT_REGION;
        if (!region || !isCommercialAwsRegion(region)) {
            return null;
        }
        return endpoint
            ? { field: 'fixed', region, aws: true, choices: AWS_S3_REGIONS,
                help: 'Set by this connection\'s endpoint, the only region it can open buckets in.' }
            : { field: 'choose', region, choices: AWS_S3_REGIONS, aws: true,
                help: 'Where the bucket\'s data is stored. Starts at this connection\'s region; pick another or type a region code.' };
    }
    const region = endpointRegion(endpoint);
    switch (inferProviderFromEndpoint(host)) {
        case 'r2':
            // `<account>.eu.r2…` and the like: a jurisdiction already fixes where the data
            // stays, and R2 takes no location hint for its buckets.
            return R2_JURISDICTION_HOST.test(host)
                ? NO_REGION_FIELD
                : { field: 'choose', region: '', choices: R2_LOCATION_HINTS,
                    help: 'A location hint: Cloudflare stores the bucket near it. Automatic places it near you.' };
        case 'b2':
            return region ? fixedBy('Backblaze', region) : freeRegion();
        case 'wasabi':
            return region ? fixedBy('Wasabi', region) : freeRegion();
        case 'do_spaces':
            return region ? fixedBy('Spaces', region) : NO_REGION_FIELD;
        default:
            return freeRegion();
    }
}

const R2_JURISDICTION_HOST = /\.(eu|fedramp)\.r2\.cloudflarestorage\.com$/;

function freeRegion(): RegionOffer {
    return { field: 'free', region: '',
        help: 'Optional. Leave empty for the server\'s default; some servers expect the region they were set up with, such as us-east-1.' };
}

// Mirrors CUSTOM_CONSTRAINT in the server's S3ConnectionService: a Ceph placement
// (`default:new-placement`) needs the colon.
const REGION_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,62}$/;

/** Why `region` cannot be sent, or '' when it can (or is empty, which sends none). */
export function regionProblem(region: string, aws: boolean): string {
    if (!region) {
        return '';
    }
    if (aws) {
        return isCommercialAwsRegion(region) ? '' : 'Pick a region from the list, or type a code such as eu-west-1.';
    }
    return REGION_CODE_RE.test(region) ? '' : 'Use up to 63 letters, digits, dashes, dots, underscores or colons.';
}
