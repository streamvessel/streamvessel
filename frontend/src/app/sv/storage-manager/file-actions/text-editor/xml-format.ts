export type XmlFormatResult = { text: string } | { error: string };

/** Comments, CDATA, PIs and declarations, then tags, then text; quoted values may hold `>` or `]`. */
const TOKEN = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!(?:"[^"]*"|'[^']*'|\[(?:"[^"]*"|'[^']*'|<!--[\s\S]*?-->|[^\]"'])*\]|[^[>"'])*>|<(?:"[^"]*"|'[^']*'|[^'">])*>|[^<]+/g;

/** XML's whitespace: not `trim()`'s, which also takes a no-break space and other content. */
const XML_SPACE_ONLY = /^[ \t\r\n]*$/;

const PRESERVE_SPACE = /\sxml:space\s*=\s*(["'])preserve\1/;

/** Chromium and WebKit put their parser error, in this namespace, into the document they return. */
const PARSER_ERROR_NS = 'http://www.w3.org/1999/xhtml';
/** Firefox returns its parser error as the document, in a namespace of its own. */
const GECKO_PARSER_ERROR_NS = 'http://www.mozilla.org/newlayout/xml/parsererror.xml';

type TokenKind = 'open' | 'close' | 'empty' | 'text' | 'other';

function kindOf(token: string): TokenKind {
    if (!token.startsWith('<')) {
        return 'text';
    }
    if (token.startsWith('<!') || token.startsWith('<?')) {
        return 'other';
    }
    if (token.startsWith('</')) {
        return 'close';
    }
    return token.endsWith('/>') ? 'empty' : 'open';
}

/** Why the browser refuses `source` as XML, or null when it parses. */
export function xmlParseError(source: string): string | null {
    const parsed = new DOMParser().parseFromString(source, 'application/xml');
    const root = parsed.documentElement;
    if (root?.namespaceURI === GECKO_PARSER_ERROR_NS && root.localName === 'parsererror') {
        // "XML Parsing Error: mismatched tag…\nLocation: …\nLine Number 1, Column 8:", then the source.
        return root.firstChild?.textContent?.trim() || 'it could not be parsed';
    }
    const failure = parsed.getElementsByTagNameNS(PARSER_ERROR_NS, 'parsererror')[0];
    if (!failure) {
        return null;
    }
    // Chromium's message sits in a <div> between two headings of its own.
    const message = failure.getElementsByTagNameNS(PARSER_ERROR_NS, 'div')[0]?.textContent?.trim();
    return message || 'it could not be parsed';
}

/** The line a parser error names: "error on line 4 at column 10" (Chromium), "Line Number 4" (Firefox). */
export function xmlErrorLine(error: string): number | undefined {
    const line = /\bline (?:number )?(\d+)\b/i.exec(error)?.[1];
    return line ? Number(line) : undefined;
}

/**
 * One element per line, `indent` per level. Only whitespace between elements changes: an element
 * with no child elements, text beside them or `xml:space="preserve"` is kept as written.
 */
export function formatXml(source: string, indent = '    '): XmlFormatResult {
    if (XML_SPACE_ONLY.test(source)) {
        return { text: source };
    }
    const error = xmlParseError(source);
    if (error) {
        return { error };
    }
    const tokens = source.match(TOKEN) ?? [];
    const kinds = tokens.map(kindOf);

    const closeOf = new Map<number, number>();
    const verbatim = new Set<number>();
    const hasChildElements = new Set<number>();
    const open: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
        const parent = open[open.length - 1];
        const kind = kinds[i];
        if (kind === 'close') {
            if (parent === undefined) {
                return { text: source };
            }
            closeOf.set(open.pop(), i);
            if (!hasChildElements.has(parent)) {
                verbatim.add(parent);
            }
            continue;
        }
        if (parent !== undefined) {
            const ownText = kind === 'text' ? !XML_SPACE_ONLY.test(tokens[i]) : tokens[i].startsWith('<![CDATA[');
            if (kind === 'open' || kind === 'empty') {
                hasChildElements.add(parent);
            } else if (ownText) {
                verbatim.add(parent);
            }
        }
        if (kind === 'open') {
            open.push(i);
            if (PRESERVE_SPACE.test(tokens[i])) {
                verbatim.add(i);
            }
        }
    }
    if (open.length > 0) {
        // The tokens disagree with the parser: leave the text alone rather than lose any of it.
        return { text: source };
    }

    const lines: string[] = [];
    let depth = 0;
    for (let i = 0; i < tokens.length; i++) {
        const pad = indent.repeat(depth);
        switch (kinds[i]) {
            case 'text':
                break;
            case 'open':
                if (verbatim.has(i)) {
                    lines.push(pad + tokens.slice(i, closeOf.get(i) + 1).join(''));
                    i = closeOf.get(i);
                } else {
                    lines.push(pad + tokens[i]);
                    depth++;
                }
                break;
            case 'close':
                depth--;
                lines.push(indent.repeat(depth) + tokens[i]);
                break;
            default:
                lines.push(pad + tokens[i]);
        }
    }
    return { text: lines.join('\n') + '\n' };
}
