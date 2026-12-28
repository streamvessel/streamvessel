import { userFacing } from '../../../../service/user-facing-error';

/** What a token lets the app do. Azure's Create counts as Write: it uploads new files. */
export interface SasAccess {
    list: boolean;
    read: boolean;
    write: boolean;
    delete: boolean;
    /** `full` has all four, `read-only` lists and reads and no more, `limited` is anything else. */
    level: 'full' | 'read-only' | 'limited';
}

/** A SAS token as the dialog reads it: what it may reach, and when it stops working. */
export interface SasSummary {
    /** `container` for a container SAS (`sr=c`), `account` for an account SAS (`ss`/`srt`). */
    scope: 'container' | 'account' | 'unknown';
    /** `se`, the expiry, where it parses. */
    expires?: Date;
    /** `sp`: the permission letters, as Azure writes them (r, w, d, l, c, a…). */
    permissions: string;
    /** Absent where the token names no permissions: a stored access policy holds them. */
    access?: SasAccess;
    /** False for an account SAS made for other services only (`ss` without `b`). */
    blobService: boolean;
}

/** What a pasted SAS URL names besides its token. */
export interface PastedSasUrl {
    sas: string;
    endpoint?: string;
    accountName?: string;
    container?: string;
}

export class InvalidSasToken extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'InvalidSasToken';
        userFacing(this);
    }
}

/** The token without its leading `?`, cut out of a whole SAS URL if that was pasted. Refuses one with no
 *  `sig`: every request would answer 403. */
export function normaliseSas(input: string): string {
    let token = (input ?? '').trim();
    if (/^https?:\/\//i.test(token)) {
        token = token.includes('?') ? token.slice(token.indexOf('?') + 1) : '';
    }
    token = token.replace(/^\?+/, '');
    if (!token) {
        throw new InvalidSasToken('Enter a SAS token.');
    }
    if (!new URLSearchParams(token).get('sig')) {
        throw new InvalidSasToken('That SAS token has no signature (sig=). Copy the whole token.');
    }
    return token;
}

/** The account, endpoint and container a pasted SAS URL names. Undefined for anything but an http(s) URL
 *  with a query. */
export function parseSasUrl(input: string): PastedSasUrl | undefined {
    const text = (input ?? '').trim();
    if (!/^https?:\/\//i.test(text) || !text.includes('?')) {
        return undefined;
    }
    let url: URL;
    try {
        url = new URL(text);
    } catch {
        return undefined;
    }
    let sas: string;
    try {
        sas = normaliseSas(text);
    } catch {
        return undefined;
    }
    const segments = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    const hostAccount = /^([a-z0-9]{3,24})\.blob\./.exec(url.hostname)?.[1];
    if (hostAccount) {
        return { sas, accountName: hostAccount, endpoint: url.origin, container: segments[0] };
    }
    // Path-style (Azurite, an IP endpoint): /<account>/<container>.
    const [account, container] = segments;
    return {
        sas,
        endpoint: url.origin,
        ...(account ? { accountName: account, endpoint: `${url.origin}/${account}` } : {}),
        ...(container ? { container } : {}),
    };
}

export function summariseSas(token: string): SasSummary {
    const params = new URLSearchParams(token ?? '');
    const scope = params.get('sr') === 'c' ? 'container'
        : params.has('ss') || params.has('srt') ? 'account' : 'unknown';
    const se = params.get('se');
    const expires = se ? new Date(se) : undefined;
    const permissions = params.get('sp') ?? '';
    const blobService = !params.has('ss') || params.get('ss')!.includes('b');
    return {
        scope,
        ...(expires && !isNaN(expires.getTime()) ? { expires } : {}),
        permissions,
        ...(permissions ? { access: sasAccess(permissions, blobService ? params.get('srt') : '') } : {}),
        blobService,
    };
}

/**
 * An account SAS also names resource types (`srt`): listing a container's blobs needs `c`, and
 * reading, writing or deleting one needs `o`. A null `srt` is a token that has none to name.
 */
function sasAccess(permissions: string, srt: string | null): SasAccess {
    const on = (type: string) => srt === null || srt.includes(type);
    const has = (letter: string, type: string) => permissions.includes(letter) && on(type);
    const list = has('l', 'c');
    const read = has('r', 'o');
    const write = has('w', 'o') || has('c', 'o');
    const del = has('d', 'o');
    const level = list && read && write && del ? 'full'
        : list && read && !write && !del ? 'read-only' : 'limited';
    return { list, read, write, delete: del, level };
}

/** The access in a word or two, and in `problem` why browsing will not work, if it will not. */
export function describeSasAccess(summary: SasSummary): { label: string; problem: string } {
    const access = summary.access;
    if (!summary.blobService) {
        return { label: 'No access', problem: 'This token is not for Blob storage. Create one with the Blob service ticked.' };
    }
    if (!access) {
        return { label: '', problem: '' };
    }
    const label = access.level === 'full' ? 'Full access'
        : access.level === 'read-only' ? 'Read-only'
            : access.list || access.read || access.write || access.delete ? 'Limited access' : 'No access';
    const problem = !access.list && !access.read ? 'This token can neither list nor read files. Add List and Read to browse.'
        : !access.list ? 'This token cannot list files, so folders will not open. Add List.'
            : !access.read ? 'This token cannot read files: they are listed but will not open. Add Read.' : '';
    return { label, problem };
}

const DAY = 24 * 60 * 60 * 1000;
const DATE = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' });

/** When the token stops working, in words. `soon` is within a week. */
export function describeSasExpiry(expires: Date | undefined, now = new Date())
    : { state: 'none' | 'valid' | 'soon' | 'expired'; text: string } {
    if (!expires) {
        return { state: 'none', text: '' };
    }
    const left = expires.getTime() - now.getTime();
    if (left <= 0) {
        return { state: 'expired', text: `Expired ${DATE.format(expires)}` };
    }
    if (left <= 7 * DAY) {
        const days = Math.ceil(left / DAY);
        return { state: 'soon', text: days <= 1 ? 'Expires within a day' : `Expires in ${days} days` };
    }
    return { state: 'valid', text: `Expires ${DATE.format(expires)}` };
}
