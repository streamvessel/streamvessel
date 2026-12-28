'use strict';

/*
 * The AVI/WMV player in a sandboxed frame: avbridge's <avbridge-player>, loaded just
 * before this as avbridge-player.js. LegacyVideoPlayerComponent in the app drives it;
 * frame-protocol.ts is the other half of this protocol, and frame-protocol.spec.ts holds this
 * file to it.
 *
 * In: the file whole (a Blob), or word that the app will answer its reads; each read's body, as
 * the stream the app's fetch returned (so a long range streams, and cancelling it stops the
 * fetch); the scheme. Out: ready (with the codecs, by name from a fixed list), an error (whether it
 * is a decode failure, never avbridge's text, which can carry the link), play and pause, the
 * ranged reads it needs, and Escape. Anything else, or anything not from the parent, is ignored.
 */
(() => {
    const parent = window.parent;
    /** What avbridge fetches for a file the app relays: a name of our own, never the real link. */
    const RELAYED = 'https://relayed.invalid/';
    /** Libav's files, on this page's own scheme. */
    const LIBAV = new URL('../libav', location.href).href;
    /** The decoders our libav build turns into frames WebCodecs takes (legacy-video-player.component.ts). */
    const DECODED = new Set(['h264', 'h265', 'mpeg4', 'wmv3', 'vc1', 'mpeg1', 'mpeg2', 'vp8', 'vp9', 'av1', 'mjpeg']);
    const CODEC = /^[a-z0-9_]{1,24}$/;
    const READ_TIMEOUT_MS = 60_000;
    /** The keys passed on to the viewer window (FORWARDED_KEYS in frame-protocol.ts). */
    const FORWARDED_KEYS = new Set(['Escape']);

    const send = message => {
        // Security: the parent is the app's page, whose origin (file://) has no name to target.
        parent.postMessage(message, '*'); // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration
    };
    const isRecord = value => typeof value === 'object' && value !== null && !Array.isArray(value);

    // ── reads the app answers ──────────────────────────────────────────────────

    let nextId = 1;
    const pending = new Map();
    const realFetch = window.fetch.bind(window);

    /** A read of the relayed file goes to the app, which fetches it from the link; the rest is ours. */
    function relayedFetch(input, init) {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (!url.startsWith(RELAYED)) { return realFetch(input, init); }
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        const range = headers.get('Range');
        const signal = init?.signal;
        return new Promise((resolve, reject) => {
            if (signal?.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
            const id = nextId++;
            // Every way a read ends tells the app, which holds a slot and a fetch for it until then.
            const done = () => { pending.delete(id); clearTimeout(timer); };
            const giveUp = error => { done(); signal?.removeEventListener('abort', abort); send({ type: 'cancel', id }); reject(error); };
            const abort = () => giveUp(new DOMException('Aborted', 'AbortError'));
            const timer = setTimeout(() => giveUp(new TypeError('Failed to fetch')), READ_TIMEOUT_MS);
            signal?.addEventListener('abort', abort);
            pending.set(id, { resolve, reject, done, signal, abort });
            send({ type: 'read', id, range: range && /^bytes=\d{1,15}-\d{0,15}$/.test(range) ? range : null });
        });
    }
    window.fetch = relayedFetch;

    function answer(message) {
        const body = message.body instanceof ReadableStream ? message.body : null;
        const entry = Number.isInteger(message.id) ? pending.get(message.id) : undefined;
        if (!entry) {
            // A read given up on already: cancelling the body frees the app's slot and its fetch.
            void body?.cancel().catch(() => undefined);
            return;
        }
        entry.done();
        entry.signal?.removeEventListener('abort', entry.abort);
        if (message.failed === true || !body || !Number.isInteger(message.status)
            || message.status < 200 || message.status > 599) {
            void body?.cancel().catch(() => undefined);
            // As fetch fails: avbridge reports it, and the app knows why.
            entry.reject(new TypeError('Failed to fetch'));
            return;
        }
        const headers = new Headers();
        for (const name of ['content-range', 'content-length', 'content-type']) {
            const value = message.headers?.[name];
            if (typeof value === 'string' && value.length < 200) { headers.set(name, value); }
        }
        entry.resolve(new Response(abortable(body, entry.signal), { status: message.status, headers }));
    }

    /**
     * The body as a real fetch's is: aborting the request after the response arrived errors it and
     * cancels the read, which cancels the app's stream, its slot and its fetch.
     */
    function abortable(body, signal) {
        if (!signal) { return body; }
        const reader = body.getReader();
        let onAbort = null;
        return new ReadableStream({
            start(controller) {
                onAbort = () => {
                    controller.error(new DOMException('Aborted', 'AbortError'));
                    void reader.cancel().catch(() => undefined);
                };
                if (signal.aborted) { onAbort(); } else { signal.addEventListener('abort', onAbort, { once: true }); }
            },
            async pull(controller) {
                try {
                    const next = await reader.read();
                    if (next.done) {
                        signal.removeEventListener('abort', onAbort);
                        controller.close();
                    } else {
                        controller.enqueue(next.value);
                    }
                } catch (error) {
                    signal.removeEventListener('abort', onAbort);
                    controller.error(error);
                }
            },
            cancel(reason) {
                signal.removeEventListener('abort', onAbort);
                return reader.cancel(reason);
            },
        });
    }

    // ── libav, from this scheme, its worker from a blob: copy ──────────────────

    /**
     * avbridge imports `${AVBRIDGE_LIBAV_BASE}/avbridge/libav-avbridge.mjs`; importing it first
     * gives this page the same module, whose settings then start the worker from a blob: copy of
     * its classic script (an opaque origin starts no worker from a URL, and no module worker from a
     * blob:; scripts/bundle-frame-player.mjs makes the classic one) and point it at the wasm.
     */
    async function prepareLibav() {
        globalThis.AVBRIDGE_LIBAV_BASE = LIBAV;
        const base = `${LIBAV}/avbridge`;
        // The default export is libav.js's settings object, which its LibAV() reads.
        const libav = (await import(`${base}/libav-avbridge.mjs`)).default;
        const script = await realFetch(`${base}/libav-${libav.VER}-avbridge.wasm.js`);
        if (!script.ok) { throw new Error('libav'); }
        libav.noes6 = true;
        libav.toImport = URL.createObjectURL(new Blob([await script.blob()], { type: 'text/javascript' }));
        libav.wasmurl = `${base}/libav-${libav.VER}-avbridge.wasm.wasm`;
    }

    // ── the player ──────────────────────────────────────────────────────────────

    let player = null;
    /** Started at once rather than on load, so it overlaps the frame's handshake with the app. */
    let libavReady = null;

    function codecsOf(diagnostics) {
        const pick = value => (typeof value === 'string' && CODEC.test(value) ? value : undefined);
        return { video: pick(diagnostics?.videoCodec), audio: pick(diagnostics?.audioCodec) };
    }

    /** Whether avbridge's message says a decoder could not start, and the codecs it names. */
    function decodeFailure(message, diagnostics) {
        const said = /video: ([\w-]+)(?:, audio: ([\w-]+))?/.exec(message);
        const codecs = codecsOf(diagnostics);
        return {
            decode: /decoder|codec/i.test(message) || (!!codecs.video && !DECODED.has(codecs.video)),
            video: codecs.video ?? (said && CODEC.test(said[1]) ? said[1] : undefined),
            audio: codecs.audio ?? (said?.[2] && CODEC.test(said[2]) ? said[2] : undefined),
        };
    }

    async function load(message) {
        if (player) { return; }
        const relayed = message.relayed === true;
        if (!relayed && !(message.blob instanceof Blob)) { return; }
        try {
            await (libavReady ??= prepareLibav());
        } catch {
            send({ type: 'legacy', event: 'error', decode: false, libav: true });
            return;
        }
        player = document.createElement('avbridge-player');
        player.setAttribute('preload', 'metadata');
        player.setAttribute('playsinline', '');
        if (typeof message.label === 'string') { player.setAttribute('aria-label', message.label.slice(0, 500)); }
        player.addEventListener('ready', event => {
            const codecs = codecsOf(event.detail?.diagnostics);
            send({ type: 'legacy', event: 'ready', decodable: !codecs.video || DECODED.has(codecs.video), ...codecs });
        });
        player.addEventListener('error', event => {
            // The inner <video>'s own error arrives with no detail while avbridge switches strategy.
            const error = event.detail?.error;
            if (!error) { return; }
            // For whoever opens the frame's console; it names the relayed stand-in, never the link.
            console.warn('[legacy-video]', error.message);
            send({ type: 'legacy', event: 'error', ...decodeFailure(String(error.message ?? ''), event.detail?.diagnostics) });
        });
        player.addEventListener('play', () => send({ type: 'legacy', event: 'play' }));
        player.addEventListener('pause', () => send({ type: 'legacy', event: 'pause' }));
        if (relayed) {
            const name = typeof message.name === 'string' ? message.name.slice(0, 200) : 'video';
            player.src = RELAYED + encodeURIComponent(name);
        } else {
            player.source = message.blob;
        }
        document.body.appendChild(player);
    }

    // Security: only the parent's own messages are read (event.source); its origin (file://) has no name to check.
    window.addEventListener('message', event => { // nosemgrep: javascript.browser.security.insufficient-postmessage-origin-validation.insufficient-postmessage-origin-validation
        if (event.source !== parent || !isRecord(event.data)) { return; }
        const message = event.data;
        if (message.type === 'load') {
            void load(message);
        } else if (message.type === 'bytes') {
            answer(message);
        } else if (message.type === 'scheme' && typeof message.dark === 'boolean') {
            document.documentElement.classList.toggle('dark', message.dark);
        }
    });
    document.addEventListener('keydown', event => {
        if (FORWARDED_KEYS.has(event.key) && !event.defaultPrevented) { send({ type: 'key', key: event.key }); }
    });
    libavReady = prepareLibav();
    // Not awaited here: load() reports a failure, and an unhandled rejection would only be noise.
    libavReady.catch(() => undefined);
    send({ type: 'ready', kind: 'legacy' });
})();
