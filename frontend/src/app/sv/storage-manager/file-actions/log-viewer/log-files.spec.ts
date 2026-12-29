import { ExplorerItem } from '../../common/explorer-item';
import { DAY } from './log-sql';
import { azureRecordLines, distrustUpload, dateWindow, filesSpan, fileTime, folderWindow, logFile, logFileBelow, looksLikeLog, selectLogFiles, uploadsClustered, sniffFormat, } from './log-files';

function item(name: string, lastModified?: string, folder = 'logs'): ExplorerItem {
    return { id: `${folder}/${name}`, parentId: `${folder}/`, name, displayPath: `${folder}/${name}`, isFolder: false,
        extension: name.split('.').pop(), lastModified };
}

const at = (name: string, hour: number, minute = 0) => logFile(item(name, new Date(Date.UTC(2026, 9, 20, hour, minute)).toISOString()));

const LOGPUSH = '20261019T120000Z_20261019T120500Z_a1b2c3d4.log.gz';

/** Datadog's archive names, from its docs: an id of base62 or a UUID after the time the file was written. */
const DATADOG = 'archive_143201.1234.7dq1a9mnSya3bFotoErfxl.json.gz';
const DATADOG_UUID = 'archive_143201.1234.02aafad5-f525-4592-905e-e962d1a5b2f7.json.gz';
const DATADOG_ZSTD = 'archive_143201.1234.7dq1a9mnSya3bFotoErfxl.json.zst';

describe('looksLikeLog', () => {
    it('takes log, JSON-lines and rotated names, compressed or not', () => {
        for (const name of ['app.log', 'APP.LOG', 'app.log.gz', 'access.log.1', 'access.log.2.gz',
            'events.jsonl', 'events.ndjson.gz', 'app.log.zst', 'events.ndjson.zst', LOGPUSH, DATADOG, DATADOG_UUID, DATADOG_ZSTD]) {
            expect(looksLikeLog(name), name).toBe(true);
        }
    });

    it('refuses archives and everything else', () => {
        for (const name of ['logs.tar.gz', 'logs.zip', 'blog.txt', 'catalog', 'data.json', 'x.log.bak']) {
            expect(looksLikeLog(name), name).toBe(false);
        }
    });

    // One JSON document is no log: only Datadog's archive name makes a `.json.gz` one.
    it('refuses other JSON, compressed or not', () => {
        for (const name of ['package.json', 'data.json.gz', 'data.json.zst', 'export-2026-12-10.json.gz', 'archive.json.zst',
            'archive_143201.1234.7dq1a9mnSya3bFotoErfxl.json', 'archive_143201.1234.7dq1a9mnSya3bFotoErfxl.json.xz']) {
            expect(looksLikeLog(name), name).toBe(false);
        }
    });
});

describe('Azure Monitor archives', () => {
    const HOUR_DIR = 'resourceId=/SUBSCRIPTIONS/S/RESOURCEGROUPS/G/PROVIDERS/MICROSOFT.KEYVAULT/VAULTS/V/y=2026/m=12/d=24/h=08/m=00';

    it('takes their names, and no other bare .json', () => {
        for (const name of ['PT1H.json', 'PT05M.json', 'PT05M_1.json']) {
            expect(looksLikeLog(name), name).toBe(true);
        }
        for (const name of ['PT.json', 'PT1H.txt', 'PT1H.json.bak', 'reportPT1H.json']) {
            expect(looksLikeLog(name), name).toBe(false);
        }
    });

    it('places a file by the hour its folders name', () => {
        expect(logFile(item('PT1H.json', undefined, HOUR_DIR))).toEqual(expect.objectContaining(
            { start: Date.UTC(2026, 11, 24, 8), end: Date.UTC(2026, 11, 24, 9) - 1, placedBy: 'path' }));
    });

    it('turns a flow log\'s one document into lines, and leaves lines and other files alone', () => {
        const read = (name: string, text: string) => new TextDecoder().decode(azureRecordLines(name, new TextEncoder().encode(text)));

        expect(read('PT1H.json', '{"records": [{"a":1},\n {"a":2}]}')).toBe('{"a":1}\n{"a":2}');
        expect(read('PT1H.json', '{"a":1}\n{"a":2}\n')).toBe('{"a":1}\n{"a":2}\n');
        expect(read('PT1H.json', '{"records":[1]}\n{"records":[2]}')).toBe('{"records":[1]}\n{"records":[2]}');
        expect(read('app.jsonl', '{"records":[{"a":1}]}')).toBe('{"records":[{"a":1}]}');
    });
});

