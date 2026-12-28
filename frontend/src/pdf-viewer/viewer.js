'use strict';

/*
 * The PDF viewer's page. It runs only inside <iframe sandbox="allow-scripts">, an opaque origin
 * whose CSP (viewer.html) also allows no network, so a PDF that breaks pdf.js (CVE-2024-4367 ran
 * script through a crafted font) reaches neither the app's cookies nor /be.
 *
 * An opaque origin cannot load a module or start a worker from a URL on the app's server, so the
 * parent (PdfViewerComponent) posts one 'open' message with the source of pdf.js, its worker and
 * its viewer component, and the PDF's bytes. The CMaps, standard fonts and wasm decoders pdf.js
 * fetches on demand are asked of the parent one 'asset' message at a time.
 *
 * Messages are accepted from the parent window only, and posted to '*' because the sandbox has no
 * origin of its own to address the parent with.
 */
(function () {
    const host = window.parent;
    const pending = new Map();
    let nextRequest = 0;
    let opened = false;

    const status = document.getElementById('status');

    function send(message) {
        // Security: this page runs sandboxed with no origin, so the host cannot be named.
        host.postMessage(message, '*'); // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration
    }

    function show(text, isError) {
        status.textContent = text;
        status.classList.toggle('error', !!isError);
    }

    // The window closes on Escape, but hears no key pressed in here. On `window`, so whatever Escape
    // closes in the document first (a sheet, a search) has marked it as handled by then.
    window.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) {
            send({ type: 'key', key: 'Escape' });
        }
    });

    /**
     * Methods pdf.js's modern build calls that browsers added only lately, as source text: the
     * frame and the worker each run this same text as a script of its own, so it can use nothing
     * of this file, and a name it borrowed from here would fail in the frame too, where the render
     * specs see it.
     */
    const POLYFILL = `(${function () {
        for (const type of [Map, WeakMap]) {
            type.prototype.getOrInsert ??= function (key, value) {
                if (!this.has(key)) {
                    this.set(key, value);
                }
                return this.get(key);
            };
            type.prototype.getOrInsertComputed ??= function (key, compute) {
                if (!this.has(key)) {
                    this.set(key, compute(key));
                }
                return this.get(key);
            };
        }
        Math.sumPrecise ??= values => {
            let sum = 0;
            for (const value of values) {
                sum += value;
            }
            return sum;
        };
    }})();`;

    /** How long the PDF worker may take to load pdf.js's worker module before the frame gives up. */
    const WORKER_START_MS = 30_000;

    function moduleUrl(source) {
        return URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    }

    /**
     * pdf.js calls this, with useWorkerFetch off, for every CMap, standard font and wasm decoder
     * it needs. The parent answers with the file's bytes or an error.
     */
    class ParentDataFactory {
        fetch({ kind, filename }) {
            const id = ++nextRequest;
            return new Promise((resolve, reject) => {
                pending.set(id, { resolve, reject });
                send({ type: 'asset', id, kind, filename });
            });
        }
    }

    function answer({ id, bytes, error }) {
        const request = pending.get(id);
        if (!request) {
            return;
        }
        pending.delete(id);
        if (bytes instanceof ArrayBuffer) {
            request.resolve(new Uint8Array(bytes));
        } else {
            request.reject(new Error(error || 'not available'));
        }
    }

    /**
     * This frame cannot start a module worker from a blob: URL (measured in Electron's sv-viewer:
     * frame, which refuses it as a cross-origin redirect), but it can start a classic one that
     * imports the module. pdf.js's worker posts 'ready' as soon as its module has run; pdf.js is
     * handed the port only then, so none of its messages arrive before anything listens for them.
     * That first message is taken here and not passed on, which is safe only because pdf.js, given
     * a port, does not wait for 'ready'. A worker that never posts fails after WORKER_START_MS
     * rather than leaving the frame on "Loading…".
     */
    function startWorker(source) {
        const boot = POLYFILL
            + `import(${JSON.stringify(moduleUrl(source))})`
            + '.catch(error => self.postMessage({ svWorkerFailed: String(error) }));';
        const worker = new Worker(moduleUrl(boot));
        return new Promise((resolve, reject) => {
            const failed = message => {
                clearTimeout(timer);
                worker.terminate();
                reject(new Error(message));
            };
            const timer = setTimeout(() => failed('the PDF worker did not start'), WORKER_START_MS);
            worker.addEventListener('message', event => {
                if (event.data && event.data.svWorkerFailed) {
                    failed(event.data.svWorkerFailed);
                } else {
                    clearTimeout(timer);
                    resolve(worker);
                }
            }, { once: true });
            worker.addEventListener('error', () => failed('the PDF worker did not start'), { once: true });
        });
    }

    function askForPassword(updatePassword, incorrect) {
        const form = document.getElementById('passwordForm');
        const input = document.getElementById('password');
        document.getElementById('passwordPrompt').textContent = incorrect
            ? 'That password is not correct. Try again:'
            : 'This PDF is protected. Enter its password:';
        show('');
        form.hidden = false;
        input.value = '';
        input.focus();
        // A button and Enter, not a form's submit: the sandbox has no allow-forms, and without it
        // a form does not even fire its submit event.
        const submit = () => {
            form.hidden = true;
            show('Loading…');
            updatePassword(input.value);
        };
        document.getElementById('passwordOpen').onclick = submit;
        input.onkeydown = event => {
            if (event.key === 'Enter') {
                submit();
            }
        };
    }

    async function open(code, data) {
        await import(moduleUrl(POLYFILL));
        const pdfjsLib = await import(moduleUrl(code.lib));
        // pdf_viewer.mjs takes the library from here rather than importing it.
        globalThis.pdfjsLib = pdfjsLib;
        const viewerLib = await import(moduleUrl(code.viewer));

        const worker = new pdfjsLib.PDFWorker({ port: await startWorker(code.worker) });
        const task = pdfjsLib.getDocument({
            data,
            worker,
            BinaryDataFactory: ParentDataFactory,
            useWorkerFetch: false,
            enableXfa: false,
        });
        task.onPassword = (updatePassword, reason) =>
            askForPassword(updatePassword, reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD);
        const pdf = await task.promise;

        const container = document.getElementById('viewerContainer');
        const eventBus = new viewerLib.EventBus();
        const linkService = new viewerLib.PDFLinkService({ eventBus });
        const findController = new viewerLib.PDFFindController({ eventBus, linkService });
        const viewer = new viewerLib.PDFViewer({
            container,
            eventBus,
            linkService,
            findController,
            // No links and no forms: nothing in the document can navigate this frame.
            annotationMode: pdfjsLib.AnnotationMode.DISABLE,
            textLayerMode: 1,
        });
        linkService.setViewer(viewer);

        const pageNumber = document.getElementById('pageNumber');
        const label = () => labelPage(pageNumber, viewer);
        pageNumber.max = String(pdf.numPages);
        // What was typed and left is shown again as the page the reader is on.
        pageNumber.addEventListener('blur', () => labelPage(pageNumber, viewer, true));
        // Filled once the pages are laid out, so the count also says the document is showing.
        eventBus.on('pagesinit', () => {
            viewer.currentScaleValue = 'page-width';
            document.getElementById('pageCount').textContent = `/ ${pdf.numPages}`;
            label();
        });
        eventBus.on('pagechanging', label);

        viewer.setDocument(pdf);
        linkService.setDocument(pdf, null);
        wireToolbar(viewer, eventBus, pdf.numPages);
        refitOnResize(viewer);
        wireGestures(pdfjsLib, viewer, eventBus);
        const outline = await pdf.getOutline().catch(() => null);
        showOutline(outline, linkService);
        wireCompact(viewer, eventBus, linkService, pdf.numPages, outline);
        show('');
    }

    /** Asks pdf.js's find controller to search; an empty query clears the highlights. */
    function search(eventBus, query, type, findPrevious) {
        eventBus.dispatch('find', {
            source: null,
            type,
            query,
            caseSensitive: false,
            entireWord: false,
            highlightAll: true,
            findPrevious,
            matchDiacritics: false,
        });
    }

    /** Searches as the reader types into `input`; Enter finds the next match, Shift+Enter the one before. */
    function wireFindInput(input, eventBus) {
        input.oninput = () => search(eventBus, input.value, '', false);
        input.onkeydown = event => {
            if (event.key === 'Enter') {
                search(eventBus, input.value, 'again', event.shiftKey);
            } else if (event.key === 'Escape' && input.value && !event.isComposing) {
                event.preventDefault();
                input.value = '';
                search(eventBus, '', '', false);
            }
        };
    }

    /**
     * Shows the current page in the box, but not over a number the reader is typing there: a
     * value set by script counts as unedited, so Enter would then fire no change and the move
     * they typed would be lost. `shown` is the last number this wrote.
     */
    function labelPage(pageNumber, viewer, force = false) {
        if (!force && document.activeElement === pageNumber && pageNumber.value !== pageNumber.dataset.shown) {
            return;
        }
        pageNumber.value = pageNumber.dataset.shown = String(viewer.currentPageNumber);
    }

    /**
     * Moves to the page typed in `raw`. A number past either end goes to the nearest page (pdf.js
     * ignores a page it does not have); anything that is not a number leaves the reader where it is.
     */
    function goToPage(viewer, raw, pages) {
        const wanted = Math.round(Number(raw));
        if (raw !== '' && Number.isFinite(wanted)) {
            viewer.currentPageNumber = Math.min(Math.max(wanted, 1), pages);
        }
    }

    function rotate(viewer) {
        viewer.pagesRotation = (viewer.pagesRotation + 90) % 360;
    }

    /** Whether a preset zoom ("fit width") is in force, rather than a number someone chose. */
    function isPreset(viewer) {
        const value = viewer.currentScaleValue;
        return value === 'page-width' || value === 'page-fit' || value === 'auto';
    }

    /**
     * Pinch (pdf.js's TouchManager), Ctrl+wheel (a trackpad pinch), and on a phone double-tap,
     * all through pdf.js's own zoom, so the pages are drawn again at the new size rather than
     * stretched. The zoom shows briefly in the middle of the screen while it changes.
     */
    function wireGestures(pdfjsLib, viewer, eventBus) {
        const container = document.getElementById('viewerContainer');
        const toast = document.getElementById('zoomToast');
        let toastTimer = null;
        let gesture = false;
        // pdf.js rounds each new scale to 2 decimals, so the small steps of a slow pinch would round
        // away one by one: they add up here until one of them moves the scale.
        let pending = 1;
        const zoomBy = (scaleFactor, clientX, clientY) => {
            pending *= scaleFactor;
            const before = viewer.currentScale;
            gesture = true;
            // pdf.js reads `origin` against the container's offset in its parent (<main>), not
            // against the frame: on a wide frame the toolbar sits between the two.
            const box = container.getBoundingClientRect();
            const origin = [clientX - box.left + container.offsetLeft, clientY - box.top + container.offsetTop];
            viewer.updateScale({ drawingDelay: 400, scaleFactor: pending, origin });
            if (viewer.currentScale !== before) {
                pending = 1;
            } else {
                gesture = false;
            }
        };
        // Zoom is shown against fit width, which reads 100%: pdf.js's own scale counts from print
        // size, and "36%" for a page that fills the phone says nothing. Worked out afresh each time,
        // the way pdf.js works out "page-width", so a rotation or a resize cannot leave it stale.
        const fitScale = () => {
            const page = viewer.getPageView(viewer.currentPageNumber - 1);
            return page ? (container.clientWidth - 40) / page.width * page.scale : viewer.currentScale;
        };
        eventBus.on('scalechanging', ({ scale }) => {
            const percent = `${Math.round(scale / fitScale() * 100)}%`;
            // The More sheet's readout (wireCompact) shows the same number.
            document.getElementById('zoomLevel').textContent = percent;
            if (!gesture) {
                return;
            }
            gesture = false;
            toast.textContent = percent;
            toast.hidden = false;
            clearTimeout(toastTimer);
            toastTimer = setTimeout(() => { toast.hidden = true; }, 700);
        });

        new pdfjsLib.TouchManager({
            container,
            onPinching: ([x, y], previous, distance) => zoomBy(distance / previous, x, y),
            signal: new AbortController().signal,
        });

        container.addEventListener('wheel', event => {
            if (!event.ctrlKey) {
                return;
            }
            event.preventDefault();
            zoomBy(Math.exp(-event.deltaY / 120), event.clientX, event.clientY);
        }, { passive: false });

        // Double-tap on a phone only: on a desktop a double click selects a word.
        container.addEventListener('dblclick', event => {
            if (!document.body.classList.contains('compact')) {
                return;
            }
            event.preventDefault();
            window.getSelection().removeAllRanges();
            if (isPreset(viewer)) {
                zoomBy(2, event.clientX, event.clientY);
            } else {
                gesture = true;
                viewer.currentScaleValue = 'page-width';
            }
        });
    }

    /**
     * A preset zoom ("fit width") is a size worked out once, so it is worked out again whenever the
     * room for the pages gets wider or narrower: Maximize, a resized window, the outline opening.
     * Only the width: the window's header hiding in reading mode makes the frame taller, and a
     * refit then would move the pages under the reader.
     */
    function refitOnResize(viewer) {
        const container = document.getElementById('viewerContainer');
        let width = container.clientWidth;
        new ResizeObserver(() => {
            if (container.clientWidth === width) {
                return;
            }
            width = container.clientWidth;
            if (isPreset(viewer)) {
                // Setting the preset again makes pdf.js fit the page to the new width.
                viewer.currentScaleValue = viewer.currentScaleValue; // eslint-disable-line no-self-assign
            }
        }).observe(container);
    }

    /**
     * The document's outline as a nested list. An entry that leads to a place in the document
     * moves there (and then calls `picked`); one that leads anywhere else (a web address, a
     * script) is plain text, because nothing in the document may navigate this frame.
     */
    function outlineList(items, linkService, picked) {
        const ul = document.createElement('ul');
        for (const item of items) {
            const li = document.createElement('li');
            const title = (item.title || '').trim() || 'Untitled';
            let entry;
            if (item.dest) {
                entry = document.createElement('button');
                entry.type = 'button';
                entry.onclick = () => {
                    linkService.goToDestination(item.dest);
                    picked();
                };
            } else {
                entry = document.createElement('span');
            }
            entry.textContent = title;
            li.append(entry);
            if (item.items && item.items.length) {
                li.append(outlineList(item.items, linkService, picked));
            }
            ul.append(li);
        }
        return ul;
    }

    /** The outline beside the pages, on a wide frame. */
    function showOutline(outline, linkService) {
        if (!outline || !outline.length) {
            return;
        }
        const panel = document.getElementById('outline');
        const toggle = document.getElementById('outlineToggle');
        panel.append(outlineList(outline, linkService, () => undefined));
        toggle.hidden = false;
        toggle.onclick = () => {
            const open = panel.hidden;
            panel.hidden = !open;
            toggle.setAttribute('aria-expanded', String(open));
            document.body.classList.toggle('outline-open', open);
        };
    }

    function wireToolbar(viewer, eventBus, pages) {
        const zoomOut = document.getElementById('zoomOut');
        const zoomIn = document.getElementById('zoomIn');
        const fitWidth = document.getElementById('fitWidth');
        const rotateButton = document.getElementById('rotate');
        const pageNumber = document.getElementById('pageNumber');
        const find = document.getElementById('find');
        zoomOut.onclick = () => viewer.decreaseScale();
        zoomIn.onclick = () => viewer.increaseScale();
        fitWidth.onclick = () => { viewer.currentScaleValue = 'page-width'; };
        rotateButton.onclick = () => rotate(viewer);
        pageNumber.onchange = () => {
            goToPage(viewer, pageNumber.value, pages);
            labelPage(pageNumber, viewer, true);
        };
        wireFindInput(find, eventBus);
        for (const control of [zoomOut, zoomIn, fitWidth, rotateButton, pageNumber, find]) {
            control.disabled = false;
        }
    }

    /**
     * A narrow frame (under 600px: a phone, or a narrow window) swaps the toolbar for a bottom
     * bar, sheets and a search mode, and reads in a reading mode: scrolling on hides the bars,
     * scrolling back or a tap brings them back. The parent is told when reading mode starts and
     * ends ('immersive'): it hides its header and buttons for it, and shows its own Close instead,
     * which nothing here can take away.
     */
    function wireCompact(viewer, eventBus, linkService, pages, outline) {
        const body = document.body;
        const container = document.getElementById('viewerContainer');
        const bar = document.getElementById('bottomBar');
        const pill = document.getElementById('pagePill');
        const hint = document.getElementById('hint');
        const searchBar = document.getElementById('searchBar');
        const findInput = document.getElementById('findCompact');
        const findCount = document.getElementById('findCount');
        const sheet = document.getElementById('sheet');
        const sheetTitle = document.getElementById('sheetTitle');
        const sheetBodies = {
            contents: document.getElementById('sheetContents'),
            goto: document.getElementById('sheetGoto'),
            more: document.getElementById('sheetMore'),
        };
        const titles = { contents: 'Contents', goto: 'Go to page', more: 'More' };
        const gotoPage = document.getElementById('gotoPage');
        const narrow = window.matchMedia('(max-width: 599.98px)');
        let reading = false;
        let immersive = false;
        let scrollTimer = null;
        let tapTimer = null;

        const setReading = on => {
            reading = on && body.classList.contains('compact');
            body.classList.toggle('reading', reading);
            if (reading !== immersive) {
                immersive = reading;
                send({ type: 'immersive', on: reading });
            }
        };
        const setSearching = on => {
            searchBar.hidden = !on;
            body.classList.toggle('searching', on);
        };
        const busy = () => !searchBar.hidden || !sheet.hidden;

        const label = () => { pill.textContent = `${viewer.currentPageNumber} / ${pages}`; };
        eventBus.on('pagechanging', label);
        label();

        let opener = null;
        const closeSheet = () => {
            if (sheet.hidden) {
                return;
            }
            sheet.hidden = true;
            for (const panel of Object.values(sheetBodies)) {
                panel.hidden = true;
            }
            // Back to the button that opened it, for a keyboard or a screen reader.
            if (opener && document.contains(opener)) {
                opener.focus();
            }
            opener = null;
        };
        const openSheet = name => {
            opener = document.activeElement;
            setReading(false);
            sheetTitle.textContent = titles[name];
            for (const [key, panel] of Object.entries(sheetBodies)) {
                panel.hidden = key !== name;
            }
            sheet.hidden = false;
            if (name === 'goto') {
                gotoPage.value = String(viewer.currentPageNumber);
                gotoPage.select();
                gotoPage.focus();
            } else {
                document.getElementById('sheetClose').focus();
            }
        };

        if (outline && outline.length) {
            sheetBodies.contents.append(outlineList(outline, linkService, closeSheet));
            document.getElementById('barContents').hidden = false;
        }
        document.getElementById('barContents').onclick = () => openSheet('contents');
        document.getElementById('barGoto').onclick = () => openSheet('goto');
        document.getElementById('barMore').onclick = () => openSheet('more');
        pill.onclick = () => openSheet('goto');
        document.getElementById('sheetScrim').onclick = closeSheet;
        document.getElementById('sheetClose').onclick = closeSheet;
        // A modal sheet keeps Tab inside it.
        sheet.addEventListener('keydown', event => {
            if (event.key !== 'Tab') {
                return;
            }
            const focusable = [...sheet.querySelectorAll('button, input')]
                .filter(el => el.id !== 'sheetScrim' && el.offsetParent !== null);
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
            }
        });

        document.getElementById('gotoCount').textContent = `of ${pages}`;
        gotoPage.max = String(pages);
        // A button and Enter, not a form: see askForPassword.
        const goTo = () => {
            goToPage(viewer, gotoPage.value, pages);
            closeSheet();
        };
        document.getElementById('gotoGo').onclick = goTo;
        gotoPage.onkeydown = event => {
            if (event.key === 'Enter') {
                goTo();
            }
        };
        document.getElementById('moreZoomOut').onclick = () => viewer.decreaseScale();
        document.getElementById('moreZoomIn').onclick = () => viewer.increaseScale();
        document.getElementById('moreFit').onclick = () => {
            viewer.currentScaleValue = 'page-width';
            closeSheet();
        };
        document.getElementById('moreRotate').onclick = () => {
            rotate(viewer);
            closeSheet();
        };

        // Search mode: the top of the screen becomes the search field.
        document.getElementById('barFind').onclick = () => {
            setReading(false);
            setSearching(true);
            findInput.focus();
        };
        const closeSearch = () => {
            setSearching(false);
            findInput.value = '';
            findCount.textContent = '';
            search(eventBus, '', '', false);
        };
        document.getElementById('findClose').onclick = closeSearch;
        // Escape closes whatever is open over the pages: a sheet first, then search.
        document.addEventListener('keydown', event => {
            if (event.key !== 'Escape') {
                return;
            }
            if (!sheet.hidden) {
                event.preventDefault();
                closeSheet();
            } else if (!searchBar.hidden) {
                event.preventDefault();
                closeSearch();
            }
        });
        wireFindInput(findInput, eventBus);
        document.getElementById('findPrev').onclick = () => search(eventBus, findInput.value, 'again', true);
        document.getElementById('findNext').onclick = () => search(eventBus, findInput.value, 'again', false);
        const count = ({ matchesCount }) => {
            if (!findInput.value) {
                findCount.textContent = '';
            } else if (!matchesCount || !matchesCount.total) {
                findCount.textContent = 'No matches';
            } else {
                findCount.textContent = `${matchesCount.current} of ${matchesCount.total}`;
            }
        };
        eventBus.on('updatefindmatchescount', count);
        eventBus.on('updatefindcontrolstate', count);

        // Reading on hides the bars; going back up brings them back. The direction comes from the
        // reader's own gesture, never from the scroll position: a jump from Contents, Go to page or
        // Find moves the pages too, and so does the frame growing when the window's header hides.
        const reader = forward => {
            if (forward && !busy()) {
                setReading(true);
            } else if (!forward) {
                setReading(false);
            }
        };
        container.addEventListener('wheel', event => {
            if (!event.ctrlKey && Math.abs(event.deltaY) > 4) {
                reader(event.deltaY > 0);
            }
        }, { passive: true });
        let touchY = null;
        container.addEventListener('touchstart', event => {
            touchY = event.touches.length === 1 ? event.touches[0].clientY : null;
        }, { passive: true });
        container.addEventListener('touchmove', event => {
            if (touchY === null || event.touches.length !== 1) {
                return;
            }
            const moved = event.touches[0].clientY - touchY;
            // A finger moving up scrolls the pages on.
            if (moved < -12 || moved > 24) {
                reader(moved < 0);
                touchY = event.touches[0].clientY;
            }
        }, { passive: true });
        // The container takes focus (tabindex in viewer.html), so these reach it once it is clicked.
        container.addEventListener('keydown', event => {
            const space = event.key === ' ';
            if (['ArrowDown', 'PageDown'].includes(event.key) || (space && !event.shiftKey)) {
                reader(true);
            } else if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || (space && event.shiftKey)) {
                reader(false);
            }
        });
        container.addEventListener('scroll', () => {
            hint.hidden = true;
            body.classList.add('scrolling');
            clearTimeout(scrollTimer);
            scrollTimer = setTimeout(() => body.classList.remove('scrolling'), 1200);
        }, { passive: true });

        // A tap toggles the bars, a moment late so that a double-tap (zoom) does not toggle twice.
        container.addEventListener('click', () => {
            if (!body.classList.contains('compact') || busy() || !window.getSelection().isCollapsed) {
                return;
            }
            clearTimeout(tapTimer);
            tapTimer = setTimeout(() => {
                hint.hidden = true;
                setReading(!reading);
            }, 280);
        });
        container.addEventListener('dblclick', () => clearTimeout(tapTimer));

        const layout = () => {
            const compact = narrow.matches;
            body.classList.toggle('compact', compact);
            bar.hidden = !compact;
            pill.hidden = !compact;
            if (!compact) {
                setReading(false);
                closeSheet();
                setSearching(false);
            }
        };
        narrow.addEventListener('change', layout);
        layout();
        if (narrow.matches) {
            hint.hidden = false;
            setTimeout(() => { hint.hidden = true; }, 2500);
        }
    }

    function fail(error) {
        const message = error && error.name === 'InvalidPDFException'
            ? 'This file is not a valid PDF.'
            : `The PDF could not be shown: ${(error && error.message) || error}`;
        show(message, true);
    }

    // Security: an opaque origin cannot be compared, so the sender is checked by `event.source`.
    window.addEventListener('message', event => { // nosemgrep: javascript.browser.security.insufficient-postmessage-origin-validation.insufficient-postmessage-origin-validation
        if (event.source !== host || !event.data) {
            return;
        }
        const message = event.data;
        if (message.type === 'asset') {
            answer(message);
        } else if (message.type === 'scheme') {
            document.documentElement.classList.toggle('dark', message.dark === true);
        } else if (message.type === 'open' && !opened) {
            opened = true;
            open(message.code, message.data).catch(fail);
        }
    });

    send({ type: 'ready' });
})();
