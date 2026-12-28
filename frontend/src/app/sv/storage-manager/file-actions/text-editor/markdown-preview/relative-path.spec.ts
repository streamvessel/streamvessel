import { resolveRelative } from './relative-path';

describe('resolveRelative', () => {
    it('reads a path from the folder the file is in', () => {
        expect(resolveRelative('', 'docs/README.md', 'img/a.png')).toBe('docs/img/a.png');
        expect(resolveRelative('', 'docs/README.md', './img/a.png')).toBe('docs/img/a.png');
        expect(resolveRelative('', 'docs/guide/README.md', '../other.md')).toBe('docs/other.md');
        expect(resolveRelative('', 'README.md', 'a.png')).toBe('a.png');
    });

    it('reads a leading slash from the root', () => {
        expect(resolveRelative('', 'docs/guide/README.md', '/assets/a.png')).toBe('assets/a.png');
        expect(resolveRelative('team/', 'team/docs/README.md', '/assets/a.png')).toBe('team/assets/a.png');
    });

    it('keeps a scoped connection inside its root', () => {
        expect(resolveRelative('team/', 'team/docs/README.md', '../a.png')).toBe('team/a.png');
        expect(resolveRelative('team/', 'team/docs/README.md', '../../secret.png')).toBeUndefined();
        expect(resolveRelative('team/', 'team/docs/README.md', '%2e%2e/%2e%2e/secret.png')).toBeUndefined();
        expect(resolveRelative('', 'README.md', '../a.png')).toBeUndefined();
    });

    it('names nothing for a file outside the root it was given', () => {
        expect(resolveRelative('team/', 'other/README.md', 'a.png')).toBeUndefined();
    });

    it('reads a GitHub README inside its own branch', () => {
        const root = 'code/main/';
        expect(resolveRelative(root, 'code/main/docs/README.md', '/assets/logo.png')).toBe('code/main/assets/logo.png');
        expect(resolveRelative(root, 'code/main/docs/README.md', '../CONTRIBUTING.md')).toBe('code/main/CONTRIBUTING.md');
        expect(resolveRelative(root, 'code/main/README.md', '../x.md')).toBeUndefined();
    });

    it('drops the query and fragment, and decodes each segment', () => {
        expect(resolveRelative('', 'README.md', 'guide.md#install')).toBe('guide.md');
        expect(resolveRelative('', 'README.md', 'a.png?raw=1')).toBe('a.png');
        expect(resolveRelative('', 'README.md', 'my%20shot.png')).toBe('my shot.png');
    });

    it('marks a folder with a trailing slash', () => {
        expect(resolveRelative('', 'README.md', 'docs/')).toBe('docs/');
        expect(resolveRelative('', 'a/b/README.md', '..')).toBe('a/');
    });

    it('names nothing for a URL, an anchor, or a path it cannot read', () => {
        for (const path of ['https://x.example/a.png', '//x.example/a.png', 'mailto:a@b.c', 'data:image/png;base64,AA',
            'file:///etc/passwd', '#usage', '', '   ', '%E0%A4%A.png', 'a%2Fb.png', '\\\\server\\share']) {
            expect(resolveRelative('', 'README.md', path), path).toBeUndefined();
        }
    });

    it('steps through an archive like a folder', () => {
        expect(resolveRelative('', 'a.zip!/docs/README.md', '../img/x.png')).toBe('a.zip!/img/x.png');
    });
});
