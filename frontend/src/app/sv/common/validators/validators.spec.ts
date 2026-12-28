import { FormControl } from '@angular/forms';
import { awsRoleArnValidator, bucketPathValidator, notBlankValidator } from './validators';

describe('bucketPathValidator', () => {
    const v = (s: string) => bucketPathValidator(new FormControl(s));

    it('accepts empty value (optional field)', () => {
        expect(v('')).toBeNull();
        expect(bucketPathValidator(new FormControl(null))).toBeNull();
    });

    it('accepts a valid bucket name', () => {
        expect(v('mybucket')).toBeNull();
        expect(v('my-bucket-1')).toBeNull();
        expect(v('my.bucket.com')).toBeNull();
    });

    it('accepts bucket + prefix', () => {
        expect(v('mybucket/team/projectA/')).toBeNull();
        expect(v('s3://mybucket/a/b')).toBeNull();
    });

    it('rejects uppercase bucket', () => {
        expect(v('MyBucket')).toEqual({ bucketName: true });
    });

    it('rejects bucket shorter than 3 chars', () => {
        expect(v('ab')).toEqual({ bucketName: true });
    });

    it('rejects bucket longer than 63 chars', () => {
        const long = 'a'.repeat(64);
        expect(v(long)).toEqual({ bucketName: true });
    });

    it('rejects bucket with ".."', () => {
        expect(v('my..bucket')).toEqual({ bucketName: true });
    });

    it('rejects bucket that looks like an IPv4', () => {
        expect(v('192.168.0.1')).toEqual({ bucketName: true });
    });

    it('rejects prefix containing backslash', () => {
        expect(v('mybucket/team\\bad')).toEqual({ bucketPrefix: true });
    });
});

describe('notBlankValidator', () => {
    it('rejects empty and whitespace-only values', () => {
        expect(notBlankValidator(new FormControl(''))).toEqual({ required: true });
        expect(notBlankValidator(new FormControl('   '))).toEqual({ required: true });
        expect(notBlankValidator(new FormControl(null))).toEqual({ required: true });
        expect(notBlankValidator(new FormControl('arn:aws:iam:::role/backup'))).toBeNull();
    });
});

describe('awsRoleArnValidator', () => {
    const check = (value: string) => awsRoleArnValidator(new FormControl(value));

    it('accepts a role ARN in every partition', () => {
        expect(check('arn:aws:iam::123456789012:role/Backup')).toBeNull();
        expect(check('arn:aws-cn:iam::123456789012:role/Backup')).toBeNull();
        expect(check('arn:aws-us-gov:iam::123456789012:role/Backup')).toBeNull();
        expect(check('arn:aws-iso-b:iam::123456789012:role/path/Backup')).toBeNull();
    });

    it('ignores surrounding whitespace, as a paste carries', () => {
        expect(check(' arn:aws:iam::123456789012:role/Backup ')).toBeNull();
    });

    it('rejects anything else under a translated key, and lets blank through', () => {
        expect(check('not-an-arn')).toEqual({ InvalidRoleArn: true });
        expect(check('arn:aws:iam:::role/backup')).toEqual({ InvalidRoleArn: true });
        expect(check('')).toBeNull();
    });
});
