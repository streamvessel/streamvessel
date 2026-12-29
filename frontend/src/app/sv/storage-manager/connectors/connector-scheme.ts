import { ConnectorId, DEFAULT_CONNECTOR } from './connector-id';

/**
 * The prefix a location is displayed with, if any.
 *
 * One definition because there were three, and they disagreed: the breadcrumb wrote
 * 's3://' unconditionally, so a WebDAV folder read as `s3:///photos/` — an address that
 * is wrong twice over, naming a protocol the connection does not speak and a root that
 * is a bare slash.
 *
 * Only S3 gets one. The others are deliberately blank rather than invented: a WebDAV
 * connection is reached over https, so 'webdav://' would be a scheme no address bar,
 * client or document would accept, and drive and github have no URL form of their own
 * either. Where a connector genuinely has a scheme users type, add it here.
 */
export function schemeFor(connector: ConnectorId | undefined): string {
    return (connector ?? DEFAULT_CONNECTOR) === 's3' ? 's3://' : '';
}

export function rootNoun(connector: ConnectorId | undefined): 'bucket' | 'container' {
    return connector === 'azure' ? 'container' : 'bucket';
}

/** The kinds the backend reads for someone else: S3 and Azure Blob Storage. */
export function isObjectStorageConnector(connector: ConnectorId | undefined): boolean {
    return ['s3', 'azure'].includes(connector ?? DEFAULT_CONNECTOR);
}
