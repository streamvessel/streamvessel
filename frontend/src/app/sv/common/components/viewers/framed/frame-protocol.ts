/**
 * The messages between an image or media viewer and its sandboxed frame (`src/media-viewer/`),
 * desktop only. The frame holds the one `<img>` or `<video>`, so a file that breaks a
 * native decoder runs in a renderer of its own, with no `electronAPI`; everything else stays in
 * the app, which drives the frame with these.
 *
 * The frame runs whatever a crafted file made of its renderer, so what it sends is parsed here,
 * field by field, and anything that does not parse is dropped. It sends element events and
 * numbers, never text: nothing the app renders comes from it. `frame.js` checks what it is sent
 * the same way.
 */

/** `legacy` is the AVI/WMV player (avbridge), framed the same way. */
export type FrameKind = 'image' | 'media' | 'legacy';

export const IMAGE_VIEWER_PAGE = 'assets/media-viewer/image.html';
export const MEDIA_VIEWER_PAGE = 'assets/media-viewer/media.html';
export const LEGACY_VIEWER_PAGE = 'assets/media-viewer/legacy.html';

/**
 * The codec names the AVI/WMV frame may report, as avbridge names them: the only text from the
 * frame the app shows, so a name not on this list is dropped rather than drawn.
 */
export const KNOWN_CODECS: ReadonlySet<string> = new Set([
    'h264', 'h265', 'hevc', 'mpeg4', 'msmpeg4v1', 'msmpeg4v2', 'msmpeg4v3', 'wmv1', 'wmv2', 'wmv3', 'vc1',
    'mpeg1', 'mpeg2', 'mpeg1video', 'mpeg2video', 'vp8', 'vp9', 'av1', 'mjpeg', 'h263', 'flv1', 'theora',
    'cinepak', 'indeo2', 'indeo3', 'indeo4', 'indeo5', 'msvideo1', 'msrle', 'dvvideo', 'rawvideo', 'huffyuv',
    'mp3', 'mp2', 'mp1', 'aac', 'ac3', 'eac3', 'dts', 'vorbis', 'opus', 'flac', 'alac', 'wmav1', 'wmav2', 'wmapro',
    'pcm_s16le', 'pcm_s24le', 'pcm_s32le', 'pcm_u8', 'pcm_f32le', 'pcm_mulaw', 'pcm_alaw',
    'adpcm_ms', 'adpcm_ima_wav', 'gsm_ms', 'truespeech',
]);

/** At most this many bytes in one bounded read (a range of a few MB is what libav asks for). */
export const MAX_RELAYED_READ = 256 * 1024 * 1024;

/**
 * At most this many relayed reads in flight; past it a read fails as a refused fetch would.
 * avbridge keeps a handful open (libav's reader, mediabunny's streaming workers); a frame asking
 * for more is not playing a file.
 */
export const MAX_RELAYED_READS = 16;

/** The element events the media frame reports, which the app re-dispatches on the frame element. */
export const MEDIA_EVENTS = ['loadstart', 'progress', 'suspend', 'loadedmetadata', 'durationchange',
    'error', 'play', 'pause', 'seeked'] as const;
export type MediaEventName = typeof MEDIA_EVENTS[number];

/** The keys the frame passes on when the focus is in it, so the viewer window still closes on Esc. */
export const FORWARDED_KEYS = ['Escape'] as const;

/** What the media frame says about its element with every event. */
export interface FramedMediaState {
    currentTime: number;
    /** NaN until known; Infinity for a stream of unknown length. */
    duration: number;
    paused: boolean;
    readyState: number;
    videoWidth: number;
    videoHeight: number;
    /** `MediaError.code`, or 0 for none. */
    error: number;
}

export const EMPTY_MEDIA_STATE: Readonly<FramedMediaState> = {
    currentTime: 0, duration: NaN, paused: true, readyState: 0, videoWidth: 0, videoHeight: 0, error: 0,
};

export type FromFrame =
    | { type: 'ready'; kind: FrameKind }
    | { type: 'image'; event: 'load' | 'error'; width: number; height: number }
    | { type: 'media'; event: MediaEventName; state: FramedMediaState }
    | { type: 'key'; key: typeof FORWARDED_KEYS[number] }
    | LegacyEvent
    /** A read of the relayed file: the app fetches `range` of its link and answers with `bytes`. */
    | { type: 'read'; id: number; range: { start: number; end?: number } | null }
    | { type: 'cancel'; id: number };

/** What the AVI/WMV frame reports. Codec names are from `KNOWN_CODECS` or absent. */
export type LegacyEvent =
    | { type: 'legacy'; event: 'ready'; decodable: boolean; video?: string; audio?: string }
    | { type: 'legacy'; event: 'error'; decode: boolean; libav: boolean; video?: string; audio?: string }
    | { type: 'legacy'; event: 'play' | 'pause' };

/** A link, or the whole file, which the frame makes an object URL of. */
export type FrameSource = { url: string } | { blob: Blob };

