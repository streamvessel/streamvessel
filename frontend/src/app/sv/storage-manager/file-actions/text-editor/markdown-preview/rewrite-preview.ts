/**
 * The last step before a Markdown file is shown. It takes HTML that Angular's sanitizer has
 * already cleaned, works on it in an inert `DOMParser` document (nothing loads or runs there),
 * and decides what may reach the network, how links behave, and what may style the page.
 *
 * It runs on the finished HTML rather than in a `marked` renderer because a file can contain raw
 * HTML, such as `<img src="https://…">`, which no renderer hook sees and the sanitizer keeps.
 *
 * Attributes are kept by allowlist. The sanitizer keeps URL attributes besides `src` (a table's
 * `background` fetches) and `class`, which would let a file apply the app's own CSS classes.
 */

export interface PreviewOptions {
    /** The reader pressed Show images, so remote images may load. */
    imagesAllowed: boolean;
    /** Maps a relative path to an id in the same storage, or undefined. Absent: relative paths stay text. */
    resolve?: (path: string) => string | undefined;
}

export interface RewrittenPreview {
    /** The rewritten HTML, in an inert document. The caller moves its nodes into the page. */
    body: HTMLElement;
    /** How many elements had remote images held back. */
    blockedImages: number;
}

/** Marks an image the preview loads through the connector, or a link it opens in the viewer. */
export const LOCAL_ID_ATTRIBUTE = 'data-md-id';

/** Marks a `#fragment` link, which scrolls the preview. */
export const ANCHOR_ATTRIBUTE = 'data-md-anchor';

/** Heading ids get this prefix, so a file cannot reuse an id of the app's page. */
const HEADING_ID_PREFIX = 'md-';

/** Attributes that make the browser fetch something; this pass decides on each. */
const FETCHING_ATTRIBUTES = ['src', 'srcset', 'poster'];

/** Attributes the file's HTML may keep: layout and table structure only. No `autoplay`. */
const KEPT_ATTRIBUTES: ReadonlySet<string> = new Set([
    'alt', 'title', 'lang', 'dir', 'align', 'valign', 'width', 'height', 'colspan', 'rowspan',
    'scope', 'abbr', 'headers', 'start', 'reversed', 'span', 'datetime', 'controls', 'loop',
    'muted', 'type',
]);

/** Classes the preview's renderer adds and its stylesheet uses. */
const OWN_CLASSES: ReadonlySet<string> = new Set(['md-task']);

type AddressKind = 'data' | 'remote' | 'local' | 'other';

export function rewritePreview(html: string, options: PreviewOptions): RewrittenPreview {
    const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
    const resolve = options.resolve ?? (() => undefined);
    keepAllowedAttributes(doc);
    const blockedImages = rewriteFetches(doc, options.imagesAllowed, resolve);
    rewriteLinks(doc, resolve);
    nameHeadings(doc);
    return { body: doc.body, blockedImages };
}

/** GitHub's heading anchor: lower case, punctuation removed, spaces as dashes. */
export function headingSlug(text: string): string {
    return text.trim().toLowerCase()
        .replace(/[^\p{L}\p{N}\s_-]/gu, '')
        .replace(/\s/g, '-');
}

/** The heading id a `#fragment` link points at. */
export function headingIdFor(fragment: string): string {
    let decoded = fragment;
    try {
        decoded = decodeURIComponent(fragment);
    } catch {
        // Keep a stray % as written.
    }
    return HEADING_ID_PREFIX + headingSlug(decoded);
}

/**
 * Classifies an address. `//host/x` counts as remote and is loaded over https, because on the
 * desktop app's `file://` page it would be a network share. Any other scheme (`file:`, `blob:`,
 * the sanitizer's `unsafe:`) is `other` and never loads.
 */
