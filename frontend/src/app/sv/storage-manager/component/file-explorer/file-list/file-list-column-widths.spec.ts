import { draggedColumnWidths, MIN_SQUEEZED_NAME_PX, naturalTableWidth, toColumnWidths } from './file-list-column-widths';

// Content widths in px, read out of the running two-pane Explorer against MiniStack,
// in DOM order [checkbox, name, size, lastModified]. The checkbox entry is its
// declared 3rem; the rest are the widest of the header and the rendered rows.
const SHORT_NAMES = [42, 108, 65, 119.4]; // file-000.txt
const MID_NAMES = [42, 205, 65, 119.4]; // quarterly-report-000-fy.txt
const LONG_NAMES = [42, 1607, 65, 119.4]; // a 150-character name

// The panes those readings were taken in: a 1024px and a 1920px viewport.
const NARROW_PANE = 679;
const WIDE_PANE = 1324;

const REM_PX = 14;

function percentIn(value: string): number {
    const match = /(-?[\d.]+)%/.exec(value);
    if (!match)
        throw new Error(`no percentage in "${value}"`);
    return parseFloat(match[1]);
}

/** What the declared width resolves to against a table of the given width. */
function resolvedPx(value: string, total: number): number {
    const offsetRem = /-\s*([\d.]+)rem/.exec(value);
    const offsetPx = offsetRem ? parseFloat(offsetRem[1]) * REM_PX : 0;
    return (percentIn(value) / 100) * total - offsetPx;
}

const sumOf = (w: {
    name: string;
    size: string;
    lastModified: string;
}) => percentIn(w.name) + percentIn(w.size) + percentIn(w.lastModified);

/** The width at which the columns hold `content` and no more. */
const natural = (content: number[]) => naturalTableWidth(content)!;

