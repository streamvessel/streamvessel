import { headingIdFor, headingSlug, rewritePreview, srcsetUrls } from './rewrite-preview';

function render(html: string, imagesAllowed = false): {
    doc: Document;
    blockedImages: number;
} {
    const result = rewritePreview(html, { imagesAllowed });
    return { doc: result.body.ownerDocument, blockedImages: result.blockedImages };
}

describe('rewritePreview', () => {
    describe('images', () => {
        it('holds remote images back as their alt text, protocol-relative ones included, and counts them', () => {
            const { doc, blockedImages } = render('<img src="https://t.example/pixel.png" alt="Logo"><img src="//t.example/a.png">');
            expect(doc.querySelector('img')).toBeNull();
            const shown = Array.from(doc.querySelectorAll('.md-blocked-image'));
            expect(shown.map(s => s.textContent)).toEqual(['Logo', 'image']);
            expect(shown[0].getAttribute('title')).toBe('https://t.example/pixel.png');
            expect(blockedImages).toBe(2);
        });

        it('once allowed, loads remote images over https with no referrer, keeping only http(s) and data srcset candidates', () => {
            const { doc, blockedImages } = render('<img src="//t.example/a.png" '
                + 'srcset="https://t.example/b.png 2x, file:///x.png 1x, /be/api/x 3x, data:image/png;base64,AA 4x">', true);
            const image = doc.querySelector('img');
            expect(image.getAttribute('src')).toBe('https://t.example/a.png');
            expect(image.getAttribute('srcset')).toBe('https://t.example/b.png 2x, data:image/png;base64,AA 4x');
            expect(image.getAttribute('referrerpolicy')).toBe('no-referrer');
            expect(blockedImages).toBe(0);
        });

        it('never loads another scheme or a relative path without a resolver, allowed or not', () => {
            for (const allowed of [false, true]) {
                const { doc, blockedImages } = render('<img src="file:///C:/secret.png" alt="F"><img src="blob:x/1" alt="B">'
                    + '<img src="\\\\host\\share\\a.png" alt="U"><img src="./diagram.png" alt="D">', allowed);
                expect(doc.querySelector('img'), `allowed: ${allowed}`).toBeNull();
                expect(Array.from(doc.querySelectorAll('.md-missing-image')).map(s => s.textContent)).toEqual(['F', 'B', 'U', 'D']);
                expect(blockedImages).toBe(0);
            }
        });

        it('keeps data: images and srcsets, whose commas are no separators', () => {
            const set = 'data:image/png;base64,AAAA 1x, data:image/png;base64,BBBB 2x';
            const { doc, blockedImages } = render(`<img src="data:image/png;base64,AAAA" srcset="${set}">`);
            expect(doc.querySelector('img').getAttribute('src')).toBe('data:image/png;base64,AAAA');
            expect(doc.querySelector('img').getAttribute('srcset')).toBe(set);
            expect(blockedImages).toBe(0);
        });

        it('holds back an image whose only address is a remote srcset, but keeps a data: one, dropping its remote candidates', () => {
            const { doc, blockedImages } = render('<img srcset="https://t.example/b.png 2x" alt="b">'
                + '<img src="data:image/png;base64,AAAA" srcset="https://t.example/c.png 2x">');
            expect(doc.querySelector('.md-blocked-image').textContent).toBe('b');
            const kept = doc.querySelector('img');
            expect(kept.getAttribute('src')).toBe('data:image/png;base64,AAAA');
            expect(kept.hasAttribute('srcset')).toBe(false);
            expect(blockedImages).toBe(1);
        });

        it('strips the addresses of other elements that fetch, and once allowed keeps them over https without autoplay', () => {
            const media = '<picture><source srcset="https://t.example/a.webp"></picture>'
                + '<video poster="https://t.example/p.png" src="//t.example/v.mp4" autoplay controls></video>';
            const held = render(media);
            expect(held.doc.querySelector('source').hasAttribute('srcset')).toBe(false);
            expect(held.doc.querySelector('video').hasAttribute('poster')).toBe(false);
            expect(held.doc.querySelector('video').hasAttribute('src')).toBe(false);
            expect(held.blockedImages).toBe(2);

            const video = render(media, true).doc.querySelector('video');
            expect(video.getAttribute('src')).toBe('https://t.example/v.mp4');
            expect(video.hasAttribute('autoplay')).toBe(false);
            expect(video.hasAttribute('controls')).toBe(true);
            expect(video.getAttribute('referrerpolicy')).toBe('no-referrer');
        });
    });

    describe('attributes', () => {
        it('drops every address the pass does not decide on: a table\'s background fetches too', () => {
            const { doc, blockedImages } = render('<table background="https://t.example/px.png"><tr><td background="//t.example/a" cite="https://x" longdesc="https://y">hi</td></tr></table>');
            expect(doc.body.innerHTML).not.toContain('t.example');
            expect(doc.body.innerHTML).not.toContain('https://');
            expect(blockedImages).toBe(0);
        });

        it('drops classes, focus order, shortcuts and hidden, keeping a code language, the task glyph and table structure', () => {
            const { doc } = render('<div class="fixed top-0 w-screen h-screen z-5" tabindex="1" accesskey="s" hidden>Session expired</div>'
                + '<pre><code class="language-ts evil">x</code></pre><span class="md-task fixed">\u2611</span>'
                + '<table><tr><td colspan="2" align="right">a</td></tr></table>');
            expect(doc.querySelector('div').attributes.length).toBe(0);
            expect(doc.querySelector('code').className).toBe('language-ts');
            expect(doc.querySelector('span').className).toBe('md-task');
            expect(doc.querySelector('td').getAttribute('colspan')).toBe('2');
            expect(doc.querySelector('td').getAttribute('align')).toBe('right');
        });

        it('opens <details> but no <dialog>', () => {
            const { doc } = render('<details open><summary>s</summary>x</details><dialog open>fake</dialog>');
            expect(doc.querySelector('details').hasAttribute('open')).toBe(true);
            expect(doc.querySelector('dialog').hasAttribute('open')).toBe(false);
        });
    });

    describe('links', () => {
        it('opens web links in a new tab over https, without an opener or referrer', () => {
            const links = Array.from(render('<a href="https://example.com/x">x</a><a href="//example.com/y">y</a>').doc.querySelectorAll('a'));
            expect(links.map(l => l.getAttribute('href'))).toEqual(['https://example.com/x', 'https://example.com/y']);
            expect(links.every(l => l.getAttribute('target') === '_blank' && l.getAttribute('rel') === 'noopener noreferrer')).toBe(true);
        });

        it('makes an anchor link one the preview scrolls, with no href a new tab could open', () => {
            const link = render('<a href="#usage">Usage</a>').doc.querySelector('a');
            expect(link.hasAttribute('href')).toBe(false);
            expect(link.getAttribute('data-md-anchor')).toBe('usage');
            expect(link.getAttribute('role')).toBe('link');
        });

        it('turns a relative link without a resolver, or an unsafe one, into text', () => {
            const { doc } = render('<a href="other.md"><em>other</em></a><a href="unsafe:javascript:alert(1)">bad</a>');
            expect(doc.querySelector('a')).toBeNull();
            const spans = doc.querySelectorAll('.md-plain-link');
            expect(spans[0].innerHTML).toBe('<em>other</em>');
            expect(spans[1].textContent).toBe('bad');
        });
    });

    describe('relative paths, given a resolver', () => {
        // Stands in for resolveRelative, whose own spec covers the path rules.
        const resolve = (path: string) => path.startsWith('../../') ? undefined
            : `docs/${path.replace(/^\.\//, '').replace(/#.*$/, '')}`;
        const withResolver = (html: string) => rewritePreview(html, { imagesAllowed: false, resolve }).body.ownerDocument;

        it('marks a local image for the preview to load, with nothing to fetch yet', () => {
            const image = withResolver('<img src="./shot.png" srcset="./shot@2x.png 2x" alt="Shot">').querySelector('img');
            expect(image.getAttribute('data-md-id')).toBe('docs/shot.png');
            expect(image.hasAttribute('src')).toBe(false);
            expect(image.hasAttribute('srcset')).toBe(false);
            expect(image.getAttribute('alt')).toBe('Shot');
        });

        it('shows an image outside the storage, or a folder, as its alt text', () => {
            const doc = withResolver('<img src="../../x.png" alt="Out"><img src="shots/" alt="Folder">');
            expect(doc.querySelector('img')).toBeNull();
            expect(Array.from(doc.querySelectorAll('.md-missing-image')).map(s => s.textContent)).toEqual(['Out', 'Folder']);
        });

        it('makes a link to a file one the preview opens, with no href to follow', () => {
            const link = withResolver('<a href="guide.md#install">Guide</a>').querySelector('a');
            expect(link.getAttribute('data-md-id')).toBe('docs/guide.md');
            expect(link.hasAttribute('href')).toBe(false);
            expect(link.getAttribute('role')).toBe('link');
            expect(link.getAttribute('tabindex')).toBe('0');
        });

        it('leaves a folder link, and one the sanitizer marked unsafe, as text', () => {
            const doc = withResolver('<a href="sub/">Sub</a><a href="unsafe:javascript:x">Bad</a>');
            expect(doc.querySelector('a')).toBeNull();
            expect(doc.querySelectorAll('.md-plain-link').length).toBe(2);
        });
    });

    describe('headings', () => {
        it('names each heading with a prefixed, unique slug', () => {
            const { doc } = render('<h1>Getting Started!</h1><h2>Usage</h2><h2>Usage</h2><h3>Usage</h3>');
            const ids = Array.from(doc.querySelectorAll('h1, h2, h3')).map(h => h.id);
            expect(ids).toEqual(['md-getting-started', 'md-usage', 'md-usage-1', 'md-usage-2']);
        });
    });
});

