/** An object's bytes, or part of them, with the revision they are of where the storage names a strong one. */
export interface ObjectRead {
    stream: ReadableStream<Uint8Array>;
    etag?: string;
}
