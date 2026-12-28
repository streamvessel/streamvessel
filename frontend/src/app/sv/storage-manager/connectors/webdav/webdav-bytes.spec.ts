import { encodeDavPath, davError } from './webdav-bytes';

describe('encodeDavPath', () => {

    it('encodes per segment, so a name cannot become two path segments', () => {
        expect(encodeDavPath('/Photos & Video/a b.txt')).toBe('/Photos%20%26%20Video/a%20b.txt');
    });

    it('encodes a literal percent, which the library also does on the way out', () => {
        expect(encodeDavPath('/100% done.txt')).toBe('/100%25%20done.txt');
    });

    it('encodes non-ASCII', () => {
        expect(encodeDavPath('/résumé.pdf')).toBe('/r%C3%A9sum%C3%A9.pdf');
    });

    it('keeps a trailing slash, which is how a collection is addressed', () => {
        expect(encodeDavPath('/docs/')).toBe('/docs/');
    });

    it('leaves the root alone', () => {
        expect(encodeDavPath('/')).toBe('/');
    });
});

describe('davError', () => {

    // upload-error.ts and the toasts classify on .status; without it a real HTTP
    // failure reads as an unknown error.
    it('carries the status, which is what error mapping reads', () => {
        const error: any = davError(new Response('', { status: 404, statusText: 'Not Found' }));

        expect(error.status).toBe(404);
        expect(error.message).toContain('404');
    });

    it('carries a 401, so a rotated password is distinguishable from a network failure', () => {
        expect((davError(new Response('', { status: 401 })) as any).status).toBe(401);
    });
});
