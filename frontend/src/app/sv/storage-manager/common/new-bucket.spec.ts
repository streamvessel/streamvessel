import { bucketNameProblem, regionLabel, regionOffer, regionProblem, sendsRegion } from './new-bucket';
import { AWS_S3_REGIONS, R2_LOCATION_HINTS } from '@stream-vessel/s3-endpoint-kit';
import { S3Connection } from '../service/dto/S3Connection';

describe('bucketNameProblem', () => {
    it('accepts a plain name and says nothing about an empty one', () => {
        expect(bucketNameProblem('my-bucket.2026')).toBe('');
        expect(bucketNameProblem('')).toBe('');
    });

    for (const [name, why] of [
        ['ab', 'too short'], ['a'.repeat(64), 'too long'], ['My-bucket', 'uppercase'],
        ['my_bucket', 'underscore'], ['-bucket', 'leading dash'], ['bucket.', 'trailing dot'],
        ['my..bucket', 'adjacent dots'], ['192.168.1.1', 'an IP address'],
    ]) {
        it(`refuses ${why}`, () => {
            expect(bucketNameProblem(name)).not.toBe('');
        });
    }
});

describe('regionProblem', () => {
    it('accepts commercial AWS region codes on AWS, and an empty field', () => {
        for (const region of ['', 'us-east-1', 'ap-southeast-4', 'eu-central-2']) {
            expect(regionProblem(region, true), region).toBe('');
        }
    });

    it('refuses on AWS anything but a commercial code', () => {
        expect(regionProblem('Ireland', true)).not.toBe('');
        expect(regionProblem('us-east', true)).not.toBe('');
        expect(regionProblem('us-gov-west-1', true), 'another partition').not.toBe('');
        expect(regionProblem('cn-north-1', true), 'another partition').not.toBe('');
        expect(regionProblem('eusc-de-east-1', true), 'another partition').not.toBe('');
    });

    // The backend's grammar for a region it passes on: whatever a server was set up with.
    it('takes any one-label name elsewhere', () => {
        for (const region of ['wnam', 'us-west-004', 'Lab-Rack-7', 'default:new-placement', 'eu_west.1']) {
            expect(regionProblem(region, false), region).toBe('');
        }
        for (const region of ['-x', ':x', 'eu west', '<x/>', 'eu-west-1/x', 'a'.repeat(64)]) {
            expect(regionProblem(region, false), region).not.toBe('');
        }
    });
});

describe('regionLabel', () => {
    it('names a listed region with its code, and leaves any other as typed', () => {
        expect(regionLabel('eu-west-1', AWS_S3_REGIONS)).toBe('Europe (Ireland) · eu-west-1');
        expect(regionLabel('', R2_LOCATION_HINTS)).toBe('Automatic');
        expect(regionLabel('xx-new-1', AWS_S3_REGIONS)).toBe('xx-new-1');
        expect(regionLabel('fra1')).toBe('fra1');
    });
});

describe('regionOffer', () => {
    const base = { connectionId: 'c', connectionName: 'c', accessKey: 'a', secretKey: 's' } as S3Connection;
    const offer = (serviceEndpoint: string, region?: string) => regionOffer({ ...base, serviceEndpoint, region });

    it('lets an AWS connection with no endpoint choose, starting from its own region', () => {
        expect(offer('', 'ap-south-1')).toEqual(expect.objectContaining({
            field: 'choose', region: 'ap-south-1', choices: AWS_S3_REGIONS, aws: true,
        }));
        expect(offer('').region).toBe('us-east-1');
    });

    // Its client sends every request to that host, so a bucket elsewhere could not be opened.
    it('fixes the region an AWS connection\'s own endpoint names, whatever its spelling', () => {
        expect(offer('https://s3.eu-central-1.amazonaws.com', 'ap-south-1')).toEqual(expect.objectContaining({
            field: 'fixed', region: 'eu-central-1', aws: true,
        }));
        expect(offer('https://s3-fips.ca-central-1.amazonaws.com').region).toBe('ca-central-1');
        expect(offer('https://s3.amazonaws.com').region).toBe('us-east-1');
    });

    it('offers no create on AWS where the region cannot be read or is outside the commercial partition', () => {
        expect(offer('https://s3-accelerate.amazonaws.com')).toBeNull();
        expect(offer('https://s3-fips.us-gov-west-1.amazonaws.com')).toBeNull();
        expect(offer('', 'us-gov-east-1')).toBeNull();
        expect(offer('https://s3.cn-north-1.amazonaws.com.cn')).toBeNull();
    });

    it('offers R2\'s location hints, starting on Automatic', () => {
        expect(offer('https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com', 'auto'))
            .toEqual(expect.objectContaining({ field: 'choose', region: '', choices: R2_LOCATION_HINTS }));
    });

    // The jurisdiction fixes where the data stays; R2 takes no hint for its buckets.
    it('asks nothing of an R2 jurisdiction endpoint', () => {
        for (const jurisdiction of ['eu', 'fedramp']) {
            expect(offer(`https://0123456789abcdef0123456789abcdef.${jurisdiction}.r2.cloudflarestorage.com`))
                .toEqual(expect.objectContaining({ field: 'none' }));
        }
    });

    // Each puts a bucket in its endpoint's region and refuses any other, Spaces even its own.
    it('shows, and does not send, the region a B2, Wasabi or Spaces endpoint names', () => {
        expect(sendsRegion(offer('https://s3.us-west-004.backblazeb2.com'))).toBe(false);
        expect(sendsRegion(offer('https://s3.eu-central-1.amazonaws.com')), 'AWS sends its own').toBe(true);
        expect(offer('https://s3.us-west-004.backblazeb2.com')).toEqual(expect.objectContaining({
            field: 'fixed', region: 'us-west-004',
        }));
        expect(offer('https://s3.eu-central-2.wasabisys.com').region).toBe('eu-central-2');
        expect(offer('https://nyc3.digitaloceanspaces.com', 'us-east-1')).toEqual(expect.objectContaining({
            field: 'fixed', region: 'nyc3',
        }));
    });

    it('asks an optional free-text region of any other server, starting empty', () => {
        expect(offer('http://127.0.0.1:9000', 'us-east-1')).toEqual(expect.objectContaining({
            field: 'free', region: '',
        }));
        expect(offer('https://s3.example-backblazeb2.test').field).toBe('free');
    });
});
