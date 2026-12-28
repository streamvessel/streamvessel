import {
    IAMClient,
    CreateRoleCommand,
    PutRolePolicyCommand,
    EntityAlreadyExistsException,
} from '@aws-sdk/client-iam';
import { CreateBucketCommand } from '@aws-sdk/client-s3';
import { getMinistackS3 } from './s3';
import {
    MINISTACK_ACCESS_KEY,
    MINISTACK_DEFAULT_BUCKET,
    MINISTACK_SECOND_BUCKET,
    MINISTACK_ENDPOINT,
    MINISTACK_REGION,
    MINISTACK_ROLE_NAME,
    MINISTACK_SECRET_KEY,
} from '../fixtures/ministack';

// The MiniStack state every S3 spec assumes: both buckets, and the role assume-role
// specs name. Shared by extension.setup.ts and the desktop suite, which has no setup
// project and so provisions from its own beforeAll. Idempotent: a container that
// already holds all of it is left as it is.

const trustPolicy = JSON.stringify({
    Version: '2012-10-17',
    Statement: [{
        Effect: 'Allow',
        Principal: { AWS: '*' },
        Action: 'sts:AssumeRole',
    }],
});

// MiniStack accepts wildcard resource; real AWS would require the bucket ARN.
// Kept as '*' for simplicity since this is a local-only e2e setup.
const s3ReadPolicy = JSON.stringify({
    Version: '2012-10-17',
    Statement: [{
        Effect: 'Allow',
        Action: ['s3:ListAllMyBuckets', 's3:ListBucket'],
        Resource: '*',
    }],
});

async function ignoreAlreadyExists<T>(promise: Promise<T>): Promise<T | undefined> {
    try {
        return await promise;
    } catch (err: any) {
        if (err instanceof EntityAlreadyExistsException) return undefined;
        if (err?.name === 'BucketAlreadyOwnedByYou' || err?.name === 'BucketAlreadyExists') return undefined;
        throw err;
    }
}

export async function provisionMinistack(): Promise<void> {
    const iam = new IAMClient({
        endpoint: MINISTACK_ENDPOINT,
        region: MINISTACK_REGION,
        credentials: {
            accessKeyId: MINISTACK_ACCESS_KEY,
            secretAccessKey: MINISTACK_SECRET_KEY,
        },
    });
    const s3 = getMinistackS3();

    // Role with trust policy that allows any principal to assume it.
    await ignoreAlreadyExists(iam.send(new CreateRoleCommand({
        RoleName: MINISTACK_ROLE_NAME,
        AssumeRolePolicyDocument: trustPolicy,
    })));

    // Inline S3 read policy attached to the role so the assumed credentials can list buckets.
    // A put, so it overwrites rather than conflicts on a second run.
    await iam.send(new PutRolePolicyCommand({
        RoleName: MINISTACK_ROLE_NAME,
        PolicyName: 'e2e-s3-read',
        PolicyDocument: s3ReadPolicy,
    }));

    await ignoreAlreadyExists(s3.send(new CreateBucketCommand({
        Bucket: MINISTACK_DEFAULT_BUCKET,
    })));

    await ignoreAlreadyExists(s3.send(new CreateBucketCommand({
        Bucket: MINISTACK_SECOND_BUCKET,
    })));
}
