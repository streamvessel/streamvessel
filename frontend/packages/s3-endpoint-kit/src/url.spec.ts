import { awsHostSuffix, awsPartition, awsRegionalHost, buildServiceUrl, defaultStsEndpoint, targetsAws, stsSigningRegion, extractUrlParts, guessHostKind, hostSuffixMatches, ipv6PortWithoutBrackets, isAwsEndpoint, awsEndpointRegion, isValidFqdnOrSingleLabelName, isValidIPv4, isValidIPv6, isValidPort, } from './url';

describe('extractUrlParts', () => {
    it('splits protocol, host and port', () => {
        expect(extractUrlParts('https://s3.wasabisys.com:8443')).toEqual(expect.objectContaining({ protocol: 'https', host: 's3.wasabisys.com', portStr: '8443' }));
    });

    it('leaves protocol undefined when none was typed', () => {
        expect(extractUrlParts('minio.example.com').protocol).toBeUndefined();
    });

    it('unwraps a bracketed IPv6 host and flags it', () => {
        const parts = extractUrlParts('http://[2001:db8::1]:9000');
        expect(parts.host).toBe('2001:db8::1');
        expect(parts.portStr).toBe('9000');
        expect(parts.bracketedIPv6).toBe(true);
    });

    it('keeps a bare IPv6 host intact rather than reading its last group as a port', () => {
        expect(extractUrlParts('2001:db8::1').host).toBe('2001:db8::1');
        expect(extractUrlParts('2001:db8::1').portStr).toBeUndefined();
    });
});

describe('guessHostKind', () => {
    it('classifies IPv4, IPv6 and FQDN hosts', () => {
        expect(guessHostKind('127.0.0.1')).toBe('ipv4');
        expect(guessHostKind('2001:db8::1')).toBe('ipv6');
        expect(guessHostKind('s3.wasabisys.com')).toBe('fqdn');
    });
});

describe('host validators', () => {
    it('accepts valid IPv4 and rejects out-of-range octets', () => {
        expect(isValidIPv4('192.168.0.1')).toBe(true);
        expect(isValidIPv4('256.0.0.1')).toBe(false);
        expect(isValidIPv4('1.2.3')).toBe(false);
    });

    it('accepts compressed IPv6 and rejects over-long or bracketed input', () => {
        expect(isValidIPv6('2001:db8::1')).toBe(true);
        expect(isValidIPv6('1:2:3:4:5:6:7:8')).toBe(true);
        expect(isValidIPv6('1:2:3:4:5:6:7:8:9')).toBe(false);
        expect(isValidIPv6('[2001:db8::1]')).toBe(false);
    });

    it('accepts FQDNs and single labels of two or more characters', () => {
        expect(isValidFqdnOrSingleLabelName('s3.wasabisys.com')).toBe(true);
        expect(isValidFqdnOrSingleLabelName('localhost')).toBe(true);
        expect(isValidFqdnOrSingleLabelName('a')).toBe(false);
        expect(isValidFqdnOrSingleLabelName('s3.wasabisys.com.')).toBe(false);
        expect(isValidFqdnOrSingleLabelName('-bad.example.com')).toBe(false);
    });

    it('bounds ports to 1..65535', () => {
        expect(isValidPort('443')).toBe(true);
        expect(isValidPort('0')).toBe(false);
        expect(isValidPort('65536')).toBe(false);
        expect(isValidPort('abc')).toBe(false);
    });
});

describe('ipv6PortWithoutBrackets', () => {
    it('flags an unbracketed IPv6 that appears to carry a port', () => {
        expect(ipv6PortWithoutBrackets('2001:db8::1:9000')).toBe(true);
    });

    it('does not flag a bracketed one', () => {
        expect(ipv6PortWithoutBrackets('[2001:db8::1]:9000')).toBe(false);
    });
});

