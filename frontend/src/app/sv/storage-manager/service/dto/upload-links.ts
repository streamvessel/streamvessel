/** The server's `POST /api/s3/object/upload-links` answer: one link per key, in the order asked. */
export interface UploadLinks {
    /** `headers`: what the PUT must send as signed, such as an Upload only link's `If-None-Match`. */
    /** `confirmUpload`: report the PUT through `POST /object/uploaded` once it succeeds, so the owner
     *  of an Upload only share sees the file. Absent on older servers and for anyone else. */
    links: { key: string; url: string; headers?: Record<string, string>; confirmUpload?: boolean }[];
    expiresInMinutes: number;
}

/** One single-PUT link and the headers it was signed with. */
export interface SignedPut {
    url: string;
    headers?: Record<string, string>;
    confirmUpload?: boolean;
}