describe('logFile', () => {
    it('reads the window a Logpush batch name carries, in UTC, up to the next one', () => {
        const file = logFile(item(LOGPUSH));

        expect(file.start).toBe(Date.UTC(2026, 9, 19, 12, 0, 0));
        expect(file.end).toBe(Date.UTC(2026, 9, 19, 12, 5, 0) - 1);
    });

    it('gives a Logpush batch that starts and ends in one second a span of its own', () => {
        const file = logFile(item('20261019T120000Z_20261019T120000Z_a1b2.log.gz'));

        expect(file.end).toBe(file.start);
    });

    it('leaves the window out for a name and folders without a date', () => {
        const file = logFile(item('app.log'));

        expect(file.start).toBeUndefined();
        expect(file.placedBy).toBeUndefined();
    });

    it('reads a date in the name, then one in the folders above it', () => {
        expect(logFile(item('app-2026-10-20.log.gz'))).toEqual(expect.objectContaining({ start: Date.UTC(2026, 9, 20), end: Date.UTC(2026, 9, 21) - 1, placedBy: 'name' }));
        expect(logFile(item('app.log', undefined, 'logs/2026/10/20/14'))).toEqual(expect.objectContaining({ start: Date.UTC(2026, 9, 20, 14), end: Date.UTC(2026, 9, 20, 15) - 1, placedBy: 'path' }));
        expect(logFile(item('app-2026-10-21.log', undefined, 'logs/2026/10/20')).placedBy).toBe('name');
    });

    // A backup's date is when the folder was put away, not when its files' events happened.
    it('leaves out a date that ends above the folder the viewer opened', () => {
        const backup = item('app.log', undefined, 'backups/2023-05-01/logs');

        expect(logFile(backup).placedBy).toBe('path');
        expect(logFileBelow('backups/2023-05-01/logs/', backup).placedBy).toBeUndefined();
        expect(logFileBelow('backups/2023-05-01/logs/', item('app.log', undefined, 'backups/2023-05-01/logs/2026/10/20')).start)
            .toBe(Date.UTC(2026, 9, 20));
    });

    // Opening `logs/2026/` or a day's own folder leaves the layout's date running into it, and that counts.
    it('reads a dated layout that runs into the folder the viewer opened', () => {
        expect(logFileBelow('logs/2026/', item('app.log', undefined, 'logs/2026/10/20')).start).toBe(Date.UTC(2026, 9, 20));
        expect(logFileBelow('logs/2026/10/20/', item('app.log', undefined, 'logs/2026/10/20/14')).start)
            .toBe(Date.UTC(2026, 9, 20, 14));
        expect(logFileBelow('logs/2026-10-20/', item('app.log', undefined, 'logs/2026-10-20')).start).toBe(Date.UTC(2026, 9, 20));
    });

    it('places a Datadog archive by its dt= and hour= folders, the hour it was written', () => {
        const file = logFileBelow('dd-archive/', item(DATADOG_ZSTD, undefined, 'dd-archive/dt=20261210/hour=14'));

        expect(file).toEqual(expect.objectContaining({ start: Date.UTC(2026, 11, 10, 14), end: Date.UTC(2026, 11, 10, 15) - 1, placedBy: 'path' }));
    });

    // The id is random: one that holds a date-like run of digits must not move the file.
    it('reads no date from a Datadog archive name', () => {
        const name = 'archive_143201.1234.x20250101T0930Zx.json.gz';
        expect(looksLikeLog(name)).toBe(true);
        expect(logFile(item(name)).placedBy).toBeUndefined();
        expect(logFile(item(name, undefined, 'dd/dt=20261210/hour=14')).start).toBe(Date.UTC(2026, 11, 10, 14));
    });

    it('reads which rotation a file is', () => {
        expect(logFile(item('app.log')).rotation).toBe(0);
        expect(logFile(item('app.log.3.gz')).rotation).toBe(3);
    });
});