describe('buildServiceUrl', () => {
    it('returns empty string for empty or non-string input', () => {
        expect(buildServiceUrl('')).toBe('');
        expect(buildServiceUrl(null as any)).toBe('');
    });

    it('defaults a bare host to https and port 443', () => {
        expect(buildServiceUrl('s3.wasabisys.com')).toBe('https://s3.wasabisys.com:443');
    });

    it('defaults an http endpoint to port 80 and preserves an explicit port', () => {
        expect(buildServiceUrl('http://minio.example.com')).toBe('http://minio.example.com:80');
        expect(buildServiceUrl('http://minio.example.com:9000')).toBe('http://minio.example.com:9000');
    });

    it('throws on a protocol that is neither http nor https', () => {
        expect(() => buildServiceUrl('ftp://example.com')).toThrowError(/Invalid protocol: ftp/);
    });

    it('re-brackets an IPv6 host', () => {
        expect(buildServiceUrl('http://[2001:db8::1]:9000')).toBe('http://[2001:db8::1]:9000');
    });

    it('rejects an IPv6 host that carries a port without brackets', () => {
        expect(buildServiceUrl('http://2001:db8::1:9000')).toBe('');
    });

    it('rejects an invalid port', () => {
        expect(buildServiceUrl('https://s3.wasabisys.com:99999')).toBe('');
    });

    it('appends the bucket as a path segment in path-style', () => {
        expect(buildServiceUrl('http://127.0.0.1:9000', 'mybucket', true))
            .toBe('http://127.0.0.1:9000/mybucket');
    });

    it('prefixes the bucket as a subdomain in virtual-host style', () => {
        expect(buildServiceUrl('https://s3.wasabisys.com', 'mybucket', false))
            .toBe('https://mybucket.s3.wasabisys.com:443');
    });

    it('refuses virtual-host style against an IP host, which cannot serve it', () => {
        expect(buildServiceUrl('http://127.0.0.1:9000', 'mybucket', false)).toBe('');
    });
});

describe('hostSuffixMatches', () => {
    it('matches the suffix exactly or on a label boundary', () => {
        expect(hostSuffixMatches('amazonaws.com', 'amazonaws.com')).toBe(true);
        expect(hostSuffixMatches('s3.eu-west-1.amazonaws.com', 'amazonaws.com')).toBe(true);
    });

    it('does not match a mere substring', () => {
        expect(hostSuffixMatches('notamazonaws.com', 'amazonaws.com')).toBe(false);
        expect(hostSuffixMatches('amazonaws.com.attacker.com', 'amazonaws.com')).toBe(false);
    });
});

describe('isAwsEndpoint', () => {
    it('recognises amazonaws.com and its subdomains', () => {
        expect(isAwsEndpoint('https://s3.amazonaws.com')).toBe(true);
        expect(isAwsEndpoint('https://s3.eu-west-1.amazonaws.com')).toBe(true);
    });

    it('rejects look-alike hosts', () => {
        expect(isAwsEndpoint('https://notamazonaws.com')).toBe(false);
        expect(isAwsEndpoint('https://amazonaws.com.cn')).toBe(false);
    });
});

describe('targetsAws', () => {
    it('is AWS for a blank endpoint or an AWS host', () => {
        expect(targetsAws('')).toBe(true);
        expect(targetsAws('  ')).toBe(true);
        expect(targetsAws(undefined)).toBe(true);
        expect(targetsAws('https://s3.eu-west-1.amazonaws.com')).toBe(true);
    });

    it('is not AWS for any other host', () => {
        expect(targetsAws('minio.example.com:9000')).toBe(false);
        expect(targetsAws('https://notamazonaws.com')).toBe(false);
    });
});

describe('stsSigningRegion', () => {
    it("signs AWS's global STS as us-east-1, whatever the connection's region", () => {
        expect(stsSigningRegion('https://sts.amazonaws.com', '', 'eu-west-1')).toBe('us-east-1');
    });

    // A regional endpoint rejects a credential scoped to another region.
    it('signs a regional, FIPS or VPC STS host for the region it names', () => {
        expect(stsSigningRegion('sts.eu-west-1.amazonaws.com', '', 'us-east-1')).toBe('eu-west-1');
        expect(stsSigningRegion('https://sts-fips.us-east-2.amazonaws.com', '')).toBe('us-east-2');
        expect(stsSigningRegion('vpce-0abc-1xyz.sts.us-west-2.vpce.amazonaws.com', '')).toBe('us-west-2');
        expect(stsSigningRegion('sts.us-gov-west-1.amazonaws.com', '')).toBe('us-gov-west-1');
    });

    it('signs a proxy in front of AWS STS, on an AWS connection, as us-east-1', () => {
        expect(stsSigningRegion('https://sts.corp.example', 's3.eu-west-1.amazonaws.com', 'eu-west-1')).toBe('us-east-1');
        expect(stsSigningRegion('https://sts.corp.example', '', 'eu-west-1')).toBe('us-east-1');
    });

    it("signs a server's own STS for the connection's region, us-east-1 when it has none", () => {
        expect(stsSigningRegion('https://minio.example.com:9000', 'minio.example.com:9000', 'eu-central-1')).toBe('eu-central-1');
        expect(stsSigningRegion('https://minio.example.com:9000', 'minio.example.com:9000', ' ')).toBe('us-east-1');
    });
});