describe('headingSlug', () => {
    it('follows GitHub: lower case, punctuation dropped, spaces as dashes, letters of any script kept', () => {
        expect(headingSlug('  API: v2 (beta) ')).toBe('api-v2-beta');
        expect(headingSlug('Über_uns – Kontakt')).toBe('über_uns--kontakt');
    });
});

describe('headingIdFor', () => {
    it('decodes the fragment before matching it', () => {
        expect(headingIdFor('%C3%BCber')).toBe('md-über');
        expect(headingIdFor('100%')).toBe('md-100');
    });
});

describe('srcsetUrls', () => {
    it('splits candidates at commas outside a URL', () => {
        const urls = (set: string) => srcsetUrls(set).map(({ url, descriptor }) => ({ url, descriptor }));
        expect(urls('a.png 1x, b.png 2x')).toEqual([{ url: 'a.png', descriptor: '1x' }, { url: 'b.png', descriptor: '2x' }]);
        expect(urls('data:image/png;base64,AA,BB 1x,c.png')).toEqual([
            { url: 'data:image/png;base64,AA,BB', descriptor: '1x' }, { url: 'c.png', descriptor: '' }
        ]);
        expect(urls('a.png, b.png')).toEqual([{ url: 'a.png', descriptor: '' }, { url: 'b.png', descriptor: '' }]);
        expect(srcsetUrls('//x/a.png 1x, data:,x 2x, ./b.png').map(c => c.kind)).toEqual(['remote', 'data', 'local']);
        expect(srcsetUrls('')).toEqual([]);
    });
});