export type ToFrame =
    /** The AVI/WMV frame takes a `label` with it, and may play a file the app relays read by read
     *  (`relayed`, named for the frame's own use). */
    | ({ type: 'load'; label?: string } & (FrameSource | { relayed: true; name: string }))
    | { type: 'label'; text: string }
    | { type: 'scheme'; dark: boolean }
    | { type: 'place'; width: number; height: number; x: number; y: number; rotation: number;
        pixelated: boolean; checkerboard: boolean }
    | { type: 'fill'; on: boolean }
    | { type: 'seek'; time: number }
    | { type: 'play' }
    /** The response's own body, transferred: an open-ended range streams, and the frame's cancel stops the fetch. */
    | { type: 'bytes'; id: number; status: number; headers: Record<string, string>; body: ReadableStream<Uint8Array> }
    | { type: 'bytes'; id: number; failed: true };

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isCount = (value: unknown, max = Number.MAX_SAFE_INTEGER): value is number =>
    Number.isInteger(value) && (value as number) >= 0 && (value as number) <= max;
export const oneOf = <T extends string>(values: readonly T[], value: unknown): value is T =>
    typeof value === 'string' && (values as readonly string[]).includes(value);

function parseMediaState(value: unknown): FramedMediaState | null {
    if (!isRecord(value)) { return null; }
    const { currentTime, duration, paused, readyState, videoWidth, videoHeight, error } = value;
    if (!isFiniteNumber(currentTime) || currentTime < 0) { return null; }
    // NaN and Infinity are what an element reports before and without a known length.
    if (typeof duration !== 'number' || duration < 0) { return null; }
    if (typeof paused !== 'boolean' || !isCount(readyState, 4) || !isCount(videoWidth) || !isCount(videoHeight)
        || !isCount(error, 4)) { return null; }
    // A fresh object of known fields: nothing else the frame put there comes along.
    return { currentTime, duration, paused, readyState, videoWidth, videoHeight, error };
}

const codec = (value: unknown): string | undefined =>
    typeof value === 'string' && KNOWN_CODECS.has(value) ? value : undefined;

/** The codec fields that are present and known, so an absent one is no key at all. */
function codecs(data: Record<string, unknown>): { video?: string; audio?: string } {
    const video = codec(data['video']);
    const audio = codec(data['audio']);
    return { ...(video ? { video } : {}), ...(audio ? { audio } : {}) };
}

function parseLegacyEvent(data: Record<string, unknown>): LegacyEvent | null {
    switch (data['event']) {
        case 'ready':
            return typeof data['decodable'] === 'boolean'
                ? { type: 'legacy', event: 'ready', decodable: data['decodable'], ...codecs(data) } : null;
        case 'error':
            return typeof data['decode'] === 'boolean'
                ? { type: 'legacy', event: 'error', decode: data['decode'], libav: data['libav'] === true, ...codecs(data) }
                : null;
        case 'play':
        case 'pause':
            return { type: 'legacy', event: data['event'] };
        default:
            return null;
    }
}

/** `bytes=N-` or `bytes=N-M`, as libav and avbridge ask, within `MAX_RELAYED_READ`; or no range at all. */
function parseRead(data: Record<string, unknown>): FromFrame | null {
    const id = data['id'];
    if (!isCount(id)) { return null; }
    if (data['range'] === null) { return { type: 'read', id, range: null }; }
    const match = typeof data['range'] === 'string' ? /^bytes=(\d{1,15})-(\d{0,15})$/.exec(data['range']) : null;
    if (!match) { return null; }
    const start = Number(match[1]);
    if (!match[2]) { return { type: 'read', id, range: { start } }; }
    const end = Number(match[2]);
    return end >= start && end - start < MAX_RELAYED_READ ? { type: 'read', id, range: { start, end } } : null;
}

/** What the frame of `kind` sent, or null for anything this protocol does not have. */
export function parseFromFrame(kind: FrameKind, data: unknown): FromFrame | null {
    if (!isRecord(data)) { return null; }
    switch (data['type']) {
        case 'ready':
            return data['kind'] === kind ? { type: 'ready', kind } : null;
        case 'key':
            return oneOf(FORWARDED_KEYS, data['key']) ? { type: 'key', key: data['key'] } : null;
        case 'image': {
            const { event, width, height } = data;
            if (kind !== 'image' || (event !== 'load' && event !== 'error') || !isCount(width) || !isCount(height)) {
                return null;
            }
            return { type: 'image', event, width, height };
        }
        case 'media': {
            if (kind !== 'media' || !oneOf(MEDIA_EVENTS, data['event'])) { return null; }
            const state = parseMediaState(data['state']);
            return state ? { type: 'media', event: data['event'], state } : null;
        }
        case 'legacy':
            return kind === 'legacy' ? parseLegacyEvent(data) : null;
        case 'read':
            return kind === 'legacy' ? parseRead(data) : null;
        case 'cancel':
            return kind === 'legacy' && isCount(data['id']) ? { type: 'cancel', id: data['id'] } : null;
        default:
            return null;
    }
}
