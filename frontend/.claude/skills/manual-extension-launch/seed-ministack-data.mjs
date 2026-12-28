#!/usr/bin/env node
// Seeds the MiniStack S3 emulator with a varied dataset for manual testing of
// the bucket-search feature. Idempotent — running it twice is fine.
//
// Usage: node .claude/skills/manual-extension-launch/seed-ministack-data.mjs
//
// Prereqs:  docker compose -f e2e/docker-compose.yml up -d  (MiniStack on :4566)

import { S3Client, CreateBucketCommand, PutObjectCommand } from '@aws-sdk/client-s3';

const ENDPOINT = 'http://127.0.0.1:4566';
const REGION = 'us-east-1';
const ACCESS_KEY = 'e2e-access-key';
const SECRET_KEY = 'e2e-secret-key-e2e';
const BUCKET = 'manual-search-bucket';

const s3 = new S3Client({
    endpoint: ENDPOINT,
    region: REGION,
    credentials: { accessKeyId: ACCESS_KEY, secretAccessKey: SECRET_KEY },
    forcePathStyle: true,
});

async function ensureBucket(bucket = BUCKET) {
    try {
        await s3.send(new CreateBucketCommand({ Bucket: bucket }));
        console.log(`[seed] created bucket: ${bucket}`);
    } catch (err) {
        if (err.name === 'BucketAlreadyOwnedByYou' || err.name === 'BucketAlreadyExists') {
            console.log(`[seed] bucket exists: ${bucket}`);
        } else {
            throw err;
        }
    }
}

async function putKey(key, body = '', bucket = BUCKET) {
    await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body }));
}

// Side buckets, so the bucket dropdown has real choices and two panes can be put
// on different buckets. Contents differ per bucket so a switch is obvious at a
// glance; kept small so seeding stays quick.
const SIDE_BUCKETS = {
    'manual-media-library': [
        'clips/', 'clips/keynote-2026.mp4', 'clips/promo-cut.mov',
        'audio/podcast-ep-01.mp3', 'audio/podcast-ep-02.mp3',
        'stills/cover.png', 'stills/thumb.jpg',
        'LICENSE.txt',
    ],
    'manual-backups': [
        'daily/2026-08-25.tar.gz', 'daily/2026-08-26.tar.gz', 'daily/2026-08-27.tar.gz',
        'weekly/2026-w34.tar.gz', 'weekly/2026-w35.tar.gz',
        'monthly/2026-07.tar.gz',
        'restore-notes.md',
    ],
    'manual-staging': [
        'incoming/', 'incoming/batch-01.csv', 'incoming/batch-02.csv',
        'rejected/malformed.csv',
        'processed/2026-08/summary.json',
        'README.txt',
    ],
    'manual-logs-eu': [
        'app/2026-08-26.log', 'app/2026-08-27.log',
        'nginx/access.log', 'nginx/error.log',
        'audit/', 'audit/2026-08.jsonl',
    ],
    'manual-empty-bucket': [],
};

const curated = [
    // Invoices — exercise substring on name, deep folders
    'invoices/2025/Q1/invoice-001.pdf',
    'invoices/2025/Q1/invoice-002.pdf',
    'invoices/2025/Q1/invoice-003.pdf',
    'invoices/2025/Q2/invoice-011.pdf',
    'invoices/2025/Q2/invoice-012.pdf',
    'invoices/2026/Q1/invoice-101.pdf',
    'invoices/2026/Q1/invoice-102.pdf',
    'invoices/templates/standard-invoice.docx',
    'invoices/templates/blank-invoice.pdf',

    // Reports — different name pattern, deep folders
    'reports/2025/Q1/financial-report.pdf',
    'reports/2025/Q1/sales-summary.xlsx',
    'reports/2025/Q2/quarterly-report.pdf',
    'reports/2026/Q1/sales-summary.xlsx',

    // Media — includes a folder placeholder
    'media/',                                       // zero-byte folder placeholder
    'media/intro.mp4',
    'media/podcast-ep-01.mp3',
    'media/podcast-ep-02.mp3',
    'media/podcast-ep-03.mp3',

    // Assets — special chars in names (literal * and ?)
    'assets/logo.png',
    'assets/icon-large.svg',
    'assets/special-name-with-*-star.txt',
    'assets/q?.csv',
    'assets/normal-asset.json',

    // Docs — flat top-level files
    'docs/readme.md',
    'docs/CHANGELOG.md',
    'docs/contributing.md',

    // Empty folder placeholders to test exclusion
    'temp/',
    'staging/',

    // Root-level files
    'README.txt',
    'config.json',
];

async function main() {
    await ensureBucket();

    console.log(`[seed] writing ${curated.length} curated keys…`);
    for (const key of curated) {
        await putKey(key, key.endsWith('/') ? '' : `seed:${key}`);
    }

    // Generate a large flat folder to exercise the "Load next 1,000" pagination.
    // 1,250 keys → 250 keys past the display cap of 1,000 → one Load-more click.
    const ARCHIVE_COUNT = 1250;
    console.log(`[seed] writing ${ARCHIVE_COUNT} archive keys (slowish — ~30s)…`);
    const concurrency = 25;
    let inFlight = 0;
    let next = 0;
    await new Promise((resolve, reject) => {
        const launch = () => {
            while (inFlight < concurrency && next < ARCHIVE_COUNT) {
                const i = next++;
                inFlight++;
                putKey(`archive/log-${String(i).padStart(5, '0')}.log`, `archive entry ${i}`)
                    .then(() => {
                        inFlight--;
                        if (next >= ARCHIVE_COUNT && inFlight === 0) resolve();
                        else launch();
                    })
                    .catch(reject);
            }
        };
        launch();
    });

    for (const [bucket, keys] of Object.entries(SIDE_BUCKETS)) {
        await ensureBucket(bucket);
        for (const key of keys) {
            await putKey(key, key.endsWith('/') ? '' : `seed:${key}`, bucket);
        }
        console.log(`[seed] ${bucket}: ${keys.length} keys`);
    }

    const bucketCount = 1 + Object.keys(SIDE_BUCKETS).length;
    console.log(`[seed] done. ${bucketCount} buckets, main=${BUCKET}, endpoint=${ENDPOINT}`);
    console.log('');
    console.log('  Use these credentials in the extension:');
    console.log(`    Endpoint:   ${ENDPOINT}`);
    console.log(`    Region:     ${REGION}`);
    console.log(`    Access key: ${ACCESS_KEY}`);
    console.log(`    Secret key: ${SECRET_KEY}`);
    console.log(`    Path-style: enable (MiniStack requires it)`);
    console.log('');
}

main().catch(err => {
    console.error('[seed] failed:', err);
    process.exit(1);
});
