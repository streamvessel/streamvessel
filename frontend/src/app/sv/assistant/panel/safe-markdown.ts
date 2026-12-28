import { Marked, Tokens } from 'marked';
import { parsePlaceHref, Place, placeHref, placeIsFile, placeTitle, placeViewLabel, placeViewTitle } from './places/place';

/**
 * Each loads something by itself (an image, a frame, a stylesheet, a font) or takes input. The server
 * strips images from text events too; this is the page's own guard.
 */
const DROPPED = 'img, picture, source, video, audio, track, iframe, frame, frameset, object, embed, applet, '
    + 'link, style, script, base, meta, svg, math, image, input, button, select, textarea, form, template, noscript';

/** Attributes that load or run something, or restyle the page. */
const DROPPED_ATTRIBUTE = /^(on|src$|srcset$|style$|background$|poster$|data$|formaction$|action$|xlink:|ping$|lowsrc$|dynsrc$|data-place$|data-place-view$)/i;

/** A link to a place in the user's storage, as the sanitizer leaves it. */
export const PLACE_LINK = 'a[data-place]';

/**
 * The eye the sanitizer draws after a link to a file: its own element, made from the parsed place,
 * never from the answer's HTML (whose buttons are dropped, and whose `data-place-view` is removed).
 */
export const PLACE_VIEW = 'button[data-place-view]';

/** The only addresses a link may lead to, besides a place (`sv:place`). */
const LINK = /^(https?:|mailto:)/i;

function escapeHtml(text: string): string {
    return text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/**
 * HTML that loads nothing: an image becomes a plain link, HTML in the text shows as text, and a
 * final pass drops anything that would still fetch, run or restyle.
 */
const parser = new Marked({
    gfm: true,
    breaks: false,
    renderer: {
        image({ href, text }: Tokens.Image): string {
            const label = escapeHtml(text || href || '');
            return LINK.test(href ?? '') ? `<a href="${escapeHtml(href)}">${label}</a>` : label;
        },
        html({ text }: Tokens.HTML | Tokens.Tag): string {
            return escapeHtml(text);
        },
    },
});

export function safeMarkdownFragment(text: string, doc: Document): DocumentFragment {
    const html = parser.parse(text ?? '', { async: false });
    // A template's content is inert: parsing it fetches nothing, even an <img> that got through.
    const template = doc.createElement('template');
    template.innerHTML = html;
    const fragment = template.content;
    fragment.querySelectorAll(DROPPED).forEach(element => element.remove());
    fragment.querySelectorAll('*').forEach(element => {
        for (const attribute of Array.from(element.attributes)) {
            if (DROPPED_ATTRIBUTE.test(attribute.name)) element.removeAttribute(attribute.name);
        }
        if (element.localName === 'a') {
            const href = element.getAttribute('href') ?? '';
            const place = parsePlaceHref(href);
            if (place) {
                // A place in the user's storage: drawn from what was parsed, and opened by the chat,
                // which catches the click (`PLACE_LINK`). It never navigates.
                element.setAttribute('href', placeHref(place));
                element.setAttribute('class', 'sv-text-link assistant-place-link');
                element.setAttribute('data-place', '');
                element.setAttribute('title', placeTitle(place));
                if (placeIsFile(place)) {
                    // The link and its eye in one span that never breaks between them (a word joiner,
                    // as Chrome may break before a button whatever the span's white-space): alone on
                    // the next line, an eye reads as belonging to whatever follows.
                    const pair = doc.createElement('span');
                    pair.className = 'assistant-place-pair';
                    element.replaceWith(pair);
                    pair.append(element, doc.createTextNode('\u2060'), viewButton(doc, place));
                }
            } else if (!LINK.test(href)) {
                // No address it may lead to: its text alone, so nothing looks like a link that does nothing.
                element.replaceWith(...Array.from(element.childNodes));
            } else {
                element.setAttribute('target', '_blank');
                element.setAttribute('rel', 'noopener noreferrer nofollow');
                element.setAttribute('referrerpolicy', 'no-referrer');
            }
        }
    });
    return doc.importNode(fragment, true) as DocumentFragment;
}

/** The eye after a link to a file; the chat catches its click (`PLACE_VIEW`) and reads the place again. */
function viewButton(doc: Document, place: Place): HTMLButtonElement {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'assistant-place-view';
    button.setAttribute('data-place-view', placeHref(place));
    button.setAttribute('data-testid', 'assistant-place-view');
    button.setAttribute('aria-label', placeViewLabel(place));
    button.setAttribute('title', placeViewTitle(place));
    const icon = doc.createElement('i');
    // The app's own eye, as the item menu's View draws it.
    icon.className = 'sv-icon sv-icon-eye';
    icon.setAttribute('aria-hidden', 'true');
    button.append(icon);
    return button;
}

/**
 * Where the finished blocks of a streaming answer end: after the last blank line outside a code
 * fence. What comes before stays as it is; only the rest is drawn again as text arrives.
 */
export function stablePrefixLength(text: string): number {
    let fence: string | null = null;
    let cut = 0;
    let at = 0;
    for (const line of text.split('\n')) {
        const end = at + line.length + 1;
        const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
        if (marker && (fence === null || marker.startsWith(fence))) {
            fence = fence === null ? marker[0].repeat(3) : null;
        } else if (fence === null && !line.trim() && end <= text.length) {
            cut = end;
        }
        at = end;
    }
    return cut;
}
