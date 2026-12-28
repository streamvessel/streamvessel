export interface Band {
    top: number;
    bottom: number;
}

/** How far to scroll so a row sits fully inside the band; 0 when it already does. */
export function revealDelta(row: Band, view: Band): number {
    if (row.top < view.top) {
        return row.top - view.top;
    }
    if (row.bottom > view.bottom) {
        return row.bottom - view.bottom;
    }
    return 0;
}

/** The part of a scroll container rows show in, below a sticky header or frozen row. */
export function visibleBand(container: HTMLElement): Band {
    const box = container.getBoundingClientRect();
    const clientTop = box.top + container.clientTop;
    let top = clientTop;
    // PrimeNG 21 marks every tbody of a table with a frozen row as frozen; the frozen one
    // is the tbody straight after the header.
    container.querySelectorAll<HTMLElement>('thead, thead + tbody.p-datatable-frozen-tbody').forEach(el => {
        top = Math.max(top, el.getBoundingClientRect().bottom);
    });
    return { top, bottom: clientTop + container.clientHeight };
}
