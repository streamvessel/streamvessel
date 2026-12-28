import {
    MAX_MULTIPART_BYTES,
    MAX_PARTS,
    MAX_SINGLE_PUT_BYTES,
    MIN_PART_BYTES,
    MULTIPART_THRESHOLD_BYTES,
    partNumberWindows,
    planParts,
    sliceRange,
} from './multipart-plan';

const GIB = 1024 ** 3;
const TIB = 1024 ** 4;

describe('multipart-plan', () => {
    it('pins the S3 ceilings', () => {
        expect(MAX_SINGLE_PUT_BYTES).toBe(5 * GIB);
        expect(MAX_MULTIPART_BYTES).toBe(5 * TIB);
        expect(MIN_PART_BYTES).toBe(32 * 1024 * 1024);
        expect(MAX_PARTS).toBe(10_000);
    });

    it('goes multipart at the part size, so a multipart upload always has at least two parts', () => {
        expect(MULTIPART_THRESHOLD_BYTES).toBe(MIN_PART_BYTES);
        expect(planParts(MULTIPART_THRESHOLD_BYTES + 1).count).toBeGreaterThanOrEqual(2);
    });

    // A tune-down below MIN_PART_BYTES would make "multipart" mean a single part with nothing to
    // retry; above MAX_SINGLE_PUT_BYTES it would be unreachable.
    it('keeps the threshold inside the bounds that make it meaningful', () => {
        expect(MULTIPART_THRESHOLD_BYTES).toBeGreaterThanOrEqual(MIN_PART_BYTES);
        expect(MULTIPART_THRESHOLD_BYTES).toBeLessThanOrEqual(MAX_SINGLE_PUT_BYTES);
    });

    it('uses the default part size just above the 5 GiB single-PUT cap', () => {
        expect(planParts(MAX_SINGLE_PUT_BYTES + 1)).toEqual({ partSize: MIN_PART_BYTES, count: 161 });
    });

    // 10_000 * 32 MiB is exactly 312.5 GiB — the last size the default part size covers.
    it('still uses the default part size at exactly 10,000 parts', () => {
        expect(planParts(MAX_PARTS * MIN_PART_BYTES))
            .toEqual({ partSize: MIN_PART_BYTES, count: MAX_PARTS });
    });

    it('widens the part size one byte past that, rather than exceeding 10,000 parts', () => {
        const plan = planParts(MAX_PARTS * MIN_PART_BYTES + 1);
        expect(plan.partSize).toBeGreaterThan(MIN_PART_BYTES);
        expect(plan.count).toBeLessThanOrEqual(MAX_PARTS);
    });

    it('stays within every S3 limit at the 5 TiB object ceiling', () => {
        const plan = planParts(MAX_MULTIPART_BYTES);
        expect(plan.partSize).toBe(525 * 1024 * 1024);
        expect(plan.count).toBe(9987);
        expect(plan.count).toBeLessThanOrEqual(MAX_PARTS);
        expect(plan.partSize).toBeLessThanOrEqual(5 * GIB);
    });

    it('rounds the widened part size up to a whole MiB', () => {
        const plan = planParts(MAX_MULTIPART_BYTES);
        expect(plan.partSize % (1024 * 1024)).toBe(0);
    });

    it('slices part 1 from zero and clamps the final part to the file size', () => {
        const size = MAX_SINGLE_PUT_BYTES + 1;
        const { partSize, count } = planParts(size);
        expect(sliceRange(1, partSize, size)).toEqual({ start: 0, end: partSize });
        expect(sliceRange(count, partSize, size).end).toBe(size);
    });
});

describe('partNumberWindows', () => {
    it('returns one window when the count fits', () => {
        expect(partNumberWindows(3)).toEqual([[1, 2, 3]]);
    });

    it('splits 101 parts into 100 and 1, never exceeding the presign cap', () => {
        const windows = partNumberWindows(101);
        expect(windows.length).toBe(2);
        expect(windows[0].length).toBe(100);
        expect(windows[1]).toEqual([101]);
    });

    it('numbers windows contiguously from 1', () => {
        const flat = partNumberWindows(250).flat();
        expect(flat.length).toBe(250);
        expect(flat[0]).toBe(1);
        expect(flat[249]).toBe(250);
    });
});
