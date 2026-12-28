import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA, SimpleChange } from '@angular/core';
import { of, Subject, throwError } from 'rxjs';
import { LOCAL_IMAGE_MAX_BYTES, MarkdownPreviewComponent } from './markdown-preview.component';
import { MarkdownRendererService, MarkdownRenderError } from './markdown-renderer.service';
import { renderMarkdown } from './render-markdown';
import { ConnectorRegistry } from '../../../connectors/connector-registry.service';
import { Connector } from '../../../connectors/connector';
import { fakeConnector } from '../../../connectors/testing/fake-connector';
import { fakeRegistry } from '../../../connectors/testing/fake-registry';
import { spyObj } from '../../../../../../testing/spy-obj';

describe('MarkdownPreviewComponent', () => {
    let fixture: ComponentFixture<MarkdownPreviewComponent>;
    let component: MarkdownPreviewComponent;
    let connector: MockedObject<Connector>;
    let renderer: MockedObject<MarkdownRendererService>;
    const scope = { connectionId: 'c1', rootId: 'bucket', connector: 's3' } as any;

    beforeEach(() => {
        connector = fakeConnector();
        connector.relativeRoot.mockReturnValue('');
        // Runs the worker's parse function directly; the service spec covers the worker itself.
        renderer = spyObj<MarkdownRendererService>('MarkdownRendererService', ['render']);
        renderer.render.mockImplementation(text => Promise.resolve(renderMarkdown(text)));
        TestBed.configureTestingModule({
            declarations: [MarkdownPreviewComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: ConnectorRegistry, useValue: fakeRegistry(connector) },
                { provide: MarkdownRendererService, useValue: renderer },
            ],
        });
        fixture = TestBed.createComponent(MarkdownPreviewComponent);
        component = fixture.componentInstance;
    });

    afterEach(() => {
        delete (window as any).monaco;
    });

    const body = (): HTMLElement => fixture.nativeElement.querySelector('[data-testid="markdown-preview"]');

    async function show(text: string): Promise<HTMLElement> {
        component.text = text;
        component.ngOnChanges({ text: new SimpleChange(undefined, text, false) });
        await component.render();
        fixture.detectChanges();
        return body();
    }

    it('renders Markdown, with GitHub tables and task lists', async () => {
        const shown = await show('# Title\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n- [x] done\n- [ ] open\n');
        expect(shown.querySelector('h1').textContent).toBe('Title');
        expect(shown.querySelector('h1').id).toBe('md-title');
        expect(shown.querySelectorAll('td').length).toBe(2);
        expect(Array.from(shown.querySelectorAll('.md-task')).map(t => t.textContent)).toEqual(['☑', '☐']);
    });

    it('strips script and event handlers from raw HTML in the file', async () => {
        const shown = await show('<script>window.pwned = 1</script>\n\n<p onclick="alert(1)">hi</p>\n\n[x](javascript:alert(1))');
        expect(shown.querySelector('script')).toBeNull();
        expect(shown.innerHTML).not.toContain('onclick');
        expect(shown.querySelector('a')).toBeNull();
        expect((window as any).pwned).toBeUndefined();
    });

    it('holds remote images back, raw HTML ones included, until Show images', async () => {
        let shown = await show('![logo](https://t.example/a.png)\n\n<img src="https://t.example/b.png">');
        expect(shown.querySelector('img')).toBeNull();
        expect(component.blockedImages).toBe(2);
        const bar = fixture.nativeElement.querySelector('[data-testid="markdown-images-bar"]');
        expect(bar.textContent).toContain('2 images from the web were');

        renderer.render.mockClear();
        component.showImages();
        fixture.detectChanges();
        shown = body();
        expect(Array.from(shown.querySelectorAll('img')).map(i => i.getAttribute('src')))
            .toEqual(['https://t.example/a.png', 'https://t.example/b.png']);
        // Show images redraws without parsing again.
        expect(renderer.render).not.toHaveBeenCalled();
        expect(fixture.nativeElement.querySelector('[data-testid="markdown-images-bar"]')).toBeNull();
    });

    it('scrolls to the heading an anchor link names, on click and on Enter', async () => {
        const shown = await show('[Go](#usage-notes)\n\n## Usage notes\n');
        const heading = shown.querySelector('#md-usage-notes') as HTMLElement;
        const scroll = vi.spyOn(heading, 'scrollIntoView').mockImplementation(() => undefined);
        const link = shown.querySelector('[data-md-anchor]');
        const click = new MouseEvent('click', { bubbles: true, cancelable: true });
        link.dispatchEvent(click);
        link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        expect(click.defaultPrevented).toBe(true);
        expect(scroll).toHaveBeenCalledTimes(2);
    });

    it('colours code blocks with Monaco, by name or alias, without the trailing newline', async () => {
        const colorize = vi.fn().mockReturnValue(Promise.resolve('<span class="mtk1">x</span>'));
        (window as any).monaco = {
            languages: { getLanguages: () => [{ id: 'javascript', aliases: ['JavaScript', 'js'], extensions: ['.js'] }] },
            editor: { colorize },
        };
        const shown = await show('```js\nconst x = 1;\n```\n\n```nosuchlang\nplain\n```\n');
        await Promise.resolve();
        expect(colorize).toHaveBeenCalledTimes(1);
        expect(colorize).toHaveBeenCalledWith('const x = 1;', 'javascript', {});
        await vi.mocked(colorize).mock.results.at(-1)!.value;
        expect(shown.querySelector('code.md-colorized').innerHTML).toBe('<span class="mtk1">x</span>');
    });

    it('lets a later text win over a slower earlier render', async () => {
        let finishFirst: (html: string) => void;
        renderer.render.mockReturnValueOnce(new Promise(resolve => finishFirst = resolve)).mockReturnValueOnce(Promise.resolve('<h1>Second</h1>'));
        component.text = '# First';
        const first = component.render();
        component.text = '# Second';
        await component.render();
        finishFirst('<h1>First</h1>');
        await first;
        expect(body().querySelector('h1').textContent).toBe('Second');
    });

    it('says why when the file cannot be rendered, and draws nothing', async () => {
        const failures: string[] = [];
        component.failed.subscribe(reason => failures.push(reason));
        renderer.render.mockReturnValue(Promise.reject(new MarkdownRenderError('timeout')));
        const shown = await show('# Slow');
        expect(failures).toEqual([new MarkdownRenderError('timeout').message]);
        expect(shown.innerHTML).toBe('');
    });

    describe('returning to where the reader was', () => {
        const lines = Array.from({ length: 80 }, (_, i) => `line ${i}\n`).join('\n');

        beforeEach(() => {
            fixture.nativeElement.style.cssText = 'display:block;height:100px';
            body().style.cssText = 'height:100px;overflow:auto;display:block';
        });

        it('scrolls there once the text is in', async () => {
            component.restoreScroll(300);
            await show(lines);
            expect(body().scrollTop).toBe(300);
        });

        it('scrolls there again as images that make the page taller load', async () => {
            component.scope = scope;
            component.fileId = 'docs/README.md';
            // A 1×600 image: the page is too short to scroll to 500 until it loads.
            const tall = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="600"/>');
            connector.streamingUrl.mockReturnValue(of(tall));
            component.restoreScroll(500);
            await show('![tall](tall.svg)\n\nend');
            expect(body().scrollTop).toBeLessThan(500);
            await new Promise(resolve => body().querySelector('img').addEventListener('load', resolve, { once: true }));
            expect(body().scrollTop).toBe(500);
        });

        it('stops once the reader moves the page', async () => {
            component.restoreScroll(300);
            await show(lines);
            body().dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
            body().scrollTop = 40;
            component['applyScroll']();
            expect(body().scrollTop).toBe(40);
        });
    });

    describe('relative paths', () => {
        beforeEach(() => {
            component.scope = scope;
            component.fileId = 'docs/README.md';
        });

        it('reads the bytes where there is no link, typed by name, and revokes them when the text changes', async () => {
            connector.streamingUrl.mockReturnValue(of(undefined));
            connector.readHead.mockReturnValue(of(new Blob(['png'])));
            const revoke = vi.spyOn(URL, 'revokeObjectURL');
            const shown = await show('![Logo](../logo.png)');
            expect(connector.readHead).toHaveBeenCalledWith(scope, 'logo.png', LOCAL_IMAGE_MAX_BYTES + 1);
            const src = shown.querySelector('img').getAttribute('src');
            expect(src).toMatch(/^blob:/);
            const blob = await (await fetch(src)).blob();
            expect(blob.type).toBe('image/png');
            await show('# Gone');
            expect(revoke).toHaveBeenCalledWith(src);
        });

        // The browser's own "Open image in new tab" would run an SVG's scripts from an object URL.
        it('draws an SVG it read itself from a data URL', async () => {
            connector.streamingUrl.mockReturnValue(of(undefined));
            const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>';
            connector.readHead.mockReturnValue(of(new Blob([svg])));
            const shown = await show('![Logo](../logo.svg)');
            await vi.waitFor(() => expect(shown.querySelector('img').getAttribute('src'))
                .toBe('data:image/svg+xml;base64,' + btoa(svg)));
        });

        it('shows an image through the connector\'s link, read once however often it is used or drawn', async () => {
            connector.streamingUrl.mockReturnValue(of('https://bucket.example/docs/shot.png'));
            await show('![a](shot.png) ![b](./shot.png) ![c](https://t.example/x.png)');
            component.showImages();
            expect(connector.streamingUrl).toHaveBeenCalledTimes(1);
            expect(connector.streamingUrl).toHaveBeenCalledWith(scope, 'docs/shot.png');
            expect(connector.readHead).not.toHaveBeenCalled();
            expect(Array.from(body().querySelectorAll('img')).map(i => i.getAttribute('src')))
                .toEqual(['https://bucket.example/docs/shot.png', 'https://bucket.example/docs/shot.png', 'https://t.example/x.png']);
        });

        it('shows alt text, with the reason, for a non-image, an image too large, and one that failed', async () => {
            connector.streamingUrl.mockReturnValue(of(undefined));
            connector.readHead.mockReturnValueOnce(of(new Blob([new Uint8Array(LOCAL_IMAGE_MAX_BYTES + 1)]))).mockReturnValueOnce(throwError(() => new Error('404')));
            const shown = await show('![Dump](dump.tar) ![Big](big.png) ![Gone](gone.png)');
            const missing = Array.from(shown.querySelectorAll('.md-missing-image'));
            expect(missing.map(m => m.textContent)).toEqual(['Dump', 'Big', 'Gone']);
            expect(missing.map(m => m.getAttribute('title'))).toEqual([
                'Not loaded: dump.tar is not an image',
                'Not loaded: the image is too large to show here',
                "Couldn't load docs/gone.png"
            ]);
            expect(connector.readHead).toHaveBeenCalledTimes(2);
        });

        it('reserves the budget as reads start, so reads running together stay within it, and gives back what goes unused', () => {
            connector.streamingUrl.mockReturnValue(of(undefined));
            const reads: Subject<Blob>[] = [];
            connector.readHead.mockImplementation(() => {
                const read = new Subject<Blob>();
                reads.push(read);
                return read;
            });
            const mib = 1024 * 1024;
            component['budgetLeft'] = 15 * mib;
            const results: unknown[] = [];
            const read = (id: string) => component['read'](connector, scope, id)
                .subscribe({ next: result => results.push(result), error: () => undefined });
            read('a.png');
            read('b.png');
            const third = read('c.png');
            const caps = vi.mocked(connector.readHead).mock.calls.map(args => args[2] - 1);
            expect(caps).toEqual([LOCAL_IMAGE_MAX_BYTES, 5 * mib]);
            expect(results).toEqual([{ refused: 'Not loaded: this file\'s images are too large to show here' }]);
            third.unsubscribe();

            reads[0].next(new Blob([new Uint8Array(mib)]));
            reads[0].complete();
            expect(component['budgetLeft']).toBe(LOCAL_IMAGE_MAX_BYTES - mib);
            reads[1].error(new Error('gone'));
            expect(component['budgetLeft']).toBe(LOCAL_IMAGE_MAX_BYTES - mib + 5 * mib);
        });

        it('stops reading images once the file is rendered again', async () => {
            const pending = new Subject<string>();
            connector.streamingUrl.mockReturnValue(pending);
            await show('![Shot](shot.png)');
            expect(pending.observed).toBe(true);
            await show('# Other');
            expect(pending.observed).toBe(false);
        });

        it('opens a linked file on click and on Enter', async () => {
            const opened: string[] = [];
            component.openLink.subscribe(id => opened.push(id));
            const shown = await show('[Guide](guide.md#install)');
            const link = shown.querySelector('a');
            const click = new MouseEvent('click', { bubbles: true, cancelable: true });
            link.dispatchEvent(click);
            link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            expect(click.defaultPrevented).toBe(true);
            expect(opened).toEqual(['docs/guide.md', 'docs/guide.md']);
        });

        it('resolves inside the root the connector names', async () => {
            connector.relativeRoot.mockReturnValue('code/main/');
            component.fileId = 'code/main/docs/README.md';
            connector.streamingUrl.mockReturnValue(of('https://x/logo.png'));
            await show('![Logo](/assets/logo.png)');
            expect(connector.relativeRoot).toHaveBeenCalledWith(scope, 'code/main/docs/README.md');
            expect(connector.streamingUrl).toHaveBeenCalledWith(scope, 'code/main/assets/logo.png');
        });

        it('leaves relative paths as text where the connector\'s ids are no paths', async () => {
            connector.relativeRoot.mockReturnValue(undefined);
            const shown = await show('![Shot](shot.png) [Guide](guide.md)');
            expect(shown.querySelector('img')).toBeNull();
            expect(shown.querySelector('a')).toBeNull();
            expect(connector.streamingUrl).not.toHaveBeenCalled();
        });
    });
});
