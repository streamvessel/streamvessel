import { parseBucketPath, normalizeBucketPath } from './bucket-path';

describe('parseBucketPath', () => {
    it('returns empty bucket and prefix for empty input', () => {
        expect(parseBucketPath('')).toEqual({ bucket: '', prefix: '' });
        expect(parseBucketPath(undefined)).toEqual({ bucket: '', prefix: '' });
    });

    it('parses bucket only', () => {
        expect(parseBucketPath('mybucket')).toEqual({ bucket: 'mybucket', prefix: '' });
    });

    it('treats trailing slash as bucket only', () => {
        expect(parseBucketPath('mybucket/')).toEqual({ bucket: 'mybucket', prefix: '' });
    });

    it('parses bucket and prefix split on first slash', () => {
        expect(parseBucketPath('mybucket/team/projectA/'))
            .toEqual({ bucket: 'mybucket', prefix: 'team/projectA/' });
    });

    it('strips leading s3://', () => {
        expect(parseBucketPath('s3://mybucket/team/'))
            .toEqual({ bucket: 'mybucket', prefix: 'team/' });
    });

    it('strips leading slashes', () => {
        expect(parseBucketPath('///mybucket/team/'))
            .toEqual({ bucket: 'mybucket', prefix: 'team/' });
    });

    it('trims whitespace', () => {
        expect(parseBucketPath('  mybucket/team/  '))
            .toEqual({ bucket: 'mybucket', prefix: 'team/' });
    });
});

describe('normalizeBucketPath', () => {
    it('returns empty string unchanged', () => {
        expect(normalizeBucketPath('')).toBe('');
        expect(normalizeBucketPath(undefined)).toBe('');
    });

    it('strips s3:// and leading slashes', () => {
        expect(normalizeBucketPath('s3://mybucket/team')).toBe('mybucket/team/');
    });

    it('appends trailing slash to non-empty prefix', () => {
        expect(normalizeBucketPath('mybucket/a/b/c')).toBe('mybucket/a/b/c/');
    });

    it('keeps trailing slash on prefix that already has one', () => {
        expect(normalizeBucketPath('mybucket/a/b/c/')).toBe('mybucket/a/b/c/');
    });

    it('does not append slash to bucket-only input', () => {
        expect(normalizeBucketPath('mybucket')).toBe('mybucket');
        expect(normalizeBucketPath('mybucket/')).toBe('mybucket');
    });
});
