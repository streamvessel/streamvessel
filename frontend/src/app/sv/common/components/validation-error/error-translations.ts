const WRONG_REGION = "Signing region is incorrect: the storage asks for another region";

/** The no-answer codes' words on the STS endpoint field. Keep in step with those below. */
export const stsEndpointTranslations: Record<'UnknownHost' | 'StorageUnreachable' | 'StorageTlsFailed', string> = {
    UnknownHost: "This STS endpoint address could not be found. Check the spelling.",
    StorageUnreachable: "Couldn't reach the STS endpoint. Check the address and that the service is up.",
    StorageTlsFailed: "The STS endpoint's certificate was not accepted. Check the address, or that the server has a valid HTTPS certificate.",
};

export const errorTranslations = {
    required: "This field is required.",
    InvalidAccessKeyId: "Access key is invalid",
    SignatureDoesNotMatch: "Secret key is invalid",
    NoSuchBucket: "No bucket with this name on this account. Check the spelling.",
    MalformedAccessKey: "This doesn't look like an access key. It may be the secret, pasted into the wrong field.",
    UnknownHost: "This service endpoint address could not be found. Check the spelling.",
    StorageUnreachable: "Couldn't reach the storage. Check the address and that the service is up.",
    StorageTlsFailed: "The storage's certificate was not accepted. Check the address, or that the server has a valid HTTPS certificate.",
    // Every failed fetch, not only a bad name: S3LocalService renames each TypeError to it.
    // The device dialog's unreachable-host block lists the causes; this stays neutral.
    HostNameError: "Couldn't reach the server",
    AuthorizationHeaderMalformed: WRONG_REGION,
    // the server's name for a region refusal it could not correct; its message names the region.
    WrongRegion: WRONG_REGION,
    InvalidRegion: "Use a plain region name, e.g. us-east-1",
    UnknownRegion: "AWS has no region with this name",
    AccessDenied: "The bucket with this name does not exist, or you do not have access to it",
    ListBucketsDenied: "These keys can't list your buckets. Enter the bucket they can access",
    startsWithHttp: "Service endpoint contains protocol (http or https), please \"Use secure transfer (SSL/TLS)\" checkbox instead",
    hostNameOrIp: "Server name is not valid host name or IP address",
    invalidProtocol: "Invalid protocol, only http or https are allowed",
    invalidFqdn: "The hostname is not a valid FQDN",
    invalidIpv4: "The IPv4 address is not valid",
    invalidIpv6: "The IPv6 address is not valid. If you use a port with IPv6, wrap the address in brackets, e.g. [2001:db8::1]:443",
    invalidPort: "The port must be an integer between 1 and 65535",
    ipAddressRequiresPathStyle: "IP address as service endpoint requires path-style bucket access",
    bucketName: "Incorrect bucket name",
    bucketPrefix: "Incorrect path",
    BucketForbidden: "Access denied to the bucket. Your IAM needs s3:HeadBucket / s3:ListBucket on it",
    PrefixForbidden: "Bucket reachable but listing this prefix was denied. Your IAM needs s3:ListBucket scoped to the prefix",
    AssumeRoleDenied: "Cannot assume this role. Check the role's trust policy and your sts:AssumeRole permission",
    InvalidRoleArn: "Use the role's full ARN, e.g. arn:aws:iam::123456789012:role/MyRole",
    RoleArnRejected: "STS rejected this role ARN or its policy",
    RoleArnRequired: "Enter the ARN of the role to assume. AWS needs one",
    InvalidStsEndpoint: "This STS endpoint is not allowed. Use a public address",
    InvalidExternalId: "Use 2 to 1224 letters, digits or + = , . @ : / - _",
}