function kindOf(url: string): AddressKind {
    const value = url.trim();
    if (/^data:/i.test(value)) { return 'data'; }
    if (/^(https?:)?\/\//i.test(value)) { return 'remote'; }
    if (/^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('\\')) { return 'other'; }
    return 'local';
}

function asRemote(url: string): string {
    const value = url.trim();
    return value.startsWith('//') ? `https:${value}` : value;
}

interface Candidate {
    url: string;
    descriptor: string;
    kind: AddressKind;
}

/**
 * Splits a `srcset` into its candidates. A URL runs to the next whitespace, so commas inside a
 * `data:` URL are kept; its descriptor runs to the next comma.
 */
export function srcsetUrls(srcset: string): Candidate[] {
    const candidates: Candidate[] = [];
    let at = 0;
    while (at < srcset.length) {
        while (at < srcset.length && /[\s,]/.test(srcset[at])) { at++; }
        if (at >= srcset.length) { break; }
        let end = at;
        while (end < srcset.length && !/\s/.test(srcset[end])) { end++; }
        let url = srcset.slice(at, end);
        at = end;
        let descriptor = '';
        if (url.endsWith(',')) {
            url = url.replace(/,+$/, '');
        } else {
            const comma = srcset.indexOf(',', at);
            const stop = comma < 0 ? srcset.length : comma;
            descriptor = srcset.slice(at, stop).trim();
            at = stop + 1;
        }
        candidates.push({ url, descriptor, kind: kindOf(url) });
    }
    return candidates;
}

function joinCandidates(candidates: Candidate[]): string {
    return candidates
        .map(c => [c.kind === 'remote' ? asRemote(c.url) : c.url, c.descriptor].filter(Boolean).join(' '))
        .join(', ');
}

function keepAllowedAttributes(doc: Document): void {
    for (const element of Array.from(doc.body.querySelectorAll('*'))) {
        for (const { name } of Array.from(element.attributes)) {
            const attribute = name.toLowerCase();
            if (KEPT_ATTRIBUTES.has(attribute) || FETCHING_ATTRIBUTES.includes(attribute)
                || (attribute === 'href' && element.tagName === 'A')
                || (attribute === 'open' && element.tagName === 'DETAILS')) {
                continue;
            }
            if (attribute === 'class') {
                // Keep a code block's language (for colouring) and the preview's own classes.
                const tokens = Array.from(element.classList);
                const kept = element.tagName === 'CODE'
                    ? tokens.filter(token => /^language-[\w#+.-]+$/.test(token)).slice(0, 1)
                    : tokens.filter(token => OWN_CLASSES.has(token));
                if (kept.length) {
                    element.className = kept.join(' ');
                } else {
                    element.removeAttribute('class');
                }
                continue;
            }
            element.removeAttribute(name);
        }
    }
}

function rewriteFetches(doc: Document, imagesAllowed: boolean, resolve: (path: string) => string | undefined): number {
    let blocked = 0;
    const selector = FETCHING_ATTRIBUTES.map(name => `[${name}]`).join(',');
    for (const element of Array.from(doc.body.querySelectorAll(selector))) {
        const held = element.tagName === 'IMG'
            ? rewriteImage(doc, element as HTMLImageElement, imagesAllowed, resolve)
            : rewriteMedia(element, imagesAllowed);
        blocked += held ? 1 : 0;
    }
    return blocked;
}

/** Returns whether the image was held back for being remote. */
function rewriteImage(doc: Document, image: HTMLImageElement, imagesAllowed: boolean,
                      resolve: (path: string) => string | undefined): boolean {
    const alt = image.getAttribute('alt');
    const src = image.getAttribute('src');
    const srcKind = src === null ? undefined : kindOf(src);
    const candidates = srcsetUrls(image.getAttribute('srcset') ?? '');
    const remoteSet = candidates.some(c => c.kind === 'remote');

    if (srcKind === 'local') {
        const id = resolve(src);
        if (!id || id.endsWith('/')) {
            image.replaceWith(placeholder(doc, 'md-missing-image', alt, src));
            return false;
        }
        // The preview loads it through the connector; nothing fetches it before that.
        for (const name of FETCHING_ATTRIBUTES) {
            image.removeAttribute(name);
        }
        image.setAttribute(LOCAL_ID_ATTRIBUTE, id);
        return false;
    }
    if (srcKind === 'other') {
        image.replaceWith(placeholder(doc, 'md-missing-image', alt, src));
        return false;
    }
    // Hold the whole image back only if it shows nothing without the web. A `data:` src still
    // shows; only its remote srcset candidates are dropped.
    if (!imagesAllowed && (srcKind === 'remote' || (remoteSet && srcKind !== 'data'))) {
        image.replaceWith(placeholder(doc, 'md-blocked-image', alt, src ?? candidates[0]?.url));
        return true;
    }
    if (srcKind === 'remote') {
        image.setAttribute('src', asRemote(src));
    }
    // Keep `data:` candidates, and remote ones once allowed. Never a path or another scheme.
    const kept = candidates.filter(c => c.kind === 'data' || (imagesAllowed && c.kind === 'remote'));
    if (kept.length) {
        image.setAttribute('srcset', joinCandidates(kept));
    } else {
        image.removeAttribute('srcset');
    }
    if (!image.hasAttribute('src') && !image.hasAttribute('srcset')) {
        image.replaceWith(placeholder(doc, 'md-missing-image', alt, null));
        return false;
    }
    if (srcKind === 'remote' || kept.some(c => c.kind === 'remote')) {
        image.setAttribute('referrerpolicy', 'no-referrer');
    }
    return false;
}

/**
 * Any other element that fetches (`<source>`, a `<video>` poster) keeps an address only if it is
 * `data:`, or remote and allowed. Returns whether something remote was held back.
 */
function rewriteMedia(element: Element, imagesAllowed: boolean): boolean {
    let held = false;
    let remoteKept = false;
    for (const name of FETCHING_ATTRIBUTES) {
        const value = element.getAttribute(name);
        if (value === null) {
            continue;
        }
        const candidates = name === 'srcset' ? srcsetUrls(value) : [{ url: value, descriptor: '', kind: kindOf(value) }];
        const kinds = candidates.map(c => c.kind);
        if (kinds.every(kind => kind === 'data')) {
            continue;
        }
        if (imagesAllowed && kinds.every(kind => kind === 'data' || kind === 'remote')) {
            element.setAttribute(name, joinCandidates(candidates));
            remoteKept = true;
            continue;
        }
        held ||= kinds.includes('remote');
        element.removeAttribute(name);
    }
    if (remoteKept) {
        element.setAttribute('referrerpolicy', 'no-referrer');
    }
    return held;
}

function placeholder(doc: Document, className: string, alt: string | null, src: string | null | undefined): HTMLElement {
    const span = doc.createElement('span');
    span.className = className;
    span.textContent = alt?.trim() || 'image';
    if (src) {
        span.title = src;
    }
    return span;
}

/** Turns a link into one the preview handles itself. With no href, a middle-click opens nothing. */
function asPreviewLink(link: Element, attribute: string, value: string, title: string): void {
    link.removeAttribute('href');
    link.setAttribute(attribute, value);
    link.setAttribute('role', 'link');
    link.setAttribute('tabindex', '0');
    link.setAttribute('title', title);
}

function rewriteLinks(doc: Document, resolve: (path: string) => string | undefined): void {
    for (const link of Array.from(doc.body.querySelectorAll('a'))) {
        const href = link.getAttribute('href') ?? '';
        const kind = kindOf(href);
        if (href.length > 1 && href.startsWith('#')) {
            asPreviewLink(link, ANCHOR_ATTRIBUTE, href.slice(1), href);
            continue;
        }
        if (kind === 'remote') {
            link.setAttribute('href', asRemote(href));
            link.setAttribute('target', '_blank');
            link.setAttribute('rel', 'noopener noreferrer');
            continue;
        }
        if (/^mailto:/i.test(href)) {
            continue;
        }
        const id = kind === 'local' ? resolve(href) : undefined;
        if (id && !id.endsWith('/')) {
            asPreviewLink(link, LOCAL_ID_ATTRIBUTE, id, href);
            continue;
        }
        // A folder, a path outside the storage, a bare `#`, or a link the sanitizer marked unsafe.
        const span = doc.createElement('span');
        span.className = 'md-plain-link';
        span.append(...Array.from(link.childNodes));
        if (href) {
            span.title = href;
        }
        link.replaceWith(span);
    }
}

function nameHeadings(doc: Document): void {
    const used = new Map<string, number>();
    for (const heading of Array.from(doc.body.querySelectorAll('h1, h2, h3, h4, h5, h6'))) {
        const base = HEADING_ID_PREFIX + headingSlug(heading.textContent ?? '');
        const seen = used.get(base) ?? 0;
        used.set(base, seen + 1);
        heading.id = seen === 0 ? base : `${base}-${seen}`;
    }
}
