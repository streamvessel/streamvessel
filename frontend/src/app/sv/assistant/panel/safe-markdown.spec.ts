import { TestBed } from '@angular/core/testing';
import { safeMarkdownFragment, stablePrefixLength } from './safe-markdown';
import { SafeMarkdownComponent } from './safe-markdown.component';

function render(text: string): HTMLElement {
    const host = document.createElement('div');
    host.append(safeMarkdownFragment(text, document));
    return host;
}

// An answer's images are links: drawing one would fetch it, half-written addresses included.
describe('safeMarkdownFragment', () => {
    const LOADERS = 'img, picture, source, video, audio, iframe, object, embed, link, style, script, svg, image, input, form';

    const hostile: [string, string][] = [
        ['a markdown image', '![a chart](https://example.com/chart.png)'],
        ['a half-written image while streaming', 'Here: ![chart](https://exa'],
        ['an image link', '[![badge](https://example.com/b.svg)](https://example.com)'],
        ['a reference image', '![logo][l]\n\n[l]: https://example.com/l.png'],
        ['an inline <img>', 'text <img src="https://example.com/x.png" onerror="alert(1)"> text'],
        ['a block of HTML', '<div><img src=https://example.com/x.png></div>'],
        ['a picture', '<picture><source srcset="https://example.com/a.webp"><img src="https://example.com/a.png"></picture>'],
        ['an svg image', '<svg><image href="https://example.com/x.png"/></svg>'],
        ['a frame', '<iframe src="https://example.com"></iframe>'],
        ['a stylesheet', '<link rel="stylesheet" href="https://example.com/x.css"><style>@import url(https://example.com/y.css)</style>'],
        ['a video', '<video src="https://example.com/v.mp4" poster="https://example.com/p.png"></video>'],
        ['a form', '<form action="https://example.com"><input type="image" src="https://example.com/x.png"></form>'],
    ];

    for (const [what, text] of hostile) {
        it(`draws no element that loads anything for ${what}`, () => {
            const host = render(text);
            expect(host.querySelectorAll(LOADERS).length).toBe(0);
            expect(host.querySelectorAll('[src], [srcset], [style], [poster], [background]').length).toBe(0);
        });
    }

    it('shows an image as a plain link to it, named by its text', () => {
        const link = render('![a chart](https://example.com/chart.png)').querySelector('a');
        expect(link.textContent).toBe('a chart');
        expect(link.getAttribute('href')).toBe('https://example.com/chart.png');
        expect(link.getAttribute('rel')).toBe('noopener noreferrer nofollow');
        expect(link.getAttribute('target')).toBe('_blank');
    });

    it('keeps a link to a place in the user\'s storage, drawn from what it names, and no other scheme', () => {
        const host = render('See [reports/2025/](sv:place?c=c-1&b=media&p=reports%2F2025%2F), [x](javascript:alert(1)), '
            + '[y](sv:place?c=c-1&b=media&p=x&delete=1), [z](data:text/html,hi) and [w](sv:other?c=c-1&b=media).');
        const places = host.querySelectorAll('a[data-place]');
        expect(places.length).toBe(1);
        expect(places[0].getAttribute('href')).toBe('sv:place?c=c-1&b=media&p=reports/2025/');
        expect(places[0].getAttribute('target')).toBeNull();
        expect(places[0].getAttribute('title')).toContain('Open media › reports/2025/ in the explorer');
        expect(places[0].textContent).toBe('reports/2025/');
        // The rest are text: no address at all.
        expect(host.querySelectorAll('a[href]').length).toBe(1);
        expect(host.textContent).toContain('y');
    });

    it('draws an eye of its own after a link to a file, and none after a folder or the bucket', () => {
        const host = render('[report](sv:place?c=c-1&b=media&p=reports%2Fq1.pdf), [reports/](sv:place?c=c-1&b=media&p=reports%2F) '
            + 'and [media](sv:place?c=c-1&b=media&p=).');
        const eyes = host.querySelectorAll('button[data-place-view]');
        expect(eyes.length).toBe(1);
        expect(eyes[0].previousElementSibling.getAttribute('href')).toBe('sv:place?c=c-1&b=media&p=reports/q1.pdf');
        expect(eyes[0].getAttribute('data-place-view')).toBe('sv:place?c=c-1&b=media&p=reports/q1.pdf');
        // Named by the key, not by the link's text, which the model wrote.
        expect(eyes[0].getAttribute('aria-label')).toBe('Open q1.pdf');
        expect(eyes[0].getAttribute('type')).toBe('button');
        // Held to its link: one span, a word joiner between, so no line ends between them.
        const pair = eyes[0].parentElement;
        expect(pair.className).toBe('assistant-place-pair');
        expect(pair.firstChild.nodeName).toBe('A');
        expect(pair.childNodes[1].textContent).toBe('\u2060');
    });

    it('lets no answer plant an eye of its own', () => {
        const host = render('<button data-place-view="sv:place?c=c-1&b=media&p=x">x</button> <span data-place-view="sv:place?c=c-1&b=media&p=x">y</span>');
        expect(host.querySelectorAll('[data-place-view]').length).toBe(0);
        expect(host.querySelectorAll('button').length).toBe(0);
    });

    it('shows HTML in the text as text', () => {
        expect(render('<b>bold</b>').textContent).toContain('<b>bold</b>');
    });

    // The server escapes '<' outside fenced code: the entity shows as the character, and makes no tag.
    it('shows an escaped tag as its text', () => {
        const fragment = safeMarkdownFragment('a &lt;b&gt;bold&lt;/b&gt; word, and `x &lt; y`', document);
        expect(fragment.textContent).toContain('a <b>bold</b> word');
        expect(fragment.querySelector('b')).toBeNull();
    });

    it('keeps a link only to the web or to mail', () => {
        const host = render('[x](javascript:alert(1)) [y](data:text/html,hi) [z](https://example.com) [m](mailto:a@example.com)');
        const hrefs = Array.from(host.querySelectorAll('a')).map(a => a.getAttribute('href'));
        expect(hrefs).toEqual(['https://example.com', 'mailto:a@example.com']);
        // The rest are their text alone: nothing drawn as a link that does nothing.
        expect(host.textContent.replace(/\s+/g, ' ').trim()).toBe('x y z m');
    });

    it('draws a place link it cannot read as its text, never as a link', () => {
        const host = render('[a](sv:place?c=c-1&b=media&p=x&action=delete) [b](sv:place?c=c-1&b=media&p=..%2Fx) [c](sv:delete?c=c-1&b=m) [d **bold**](javascript:x)');
        expect(host.querySelectorAll('a').length).toBe(0);
        expect(host.querySelector('strong').textContent).toBe('bold');
        expect(host.textContent.replace(/\s+/g, ' ').trim()).toBe('a b c d bold');
    });

    it('draws the markdown an answer is made of', () => {
        const host = render('# Title\n\n- **one**\n- `two`\n\n```\ncode\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |');
        expect(host.querySelector('h1').textContent).toBe('Title');
        expect(host.querySelectorAll('li').length).toBe(2);
        expect(host.querySelector('strong').textContent).toBe('one');
        expect(host.querySelector('pre code').textContent).toContain('code');
        expect(host.querySelector('table td').textContent).toBe('1');
    });
});

