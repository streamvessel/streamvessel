import { s3LocationAddresses } from './s3-location-addresses';

describe('s3LocationAddresses', () => {

    it('gives the full path, the folder key and the bucket', () => {
        expect(s3LocationAddresses('b', 'a/c/')).toEqual({
            full: { text: 's3://b/a/c/', label: 'Copy full path' },
            button: 'Copy path',
            key: { text: 'a/c/', label: 'Copy folder key' },
            root: { text: 'b', label: 'Copy bucket name' },
        });
    });

    it('has no folder key at the bucket root', () => {
        expect(s3LocationAddresses('b', '')).toEqual({
            full: { text: 's3://b/', label: 'Copy full path' },
            button: 'Copy path',
            root: { text: 'b', label: 'Copy bucket name' },
        });
    });

    it('reads a folder above a scope root as the absolute key it is', () => {
        expect(s3LocationAddresses('my-bucket', 'team/docs/drafts/').full.text).toBe('s3://my-bucket/team/docs/drafts/');
        expect(s3LocationAddresses('my-bucket', 'team/').full.text).toBe('s3://my-bucket/team/');
        expect(s3LocationAddresses('my-bucket', '').full.text, 'the bucket, not the scope root').toBe('s3://my-bucket/');
    });

    it('stops at the archive file inside an archive, which has no path of its own', () => {
        const inside = s3LocationAddresses('b', 'logs/a.zip!/inner/');
        expect(inside.full.text).toBe('s3://b/logs/a.zip');
        expect(inside.key).toEqual({ text: 'logs/a.zip', label: 'Copy key' });
        expect(s3LocationAddresses('b', 'logs/a.zip!/').full.text, 'at the archive root').toBe('s3://b/logs/a.zip');
    });
});
