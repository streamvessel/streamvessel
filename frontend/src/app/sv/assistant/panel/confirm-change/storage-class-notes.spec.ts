import { notedProviderOf, storageClassNote } from './storage-class-notes';

describe('storage class notes', () => {
    describe('the provider of an endpoint', () => {
        it('is AWS for no endpoint or an AWS host', () => {
            expect(notedProviderOf('')).toBe('aws');
            expect(notedProviderOf(null)).toBe('aws');
            expect(notedProviderOf('s3.eu-west-1.amazonaws.com')).toBe('aws');
            expect(notedProviderOf('https://s3.amazonaws.com')).toBe('aws');
        });

        it('is Cloudflare R2 or Google Cloud Storage on their own hosts', () => {
            expect(notedProviderOf('0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com')).toBe('r2');
            expect(notedProviderOf('https://storage.googleapis.com')).toBe('google');
            expect(notedProviderOf('https://s3.fr-par.scw.cloud')).toBe('scaleway');
        });

        it('is none for any other host, which keeps the general line', () => {
            expect(notedProviderOf('s3.example.test')).toBeNull();
            expect(notedProviderOf('s3.us-west-004.backblazeb2.com')).toBeNull();
            expect(notedProviderOf('storage.googleapis.com.example.test')).toBeNull();
            expect(notedProviderOf('notamazonaws.com')).toBeNull();
            expect(notedProviderOf('s3.fr-par.scw.cloud.example.test')).toBeNull();
        });
    });

    // Source: https://docs.aws.amazon.com/AmazonS3/latest/userguide/storage-class-intro.html
    // "S3 Glacier Flexible Retrieval and S3 Glacier Deep Archive objects are archived, and not available for real-time access."
    // "You must first restore archived objects before you can access them." "Per-GB retrieval fees apply."
    // "These storage classes require minimum storage durations and retrieval fees"
    it('AWS GLACIER must be restored before it opens', () => {
        expect(storageClassNote('aws', 'GLACIER')).toBe(
            'On AWS, a file in GLACIER must be restored before it opens. AWS charges to restore it, and for a minimum time stored.');
    });

    // Source: https://docs.aws.amazon.com/AmazonS3/latest/userguide/storage-class-intro.html (as for GLACIER)
    it('AWS DEEP_ARCHIVE must be restored before it opens', () => {
        expect(storageClassNote('aws', 'DEEP_ARCHIVE')).toBe(
            'On AWS, a file in DEEP_ARCHIVE must be restored before it opens. AWS charges to restore it, and for a minimum time stored.');
    });

    // Source: https://docs.aws.amazon.com/AmazonS3/latest/userguide/storage-class-intro.html
    // "S3 Standard-IA and S3 One Zone-IA objects are available for millisecond access (similar to the S3 Standard storage class)."
    // "Amazon S3 charges a retrieval fee for these objects." "If you delete an object before the end of the 30-day minimum
    // storage duration period, you are charged for 30 days."
    it('AWS STANDARD_IA opens at once, with read and minimum time charges', () => {
        expect(storageClassNote('aws', 'STANDARD_IA')).toBe(
            'On AWS, a file in STANDARD_IA opens at once, but AWS charges each time it is read, and for a minimum time stored.');
    });

    // Source: https://docs.aws.amazon.com/AmazonS3/latest/userguide/storage-class-intro.html (as for STANDARD_IA)
    it('AWS ONEZONE_IA opens at once, with read and minimum time charges', () => {
        expect(storageClassNote('aws', 'ONEZONE_IA')).toBe(
            'On AWS, a file in ONEZONE_IA opens at once, but AWS charges each time it is read, and for a minimum time stored.');
    });

    // Source: https://docs.aws.amazon.com/AmazonS3/latest/userguide/storage-class-intro.html
    // Glacier Instant Retrieval: "Data in this storage class is available for real-time access." "Per-GB retrieval fees apply."
    // "These storage classes require minimum storage durations and retrieval fees"
    it('AWS GLACIER_IR opens at once, with read and minimum time charges', () => {
        expect(storageClassNote('aws', 'GLACIER_IR')).toBe(
            'On AWS, a file in GLACIER_IR opens at once, but AWS charges each time it is read, and for a minimum time stored.');
    });

    // Sources: https://developers.cloudflare.com/r2/buckets/storage-classes/ and https://developers.cloudflare.com/r2/pricing/
    // "Use the x-amz-storage-class header to change between STANDARD and STANDARD_IA."
    // "Data retrieval fees apply when you access or retrieve data from the Infrequent Access storage class."
    // "you will be charged for the object for the minimum storage duration even if the object was deleted, moved, or replaced
    // before the specified duration." The pages name no restore step, nor that a file opens at once, so the note says neither.
    it('Cloudflare R2 STANDARD_IA charges for reads and a minimum time stored', () => {
        expect(storageClassNote('r2', 'STANDARD_IA')).toBe('On Cloudflare R2, a file in STANDARD_IA is charged for each time it is '
            + 'read, and for a minimum time stored, even if it is deleted, moved or replaced sooner.');
    });

    // Source: https://cloud.google.com/storage/docs/storage-classes
    // "Low latency with no offline data retrieval." The table lists NEARLINE, COLDLINE and ARCHIVE each with a minimum storage
    // duration and retrieval fees; Nearline: "a 30-day minimum storage duration, and costs for data access are acceptable trade-offs"
    it('Google NEARLINE opens at once, with read and minimum time charges', () => {
        expect(storageClassNote('google', 'NEARLINE')).toBe('On Google Cloud Storage, a file in NEARLINE opens at once, '
            + 'but Google charges each time it is read, and for a minimum time stored.');
    });

    // Source: https://cloud.google.com/storage/docs/storage-classes
    // Coldline: "a 90-day minimum storage duration, and higher costs for data access are acceptable trade-offs"
    it('Google COLDLINE opens at once, with read and minimum time charges', () => {
        expect(storageClassNote('google', 'COLDLINE')).toBe('On Google Cloud Storage, a file in COLDLINE opens at once, '
            + 'but Google charges each time it is read, and for a minimum time stored.');
    });

    // Source: https://cloud.google.com/storage/docs/storage-classes
    // Archive: "your data is available within milliseconds, not hours or days." "Archive storage also has higher costs for data
    // access and operations, as well as a 365-day minimum storage duration."
    it('Google ARCHIVE opens at once, with read and minimum time charges', () => {
        expect(storageClassNote('google', 'ARCHIVE')).toBe('On Google Cloud Storage, a file in ARCHIVE opens at once, '
            + 'but Google charges each time it is read, and for a minimum time stored.');
    });

    // Source: https://github.com/scaleway/docs-content/blob/main/pages/object-storage/storage-classes/understanding-glacier.mdx
    // "Objects in the Glacier class remain listed in your bucket, but you must restore them before you can download them."
    // The class's S3 name, from understanding-storage-classes.mdx in the same folder: "| Glacier | `GLACIER` |".
    // Endpoints, from pages/object-storage/concepts/glossary.mdx: "https://s3.fr-par.scw.cloud/".
    // Neither page states a restore charge or a minimum storage duration, so the note claims neither.
    it('Scaleway GLACIER must be restored before it can be downloaded', () => {
        expect(storageClassNote('scaleway', 'GLACIER')).toBe('On Scaleway, a file in GLACIER must be restored before it can be downloaded.');
    });

    it('has no note for a pair nobody checked, or no provider, or no class', () => {
        expect(storageClassNote('r2', 'GLACIER')).toBeNull();
        expect(storageClassNote('aws', 'STANDARD')).toBeNull();
        expect(storageClassNote('google', 'GLACIER')).toBeNull();
        expect(storageClassNote('scaleway', 'ONEZONE_IA')).toBeNull();
        expect(storageClassNote(null, 'GLACIER')).toBeNull();
        expect(storageClassNote('aws', null)).toBeNull();
    });
});