describe('defaultStsEndpoint', () => {
    it("is AWS's STS for an AWS endpoint, in the endpoint's scheme", () => {
        expect(defaultStsEndpoint('http://s3.amazonaws.com')).toBe('http://sts.amazonaws.com');
        expect(defaultStsEndpoint('s3.eu-west-1.amazonaws.com')).toBe('https://sts.amazonaws.com');
    });

    // MinIO and Ceph RGW answer STS at the service endpoint; AWS's STS cannot issue their credentials.
    it('is the service endpoint itself for any other server', () => {
        expect(defaultStsEndpoint('http://127.0.0.1:9000')).toBe('http://127.0.0.1:9000');
        expect(defaultStsEndpoint('minio.example.com:9000')).toBe('https://minio.example.com:9000');
        expect(defaultStsEndpoint('https://s3.wasabisys.com')).toBe('https://s3.wasabisys.com:443');
    });

    it("falls back to AWS's STS for an endpoint it cannot build", () => {
        expect(defaultStsEndpoint('ftp://minio.example.com')).toBe('https://sts.amazonaws.com');
    });

    it('defaults to https for an empty endpoint', () => {
        expect(defaultStsEndpoint('')).toBe('https://sts.amazonaws.com');
    });
});

describe('awsEndpointRegion', () => {
    it('reads the region every regional S3 host spelling names', () => {
        for (const [endpoint, region] of [
            ['https://s3.eu-west-1.amazonaws.com', 'eu-west-1'],
            ['s3-us-west-2.amazonaws.com', 'us-west-2'],
            ['https://s3.dualstack.ap-south-1.amazonaws.com', 'ap-south-1'],
            ['https://s3-fips.us-east-2.amazonaws.com', 'us-east-2'],
            ['https://s3-fips.dualstack.ca-central-1.amazonaws.com', 'ca-central-1'],
            ['https://bucket.vpce-0a1b2c3d.s3.eu-central-1.vpce.amazonaws.com', 'eu-central-1'],
            ['https://my-bucket.s3.eu-north-1.amazonaws.com', 'eu-north-1'],
            ['https://S3.EU-WEST-2.AMAZONAWS.COM', 'eu-west-2'],
            ['https://s3.us-gov-west-1.amazonaws.com', 'us-gov-west-1'],
        ]) {
            expect(awsEndpointRegion(endpoint), endpoint).toBe(region);
        }
    });

    it('answers us-east-1 for the regionless global hosts', () => {
        expect(awsEndpointRegion('https://s3.amazonaws.com')).toBe('us-east-1');
        expect(awsEndpointRegion('s3-external-1.amazonaws.com')).toBe('us-east-1');
        expect(awsEndpointRegion('https://my-bucket.s3.amazonaws.com')).toBe('us-east-1');
    });

    it('names nothing it cannot read, and nothing off AWS', () => {
        expect(awsEndpointRegion('https://s3-accelerate.amazonaws.com')).toBeUndefined();
        expect(awsEndpointRegion('https://nyc3.digitaloceanspaces.com')).toBeUndefined();
        expect(awsEndpointRegion('https://s3.eu-west-1.amazonaws.com.attacker.test')).toBeUndefined();
    });
});

describe('AWS partitions', () => {
    it('reads a partition from its region', () => {
        expect(awsPartition('eu-west-1')).toBe('aws');
        expect(awsPartition('cn-north-1')).toBe('aws-cn');
        expect(awsPartition('us-gov-west-1')).toBe('aws-us-gov');
        expect(awsPartition('eusc-de-east-1')).toBe('aws-eusc');
    });

    it('serves S3 under each partition\'s own suffix, GovCloud and ISO under the commercial one', () => {
        expect(awsHostSuffix('cn-north-1')).toBe('amazonaws.com.cn');
        expect(awsHostSuffix('eusc-de-east-1')).toBe('amazonaws.eu');
        expect(awsHostSuffix('us-gov-west-1')).toBe('amazonaws.com');
        expect(awsHostSuffix('us-iso-east-1')).toBe('amazonaws.com');
        expect(awsRegionalHost('eu-west-1')).toBe('s3.eu-west-1.amazonaws.com');
        expect(awsRegionalHost('cn-north-1')).toBe('s3.cn-north-1.amazonaws.com.cn');
    });
});