describe('stablePrefixLength', () => {
    it('ends the finished part at the last blank line', () => {
        const text = 'One.\n\nTwo, still';
        expect(text.slice(0, stablePrefixLength(text))).toBe('One.\n\n');
    });

    it('never ends it inside a code fence', () => {
        const text = 'Intro.\n\n```\na\n\nb';
        expect(text.slice(0, stablePrefixLength(text))).toBe('Intro.\n\n');
        const closed = 'Intro.\n\n```\na\n\nb\n```\n\nAfter';
        expect(closed.slice(0, stablePrefixLength(closed))).toBe('Intro.\n\n```\na\n\nb\n```\n\n');
    });

    it('has no finished part before a first blank line', () => {
        expect(stablePrefixLength('Still the first paragraph')).toBe(0);
    });
});

describe('SafeMarkdownComponent', () => {
    it('parses each finished block once while streaming, and the whole answer once at the end', () => {
        TestBed.configureTestingModule({ declarations: [SafeMarkdownComponent] });
        const fixture = TestBed.createComponent(SafeMarkdownComponent);
        const show = (content: string, streaming: boolean) => {
            fixture.componentRef.setInput('content', content);
            fixture.componentRef.setInput('isStreaming', streaming);
            fixture.detectChanges();
        };
        const paragraphs = () => Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('p'));

        show('First.\n\nSecond', true);
        const first = paragraphs()[0];
        show('First.\n\nSecond.\n\nThird', true);
        expect(paragraphs()[0]).toBe(first);
        expect(paragraphs().map(p => p.textContent)).toEqual(['First.', 'Second.', 'Third']);

        show('First.\n\nSecond.\n\nThird.', false);
        expect(paragraphs()[0]).not.toBe(first);
        expect(paragraphs().map(p => p.textContent)).toEqual(['First.', 'Second.', 'Third.']);
    });
});
