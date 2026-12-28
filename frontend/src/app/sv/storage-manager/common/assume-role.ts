import { ProviderTemplate, targetsAws } from '@stream-vessel/s3-endpoint-kit';

/**
 * Whether a connection reaches storage through STS AssumeRole. AWS needs a role to assume;
 * MinIO's AssumeRole takes none and issues temporary credentials for the user itself, so off
 * AWS the switch alone is enough. A blank service endpoint is AWS.
 */
export function usesAssumeRole(connection: { assumeRole?: boolean; roleArn?: string; serviceEndpoint?: string }): boolean {
    if (!connection?.assumeRole) return false;
    return !!connection.roleArn?.trim() || !targetsAws(connection.serviceEndpoint);
}

/**
 * What a connection's Role ARN must be while assume role is on: an AWS IAM role ARN (the AWS
 * provider, or an AWS endpoint under "Other…"), present in any shape (Ceph, whose ARNs carry no
 * account number), or nothing at all (MinIO, whose AssumeRole takes none; an unknown server).
 */
export type RoleArnRule = 'aws' | 'required' | 'optional';

export function roleArnRule(template: ProviderTemplate, onAwsEndpoint: boolean): RoleArnRule {
    if (template.id === 'aws' || onAwsEndpoint) return 'aws';
    return template.roleArnRequired ? 'required' : 'optional';
}

/** The server's codes for STS refusing the role itself: on `roleArn`, with STS's own words in `provider.message`. */
export const STS_ROLE_REFUSALS: ReadonlySet<string> = new Set(['AssumeRoleDenied', 'InvalidRoleArn']);

/**
 * A refused AssumeRole in words, by role rule: MinIO assumes no role, so its keys are at fault;
 * Ceph's roles carry their policy on the cluster. A null `form` is the code's own translation.
 */
export const ROLE_REFUSED: Record<RoleArnRule, { form: string | null; explorer: string | null; explorerTitle?: string }> = {
    aws: {
        form: null,
        explorer: 'Edit the connection and check its role ARN, and that the role\'s trust policy lets the connection\'s keys assume it.',
    },
    required: {
        form: 'Cannot assume this role. Check that its assume-role policy on the cluster trusts this user.',
        explorer: 'Edit the connection and check its role ARN, and that the role\'s policy on the cluster trusts the connection\'s keys.',
    },
    optional: {
        form: 'The server refused to issue temporary credentials. Check that this user may call STS AssumeRole on it.',
        explorer: 'Edit the connection and check that its keys may call STS AssumeRole on the server.',
        explorerTitle: 'The server refused the connection temporary credentials',
    },
};
