import { AccessLevel } from './connection-share';
import { ObjectMetadata } from './ObjectMetadata';
import { Observable } from 'rxjs';
import { ConnectionScope } from '../../common/connection-scope';

/** One part a transport is ready to send. The presigned transport carries its UploadPart URL
 *  here; a transport that signs each request itself leaves `url` empty. */
export interface PresignedPart {
    partNumber: number;
    url: string;
    /** What to report for the part where the storage answers its PUT with no ETag (Azure). */
    eTag?: string;
}

/** One entry of the completion manifest. `eTag` is the wire name the backend pins. */
export interface CompletedPart {
    partNumber: number;
    eTag: string;
}

/** One part's byte span. `end` is EXCLUSIVE, matching sliceRange. */
export interface PartRange {
    partNumber: number;
    start: number;
    end: number;
}

/** Attributes stamped on the finished object by the multipart create call. There is no
 *  contentDisposition: the stored value names the SOURCE key, and a paste lands at another. */
export interface ObjectAttributes {
    contentType?: string;
    contentEncoding?: string;
    contentLanguage?: string;
    cacheControl?: string;
    userMetadata?: Record<string, string>;
}

export interface MultipartTransferRequest {
    scope: ConnectionScope;
    key: string;
    size: number;
    /** Part count is derived: ceil(size / partSize). Passing both would let them disagree. */
    partSize: number;
    concurrency: number;
    attributes?: ObjectAttributes;
    /** Subscribed once per ATTEMPT, so a failed read is re-read rather than replayed. Absent when
     *  the transport reads the source itself, as a server-side part copy does. */
    body?: (range: PartRange) => Observable<PartBody>;
    /** Bytes of one part so far. Raised outside the Angular zone, as often as the part PUT
     *  reports: whatever redraws on it enters the zone itself, on its own cadence. */
    onProgress?: (partNumber: number, loaded: number) => void;
    /** Fires for every part whose ETag was readable; the caller latches it. */
    onPartSucceeded?: () => void;
    /** Fires once per run, before the upload is opened, with the number of parts it will take. */
    onPlanned?: (partCount: number) => void;
}

/** The slice of a picked file, or the bytes of one ranged read collected into one — never
 *  bytes, see readToBlob. */
export type PartBody = Blob;

/** A presigned single PUT and the headers signed into it: the PUT must send exactly these. */
export interface UploadLink {
    url: string;
    headers: Record<string, string>;
    /** The caller's level at the key, as a multipart completion answers it. Null where they may
     *  only browse; absent from a backend older than the field. */
    permission?: AccessLevel | null;
}

/** Everything a browser copy between two account connections needs, from one backend call.
 *  `upload` is null when the source's attributes cannot be signed into a link. */
export interface RelayLinks {
    metadata: ObjectMetadata;
    sourceUrl: string;
    upload: UploadLink | null;
}

/** One object of a copy, by its key at the source and the key it lands at. */
export interface RelayedObject {
    sourceKey: string;
    key: string;
}

/** The relay links of many objects of one source and destination, each lasting `expiresInMinutes`. */
export interface RelayLinksBatch {
    relays: (RelayedObject & { links: RelayLinks })[];
    expiresInMinutes: number;
}
