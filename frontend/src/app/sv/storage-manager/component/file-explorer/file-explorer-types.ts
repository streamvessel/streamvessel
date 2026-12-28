/** Controls which browsing view is active on the ExplorerShellComponent. */
export type ExplorerView = 'tree-table' | 'explorer';

export interface BreadcrumbSegment {
    label: string;        // bucket name or folder name
    prefix: string;       // '' for the scope root; otherwise folder path without trailing slash

    /**
     * The folder id this segment stands for, which `Connector.locationAddresses` takes. Above a
     * scoped connection's root it is the id of a place outside the scope (on S3 the absolute
     * key, `''` for the bucket), which nothing but an address reads.
     */
    id: string;

    /**
     * False for the segments a scoped connection sits *above* — the bucket and the
     * folders of its `bucketPath`, up to but excluding the scope root. They are shown
     * so the location reads as a full s3:// URI; navigating to one would leave the
     * scope, so they render inert. Everything from the scope root rightwards is true,
     * including the segment currently being browsed.
     */
    navigable: boolean;

    /**
     * Set on the segment that steps into an archive (`a.zip`, whose id ends `a.zip!/`). The
     * breadcrumb draws it with the archive's icon and a Read-only chip, since everything past it
     * is a view of one file rather than a folder.
     */
    archive?: true;
}
