'use strict';

/*
 * The Office viewer's page, run only in <iframe sandbox="allow-scripts"> with no network. The
 * parent (OfficeViewerComponent) posts the parsers' source and the file's bytes in one 'open'
 * message. Nothing in the file runs: cells are set as text, and docx-preview adds no scripts.
 */
(function () {
    const host = window.parent;
    let opened = false;

    /** The most of a sheet read. Rows past it are not parsed at all. */
    const MAX_ROWS = 50000;
    const MAX_COLUMNS = 100;
    const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];

    const status = document.getElementById('status');

    function send(message) {
        // Security: this page runs sandboxed with no origin, so the host cannot be named.
        host.postMessage(message, '*'); // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration
    }

    // The window closes on Escape, but hears no key pressed in here. On `window`, so whatever Escape
    // closes in the document first (a search, a selected cell) has marked it as handled by then.
    window.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) {
            send({ type: 'key', key: 'Escape' });
        }
    });

    function show(text, isError) {
        status.textContent = text;
        status.classList.toggle('error', !!isError);
        status.hidden = !text;
    }

    /** In order: docx-preview reads the JSZip global, SheetJS cptable. */
    async function loadScripts(sources) {
        for (const source of sources) {
            await new Promise((resolve, reject) => {
                const script = document.createElement('script');
                const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
                script.src = url;
                script.onload = () => { URL.revokeObjectURL(url); resolve(); };
                script.onerror = () => { URL.revokeObjectURL(url); reject(new Error('the viewer did not start')); };
                document.head.append(script);
            });
        }
    }

    /** A link never navigates the frame: one within the document scrolls, any other shows its address. */
    function decodedFragment(fragment) {
        try {
            return decodeURIComponent(fragment);
        } catch {
            return fragment;
        }
    }

    function keepLinksInside(root) {
        root.addEventListener('click', event => {
            const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
            if (!link) {
                return;
            }
            event.preventDefault();
            const href = link.getAttribute('href') || '';
            if (href.startsWith('#') && href.length > 1) {
                const name = decodedFragment(href.slice(1));
                const target = document.getElementById(name) || document.getElementsByName(name)[0];
                target?.scrollIntoView({ block: 'start' });
            }
        }, true);
        for (const link of root.querySelectorAll('a[href]')) {
            const href = link.getAttribute('href') || '';
            if (!href.startsWith('#')) {
                link.title = href;
                link.removeAttribute('target');
            }
        }
    }

    // ── Word ────────────────────────────────────────────────────────────────────

    async function showDocument(data) {
        // A password-protected Word file is an encrypted OLE container, not a zip.
        const head = new Uint8Array(data, 0, Math.min(4, data.byteLength));
        if (head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0) {
            throw new Error('the file is encrypted');
        }
        const container = document.getElementById('document');
        container.hidden = false;
        await window.docx.renderAsync(data, container, undefined, {
            className: 'docx',
            inWrapper: true,
            breakPages: true,
            ignoreLastRenderedPageBreak: true,
            renderHeaders: true,
            renderFooters: true,
            renderFootnotes: true,
            renderEndnotes: true,
            renderAltChunks: false,
            renderChanges: false,
            renderComments: false,
            useBase64URL: false,
            experimental: false,
        });
        keepLinksInside(container);
        zoomDocument(container);
    }

    /** The toolbar's zoom buttons call `apply`; Fit width shows only when given `fit`. */
    function wireZoom(apply, fit) {
        const label = document.getElementById('zoomLevel');
        let zoom = 1;
        const set = value => {
            zoom = Math.min(ZOOM_STEPS[ZOOM_STEPS.length - 1], Math.max(ZOOM_STEPS[0], value));
            apply(zoom);
            label.textContent = `${Math.round(zoom * 100)}%`;
        };
        document.getElementById('zoomIn').onclick = () =>
            set(ZOOM_STEPS.find(step => step > zoom + 0.001) ?? zoom);
        document.getElementById('zoomOut').onclick = () =>
            set([...ZOOM_STEPS].reverse().find(step => step < zoom - 0.001) ?? zoom);
        const fitButton = document.getElementById('fitWidth');
        fitButton.hidden = !fit;
        fitButton.onclick = fit ? () => fit(set) : null;
        document.getElementById('toolbar').hidden = false;
        return set;
    }

    /** Fit width matches the widest page to the frame. */
    function zoomDocument(container) {
        const wrapper = container.querySelector('.docx-wrapper') || container;
        const pageWidth = () => {
            let widest = 0;
            for (const page of wrapper.querySelectorAll('section.docx')) {
                widest = Math.max(widest, page.offsetWidth);
            }
            return widest;
        };
        // The wrapper's padding, both sides, stays in view at any zoom.
        const room = () => container.clientWidth - 40;
        const fit = set => {
            set(1);
            const width = pageWidth();
            if (width > 0 && room() > 0) {
                set(room() / width);
            }
        };
        const set = wireZoom(zoom => { wrapper.style.zoom = String(zoom); }, fit);
        // A page wider than the frame starts fitted; a narrower one at its own size.
        if (pageWidth() > room()) {
            fit(set);
        } else {
            set(1);
        }
    }

    // ── Spreadsheet ─────────────────────────────────────────────────────────────

    /** Sizes at 100%; zoom scales them all. */
    const FONT_SIZE = 13;
    const ROW_HEIGHT = 22;
    const ROW_HEADER_WIDTH = 48;
    /** Left plus right padding of a cell. */
    const CELL_PADDING = 12;
    /** Excel's default column width, in characters. */
    const DEFAULT_COLUMN_CHARACTERS = 8.43;
    /** Rows and columns drawn past each side of the view, so a scroll seldom meets an undrawn one. */
    const ROWS_BEYOND_VIEW = 30;
    const COLUMNS_BEYOND_VIEW = 6;
    /** The rows read to fit each column to its values. */
    const SAMPLE_ROWS = 200;
    const MIN_COLUMN_WIDTH = 24;
    const MAX_COLUMN_WIDTH = 600;
    /** A text column the file gives no width grows at most this wide; longer text runs over. */
    const MAX_FITTED_TEXT_WIDTH = 320;

    let measure;
    /** The width of `text` in the sheet's font at 100%. */
    function textWidth(text) {
        if (!measure) {
            measure = document.createElement('canvas').getContext('2d');
            measure.font = `${FONT_SIZE}px ${getComputedStyle(document.body).fontFamily}`;
        }
        return measure.measureText(text).width;
    }

    /** What a cell shows: its formatted value, or a formula the file saved no result for. */
    function cellText(value) {
        if (!value) {
            return '';
        }
        if (value.t === 'z') {
            return value.f ? `=${value.f}` : '';
        }
        return value.w ?? (value.v == null ? '' : String(value.v));
    }

    /** Numbers and dates, which a spreadsheet aligns right and never cuts. */
    function isNumber(value) {
        return value.t === 'n' || value.t === 'd';
    }

    function showWorkbook(data) {
        const XLSX = window.XLSX;
        // sheetRows stops reading past what is drawn. cellStyles reads column widths and hidden
        // rows and columns, and with cellFormula keeps a formula the file saved no result for.
        const book = XLSX.read(data, {
            type: 'array', sheetRows: MAX_ROWS, cellHTML: false, cellFormula: true, cellStyles: true, dense: true,
        });
        const sheets = book.SheetNames
            .map((name, index) => ({ name, index }))
            .filter(({ index }) => !(book.Workbook?.Sheets?.[index]?.Hidden));
        if (!sheets.length) {
            throw new Error('the workbook has no sheets to show');
        }
        const models = new Map();
        let view = null;
        let zoom = 1;
        wireZoom(value => {
            zoom = value;
            view?.setZoom(value);
        })(1);
        document.getElementById('cellBar').hidden = false;
        const find = wireFind(() => view);
        // A larger window shows rows and columns that were not drawn.
        new ResizeObserver(() => view?.followSize()).observe(document.getElementById('sheet'));

        const tabs = document.getElementById('sheetTabs');
        const buttons = sheets.map(({ name }, position) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.setAttribute('role', 'tab');
            button.textContent = name;
            button.title = name;
            button.onclick = () => pick(position);
            tabs.append(button);
            return button;
        });
        tabs.hidden = sheets.length < 2;

        const pick = position => {
            buttons.forEach((button, index) => {
                const selected = index === position;
                button.classList.toggle('selected', selected);
                button.setAttribute('aria-selected', String(selected));
                button.tabIndex = selected ? 0 : -1;
            });
            const name = sheets[position].name;
            if (!models.has(name)) {
                models.set(name, sheetModel(XLSX, book.Sheets[name]));
            }
            view = drawSheet(XLSX, models.get(name), zoom);
            find.refresh();
        };
        // Only the selected tab takes focus, so the arrows move between sheets.
        tabs.onkeydown = event => {
            const from = buttons.indexOf(document.activeElement);
            const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
            const to = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
                : step && from >= 0 ? (from + step + buttons.length) % buttons.length : -1;
            if (to < 0) {
                return;
            }
            event.preventDefault();
            pick(to);
            buttons[to].focus();
        };
        pick(0);
        return sheets.length;
    }

    /** The find field: Enter and the arrows step through the cells that hold its text. */
    function wireFind(currentView) {
        const input = document.getElementById('findInput');
        const count = document.getElementById('findCount');
        let found = [];
        let at = -1;
        let typing = 0;

        const label = () => {
            count.textContent = !input.value ? ''
                : !found.length ? 'No matches'
                    : at < 0 ? `${found.length.toLocaleString()} found`
                        : `${(at + 1).toLocaleString()} of ${found.length.toLocaleString()}`;
        };
        const search = () => {
            found = currentView()?.find(input.value) ?? [];
            at = -1;
            label();
        };
        // The first step goes from the selected cell: on from it, or back from it.
        const go = (step, including = false) => {
            const view = currentView();
            if (!found.length || !view) {
                return;
            }
            if (at < 0 || including) {
                const here = view.selected() || { p: 0, q: -1 };
                const order = ({ p, q }) => p * 1e6 + q;
                const start = order(here) + (including ? 0 : step);
                at = step > 0
                    ? found.findIndex(match => order(match) >= start)
                    : found.findLastIndex(match => order(match) <= start);
                if (at < 0) {
                    at = step > 0 ? 0 : found.length - 1;
                }
            } else {
                at = (at + step + found.length) % found.length;
            }
            view.show(found[at]);
            label();
        };

        input.oninput = () => {
            clearTimeout(typing);
            typing = setTimeout(() => {
                search();
                go(1, true);
            }, 200);
        };
        input.onkeydown = event => {
            if (event.key === 'Enter') {
                event.preventDefault();
                go(event.shiftKey ? -1 : 1);
            } else if (event.key === 'Escape' && input.value) {
                event.preventDefault();
                input.value = '';
                search();
                document.getElementById('sheet').focus();
            }
        };
        document.getElementById('findNext').onclick = () => go(1);
        document.getElementById('findPrevious').onclick = () => go(-1);
        document.addEventListener('keydown', event => {
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
                event.preventDefault();
                input.focus();
                input.select();
            }
        });
        document.getElementById('find').hidden = false;
        return {
            /** A new sheet: its own cells are counted, and nothing is selected yet. */
            refresh: () => {
                if (input.value) {
                    search();
                }
            },
        };
    }

    /** Each listed index's place in the list, or -1 where it is left out. */
    function placesOf(list, last) {
        const places = new Int32Array(last + 1).fill(-1);
        list.forEach((index, place) => { places[index] = place; });
        return places;
    }

    /** The first and last place drawn between two indexes, or null when none is. */
    function drawnBetween(places, from, to) {
        let first = -1;
        let last = -1;
        for (let index = from; index <= to; index++) {
            if (places[index] >= 0) {
                first = first < 0 ? places[index] : first;
                last = places[index];
            }
        }
        return first < 0 ? null : { first, last };
    }

    /**
     * A sheet as drawn. Rows and columns are counted by place: the n-th row or column drawn,
     * hidden ones left out. `rows` and `columns` give each place's index in the sheet.
     */
    function sheetModel(XLSX, sheet) {
        const ref = sheet && sheet['!ref'];
        if (!ref) {
            return null;
        }
        const range = XLSX.utils.decode_range(ref);
        const lastRow = Math.min(range.e.r, MAX_ROWS - 1);
        const lastColumn = Math.min(range.e.c, MAX_COLUMNS - 1);
        const rowInfo = sheet['!rows'] || [];
        const columnInfo = sheet['!cols'] || [];
        const rows = [];
        for (let r = 0; r <= lastRow; r++) {
            if (!rowInfo[r]?.hidden) {
                rows.push(r);
            }
        }
        const columns = [];
        for (let c = 0; c <= lastColumn; c++) {
            if (!columnInfo[c]?.hidden) {
                columns.push(c);
            }
        }
        const data = sheet['!data'] || [];
        const rowPlaces = placesOf(rows, lastRow);
        const columnPlaces = placesOf(columns, lastColumn);
        const width = columns.length;

        // Each merge is listed under every row it covers; a row holds few, if any.
        const spans = [];
        const spansByRow = new Map();
        for (const merge of sheet['!merges'] || []) {
            const down = drawnBetween(rowPlaces, merge.s.r, Math.min(merge.e.r, lastRow));
            const across = drawnBetween(columnPlaces, merge.s.c, Math.min(merge.e.c, lastColumn));
            if (!down || !across) {
                continue;
            }
            const span = {
                top: down.first, bottom: down.last, left: across.first, right: across.last,
                value: data[merge.s.r]?.[merge.s.c],
            };
            spans.push(span);
            for (let p = span.top; p <= span.bottom; p++) {
                const listed = spansByRow.get(p);
                if (listed) {
                    listed.push(span);
                } else {
                    spansByRow.set(p, [span]);
                }
            }
        }

        const model = {
            rows, columns, data, rowPlaces, columnPlaces, spans,
            notice: leftOut(XLSX, sheet, ref, lastRow, lastColumn, rows.length, columns.length),
            key: (p, q) => p * width + q,
            /** The merge that covers a place, if any. */
            merge: (p, q) => spansByRow.get(p)?.find(span => span.left <= q && q <= span.right),
            /** The value shown at a place; none where a merge covers it but does not start. */
            value: (p, q) => {
                const merge = model.merge(p, q);
                if (merge) {
                    return merge.top === p && merge.left === q ? merge.value : undefined;
                }
                return data[rows[p]]?.[columns[q]];
            },
            widths: [],
            /** Where each column starts at 100%, after the row numbers; one more for the end. */
            starts: [],
            /** Whether a number cell's text is wider than its cell, by `key`, filled as drawn. */
            tooWide: new Map(),
        };

        // A column takes the file's width, or fits its text when the file gives none, and is
        // always wide enough for its numbers.
        const digit = textWidth('0');
        const sample = Math.min(rows.length, SAMPLE_ROWS);
        model.widths = columns.map((c, q) => {
            const info = columnInfo[c];
            const characters = info && (info.wch ?? info.width);
            let numbers = 0;
            let text = 0;
            for (let p = 0; p < sample; p++) {
                const value = model.merge(p, q) ? undefined : model.value(p, q);
                if (value) {
                    const measured = textWidth(cellText(value));
                    if (isNumber(value)) {
                        numbers = Math.max(numbers, measured);
                    } else {
                        text = Math.max(text, measured);
                    }
                }
            }
            const wanted = characters
                ? characters * digit + CELL_PADDING
                : Math.max(DEFAULT_COLUMN_CHARACTERS * digit + CELL_PADDING, Math.min(text + CELL_PADDING, MAX_FITTED_TEXT_WIDTH));
            const fitted = Math.max(wanted, numbers + CELL_PADDING + 2);
            return Math.round(Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, fitted)));
        });
        let start = 0;
        for (const columnWidth of model.widths) {
            model.starts.push(start);
            start += columnWidth;
        }
        model.starts.push(start);
        return model;
    }

    /** "1 hidden row", "2 hidden columns". */
    function counted(count, noun) {
        return `${count.toLocaleString()} ${noun}${count === 1 ? '' : 's'}`;
    }

    /** What the notice under the sheet says about rows and columns left out. */
    function leftOut(XLSX, sheet, ref, lastRow, lastColumn, shownRows, shownColumns) {
        const full = XLSX.utils.decode_range(sheet['!fullref'] || ref);
        const cut = [];
        if (full.e.r > lastRow) {
            cut.push(`the first ${(lastRow + 1).toLocaleString()} of ${(full.e.r + 1).toLocaleString()} rows`);
        }
        if (full.e.c > lastColumn) {
            cut.push(`columns A–${XLSX.utils.encode_col(lastColumn)} of A–${XLSX.utils.encode_col(full.e.c)}`);
        }
        const hiddenRows = lastRow + 1 - shownRows;
        const hiddenColumns = lastColumn + 1 - shownColumns;
        const hidden = [
            hiddenRows ? counted(hiddenRows, 'hidden row') : '',
            hiddenColumns ? counted(hiddenColumns, 'hidden column') : '',
        ].filter(Boolean);
        return [
            cut.length ? `Showing ${cut.join(' and ')}. Download the file to see all of it.` : '',
            hidden.length ? `${hidden.join(' and ')} ${hiddenRows + hiddenColumns === 1 ? 'is' : 'are'} not shown.` : '',
        ].filter(Boolean).join(' ');
    }

    function drawSheet(XLSX, model, zoom) {
        const container = document.getElementById('sheet');
        const notice = document.getElementById('notice');
        container.hidden = false;
        container.replaceChildren();
        container.scrollTo(0, 0);
        container.onclick = null;
        container.onkeydown = null;
        container.onscroll = null;
        showCell(XLSX, null);

        if (!model) {
            notice.hidden = true;
            const empty = document.createElement('p');
            empty.className = 'empty';
            empty.textContent = 'This sheet is empty.';
            container.append(empty);
            return null;
        }
        notice.textContent = model.notice;
        notice.hidden = !model.notice;

        const { rows, columns, starts } = model;
        let selected = null;
        let matches = new Set();
        let table = null;
        let rowHeight = 0;
        let headerHeight = 0;
        // Only the rows and columns near the view are drawn; spacers hold the place of the rest.
        const drawn = { from: 0, to: 0, left: 0, right: 0 };
        let pending = 0;

        const cellAt = (p, q) => container.querySelector(`td[data-p="${p}"][data-q="${q}"]`);
        const drawRows = (first, last, left, right) => {
            drawn.from = Math.max(0, first);
            drawn.to = Math.min(rows.length, last);
            drawn.left = Math.max(0, left);
            drawn.right = Math.min(columns.length, right);
            const body = document.createElement('tbody');
            body.append(spacer(drawn.from * rowHeight, columns.length));
            for (let p = drawn.from; p < drawn.to; p++) {
                body.append(sheetRow(model, p, zoom, drawn, matches));
            }
            body.append(spacer((rows.length - drawn.to) * rowHeight, columns.length));
            table.tBodies[0].replaceWith(body);
            if (selected) {
                cellAt(selected.p, selected.q)?.classList.add('selected');
            }
        };
        const followScroll = force => {
            const top = Math.floor((container.scrollTop - headerHeight) / rowHeight);
            const bottom = Math.ceil((container.scrollTop + container.clientHeight) / rowHeight);
            // Past the sticky row numbers, the view begins `scrollLeft` into the columns.
            const edge = container.scrollLeft / zoom;
            let left = 0;
            while (left < columns.length - 1 && starts[left + 1] <= edge) {
                left++;
            }
            let right = left;
            while (right < columns.length && ROW_HEADER_WIDTH + starts[right] < (container.scrollLeft + container.clientWidth) / zoom) {
                right++;
            }
            if (force || top < drawn.from || bottom > drawn.to || left < drawn.left || right > drawn.right) {
                drawRows(top - ROWS_BEYOND_VIEW, bottom + ROWS_BEYOND_VIEW,
                    left - COLUMNS_BEYOND_VIEW, right + COLUMNS_BEYOND_VIEW);
            }
        };
        // Builds the table at the current zoom; `followScroll(true)` then fills it.
        const draw = () => {
            table = sheetTable(XLSX, model, zoom);
            container.replaceChildren(table);
            // Rows are all one height, so the first one drawn measures the rest.
            rowHeight = Math.round(ROW_HEIGHT * zoom);
            drawRows(0, 1, 0, 1);
            headerHeight = table.tHead.rows[0].offsetHeight;
            rowHeight = table.querySelector('tr[data-p]')?.offsetHeight || headerHeight;
        };
        const select = (p, q) => {
            const merge = model.merge(p, q);
            selected = merge ? { p: merge.top, q: merge.left } : { p, q };
            container.querySelector('td.selected')?.classList.remove('selected');
            cellAt(selected.p, selected.q)?.classList.add('selected');
            showCell(XLSX, { r: rows[selected.p], c: columns[selected.q] }, model.value(selected.p, selected.q));
        };
        // The cell clear of the sticky column letters and row numbers.
        const reveal = ({ p, q }) => {
            const top = headerHeight + p * rowHeight;
            if (top - headerHeight < container.scrollTop) {
                container.scrollTop = top - headerHeight;
            } else if (top + rowHeight > container.scrollTop + container.clientHeight) {
                container.scrollTop = top + rowHeight - container.clientHeight;
            }
            const left = starts[q] * zoom;
            const right = (ROW_HEADER_WIDTH + starts[q + 1]) * zoom;
            if (left < container.scrollLeft) {
                container.scrollLeft = left;
            } else if (right > container.scrollLeft + container.clientWidth) {
                container.scrollLeft = right - container.clientWidth;
            }
            followScroll(false);
        };

        container.onscroll = () => {
            if (!pending) {
                pending = requestAnimationFrame(() => {
                    pending = 0;
                    followScroll(false);
                });
            }
        };
        container.onclick = event => {
            const cell = event.target instanceof Element ? event.target.closest('td[data-q]') : null;
            if (cell) {
                select(Number(cell.dataset.p), Number(cell.dataset.q));
            }
        };
        // Once a cell is selected the arrows move it, as in a spreadsheet; before, they scroll.
        container.onkeydown = event => {
            if (!selected) {
                return;
            }
            if (event.key === 'Escape') {
                event.preventDefault();
                selected = null;
                container.querySelector('td.selected')?.classList.remove('selected');
                showCell(XLSX, null);
                return;
            }
            const step = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[event.key];
            if (!step) {
                return;
            }
            event.preventDefault();
            const merge = model.merge(selected.p, selected.q);
            const p = step[0] > 0 ? (merge ? merge.bottom : selected.p) + 1 : selected.p + step[0];
            const q = step[1] > 0 ? (merge ? merge.right : selected.q) + 1 : selected.q + step[1];
            select(Math.min(rows.length - 1, Math.max(0, p)), Math.min(columns.length - 1, Math.max(0, q)));
            reveal(selected);
        };

        draw();
        followScroll(true);
        return {
            setZoom: value => {
                const down = container.scrollTop / Math.max(1, container.scrollHeight);
                const across = container.scrollLeft / Math.max(1, container.scrollWidth);
                zoom = value;
                draw();
                container.scrollTop = down * container.scrollHeight;
                container.scrollLeft = across * container.scrollWidth;
                followScroll(true);
            },
            /** Marks the cells that hold `needle` and answers them in order, row by row. */
            find: needle => {
                const found = needle ? findInSheet(model, needle) : [];
                matches = new Set(found.map(({ p, q }) => model.key(p, q)));
                followScroll(true);
                return found;
            },
            followSize: () => followScroll(false),
            show: ({ p, q }) => {
                select(p, q);
                reveal(selected);
            },
            selected: () => selected,
        };
    }

    /** A row with no cells that holds the place of rows not drawn. */
    function spacer(height, columns) {
        const row = document.createElement('tr');
        row.className = 'spacer';
        row.setAttribute('aria-hidden', 'true');
        const cell = row.insertCell();
        cell.colSpan = columns + 1;
        cell.style.height = `${height}px`;
        row.hidden = height <= 0;
        return row;
    }

    /** Every cell whose shown text holds `needle`, any case, row by row. */
    function findInSheet(model, needle) {
        const wanted = needle.toLocaleLowerCase();
        const holds = value => value && cellText(value).toLocaleLowerCase().includes(wanted);
        const found = model.spans.filter(span => holds(span.value)).map(span => ({ p: span.top, q: span.left }));
        // Only the cells the file holds are read, not every place.
        model.data.forEach((cells, r) => {
            const p = model.rowPlaces[r] ?? -1;
            if (p < 0) {
                return;
            }
            cells.forEach((value, c) => {
                const q = model.columnPlaces[c] ?? -1;
                if (q >= 0 && !model.merge(p, q) && holds(value)) {
                    found.push({ p, q });
                }
            });
        });
        return found.sort((one, other) => one.p - other.p || one.q - other.q);
    }

    /** The bar above the sheet: the selected cell's address and all of its value or formula. */
    function showCell(XLSX, address, value) {
        const name = document.getElementById('cellAddress');
        const content = document.getElementById('cellContent');
        name.textContent = address ? XLSX.utils.encode_cell(address) : '';
        content.classList.toggle('placeholder', !address);
        content.textContent = !address ? 'Select a cell to see all of it.'
            : value?.f ? `=${value.f}` : cellText(value);
    }

    /** The table with its column letters and an empty body, which `drawRows` fills. */
    function sheetTable(XLSX, model, zoom) {
        const { columns, widths } = model;
        const table = document.createElement('table');
        table.style.fontSize = `${FONT_SIZE * zoom}px`;
        table.style.setProperty('--row-height', `${Math.round(ROW_HEIGHT * zoom)}px`);
        table.style.setProperty('--cell-padding', `${(CELL_PADDING / 2) * zoom}px`);
        const colgroup = document.createElement('colgroup');
        // A fixed layout honours column widths only on a table with a width.
        let tableWidth = 0;
        for (const width of [ROW_HEADER_WIDTH, ...widths]) {
            const col = document.createElement('col');
            col.style.width = `${width * zoom}px`;
            colgroup.append(col);
            tableWidth += width * zoom;
        }
        table.style.width = `${tableWidth}px`;
        table.append(colgroup);

        const head = table.createTHead().insertRow();
        head.append(document.createElement('th'));
        for (const c of columns) {
            const th = document.createElement('th');
            th.scope = 'col';
            th.textContent = XLSX.utils.encode_col(c);
            head.append(th);
        }
        table.createTBody();
        return table;
    }

    /** A cell with no content that holds the place of columns not drawn. */
    function gap(row, columns) {
        if (columns > 0) {
            const cell = row.insertCell();
            cell.className = 'gap';
            cell.colSpan = columns;
        }
    }

    /** Text that runs over the empty cells to its right, as in a spreadsheet. */
    function spills(value) {
        return !!value && !isNumber(value) && !['b', 'e', 'z'].includes(value.t);
    }

    /** A span that draws `text` across `width` (at 100%), starting `before` left of its cell. */
    function spillInto(cell, text, width, before, zoom) {
        const spill = document.createElement('span');
        spill.className = 'spill';
        spill.style.width = `${(width - CELL_PADDING) * zoom}px`;
        spill.style.marginLeft = `${-before * zoom}px`;
        spill.textContent = text;
        cell.classList.add('spills');
        cell.append(spill);
    }

    /**
     * Row `p` within the rows and columns `drawn`. A merge that starts above or left of them is
     * drawn from their first row or column, and so is text that runs over into them.
     */
    function sheetRow(model, p, zoom, drawn, matches) {
        const { rows, columns, widths, starts } = model;
        const row = document.createElement('tr');
        row.dataset.p = String(p);
        const header = document.createElement('th');
        header.scope = 'row';
        header.textContent = String(rows[p] + 1);
        row.append(header);
        gap(row, drawn.left);
        const isEmpty = q => !model.merge(p, q) && !cellText(model.value(p, q));
        /** The width text at `q` may take: its own cell and the empty ones after it. */
        const runOver = q => {
            let next = q + 1;
            while (next < columns.length && isEmpty(next)) {
                next++;
            }
            return starts[next] - starts[q];
        };
        let from = drawn.left - 1;
        while (from >= 0 && isEmpty(from)) {
            from--;
        }
        const before = from >= 0 && !model.merge(p, from) && spills(model.value(p, from))
            && starts[from] + runOver(from) > starts[drawn.left] ? from : -1;
        for (let q = drawn.left; q < drawn.right; q++) {
            const merge = model.merge(p, q);
            if (merge && (Math.max(merge.top, drawn.from) !== p || Math.max(merge.left, drawn.left) !== q)) {
                continue;
            }
            const cell = row.insertCell();
            const top = merge ? merge.top : p;
            const left = merge ? merge.left : q;
            cell.dataset.p = String(top);
            cell.dataset.q = String(left);
            let room = widths[q];
            if (merge) {
                cell.rowSpan = Math.min(merge.bottom, drawn.to - 1) - p + 1;
                cell.colSpan = Math.min(merge.right, drawn.right - 1) - q + 1;
                room = starts[merge.right + 1] - starts[merge.left];
            }
            if (matches.has(model.key(top, left))) {
                cell.classList.add('match');
            }
            const value = model.value(top, left);
            if (q === drawn.left && before >= 0) {
                spillInto(cell, cellText(model.value(p, before)), runOver(before), starts[q] - starts[before], zoom);
                continue;
            }
            if (!value) {
                continue;
            }
            // Text, never HTML.
            const text = cellText(value);
            if (value.t === 'z') {
                if (value.f) {
                    cell.textContent = text;
                    cell.classList.add('formula');
                    cell.title = 'Not calculated in this file';
                }
                continue;
            }
            if (isNumber(value)) {
                // A number is never cut: one that does not fit shows as ####, as in Excel.
                cell.classList.add('number');
                const key = model.key(top, left);
                if (!model.tooWide.has(key)) {
                    model.tooWide.set(key, textWidth(text) > room - CELL_PADDING + 0.5);
                }
                cell.textContent = model.tooWide.get(key) ? '####' : text;
                continue;
            }
            if (value.t === 'b') {
                cell.classList.add('logical');
            } else if (value.t === 'e') {
                cell.classList.add('error');
            } else if (!merge) {
                room = runOver(q);
                if (room > widths[q]) {
                    spillInto(cell, text, room, 0, zoom);
                    continue;
                }
            }
            cell.textContent = text;
        }
        gap(row, model.columns.length - drawn.right);
        return row;
    }

    // ── Opening ─────────────────────────────────────────────────────────────────

    async function open(format, code, data) {
        await loadScripts(code);
        show('Drawing…');
        if (format === 'word') {
            await showDocument(data);
            show('');
            send({ type: 'shown' });
        } else if (format === 'spreadsheet') {
            const sheets = showWorkbook(data);
            show('');
            send({ type: 'shown', sheets });
        } else {
            throw new Error('this kind of file is not shown here');
        }
    }

    function fail(error) {
        const reason = (error && error.message) || String(error);
        const message = /password|encrypt/i.test(reason)
            ? 'This file is protected with a password, so it cannot be shown here. Download it to open it.'
            : `This file could not be shown: ${reason}`;
        document.getElementById('document').hidden = true;
        document.getElementById('sheet').hidden = true;
        document.getElementById('toolbar').hidden = true;
        document.getElementById('sheetTabs').hidden = true;
        document.getElementById('notice').hidden = true;
        show(message, true);
        send({ type: 'failed' });
    }

    // Security: an opaque origin cannot be compared, so the sender is checked by `event.source`.
    window.addEventListener('message', event => { // nosemgrep: javascript.browser.security.insufficient-postmessage-origin-validation.insufficient-postmessage-origin-validation
        if (event.source !== host || !event.data) {
            return;
        }
        const message = event.data;
        if (message.type === 'scheme') {
            document.documentElement.classList.toggle('dark', message.dark === true);
        } else if (message.type === 'open' && !opened && Array.isArray(message.code)
            && message.data instanceof ArrayBuffer) {
            opened = true;
            open(message.format, message.code, message.data).catch(fail);
        }
    });

    send({ type: 'ready' });
})();
