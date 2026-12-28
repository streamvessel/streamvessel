// Constants for the MiniStack-backed e2e suites. The IAM role + S3 buckets are
// provisioned by helpers/ministack-provision.ts.

import { MINISTACK_PORT } from '../env';

export const MINISTACK_ENDPOINT = `http://127.0.0.1:${MINISTACK_PORT}`;
export const MINISTACK_REGION = 'us-east-1';

// Any 16+ character key is accepted by MiniStack for service calls. We use
// deterministic values so tests don't need a creds round-trip via .cache files.
export const MINISTACK_ACCESS_KEY = 'e2e-access-key';
export const MINISTACK_SECRET_KEY = 'e2e-secret-key-e2e';

// LocalStack-compatible default account id. MiniStack uses the same.
const MINISTACK_ACCOUNT_ID = '000000000000';

export const MINISTACK_ROLE_NAME = 'e2e-assume-role';
export const MINISTACK_ROLE_ARN = `arn:aws:iam::${MINISTACK_ACCOUNT_ID}:role/${MINISTACK_ROLE_NAME}`;

export const MINISTACK_DEFAULT_BUCKET = 'e2e-default-bucket';

// Must sort AFTER the default: the bucket-selector auto-picks buckets[0] from
// ListBuckets, so a name ordering before it would silently retarget every spec.
export const MINISTACK_SECOND_BUCKET = 'e2e-second-bucket';