describe('dateWindow', () => {
    it('reads a day or an hour as a stretch, in UTC', () => {
        expect(dateWindow('app-2026-10-20.log')).toEqual({ start: Date.UTC(2026, 9, 20), end: Date.UTC(2026, 9, 20) + DAY - 1 });
        expect(dateWindow('app-20261020.log')).toEqual({ start: Date.UTC(2026, 9, 20), end: Date.UTC(2026, 9, 20) + DAY - 1 });
        expect(dateWindow('app-2026-10-20T14.log')).toEqual({ start: Date.UTC(2026, 9, 20, 14), end: Date.UTC(2026, 9, 20, 15) - 1 });
        expect(dateWindow('app_2026_10_20.log')?.start).toBe(Date.UTC(2026, 9, 20));
    });

    // logback names a file by when it starts, ALB by when it ends: the stamp is an edge, not the stretch.
    it('reads a minute or a second as the hour on either side of it', () => {
        expect(dateWindow('app_2026-10-20_14-30-05.log'))
            .toEqual({ start: Date.UTC(2026, 9, 20, 13, 30, 5), end: Date.UTC(2026, 9, 20, 15, 30, 5) - 1 });
        expect(dateWindow('x_20261020T1430Z_10.0.0.1_abc.log.gz'))
            .toEqual({ start: Date.UTC(2026, 9, 20, 13, 30), end: Date.UTC(2026, 9, 20, 15, 30) - 1 });
    });

    // logback's `%d{yyyy-MM-dd}-%i` puts an index after the day: a lone `-12` is no hour.
    it('reads a lone number after a dashed day as an index, and a dashed time as a time', () => {
        expect(dateWindow('app-2026-10-20-12.log')).toEqual({ start: Date.UTC(2026, 9, 20), end: Date.UTC(2026, 9, 21) - 1 });
        expect(dateWindow('app-2026-10-20-14-30.log')?.start).toBe(Date.UTC(2026, 9, 20, 13, 30));
        expect(dateWindow('app-2026-10-20T14.log')?.start).toBe(Date.UTC(2026, 9, 20, 14));
    });

    it('refuses digits that are not a date', () => {
        for (const name of ['app-2026-13-01.log', 'app-2026-02-30.log', 'app-202610201.log', 'app-12345678.log',
            'app-2026-10-20T25.log', 'app.log.1']) {
            expect(dateWindow(name), name).toBeUndefined();
        }
    });

    // An ALB log name starts with the account id, which can read as a date of its own.
    it('takes the most precise date, and of those the last', () => {
        expect(dateWindow('202610011200_elb_20261020T1430Z_abc.log')?.start).toBe(Date.UTC(2026, 9, 20, 13, 30));
        expect(dateWindow('20261001_to_2026-10-20T14.log')?.start).toBe(Date.UTC(2026, 9, 20, 14));
    });
});

describe('folderWindow', () => {
    it('reads folders laid out by date, plain or Hive-style', () => {
        expect(folderWindow('logs/2026/10/20')).toEqual({ start: Date.UTC(2026, 9, 20), end: Date.UTC(2026, 9, 21) - 1 });
        expect(folderWindow('year=2026/month=10/day=20/hour=14')?.start).toBe(Date.UTC(2026, 9, 20, 14));
        expect(folderWindow('logs/dt=2026-10-20/hour=03')).toEqual({ start: Date.UTC(2026, 9, 20, 3), end: Date.UTC(2026, 9, 20, 4) - 1 });
        expect(folderWindow('logs/date=20261020')?.start).toBe(Date.UTC(2026, 9, 20));
    });

    it('reads the deepest dated folder', () => {
        expect(folderWindow('2026-10-01/http_requests/20261020')?.start).toBe(Date.UTC(2026, 9, 20));
        expect(folderWindow('archive/2026/10/01/logs/2026/10/20')?.start).toBe(Date.UTC(2026, 9, 20));
        expect(folderWindow('dt=2026-10-01/x/dt=2026-10-20')?.start).toBe(Date.UTC(2026, 9, 20));
        expect(folderWindow('dt=2026-10-01/20261020')?.start).toBe(Date.UTC(2026, 9, 20));
        expect(folderWindow('20261001/2026/10/20/14')).toEqual({ start: Date.UTC(2026, 9, 20, 14), end: Date.UTC(2026, 9, 20, 15) - 1 });
    });

    it('says nothing for folders without a date', () => {
        expect(folderWindow('logs/app/2026')).toBeUndefined();
        expect(folderWindow('')).toBeUndefined();
    });
});

describe('uploadsClustered', () => {
    // A copy of a folder puts every file in one upload hour; their upload times say nothing of their events.
    it('takes away the upload times of a folder uploaded together', () => {
        const files = [...Array.from({ length: 10 }, (_, i) => at(`a.log.${i}`, 9, i)), at('b-2026-10-01.log', 9, 30)];
        expect(uploadsClustered(files)).toBe(true);
        const distrusted = files.map(distrustUpload);
        expect(distrusted.slice(0, 10).every(f => fileTime(f) === undefined)).toBe(true);
        expect(fileTime(distrusted[10])).toBe(Date.UTC(2026, 9, 2) - 1);
    });

    // The newest of a few files is always in its own hour, so a few say nothing either way.
    it('leaves a handful of files alone', () => {
        const weekly = [at('app.log', 9), at('app.log.1', 9 - 7 * 24), at('app.log.2', 9 - 14 * 24)];

        expect(uploadsClustered(weekly)).toBe(false);
    });

    // A shipper writes as it goes, a few files an hour; their upload times are when their events ended.
    it('keeps the upload times of files written over time', () => {
        const files = Array.from({ length: 24 }, (_, hour) => at(`app-${hour}.log`, hour));
        expect(uploadsClustered(files)).toBe(false);
    });

    // A shipper a few hours old, a file a minute, has a quarter of its files in its newest hour, not its newest minutes.
    it('keeps the upload times of a young folder written as it goes', () => {
        const files = Array.from({ length: 240 }, (_, i) => at(`app-${i}.log`, 8 + Math.floor(i / 60), i % 60));

        expect(uploadsClustered(files)).toBe(false);
    });
});

