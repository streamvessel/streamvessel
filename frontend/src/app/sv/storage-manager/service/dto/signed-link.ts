/** A pre-signed link to one file. */
export interface SignedLink {
    presignedLink: string;
    /** Only where the link ends sooner than asked: a share's cap, or the end of the credentials that signed it. */
    expirationMinutes?: number;
}