describe('toColumnWidths', () => {

    it('produces three percentages that sum to exactly 100', () => {
        expect(sumOf(toColumnWidths(SHORT_NAMES, WIDE_PANE)!)).toBeCloseTo(100, 3);
        expect(sumOf(toColumnWidths(LONG_NAMES, NARROW_PANE)!)).toBeCloseTo(100, 3);
    });

    // Size and Modified must come out the same in both panes, and the same from folder
    // to folder: content narrower than the floors does not narrow them.
    it('gives Size and Modified their floors at every pane width', () => {
        const wide = toColumnWidths(SHORT_NAMES, WIDE_PANE)!;
        const narrow = toColumnWidths(SHORT_NAMES, NARROW_PANE)!;

        expect(resolvedPx(wide.size, WIDE_PANE)).toBeCloseTo(90, 0);
        expect(resolvedPx(wide.lastModified, WIDE_PANE)).toBeCloseTo(130, 0);
        expect(resolvedPx(narrow.size, NARROW_PANE)).toBeCloseTo(90, 0);
        expect(resolvedPx(narrow.lastModified, NARROW_PANE)).toBeCloseTo(130, 0);
        expect(toColumnWidths([42, 108, 40, 100], WIDE_PANE)!.size).toBe(wide.size);
    });

    // "10/20/26, 6:09 P…": 119.4px of text in a column rounded to 119.
    it('rounds content wider than a floor up, never down', () => {
        const widths = toColumnWidths([42, 108, 96.2, 160.4], WIDE_PANE)!;

        expect(resolvedPx(widths.size, WIDE_PANE)).toBeCloseTo(97, 0);
        expect(resolvedPx(widths.lastModified, WIDE_PANE)).toBeCloseTo(161, 0);
    });

    // 240, not "MIN_NAME_PX": asserting against the constant under test passes for
    // any value of it. Same reason for every hard number below.
    it('holds Name to a legible width when the rows on screen carry short names', () => {
        const width = natural(SHORT_NAMES);
        const widths = toColumnWidths(SHORT_NAMES, width)!;

        expect(resolvedPx(widths.name, width)).toBeCloseTo(240, 0);
        expect(resolvedPx(widths.name, width)).toBeLessThan(300);
    });

    // The regime the old cap never reached: the residual sat below it.
    it('holds Name to the same width for mid-length names', () => {
        const width = natural(MID_NAMES);
        const widths = toColumnWidths(MID_NAMES, width)!;

        expect(resolvedPx(widths.name, width)).toBeCloseTo(240, 0);
        expect(resolvedPx(widths.name, width)).toBeLessThan(300);
    });

    // What a pane added beside this one leaves the list. 544 = two 42px gutters + 240 + 90 + 130.
    it('needs the width of the columns rather than the pane', () => {
        expect(natural(SHORT_NAMES)).toBe(544);
        expect(natural(SHORT_NAMES)).toBeLessThan(NARROW_PANE);
    });

    it('needs more for a long name', () => {
        expect(natural(LONG_NAMES)).toBe(84 + 1607 + 90 + 130);
    });

    // Wide Size and Modified beside a short name: at the width the content needs,
    // toColumnWidths must not cut the date to give Name room.
    it('leaves the metadata whole at the width the content needs', () => {
        const content = [42, 108, 97, 161];
        const width = natural(content);
        const widths = toColumnWidths(content, width)!;

        expect(resolvedPx(widths.size, width)).toBeCloseTo(97, 0);
        expect(resolvedPx(widths.lastModified, width)).toBeCloseTo(161, 0);
    });

    it('has no natural width for a measurement it cannot use', () => {
        expect(naturalTableWidth([42, 108, 65])).toBeNull();
        expect(naturalTableWidth([42, 108, 0, 119.4])).toBeNull();
    });

    // Name is content-sized upwards too, and takes whatever the metadata leaves where
    // the pane is narrower than the columns want.
    it('lets Name take the room a long name needs', () => {
        const widths = toColumnWidths(LONG_NAMES, WIDE_PANE)!;

        expect(resolvedPx(widths.name, WIDE_PANE)).toBeGreaterThan(950);
        // Still not at the metadata columns' expense.
        expect(resolvedPx(widths.size, WIDE_PANE)).toBeCloseTo(90, 0);
        expect(resolvedPx(widths.lastModified, WIDE_PANE)).toBeCloseTo(130, 0);
    });

    it('offsets the name column by the checkbox and action gutters', () => {
        expect(toColumnWidths(SHORT_NAMES, WIDE_PANE)!.name).toContain('- 6rem');
    });

    // The measured checkbox width is also the declared 3rem action width. If that
    // utility width differs from 42px, both copies land on Name and totals still hold.
    it('confines a utility-column mismatch to the name column', () => {
        const content = [50, 108, 65, 119.4];
        const width = natural(content);
        const widths = toColumnWidths(content, width)!;

        expect(sumOf(widths)).toBeCloseTo(100, 3);
        expect(resolvedPx(widths.size, width)).toBeCloseTo(90, 0);
        expect(resolvedPx(widths.lastModified, width)).toBeCloseTo(130, 0);
        // (2 * 50) - 6rem = 16px lands on Name.
        expect(resolvedPx(widths.name, width)).toBeCloseTo(256, 0);
    });

    it('serializes to four decimal places', () => {
        expect(toColumnWidths(SHORT_NAMES, WIDE_PANE)!.size).toMatch(/^\d+\.\d{4}%$/);
    });

    it('returns null when the header does not have four content cells', () => {
        expect(toColumnWidths([42, 108, 65], WIDE_PANE)).toBeNull();
        expect(toColumnWidths([42, 108, 65, 119.4, 42], WIDE_PANE)).toBeNull();
    });

    it('returns null when any column measures zero or less', () => {
        expect(toColumnWidths([42, 108, 0, 119.4], WIDE_PANE)).toBeNull();
        expect(toColumnWidths([42, 108, -5, 119.4], WIDE_PANE)).toBeNull();
    });

    it('returns null when the table has no measurable containing block', () => {
        expect(toColumnWidths(SHORT_NAMES, 0)).toBeNull();
    });

    // A pane too narrow for content widths all round: the metadata columns give way
    // rather than squeezing Name to nothing.
    it('keeps Name at its squeezed floor in a pane too narrow for the content widths', () => {
        const widths = toColumnWidths(SHORT_NAMES, 330)!;

        // The metadata widths are floored to whole pixels, which hands Name the remainder.
        expect(resolvedPx(widths.name, 330)).toBeGreaterThanOrEqual(MIN_SQUEEZED_NAME_PX);
        expect(resolvedPx(widths.name, 330)).toBeLessThan(MIN_SQUEEZED_NAME_PX + 2);
        expect(resolvedPx(widths.size, 330) + resolvedPx(widths.lastModified, 330))
            .toBeLessThan(90 + 130);
        expect(sumOf(widths)).toBeCloseTo(100, 3);
    });

    // A pane of two at 1280px. Name gives way, so the date is never cut.
    it('takes the squeeze out of Name while it has room above its squeezed floor', () => {
        const width = 440;
        const widths = toColumnWidths(MID_NAMES, width)!;

        expect(resolvedPx(widths.size, width)).toBeCloseTo(90, 0);
        expect(resolvedPx(widths.lastModified, width)).toBeCloseTo(130, 0);
        expect(resolvedPx(widths.name, width)).toBeCloseTo(width - 84 - 220, 0);
    });

    // A column whose content runs past its floor must not take the other below its own.
    it('keeps both floors when one column wants more than its floor', () => {
        // 360px of room: Name keeps 120, and Modified's 40px past its floor gets the 20 left.
        const width = 360 + 84;
        const widths = toColumnWidths([42, 300, 90, 170], width)!;

        expect(resolvedPx(widths.size, width)).toBeCloseTo(90, 0);
        expect(resolvedPx(widths.lastModified, width)).toBeCloseTo(150, 0);
        expect(resolvedPx(widths.name, width)).toBeGreaterThanOrEqual(MIN_SQUEEZED_NAME_PX - 1);
    });

    it('gives metadata its whole content while Name keeps its squeezed floor', () => {
        const width = 500;
        const widths = toColumnWidths([42, 300, 90, 170], width)!;

        expect(resolvedPx(widths.size, width)).toBeCloseTo(90, 0);
        expect(resolvedPx(widths.lastModified, width)).toBeCloseTo(170, 0);
    });

    // Whatever the room, the three columns account for all of it.
    it('fills a table wider than the columns want with Name', () => {
        const widths = toColumnWidths(SHORT_NAMES, NARROW_PANE)!;

        expect(resolvedPx(widths.name, NARROW_PANE) + resolvedPx(widths.size, NARROW_PANE)
            + resolvedPx(widths.lastModified, NARROW_PANE) + (6 * REM_PX)).toBeCloseTo(NARROW_PANE, 0);
    });
});

