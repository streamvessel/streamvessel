import { NULL_VERSION_ID, ObjectVersion } from '../../service/dto/object-version';

export interface ListedBlob {
    name: string;
    size: number;
    lastModified: string;
    /** A directory of an account with a hierarchical namespace (ADLS Gen2): `hdi_isfolder=true`. */
    directory: boolean;
}

export interface BlobListing {
    blobs: ListedBlob[];
    prefixes: string[];
    nextMarker?: string;
}

export interface BlobVersionListing {
    blobs: { version: ObjectVersion; directory: boolean }[];
    prefixes: string[];
    nextMarker?: string;
}

export interface ContainerListing {
    names: string[];
    nextMarker?: string;
}

export interface AzureErrorBody {
    code?: string;
    message?: string;
}

function parse(xml: string): Document {
    const doc = new DOMParser().parseFromString(xml ?? '', 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) {
        throw new Error('The storage service answered with a listing this app could not read.');
    }
    return doc;
}

/** The direct child named `name`, so a blob's `Name` is never confused with one deeper down. */
function child(parent: Element | Document, name: string): Element | undefined {
    let element = parent.firstElementChild;
    while (element && element.localName !== name) {
        element = element.nextElementSibling;
    }
    return element ?? undefined;
}

function children(parent: Element | undefined, name: string): Element[] {
    return parent ? Array.from(parent.children).filter(element => element.localName === name) : [];
}

function text(parent: Element | undefined, name: string): string | undefined {
    const found = parent && child(parent, name);
    return found ? found.textContent ?? '' : undefined;
}

/**
 * A `Name` as the blob is called. Since 2020-10-02 Azure percent-encodes a name holding a character
 * XML cannot carry and says so with `Encoded="true"`; read raw it would be another blob's name.
 */
function nameOf(parent: Element): string {
    const element = child(parent, 'Name');
    const raw = element?.textContent ?? '';
    return element?.getAttribute('Encoded') === 'true' ? decodeURIComponent(raw) : raw;
}

function isDirectory(metadata: Element | undefined): boolean {
    return (text(metadata, 'hdi_isfolder') ?? '').toLowerCase() === 'true';
}

export function parseBlobListing(xml: string): BlobListing {
    const root = parse(xml).documentElement;
    const blobs = child(root, 'Blobs');
    const listed = children(blobs, 'Blob').map(blob => {
        const properties = child(blob, 'Properties');
        const metadata = child(blob, 'Metadata');
        const size = Number(text(properties, 'Content-Length'));
        return {
            name: nameOf(blob),
            size: Number.isFinite(size) ? size : 0,
            lastModified: text(properties, 'Last-Modified') ?? '',
            directory: isDirectory(metadata),
        };
    });
    const nextMarker = text(root, 'NextMarker');
    return {
        blobs: listed,
        prefixes: children(blobs, 'BlobPrefix').map(nameOf),
        ...(nextMarker ? { nextMarker } : {}),
    };
}

/** A listing with `include=versions`. A blob written with versioning off has no version id. */
export function parseVersionListing(xml: string): BlobVersionListing {
    const root = parse(xml).documentElement;
    const blobs = child(root, 'Blobs');
    const nextMarker = text(root, 'NextMarker');
    return {
        blobs: children(blobs, 'Blob').map(blob => {
            const properties = child(blob, 'Properties');
            const versionId = text(blob, 'VersionId') || undefined;
            const modified = Date.parse(text(properties, 'Last-Modified') ?? '');
            const etag = text(properties, 'Etag');
            const tier = text(properties, 'AccessTier');
            return {
                version: {
                    key: nameOf(blob),
                    versionId: versionId ?? NULL_VERSION_ID,
                    latest: !versionId || text(blob, 'IsCurrentVersion')?.toLowerCase() === 'true',
                    deleteMarker: false,
                    size: Number(text(properties, 'Content-Length')) || 0,
                    ...(Number.isNaN(modified) ? {} : { lastModified: new Date(modified).toISOString() }),
                    ...(etag ? { etag: etag.startsWith('"') ? etag : `"${etag}"` } : {}),
                    ...(tier ? { storageClass: tier } : {}),
                },
                directory: isDirectory(child(blob, 'Metadata')),
            };
        }),
        prefixes: children(blobs, 'BlobPrefix').map(nameOf),
        ...(nextMarker ? { nextMarker } : {}),
    };
}

export function parseContainerListing(xml: string): ContainerListing {
    const root = parse(xml).documentElement;
    const nextMarker = text(root, 'NextMarker');
    return {
        names: children(child(root, 'Containers'), 'Container').map(nameOf),
        ...(nextMarker ? { nextMarker } : {}),
    };
}

export function parseErrorBody(xml: string): AzureErrorBody {
    try {
        const root = parse(xml).documentElement;
        if (root?.localName !== 'Error') {
            return {};
        }
        return { code: text(root, 'Code') || undefined, message: text(root, 'Message') || undefined };
    } catch {
        return {};
    }
}

/** Put Block List's body: every block committed as the latest version of its id, in order. */
export function blockListXml(blockIds: readonly string[]): string {
    return '<?xml version="1.0" encoding="utf-8"?><BlockList>'
        + blockIds.map(id => `<Latest>${id}</Latest>`).join('')
        + '</BlockList>';
}
