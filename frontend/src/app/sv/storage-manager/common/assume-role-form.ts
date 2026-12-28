import { FormGroup, ValidatorFn } from '@angular/forms';
import { clearAdvisoryErrors } from '../../common/forms/field-errors';
import { awsRoleArnValidator, notBlankValidator } from '../../common/validators/validators';
import { RoleArnRule } from './assume-role';

/** Assume-role controls and rules shared by the device and account connection forms. */
export const ASSUME_ROLE_FIELDS = ['assumeRole', 'roleArn', 'externalId', 'stsEndpoint'] as const;
export type AssumeRoleField = typeof ASSUME_ROLE_FIELDS[number];

const ROLE_ARN_VALIDATORS: Record<RoleArnRule, ValidatorFn[]> = {
    aws: [notBlankValidator, awsRoleArnValidator],
    required: [notBlankValidator],
    optional: [],
};

export const ROLE_ARN_COPY: Record<RoleArnRule, { placeholder: string; tooltip: string }> = {
    aws: { placeholder: '', tooltip: '' },
    required: { placeholder: 'e.g. arn:aws:iam:::role/backup', tooltip: 'The role created on the cluster with radosgw-admin role create' },
    optional: { placeholder: '', tooltip: 'MinIO needs none. Ceph needs the role to assume.' },
};

export function assumeRoleOn(form: FormGroup): boolean {
    return !!form.get('assumeRole')?.value;
}

/** The Role ARN's validators follow roleArnRule; the STS endpoint is always optional. */
export function syncRoleArnValidators(form: FormGroup, rule: RoleArnRule): void {
    const roleArn = form.get('roleArn');
    roleArn.setValidators(ROLE_ARN_VALIDATORS[rule]);
    roleArn.updateValueAndValidity({ emitEvent: false });
}

/**
 * Before Test or Save: drops the last test's verdicts on the role's fields, which are often fixed
 * elsewhere (a trust policy, the network), so they don't block a retry. Silent, like `clearAdvisoryErrors`.
 */
export function clearTestVerdicts(form: FormGroup): void {
    clearAdvisoryErrors(form);
    // With a role, STS rejects the keys too (InvalidClientTokenId), possibly for the wrong STS endpoint.
    const fields = ['roleArn', 'stsEndpoint', ...(assumeRoleOn(form) ? ['accessKey'] : [])];
    fields.forEach(name => form.get(name)?.updateValueAndValidity({ emitEvent: false }));
}

/** The switch just moved: on, the Role ARN takes the rule's validators; off, the fields are emptied. */
export function applyAssumeRoleSwitch(form: FormGroup, rule: RoleArnRule): void {
    if (assumeRoleOn(form)) {
        syncRoleArnValidators(form, rule);
    } else {
        clearAssumeRoleFields(form);
    }
}

export function clearAssumeRoleFields(form: FormGroup): void {
    const roleArn = form.get('roleArn');
    roleArn.clearValidators();
    roleArn.setValue('');
    form.get('stsEndpoint').setValue('');
    form.get('externalId').setValue('');
}
