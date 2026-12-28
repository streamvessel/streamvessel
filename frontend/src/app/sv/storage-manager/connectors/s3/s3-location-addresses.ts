import { splitArchivePath } from '../../common/archive/archive-path';
import { LocationAddresses } from '../location-addresses';

/**
 * An S3 folder as `s3://bucket/key/`, its key and its bucket. Folder ids are absolute keys, so
 * this reads the same above a scope root as below it. Inside an archive the address stops at
 * the archive object: what is inside it has no key of its own.
 */
export function s3LocationAddresses(bucket: string, folderId: string): LocationAddresses {
    const archive = splitArchivePath(folderId);
    const key = archive ? archive.archiveKey : folderId;
    return {
        // The menu sets the full path beside the key; the button needs no 'full' to say which.
        full: { text: `s3://${bucket}/${key}`, label: 'Copy full path' },
        button: 'Copy path',
        ...(key ? { key: { text: key, label: archive ? 'Copy key' : 'Copy folder key' } } : {}),
        root: { text: bucket, label: 'Copy bucket name' },
    };
}
