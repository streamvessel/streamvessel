import {
  Component, ElementRef, EventEmitter, Input, NgZone, OnChanges, OnDestroy, Output, SecurityContext, SimpleChanges,
  ViewChild,
  ChangeDetectionStrategy
} from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { catchError, finalize, from, map, mergeMap, Observable, of, shareReplay, Subscription, switchMap } from 'rxjs';
import { ANCHOR_ATTRIBUTE, headingIdFor, LOCAL_ID_ATTRIBUTE, rewritePreview } from './rewrite-preview';
import { resolveRelative } from './relative-path';
import { MarkdownRendererService, MarkdownRenderError } from './markdown-renderer.service';
import { editorLanguage, PLAIN_TEXT } from '../editor-language';
import { ConnectionScope } from '../../../common/connection-scope';
import { ConnectorRegistry } from '../../../connectors/connector-registry.service';
import { Connector } from '../../../connectors/connector';
import { readHead } from '../../../common/read-head';
import { imageUrl, revokeIfObjectUrl } from '../../../common/object-url';
import { baseName, fileTypeOf, mimeOf } from '../../../common/file-types';

/** The `monaco` global, set once the hidden editor has loaded. Type only. */
type MonacoGlobal = typeof import('monaco-editor');

/** How long code blocks wait for Monaco before staying uncoloured. */
const COLORIZE_WAIT_MS = 5000;
const COLORIZE_POLL_MS = 200;

/** Largest image read as bytes (when the connector has no link the `<img>` can load). */
export const LOCAL_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
/** Total bytes read for one file's images; the rest show their alt text. */
const LOCAL_IMAGE_BUDGET_BYTES = 40 * 1024 * 1024;
/** Most images loaded per file; the rest show their alt text. */
const LOCAL_IMAGE_LIMIT = 50;
/** Images loaded at once, so many screenshots do not send a burst of requests. */
const LOCAL_IMAGE_CONCURRENCY = 4;

/** A URL for the `<img>` (a storage link or an object URL), or the reason it is not shown. */
type ImageSource = { url: string } | { refused: string };

/** Reader input that moves the page; it cancels a pending scroll restore. */
const READER_SCROLLS = ['wheel', 'touchstart', 'keydown', 'pointerdown'];

/**
 * Renders a Markdown file. The text is parsed in a worker (`MarkdownRendererService`), cleaned by
 * Angular's sanitizer (called here explicitly), then passed through `rewritePreview`, which holds
 * remote images back until Show images and stops the file's HTML from reaching outside the preview.
 */