describe('draggedColumnWidths', () => {
    // [checkbox, Name, Size, Modified, actions], 600px in all.
    const HEADERS = [42, 276, 100, 140, 42];
    const px = (dragged: number, delta: number) => {
        const widths = draggedColumnWidths(HEADERS, dragged, delta)!;
        expect(sumOf(widths), 'the columns must fill the table').toBeCloseTo(100, 3);
        return [widths.name, widths.size, widths.lastModified].map(width => Math.round(resolvedPx(width, 600)));
    };

    it('hands the room freed to Modified, the last column', () => {
        expect(px(1, -60)).toEqual([216, 100, 200]);
        expect(px(2, -30)).toEqual([276, 70, 170]);
    });

    it('takes the room a wider Name needs from Modified and then Size, down to their floor', () => {
        expect(px(1, 50)).toEqual([326, 100, 90]);
        expect(px(1, 110)).toEqual([386, 82, 48]);
        expect(px(1, 900)).toEqual([420, 48, 48]);
    });

    it('trades Name for Modified at the last divider', () => {
        expect(px(3, 40)).toEqual([236, 100, 180]);
        expect(px(3, -40)).toEqual([316, 100, 100]);
    });

    it('stops a column at its floor', () => {
        expect(px(1, -900)).toEqual([48, 100, 368]);
    });

    it('leaves a header that is not a content column alone', () => {
        expect(draggedColumnWidths(HEADERS, 0, 20)).toBeNull();
        expect(draggedColumnWidths(HEADERS, -1, 20)).toBeNull();
    });
});
