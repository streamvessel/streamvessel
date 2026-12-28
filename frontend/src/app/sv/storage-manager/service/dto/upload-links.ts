/** The server's `POST /api/s3/object/upload-links` answer: one link per key, in the order asked. */
export interface UploadLinks {
    /** `headers`: what the PUT must send as signed, such as an Upload only link's `If-None-Match`. */
    links: { key: string; url: string; headers?: Record<string, string> }[];
    expiresInMinutes: number;
}

/** One single-PUT link and the headers it was signed with. */
export interface SignedPut {
    url: string;
    headers?: Record<string, string>;
}