@Component({
    selector: 'app-markdown-preview',
    templateUrl: './markdown-preview.component.html',
    styleUrls: ['./markdown-preview.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class MarkdownPreviewComponent implements OnChanges, OnDestroy {
    /** The text to render; nothing renders while it is undefined. */
    @Input() text: string | undefined;
    /** The file's storage, used for its relative images and links. */
    @Input() scope: ConnectionScope | undefined;
    /** The file's id; relative paths resolve from its folder. */
    @Input() fileId: string | undefined;
    /** Scroll position to return to (Back). */
    @Input() initialScroll = 0;
    /** Emits the id of a linked file the reader opened. */
    @Output() openLink = new EventEmitter<string>();
    /** Emits why the file could not be rendered; the editor then shows the source. */
    @Output() failed = new EventEmitter<string>();

    imagesAllowed = false;
    blockedImages = 0;

    @ViewChild('body', { static: true }) body: ElementRef<HTMLElement>;

    /** Bumped on every render, so a slow earlier render cannot overwrite a later one. */
    private generation = 0;
    /** Sanitized HTML of the last render, reused by Show images. */
    private clean: string | undefined;
    private colorizeTimer: ReturnType<typeof setTimeout> | undefined;
    private images: Subscription | undefined;
    /** One read per image id, shared by every draw and every use of the same image. */
    private sources = new Map<string, Observable<ImageSource>>();
    /** Object URLs for this file's images, revoked when the file changes or the preview closes. */
    private objectUrls: string[] = [];
    private budgetLeft = LOCAL_IMAGE_BUDGET_BYTES;
    /**
     * Scroll position to return to. Images are 0 px high until they load, so it is applied again
     * as each one loads, until the reader moves the page.
     */
    private restoreTo: number | undefined;
    private readonly stopRestoring = () => this.restoreTo = undefined;

    constructor(private sanitizer: DomSanitizer,
                private zone: NgZone,
                private connectors: ConnectorRegistry,
                private renderer: MarkdownRendererService,
                host: ElementRef<HTMLElement>) {
        this.zone.runOutsideAngular(() => READER_SCROLLS.forEach(type =>
            host.nativeElement.addEventListener(type, this.stopRestoring, { passive: true })));
    }

    ngOnChanges(changes: SimpleChanges): void {
        if (changes['initialScroll']) {
            this.restoreScroll(this.initialScroll);
        }
        if (changes['text'] || changes['scope'] || changes['fileId']) {
            // New text or file: read its images again.
            this.dropImages();
            void this.render();
        }
    }

    ngOnDestroy(): void {
        this.generation++;
        clearTimeout(this.colorizeTimer);
        this.dropImages();
    }

    /** Current scroll position, saved by the window for Back. */
    get scrollTop(): number {
        return this.body.nativeElement.scrollTop;
    }

    /** Scrolls to `top` now, and again as images load. */
    restoreScroll(top: number): void {
        this.restoreTo = top || undefined;
        this.applyScroll();
    }

    showImages(): void {
        this.imagesAllowed = true;
        this.restoreTo = undefined;
        // Only the image rule changed, so redraw the sanitized HTML without parsing again.
        if (this.clean !== undefined) {
            this.draw(this.clean, ++this.generation);
        }
    }

    /** Opens a linked file, or scrolls to the heading a `#fragment` link names. */
    onClick(event: MouseEvent): void {
        if (this.follow(event.target)) {
            event.preventDefault();
        }
    }

    /** Enter on a preview link (it has no href, so the browser does not turn Enter into a click). */
    onKeydown(event: KeyboardEvent): void {
        if (event.key === 'Enter' && this.follow(event.target)) {
            event.preventDefault();
        }
    }

    async render(): Promise<void> {
        const generation = ++this.generation;
        if (this.text === undefined) {
            return;
        }
        let parsed: string;
        try {
            parsed = await this.renderer.render(this.text);
        } catch (error) {
            if (generation === this.generation) {
                this.failed.emit(error instanceof MarkdownRenderError ? error.message : new MarkdownRenderError('failed').message);
            }
            return;
        }
        if (generation !== this.generation) {
            return;
        }
        this.clean = this.sanitizer.sanitize(SecurityContext.HTML, parsed) ?? '';
        this.draw(this.clean, generation);
    }

    private draw(clean: string, generation: number): void {
        const { scope, fileId } = this;
        const root = scope && fileId ? this.connectors.for(scope).relativeRoot?.(scope, fileId) : undefined;
        const { body: rewritten, blockedImages } = rewritePreview(clean, {
            imagesAllowed: this.imagesAllowed,
            resolve: root !== undefined ? path => resolveRelative(root, fileId, path) : undefined,
        });
        this.blockedImages = blockedImages;
        const body = this.body.nativeElement;
        const scrollTop = body.scrollTop;
        // Move the rewritten nodes in directly. They are sanitized output that rewritePreview only
        // narrowed, so parsing them again through innerHTML would add nothing.
        body.replaceChildren(...Array.from(rewritten.childNodes));
        body.scrollTop = scrollTop;
        this.applyScroll();
        this.zone.runOutsideAngular(() => this.colorize(generation, Date.now()));
        this.loadImages();
    }

    private applyScroll(): void {
        if (this.restoreTo !== undefined) {
            this.body.nativeElement.scrollTop = this.restoreTo;
        }
    }

    private follow(target: EventTarget | null): boolean {
        const element = target as Element | null;
        const local = element?.closest?.(`[${LOCAL_ID_ATTRIBUTE}][role="link"]`);
        if (local) {
            this.openLink.emit(local.getAttribute(LOCAL_ID_ATTRIBUTE));
            return true;
        }
        const anchor = element?.closest?.(`[${ANCHOR_ATTRIBUTE}]`);
        if (anchor) {
            const id = headingIdFor(anchor.getAttribute(ANCHOR_ATTRIBUTE));
            this.body.nativeElement.querySelector(`#${CSS.escape(id)}`)?.scrollIntoView({ block: 'start' });
            return true;
        }
        return false;
    }

    /**
     * Colours code blocks with Monaco, so they match Source. A fence's language is looked up like
     * a file extension (`ts`, `yml`), then as a Monaco id or alias (`javascript`). Waits for Monaco.
     */
    private colorize(generation: number, started: number): void {
        if (generation !== this.generation) {
            return;
        }
        const monaco = (window as unknown as { monaco?: MonacoGlobal }).monaco;
        if (!monaco) {
            if (Date.now() - started < COLORIZE_WAIT_MS) {
                this.colorizeTimer = setTimeout(() => this.colorize(generation, started), COLORIZE_POLL_MS);
            }
            return;
        }
        const languages = monaco.languages.getLanguages();
        const byName = new Map<string, string>();
        const languageOf = (name: string): string | undefined => {
            if (!byName.has(name)) {
                const asExtension = editorLanguage(name, undefined, languages);
                const id = asExtension !== PLAIN_TEXT ? asExtension
                    : languages.find(lang => lang.id === name || lang.aliases?.some(alias => alias.toLowerCase() === name))?.id;
                byName.set(name, id);
            }
            return byName.get(name);
        };
        for (const code of Array.from(this.body.nativeElement.querySelectorAll<HTMLElement>('pre > code[class*="language-"]'))) {
            const name = /(?:^|\s)language-(\S+)/.exec(code.className)?.[1]?.toLowerCase();
            const language = name && languageOf(name);
            if (!language) {
                continue;
            }
            // Drop marked's trailing newline, which Monaco would draw as an empty line.
            const source = (code.textContent ?? '').replace(/\n$/, '');
            void monaco.editor.colorize(source, language, {}).then(coloured => {
                if (generation === this.generation && code.isConnected) {
                    // Security: Monaco builds this from the block's text; none of the file's markup reaches it.
                    code.innerHTML = coloured; // nosemgrep: javascript.browser.security.insecure-document-method.insecure-document-method
                    code.classList.add('md-colorized');
                }
            });
        }
    }

    /**
     * Loads the file's relative images through its connector: a link the `<img>` loads where there
     * is one (a presigned S3 URL needs no CORS), otherwise the bytes, within the size limits above.
     * Only image types load, each once, at most LOCAL_IMAGE_LIMIT. An image that cannot load shows
     * its alt text, with the reason on hover.
     */
    private loadImages(): void {
        this.images?.unsubscribe();
        const scope = this.scope;
        const byId = new Map<string, HTMLImageElement[]>();
        for (const image of Array.from(this.body.nativeElement.querySelectorAll<HTMLImageElement>(`img[${LOCAL_ID_ATTRIBUTE}]`))) {
            const id = image.getAttribute(LOCAL_ID_ATTRIBUTE);
            byId.set(id, [...(byId.get(id) ?? []), image]);
        }
        if (!scope || !byId.size) {
            return;
        }
        const ids = Array.from(byId.keys());
        for (const id of ids.slice(LOCAL_IMAGE_LIMIT)) {
            byId.get(id).forEach(image => showMissing(image, 'Not loaded: this file has too many images'));
        }
        const connector = this.connectors.for(scope);
        // Outside the zone: the image handlers change no binding.
        this.images = from(ids.slice(0, LOCAL_IMAGE_LIMIT)).pipe(
            mergeMap(id => this.sourceOf(connector, scope, id).pipe(map(source => ({ id, source }))),
                LOCAL_IMAGE_CONCURRENCY),
        ).subscribe(({ id, source }) => this.zone.runOutsideAngular(() => {
            for (const image of byId.get(id)) {
                this.show(image, source, id);
            }
        }));
    }

    private show(image: HTMLImageElement, source: ImageSource, id: string): void {
        if ('refused' in source) {
            showMissing(image, source.refused);
            this.applyScroll();
            return;
        }
        image.addEventListener('load', () => this.applyScroll(), { once: true });
        image.addEventListener('error', () => {
            showMissing(image, `Couldn't load ${id}`);
            this.applyScroll();
        }, { once: true });
        image.src = source.url;
    }

    /** One shared read per image id. A read cancelled by a redraw starts again on the next draw. */
    private sourceOf(connector: Connector, scope: ConnectionScope, id: string): Observable<ImageSource> {
        let source = this.sources.get(id);
        if (!source) {
            source = this.read(connector, scope, id).pipe(
                catchError(() => of<ImageSource>({ refused: `Couldn't load ${id}` })),
                shareReplay({ bufferSize: 1, refCount: true }));
            this.sources.set(id, source);
        }
        return source;
    }

    private read(connector: Connector, scope: ConnectionScope, id: string): Observable<ImageSource> {
        const name = baseName(id);
        if (fileTypeOf(undefined, name)?.kind !== 'image') {
            return of({ refused: `Not loaded: ${name} is not an image` });
        }
        const link$ = connector.streamingUrl?.(scope, id) ?? of(undefined);
        return link$.pipe(switchMap(url => {
            if (url) {
                return of<ImageSource>({ url });
            }
            const cap = Math.min(LOCAL_IMAGE_MAX_BYTES, this.budgetLeft);
            if (cap <= 0) {
                return of<ImageSource>({ refused: 'Not loaded: this file\'s images are too large to show here' });
            }
            // Reserve the bytes up front, so parallel reads cannot overspend the budget; return the
            // unused part however the read ends.
            this.budgetLeft -= cap;
            let spent = 0;
            return readHead(connector, scope, id, cap + 1, this.zone).pipe(
                switchMap((head): Observable<ImageSource> => {
                    if (head.size > cap) {
                        return of({ refused: 'Not loaded: the image is too large to show here' });
                    }
                    spent = head.size;
                    // Typed by name so an SVG draws. An <img> never runs scripts.
                    return imageUrl(new Blob([head], { type: mimeOf(undefined, name) })).pipe(map(url => {
                        this.objectUrls.push(url);
                        return { url };
                    }));
                }),
                finalize(() => this.budgetLeft += cap - spent));
        }));
    }

    private dropImages(): void {
        this.images?.unsubscribe();
        this.images = undefined;
        this.sources.clear();
        this.budgetLeft = LOCAL_IMAGE_BUDGET_BYTES;
        this.objectUrls.forEach(revokeIfObjectUrl);
        this.objectUrls = [];
    }
}

/** Replaces an image with its alt text, with the reason on hover. */
function showMissing(image: HTMLImageElement, reason: string): void {
    if (!image.isConnected) {
        return;
    }
    const span = image.ownerDocument.createElement('span');
    span.className = 'md-missing-image';
    span.textContent = image.alt?.trim() || 'image';
    span.title = reason;
    image.replaceWith(span);
}
