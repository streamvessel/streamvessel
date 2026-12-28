import { AWS_S3_REGIONS, R2_LOCATION_HINTS, endpointRegion, startingRegion } from './regions';

describe('endpointRegion', () => {
    it('reads the region from the hosts that name one', () => {
        expect(endpointRegion('https://s3.eu-west-2.amazonaws.com')).toBe('eu-west-2');
        expect(endpointRegion('https://s3.us-west-004.backblazeb2.com')).toBe('us-west-004');
        expect(endpointRegion('https://s3.eu-central-2.wasabisys.com')).toBe('eu-central-2');
        expect(endpointRegion('https://fra1.digitaloceanspaces.com')).toBe('fra1');
    });

    it('reads Wasabi\'s bare host as the us-east-1 it serves', () => {
        expect(endpointRegion('s3.wasabisys.com')).toBe('us-east-1');
    });

    it('reads past a bucket label left in front', () => {
        expect(endpointRegion('https://photos.s3.us-west-004.backblazeb2.com')).toBe('us-west-004');
        expect(endpointRegion('https://photos.ams3.digitaloceanspaces.com')).toBe('ams3');
    });

    it('names none for a host that does not say', () => {
        expect(endpointRegion('')).toBeUndefined();
        expect(endpointRegion('https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com')).toBeUndefined();
        expect(endpointRegion('http://127.0.0.1:9000')).toBeUndefined();
        expect(endpointRegion('https://s3-accelerate.amazonaws.com')).toBeUndefined();
        expect(endpointRegion('https://s3.wasabisys.com.attacker.example')).toBeUndefined();
    });
});

// The same host cases as the server's EndpointRegionsTest: a provider added to one side only is a
// case the other fails. One deliberate difference: the bare Wasabi host (with or without a bucket
// in front) reads as us-east-1 here, where the backend leaves it to its default, also us-east-1.
describe('endpointRegion, the cases shared with the server', () => {
    const named: [
        string,
        string
    ][] = [
        ['s3api-eu-cz-1.runpod.io', 'eu-cz-1'],
        ['s3api-us-ks-2.runpod.io', 'us-ks-2'],
        ['my-volume.s3api-eu-cz-1.runpod.io', 'eu-cz-1'],
        ['axaxnpcrorw5.compat.objectstorage.eu-frankfurt-1.oraclecloud.com', 'eu-frankfurt-1'],
        ['bucket.axaxnpcrorw5.compat.objectstorage.us-ashburn-1.oraclecloud.com', 'us-ashburn-1'],
        ['eu-002.s3.synologyc2.net', 'eu-002'],
        ['us-001.s3.synologyc2.net', 'us-001'],
        ['photos.eu-002.s3.synologyc2.net', 'eu-002'],
        ['s3.gra.io.cloud.ovh.net', 'gra'],
        ['s3.sbg.perf.cloud.ovh.net', 'sbg'],
        ['s3.de.cloud.ovh.net', 'de'],
        ['s3.us-east-va.io.cloud.ovh.us', 'us-east-va'],
        ['s3.eu-central-1.wasabisys.com', 'eu-central-1'],
        ['bucket.s3.ap-northeast-1.wasabisys.com', 'ap-northeast-1'],
        ['s3.us-west-004.backblazeb2.com', 'us-west-004'],
        ['my.bucket.s3.eu-central-003.backblazeb2.com', 'eu-central-003'],
        ['fra1.digitaloceanspaces.com', 'fra1'],
        ['photos.nyc3.digitaloceanspaces.com', 'nyc3'],
        ['S3.EU-CENTRAL-1.WASABISYS.COM', 'eu-central-1'],
    ];
    for (const [host, region] of named) {
        it(`reads ${region} from ${host}`, () => {
            expect(endpointRegion(`https://${host}`)).toBe(region);
        });
    }

    for (const host of ['s3.wasabisys.com', 'photos.s3.wasabisys.com', 's3.s3.wasabisys.com']) {
        it(`reads the bare Wasabi host ${host} as us-east-1`, () => {
            expect(endpointRegion(`https://${host}`)).toBe('us-east-1');
        });
    }

    const none = [
        '0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com',
        'minio.example.com',
        's3.example.com',
        'cdn.digitaloceanspaces.com',
        'nyc3.cdn.digitaloceanspaces.com',
        's3api-eu-cz-1.runpod.io.evil.example',
        's3.eu-central-1.wasabisys.com.evil.example',
        's3api-eu-cz-1.notrunpod.io',
    ];
    for (const host of none) {
        it(`names no region for ${host}`, () => {
            expect(endpointRegion(`https://${host}`)).toBeUndefined();
        });
    }
});

describe('region lists', () => {
    it('hold each id once, and only AWS codes in the AWS list', () => {
        for (const list of [AWS_S3_REGIONS, R2_LOCATION_HINTS]) {
            expect(new Set(list.map(r => r.id)).size).toBe(list.length);
        }
        expect(AWS_S3_REGIONS.every(r => /^[a-z]{2}(-[a-z]+)+-\d+$/.test(r.id))).toBe(true);
    });

    it('starts the R2 hints on Automatic, which sends none', () => {
        expect(R2_LOCATION_HINTS[0]).toEqual({ id: '', name: 'Automatic' });
    });
});

describe('startingRegion', () => {
    it('is the typed region, else off AWS the host\'s, else us-east-1', () => {
        expect(startingRegion('https://s3api-eu-cz-1.runpod.io', ' us-west-2 ')).toBe('us-west-2');
        expect(startingRegion('https://s3api-eu-cz-1.runpod.io', '')).toBe('eu-cz-1');
        expect(startingRegion('https://minio.example.com')).toBe('us-east-1');
        expect(startingRegion('https://s3.eu-west-1.amazonaws.com')).toBe('us-east-1');
        expect(startingRegion('')).toBe('us-east-1');
    });
});
