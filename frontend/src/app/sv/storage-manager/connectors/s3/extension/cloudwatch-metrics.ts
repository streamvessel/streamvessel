import type { MetricDataQuery, MetricDataResult } from '@aws-sdk/client-cloudwatch';
import { BucketMetrics } from '../../../service/dto/bucket-size';

/**
 * Every storage class `BucketSizeBytes` can be published under. `BucketSizeBytes` has no
 * `AllStorageTypes` value — unlike `NumberOfObjects` — so the total is a sum over this list,
 * queried one dimension value at a time.
 *
 * Copied verbatim from the server's `BucketMetricsService.STORAGE_TYPES`, which is canonical:
 * membership matters, order does not. Do not invent, reorder-with-intent, or extend this list
 * here — the two sides reporting different totals for one bucket is the failure this rule
 * prevents.
 */
export const SIZE_STORAGE_TYPES: readonly string[] = [
    'StandardStorage', 'IntelligentTieringFAStorage', 'IntelligentTieringIAStorage',
    'IntelligentTieringAAStorage', 'IntelligentTieringAIAStorage', 'IntelligentTieringDAAStorage',
    'StandardIAStorage', 'StandardIASizeOverhead', 'StandardIAObjectOverhead', 'OneZoneIAStorage',
    'OneZoneIASizeOverhead', 'OneZoneIAObjectOverhead', 'ReducedRedundancyStorage',
    'GlacierInstantRetrievalStorage', 'GlacierStorage', 'GlacierStagingStorage', 'GlacierObjectOverhead',
    'GlacierS3ObjectOverhead', 'DeepArchiveStorage', 'DeepArchiveObjectOverhead',
    'DeepArchiveS3ObjectOverhead', 'DeepArchiveStagingStorage', 'ExpressOneZoneStorage',
];

/** Daily metrics, delivered 24-48h late with an occasional missed day: a narrower window would
 *  read a healthy bucket as unpublished on an unlucky day. */
export const METRICS_WINDOW_DAYS = 7;

const NAMESPACE = 'AWS/S3';
const PERIOD_SECONDS = 86_400;

/** A `MetricDataQuery` id may not start with a digit or contain anything but word characters,
 *  so the storage type name (already `[A-Za-z]+`) is usable as-is once prefixed. */
function bytesQuery(bucket: string, storageType: string): MetricDataQuery {
    return {
        Id: `bytes${storageType}`,
        MetricStat: {
            Metric: {
                Namespace: NAMESPACE,
                MetricName: 'BucketSizeBytes',
                Dimensions: [
                    { Name: 'BucketName', Value: bucket },
                    { Name: 'StorageType', Value: storageType },
                ],
            },
            Period: PERIOD_SECONDS,
            Stat: 'Average',
        },
    };
}

/**
 * `NumberOfObjects` takes `AllStorageTypes` as its only valid `StorageType` dimension value, so
 * this is asked exactly once — never per storage type, which `BucketSizeBytes` needs but this
 * metric does not publish under.
 */
function objectCountQuery(bucket: string): MetricDataQuery {
    return {
        Id: 'objectsAllStorageTypes',
        MetricStat: {
            Metric: {
                Namespace: NAMESPACE,
                MetricName: 'NumberOfObjects',
                Dimensions: [
                    { Name: 'BucketName', Value: bucket },
                    { Name: 'StorageType', Value: 'AllStorageTypes' },
                ],
            },
            Period: PERIOD_SECONDS,
            Stat: 'Average',
        },
    };
}

/** Every query one `GetMetricData` call needs to read a bucket's total stored size and object
 *  count: one `BucketSizeBytes` query per storage type, plus one `NumberOfObjects` query. */
export function buildMetricQueries(bucket: string): MetricDataQuery[] {
    return [...SIZE_STORAGE_TYPES.map(storageType => bytesQuery(bucket, storageType)), objectCountQuery(bucket)];
}

/** The datapoint with the newest timestamp in one query's result, or undefined when it has none. */
function latestDatapoint(result: MetricDataResult): { value: number; at: Date } | undefined {
    const timestamps = result.Timestamps ?? [];
    const values = result.Values ?? [];
    return timestamps.reduce<{ value: number; at: Date } | undefined>((latest, at, i) =>
        (!latest || at > latest.at) ? { value: values[i], at } : latest, undefined);
}

/**
 * Folds a `GetMetricData` response into the reading the card shows, or `undefined` when half of
 * it is missing.
 *
 * Half a reading is not a reading: bytes with no object count renders "4.9 TB · 0 objects", and
 * a count with no bytes renders "0 B · 1,480,915 objects" — both are untruths on a card whose
 * whole job is to say what a bucket holds. The server refuses the same two cases with its 409
 * (`BucketMetricsService`), so the two paths agree: `undefined` here is this side's refusal.
 */
export function readMetricResults(results: MetricDataResult[], bucket: string): BucketMetrics | undefined {
    const byId = new Map(results.map(result => [result.Id, latestDatapoint(result)]));
    const objectCount = byId.get('objectsAllStorageTypes');
    const byteReadings = [...byId.entries()]
        .filter(([id, datapoint]) => id !== 'objectsAllStorageTypes' && !!datapoint)
        .map(([, datapoint]) => datapoint!);

    if (byteReadings.length === 0 || !objectCount) {
        return undefined;
    }

    const bytes = byteReadings.reduce((sum, reading) => sum + reading.value, 0);
    const newest = [...byteReadings, objectCount].reduce((latest, reading) =>
        reading.at > latest ? reading.at : latest, byteReadings[0].at);

    return { bucket, bytes, objects: objectCount.value, reportedAt: newest.toISOString() };
}
