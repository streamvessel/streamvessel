/** One way to write a location down, and what the control that copies it says. */
export interface LocationAddress {
    text: string;
    /** 'Copy full path', 'Copy URL', 'Copy bucket name'. */
    label: string;
}

/**
 * The addresses a location has, as its connector writes them. Only the connector knows what a
 * folder id means outside the app (an `s3://` path, a server URL, a page on github.com), so the
 * breadcrumb renders this and never builds one itself.
 */
export interface LocationAddresses {
    /** The whole address: `s3://b/a/`, `https://dav.example.com/a/`. */
    full: LocationAddress;
    /**
     * What the one-click copy says when it copies `full` ('Copy path'), and the stem of the
     * right-click's 'Copy path to here'. Absent: `full`'s own label, as for a URL.
     */
    button?: string;
    /** The location within its root: an S3 key, a WebDAV folder path. Absent at the root. */
    key?: LocationAddress;
    /** The root itself: a bucket name, a server address, a repository. */
    root?: LocationAddress;
}
