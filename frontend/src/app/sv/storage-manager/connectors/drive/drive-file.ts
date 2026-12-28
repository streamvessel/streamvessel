export interface DriveFile {
    id: string;
    name: string;
    mimeType: string;
    /** Absent for Google Docs, which have no bytes of their own. */
    size?: number;
}

/** Google Docs and folders alike: nothing to download, and exporting them is not supported. */
export function isGoogleAppsFile(file: DriveFile): boolean {
    return !!file.mimeType && file.mimeType.startsWith('application/vnd.google-apps.');
}
