import { buildMetricQueries, readMetricResults, SIZE_STORAGE_TYPES } from './cloudwatch-metrics';

describe('buildMetricQueries', () => {
    it('asks for every published storage type, because BucketSizeBytes has no AllStorageTypes', () => {
        const queries = buildMetricQueries('b1');
        const byteQueries = queries.filter(q => q.MetricStat.Metric.MetricName === 'BucketSizeBytes');
        expect(byteQueries.length).toBe(SIZE_STORAGE_TYPES.length);
        expect(SIZE_STORAGE_TYPES.length).toBe(23);
        expect(SIZE_STORAGE_TYPES).toContain('GlacierStorage');
        expect(SIZE_STORAGE_TYPES).toContain('DeepArchiveStorage');
        expect(SIZE_STORAGE_TYPES).toContain('ExpressOneZoneStorage');
    });

    it('asks for the object count exactly once, on its only valid dimension', () => {
        const counts = buildMetricQueries('b1').filter(q => q.MetricStat.Metric.MetricName === 'NumberOfObjects');
        expect(counts.length).toBe(1);
        expect(counts[0].MetricStat.Metric.Dimensions)
            .toContainEqual({ Name: 'StorageType', Value: 'AllStorageTypes' });
        expect(counts[0].Id).toBe('objectsAllStorageTypes');
    });

    it('names the bucket, the namespace, a daily period and the Average statistic', () => {
        const q = buildMetricQueries('b1')[0];
        expect(q.MetricStat.Metric.Namespace).toBe('AWS/S3');
        expect(q.MetricStat.Metric.Dimensions).toContainEqual({ Name: 'BucketName', Value: 'b1' });
        expect(q.MetricStat.Period).toBe(86400);
        expect(q.MetricStat.Stat).toBe('Average');
    });

    it('gives every query an id the response can be matched back on', () => {
        const ids = buildMetricQueries('b1').map(q => q.Id);
        expect(new Set(ids).size).toBe(ids.length);
        ids.forEach(id => expect(id).toMatch(/^[a-z][a-zA-Z0-9_]*$/));
    });
});

describe('readMetricResults', () => {
    const at = new Date('2026-09-26T00:00:00.000Z');
    const older = new Date('2026-09-24T00:00:00.000Z');

    it('sums whichever byte queries answered and reads the count directly', () => {
        const metrics = readMetricResults([
            { Id: 'bytesStandardStorage', Timestamps: [at], Values: [1000] },
            { Id: 'bytesGlacierStorage', Timestamps: [at], Values: [24] },
            { Id: 'objectsAllStorageTypes', Timestamps: [at], Values: [7] },
        ] as any, 'b1');
        expect(metrics).toEqual({ bucket: 'b1', bytes: 1024, objects: 7, reportedAt: at.toISOString() });
    });

    it('takes the newest datapoint per query', () => {
        const metrics = readMetricResults([
            { Id: 'bytesStandardStorage', Timestamps: [at, older], Values: [100, 50] },
            { Id: 'objectsAllStorageTypes', Timestamps: [older, at], Values: [1, 2] },
        ] as any, 'b1');
        expect(metrics.bytes).toBe(100);
        expect(metrics.objects).toBe(2);
        expect(metrics.reportedAt).toBe(at.toISOString());
    });

    it('answers undefined when nothing has a datapoint, so the caller can say so', () => {
        expect(readMetricResults([{ Id: 'bytesStandardStorage', Timestamps: [], Values: [] }] as any, 'b1')).toBeUndefined();
        expect(readMetricResults([], 'b1')).toBeUndefined();
    });

    // Half a reading is not a reading, and the server refuses the same two cases with its 409.
    it('answers undefined when bytes came back with no object count', () => {
        expect(readMetricResults([
            { Id: 'bytesStandardStorage', Timestamps: [at], Values: [1000] },
            { Id: 'objectsAllStorageTypes', Timestamps: [], Values: [] },
        ] as any, 'b1')).toBeUndefined();
    });

    it('answers undefined when the object count came back with no bytes', () => {
        expect(readMetricResults([
            { Id: 'bytesStandardStorage', Timestamps: [], Values: [] },
            { Id: 'objectsAllStorageTypes', Timestamps: [at], Values: [7] },
        ] as any, 'b1')).toBeUndefined();
    });
});
