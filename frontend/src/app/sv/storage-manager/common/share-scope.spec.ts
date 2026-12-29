import { shareScopeLabel } from './share-scope';

describe('shareScopeLabel', () => {
    it('writes a place as its storage does', () => {
        expect(shareScopeLabel({ bucket: 'media', keyPrefix: 'a/' })).toBe('s3://media/a/');
        expect(shareScopeLabel({ bucket: 'media', keyPrefix: 'a/' }, 'azure')).toBe('media/a/');
        expect(shareScopeLabel({ bucket: 'media', keyPrefix: '' }, 'azure')).toBe('media');
        expect(shareScopeLabel({ bucket: '', keyPrefix: '' }, 'azure')).toBe('Whole connection');
    });
});
