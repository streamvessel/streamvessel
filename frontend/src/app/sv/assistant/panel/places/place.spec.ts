import { placeFolder, parsePlaceHref, placeHref, placeIsFile, placeName, prefixLink } from './place';

describe('sv:place links', () => {
    it('reads the connection, bucket and path, percent-decoded and nothing more', () => {
        expect(parsePlaceHref('sv:place?c=c-1&b=media&p=reports/2025/')).toEqual({ connectionId: 'c-1', bucket: 'media', path: 'reports/2025/' });
        expect(parsePlaceHref('sv:place?c=c-1&b=media&p=a%20(1)%26b%23c.txt')).toEqual({ connectionId: 'c-1', bucket: 'media', path: 'a (1)&b#c.txt' });
        // A "+" in a key is a "+": only percent-encoding is read, never a form's spaces.
        expect(parsePlaceHref('sv:place?c=c-1&b=media&p=a+b.txt')?.path).toBe('a+b.txt');
        expect(parsePlaceHref('sv:place?c=c-1&b=media')).toEqual({ connectionId: 'c-1', bucket: 'media', path: '' });
    });

    it('is no place when anything is missing, extra, malformed or climbing', () => {
        for (const href of [
            'sv:place?b=media&p=x', 'sv:place?c=c-1&p=x', 'sv:place?c=c-1&b=media&p=x&delete=1', 'sv:place?c=c-1&c=c-2&b=media',
            'sv:place?c=c-1&b=media&p=%E0%A4%A', 'sv:place?c=c-1&b=media&p=../secret/', 'sv:place?c=c-1&b=media&p=/abs',
            'sv:place?c=c%2F1&b=media', 'sv:place?c=c-1&b=a/b', 'sv:other?c=c-1&b=media', 'javascript:alert(1)', 'https://example.com',
        ]) {
            expect(parsePlaceHref(href)).toBeNull();
        }
    });

    it('draws a place back as the same link', () => {
        const place = { connectionId: 'c-1', bucket: 'media', path: 'a b/c+d&e.txt' };
        expect(placeHref(place)).toBe('sv:place?c=c-1&b=media&p=a%20b/c%2Bd%26e.txt');
        expect(parsePlaceHref(placeHref(place))).toEqual(place);
    });

    it('opens a file\'s own folder, a folder itself, and the root', () => {
        expect(placeFolder({ connectionId: 'c', bucket: 'b', path: 'a/b/c.txt' })).toBe('a/b/');
        expect(placeFolder({ connectionId: 'c', bucket: 'b', path: 'c.txt' })).toBe('');
        expect(placeFolder({ connectionId: 'c', bucket: 'b', path: 'a/' })).toBe('a/');
        expect(placeFolder({ connectionId: 'c', bucket: 'b', path: '' })).toBe('');
    });
});

describe('placeIsFile and placeName', () => {
    const at = (path: string) => ({ connectionId: 'c-1', bucket: 'media', path });

    it('reads a key without its slash as a file, and names it by its last segment', () => {
        expect(placeIsFile(at('reports/q1.pdf'))).toBe(true);
        expect(placeIsFile(at('reports/'))).toBe(false);
        expect(placeIsFile(at(''))).toBe(false);
        expect(placeName(at('reports/q1.pdf'))).toBe('q1.pdf');
        expect(placeName(at('top.txt'))).toBe('top.txt');
    });
});

describe('prefixLink', () => {
    // A tool's prefix may end mid-name: it shows the folder it is in, with no eye.
    it('names a folder to show, never an item', () => {
        const part = prefixLink({ connectionId: 'c-1', bucket: 'media' }, 'logs/2025-');
        const place = typeof part === 'string' ? null : part.place;
        expect(place?.prefix).toBe(true);
        expect(placeIsFile(place!)).toBe(false);
        expect(placeFolder(place!)).toBe('logs/');
        // Never carried in a link.
        expect(placeHref(place!)).toBe('sv:place?c=c-1&b=media&p=logs/2025-');
    });
});
