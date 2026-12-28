import { parentOf } from '../../../common/explorer-item';

/**
 * Resolves a relative path in a Markdown file to an id, from the file's folder, as GitHub does:
 * `./img/a.png`, `../docs/b.md`, and `/docs/b.md` (from `root`).
 *
 * `root` comes from `Connector.relativeRoot`: the scope root on S3 and WebDAV, `code/<ref>/` on
 * GitHub. A leading `/` starts there and `..` cannot climb above it, so a scoped connection stays
 * in scope. Returns undefined for URLs with a scheme, `//` URLs, anchors, paths above the root,
 * and files outside the root.
 *
 * The query and fragment are dropped (`b.md#usage` opens `b.md`), and each segment is
 * percent-decoded (`my%20file.png`).
 */
export function resolveRelative(root: string, fileId: string, path: string): string | undefined {
    const bare = (path ?? '').trim().replace(/[?#].*$/s, '');
    if (!bare || /^[a-z][a-z0-9+.-]*:/i.test(bare) || bare.startsWith('//') || bare.startsWith('\\')
        || !fileId.startsWith(root)) {
        return undefined;
    }
    const segments = bare.startsWith('/') ? [] : parentOf(fileId.slice(root.length)).split('/').filter(Boolean);
    for (const raw of bare.split('/')) {
        const segment = decodeSegment(raw);
        if (segment === undefined) {
            return undefined;
        }
        if (segment === '' || segment === '.') {
            continue;
        }
        if (segment === '..') {
            if (!segments.length) {
                return undefined;
            }
            segments.pop();
            continue;
        }
        // A decoded slash would name a different object than the path shows.
        if (segment.includes('/')) {
            return undefined;
        }
        segments.push(segment);
    }
    if (!segments.length) {
        return undefined;
    }
    const folder = bare.endsWith('/') || /\/\.\.?$/.test(bare) || bare === '.' || bare === '..';
    return root + segments.join('/') + (folder ? '/' : '');
}

function decodeSegment(raw: string): string | undefined {
    try {
        return decodeURIComponent(raw);
    } catch {
        return undefined;
    }
}