describe('fileTime', () => {
    it('prefers the window over the write time', () => {
        expect(fileTime(logFile(item(LOGPUSH, '2027-01-01T00:00:00Z')))).toBe(Date.UTC(2026, 9, 19, 12, 5, 0) - 1);
    });

    it('falls back to the write time, and to nothing', () => {
        expect(fileTime(logFile(item('a.log', '2026-10-19T00:00:00Z')))).toBe(Date.UTC(2026, 9, 19));
        expect(fileTime(logFile(item('a.log')))).toBeUndefined();
    });
});

describe('selectLogFiles', () => {
    const batch = (hour: number) => item(`20261019T${String(hour).padStart(2, '0')}0000Z_20261019T${String(hour).padStart(2, '0')}0500Z_ab.log.gz`);
    const files = [batch(9), batch(11), batch(10), batch(12)].map(logFile);
    const names = (picked: ReturnType<typeof selectLogFiles>) => picked.map(f => f.item.name.slice(9, 11));

    it('keeps the newest first, up to the limit', () => {
        expect(names(selectLogFiles(files, 2))).toEqual(['12', '11']);
    });

    it('keeps files that overlap the range', () => {
        const picked = selectLogFiles(files, 10, Date.UTC(2026, 9, 19, 10, 3), Date.UTC(2026, 9, 19, 11, 1));

        expect(names(picked)).toEqual(['11', '10']);
    });

    // Nothing says it falls outside, so dropping it would hide rows the range asked for.
    it('keeps a file whose time is unknown', () => {
        const unknown = logFile(item('app.log'));

        expect(selectLogFiles([unknown], 10, Date.UTC(2030, 0, 1))).toEqual([unknown]);
    });

    // A date names a bucket: the hour before the one a range starts at is not in it.
    it('leaves out the bucket before a range that starts where it ends', () => {
        const hours = ['app-2026-10-20T13.log', 'app-2026-10-20T14.log'].map(name => logFile(item(name)));

        expect(selectLogFiles(hours, 10, Date.UTC(2026, 9, 20, 14)).map(f => f.item.name)).toEqual(['app-2026-10-20T14.log']);
    });

    // Of a rotation nothing places, the current file holds the newest events, then .1, then .2.
    it('puts files nothing places last, the newest rotation first', () => {
        const rotated = ['app.log.2', 'app.log', 'app.log.1'].map(name => distrustUpload(at(name, 9)));
        const picked = selectLogFiles([...rotated, files[0]], 3);

        expect(picked.map(f => f.item.name)).toEqual([files[0].item.name, 'app.log', 'app.log.1']);
    });
});

describe('filesSpan', () => {
    it('spans the first start to the last end', () => {
        const span = filesSpan([logFile(item(LOGPUSH)), logFile(item('20261019T000000Z_20261019T000500Z_ab.log.gz'))]);

        expect(span).toEqual({ from: Date.UTC(2026, 9, 19), to: Date.UTC(2026, 9, 19, 12, 5) - 1 });
    });

    // Math.min(...times) overflows the stack at this size.
    it('spans a folder too big to spread into one call', () => {
        const many = Array.from({ length: 100_000 }, () => logFile(item(LOGPUSH)));

        expect(filesSpan(many)).toEqual({ from: Date.UTC(2026, 9, 19, 12), to: Date.UTC(2026, 9, 19, 12, 5) - 1 });
    });

    it('is undefined when no file says when it was', () => {
        expect(filesSpan([logFile(item('a.log'))])).toBeUndefined();
    });
});

describe('sniffFormat', () => {
    const bytes = (text: string) => new TextEncoder().encode(text);

    it('reads JSON lines from a leading object, past whitespace and a byte-order mark', () => {
        expect(sniffFormat(bytes('{"a":1}\n'))).toBe('json');
        expect(sniffFormat(bytes('\n  {"a":1}'))).toBe('json');
        expect(sniffFormat(new Uint8Array([0xef, 0xbb, 0xbf, 0x7b]))).toBe('json');
    });

    it('reads anything else as text', () => {
        expect(sniffFormat(bytes('2026-10-19 INFO started'))).toBe('text');
        expect(sniffFormat(bytes('[{"a":1}]'))).toBe('text');
    });

    // A rotated log's current file is often empty; it must not decide the format.
    it('says nothing about a file holding only whitespace', () => {
        expect(sniffFormat(new Uint8Array())).toBeUndefined();
        expect(sniffFormat(bytes(' \n\r\n'))).toBeUndefined();
    });
});
