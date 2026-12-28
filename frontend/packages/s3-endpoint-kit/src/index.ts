// Single entry point — no deep imports, so the internal file split can change freely.
export { parseBucketPath, normalizeBucketPath } from './bucket-path';
export type { ParsedBucketPath } from './bucket-path';

export {
    awsEndpointRegion,
    awsHostSuffix,
    awsPartition,
    awsRegionalHost,
    buildServiceUrl,
    defaultStsEndpoint,
    extractUrlParts,
    guessHostKind,
    hostSuffixMatches,
    ipv6PortWithoutBrackets,
    isAllowedProtocol,
    isAwsEndpoint,
    isValidFqdnOrSingleLabelName,
    isValidIPv4,
    isValidIPv6,
    isValidPort,
    stsSigningRegion,
    targetsAws,
} from './url';
export type { Protocol, HostKind, ExtractedParts } from './url';

export { bucketRegionHeader, parseRegionFromError, plainRegion, regionMismatchFromError, statedRegion } from './region';
export type { RegionMismatch } from './region';

export {
    PROVIDER_TEMPLATES,
    getProviderTemplate,
    PROVIDER_HOST_PATTERNS,
    inferProviderFromEndpoint,
    providerLacksVersioning,
} from './providers';
export type { ProviderId, KnownProviderId, ProviderTemplate, ProviderHostPattern } from './providers';

export {
    detectBucketInEndpoint,
    inspectTestResponseForBucketScope,
    conflictsWithTypedBucket,
} from './endpoint-bucket';
export type { DetectedBucketStyle, EndpointBucketDetection, TestResponseEnvelope } from './endpoint-bucket';

export { AWS_S3_REGIONS, R2_LOCATION_HINTS, endpointRegion, startingRegion } from './regions';
export type { RegionChoice } from './regions';

export { checkCredentials, explainProviderError } from './credentials';
export type { CredentialAdvice, CredentialField, ProviderErrorFacts } from './credentials';
