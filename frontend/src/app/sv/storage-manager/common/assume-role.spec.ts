import { getProviderTemplate } from '@stream-vessel/s3-endpoint-kit';
import { roleArnRule, usesAssumeRole } from './assume-role';

describe('usesAssumeRole', () => {
    const ARN = 'arn:aws:iam::123456789012:role/r';

    it('is off while the switch is off, whatever else is set', () => {
        expect(usesAssumeRole({ assumeRole: false, roleArn: ARN, serviceEndpoint: 'minio.local:9000' })).toBe(false);
        expect(usesAssumeRole({})).toBe(false);
    });

    it('needs a role ARN on AWS', () => {
        expect(usesAssumeRole({ assumeRole: true, roleArn: ARN })).toBe(true);
        expect(usesAssumeRole({ assumeRole: true, roleArn: '' })).toBe(false);
        expect(usesAssumeRole({ assumeRole: true, roleArn: '   ' })).toBe(false);
        expect(usesAssumeRole({ assumeRole: true, roleArn: '', serviceEndpoint: 's3.eu-west-1.amazonaws.com' })).toBe(false);
    });

    // MinIO's AssumeRole takes no role.
    it('needs only the switch off AWS', () => {
        expect(usesAssumeRole({ assumeRole: true, roleArn: '', serviceEndpoint: 'minio.local:9000' })).toBe(true);
        expect(usesAssumeRole({ assumeRole: true, roleArn: ARN, serviceEndpoint: 'ceph.local' })).toBe(true);
    });
});

describe('roleArnRule', () => {
    const t = getProviderTemplate;

    it('is aws for the AWS provider, and for any provider on an AWS endpoint', () => {
        expect(roleArnRule(t('aws'), false)).toBe('aws');
        expect(roleArnRule(t('other'), true)).toBe('aws');
    });

    it('is required on Ceph, which names a role created on the cluster', () => {
        expect(roleArnRule(t('ceph'), false)).toBe('required');
    });

    it('is optional on MinIO and on an unknown server', () => {
        expect(roleArnRule(t('minio'), false)).toBe('optional');
        expect(roleArnRule(t('other'), false)).toBe('optional');
    });
});
