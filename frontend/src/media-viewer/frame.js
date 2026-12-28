'use strict';

/*
 * The one element of the image or media viewer, in a sandboxed frame. The app's
 * ImageViewerComponent and MediaPlayerComponent drive it; frame-protocol.ts in the app is the
 * other half of this protocol, and frame-protocol.spec.ts runs this file against it.
 *
 * In: what to load (a link, or a Blob this page makes its own object URL of, since one made by
 * the app belongs to the app's origin and does not load here), where to place an image, and for
 * media a seek or a play. Anything else, or anything not from the parent, is ignored.
 * Out: element events and numbers about the element. Never text: the app renders none of it.
 */
(() => {
    const kind = document.body.dataset.kind === 'media' ? 'media' : 'image';
    const element = document.getElementById('element');
    const parent = window.parent;

    /** The schemes a posted link may use; blob: only ever comes from this page's own object URL. */
    const LINK_SCHEMES = new Set(['https:', 'http:', 'svfile:']);
    const MEDIA_EVENTS = ['loadstart', 'progress', 'suspend', 'loadedmetadata', 'durationchange',
        'error', 'play', 'pause', 'seeked'];
    /** The keys the viewer window answers when the focus is in here: Escape closes it. */
    const FORWARDED_KEYS = new Set(['Escape']);
    const MAX_LABEL = 500;

    let objectUrl = null;

    const send = message => {
        // Security: the parent is the app's page, whose origin (file://) has no name to target.
        parent.postMessage(message, '*'); // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration
    };
    const isNumber = value => typeof value === 'number' && Number.isFinite(value);
    const isBoolean = value => typeof value === 'boolean';
    const isRecord = value => typeof value === 'object' && value !== null && !Array.isArray(value);

    function linkOf(value) {
        if (typeof value !== 'string') { return null; }
        try {
            const url = new URL(value);
            return LINK_SCHEMES.has(url.protocol) ? url.href : null;
        } catch {
            return null;
        }
    }

    function load(message) {
        let source = null;
        if (message.blob instanceof Blob) {
            source = URL.createObjectURL(message.blob);
        } else {
            source = linkOf(message.url);
        }
        if (!source) { return; }
        if (objectUrl) { URL.revokeObjectURL(objectUrl); }
        objectUrl = source.startsWith('blob:') ? source : null;
        element.src = source;
        if (kind === 'media') { element.load(); }
    }

    function label(message) {
        if (typeof message.text !== 'string') { return; }
        const text = message.text.slice(0, MAX_LABEL);
        if (kind === 'image') {
            element.alt = text;
        } else {
            element.setAttribute('aria-label', text);
        }
    }

    function place(message) {
        const { width, height, x, y, rotation, pixelated, checkerboard } = message;
        if (![width, height, x, y, rotation].every(isNumber) || width < 0 || height < 0
            || !isBoolean(pixelated) || !isBoolean(checkerboard)) { return; }
        element.style.width = `${width}px`;
        element.style.height = `${height}px`;
        element.style.transform = `translate(-50%, -50%) translate(${x}px, ${y}px) rotate(${rotation}deg)`;
        element.classList.add('placed');
        element.classList.toggle('pixelated', pixelated);
        element.classList.toggle('checkerboard', checkerboard);
    }

    function onMessage(event) {
        if (event.source !== parent || !isRecord(event.data)) { return; }
        const message = event.data;
        switch (message.type) {
            case 'load': return load(message);
            case 'label': return label(message);
            case 'scheme':
                if (isBoolean(message.dark)) { document.documentElement.classList.toggle('dark', message.dark); }
                return;
            default: break;
        }
        if (kind === 'image' && message.type === 'place') {
            place(message);
        } else if (kind === 'media' && message.type === 'fill' && isBoolean(message.on)) {
            document.body.classList.toggle('fill', message.on);
        } else if (kind === 'media' && message.type === 'seek' && isNumber(message.time) && message.time >= 0) {
            element.currentTime = message.time;
        } else if (kind === 'media' && message.type === 'play') {
            element.play().catch(() => undefined);
        }
    }

    function mediaState() {
        return {
            currentTime: element.currentTime,
            duration: element.duration,
            paused: element.paused,
            readyState: element.readyState,
            videoWidth: element.videoWidth,
            videoHeight: element.videoHeight,
            error: element.error ? element.error.code : 0,
        };
    }

    window.addEventListener('message', onMessage);
    if (kind === 'image') {
        element.addEventListener('load', () => send({
            type: 'image', event: 'load', width: element.naturalWidth, height: element.naturalHeight,
        }));
        element.addEventListener('error', () => {
            // An empty src (before the first load) is no failure of the file's.
            if (element.getAttribute('src')) { send({ type: 'image', event: 'error', width: 0, height: 0 }); }
        });
    } else {
        for (const type of MEDIA_EVENTS) {
            element.addEventListener(type, () => send({ type: 'media', event: type, state: mediaState() }));
        }
    }
    document.addEventListener('keydown', event => {
        if (FORWARDED_KEYS.has(event.key) && !event.defaultPrevented) {
            send({ type: 'key', key: event.key });
        }
    });
    send({ type: 'ready', kind });
})();
