import { AbstractControl, FormGroup, ValidationErrors } from "@angular/forms";
import {
    extractUrlParts,
    guessHostKind,
    ipv6PortWithoutBrackets,
    isAllowedProtocol,
    isValidFqdnOrSingleLabelName,
    isValidIPv4,
    isValidIPv6,
    isValidPort,
    parseBucketPath,
    plainRegion
} from '@stream-vessel/s3-endpoint-kit';

/**
 * Validates endpoints of the form:
 *  - FQDN
 *  - [protocol://]FQDN
 *  - FQDN[:port]
 *  - [protocol://]FQDN[:port]
 *  ...and the same with IPv4 or IPv6 instead of FQDN.
 *
 * Notes:
 *  - Allowed protocols: http, https
 *  - Ports: 1..65535
 *  - IPv6 with a port MUST use brackets: [2001:db8::1]:443
 *  - Bare IPv6 without port is allowed: 2001:db8::1
 *  - FQDN follows RFC-ish rules: labels 1–63, alnum + hyphen (no leading/trailing hyphen), TLD >= 2.
 */
export function endpointValidator(control: AbstractControl): ValidationErrors | null {
    const value = (control.value ?? '').toString().trim();
    if (!value) return null;

    const errors: Record<string, true> = {};
    const { protocol, host, portStr, bracketedIPv6, originalRest } = extractUrlParts(value);

    // protocol
    if (protocol && !isAllowedProtocol(protocol)) {
        errors["invalidProtocol"] = true;
    }

    // Host-kind based validations
    const kind = guessHostKind(host);

    if (kind === 'ipv6') {
        // Require brackets if a protocol is present OR if they effectively tried to add a port at the end.
        if ((protocol && !bracketedIPv6) || ipv6PortWithoutBrackets(originalRest)) {
            errors["invalidIpv6"] = true;
        }
        if (!isValidIPv6(host)) errors["invalidIpv6"] = true;
    } else if (kind === 'ipv4') {
        if (!isValidIPv4(host)) errors["invalidIpv4"] = true;
    } else {
        if (!isValidFqdnOrSingleLabelName(host)) errors["invalidFqdn"] = true;
    }

    // port
    if (portStr !== undefined && !isValidPort(portStr)) {
        errors["invalidPort"] = true;
    }

    return Object.keys(errors).length ? errors : null;
}


export function ipRequiresPathStyleValidator(group: AbstractControl): ValidationErrors | null {
    const fg = group as FormGroup;
    const endpointCtrl = fg.get('serviceEndpoint');
    const pathStyleCtrl = fg.get('pathStyle');

    if (!endpointCtrl || !pathStyleCtrl) {
        pathStyleCtrl.setErrors(null);
        return null;
    }

    const pathStyle = !!pathStyleCtrl.value;
    if (pathStyle) {
        pathStyleCtrl.setErrors(null);
        return null;
    }

    const endpoint = endpointCtrl.value as string | null | undefined;
    if (!endpoint) {
        pathStyleCtrl.setErrors(null);
        return null;
    }

    const { host } = extractUrlParts(endpoint.trim());
    const kind = guessHostKind(host);

    const isIpHost = (kind === 'ipv6' || kind === 'ipv4');

    if (!isIpHost) {
        pathStyleCtrl.setErrors(null);
        return null;
    }

    pathStyleCtrl.setErrors({ ipAddressRequiresPathStyle: true });
    pathStyleCtrl.markAsTouched();
    return { ipAddressRequiresPathStyle: true };
}


const BUCKET_NAME_RE = /^[a-z0-9][a-z0-9.\-]{1,61}[a-z0-9]$/;
const IPV4_RE = /^(\d{1,3}\.){3}\d{1,3}$/;

/**
 * Gate on what the user typed into Bucket / path.
 *
 * DELIBERATELY MORE PERMISSIVE than `isConfidentBucketName` in the endpoint-bucket detector,
 * and the two must NOT be merged — a false rejection here blocks saving a connection outright,
 * so this errs toward accepting, while the detector errs toward rejecting because a false
 * positive there silently rewrites the user's endpoint. The divergence is `xn--`, which AWS
 * bans but MinIO/R2/`other` may allow; see the detector for the full rationale.
 */
export function bucketPathValidator(control: AbstractControl): ValidationErrors | null {
    const value = (control.value ?? '').toString().trim();
    if (!value) return null;

    const { bucket, prefix } = parseBucketPath(value);

    if (!BUCKET_NAME_RE.test(bucket) || bucket.includes('..') || IPV4_RE.test(bucket)) {
        return { bucketName: true };
    }
    if (/[\\\x00]/.test(prefix)) {
        return { bucketPrefix: true };
    }
    return null;
}

/** The rule the server refuses a region by. Blank passes: no region is a valid choice. */
export function regionValidator(control: AbstractControl): ValidationErrors | null {
    const value = (control.value ?? '').toString().trim();
    return !value || plainRegion(value) ? null : { InvalidRegion: true };
}

/** Required, and not just spaces, which Validators.required lets through. */
export function notBlankValidator(control: AbstractControl): ValidationErrors | null {
    return (control.value ?? '').toString().trim() ? null : { required: true };
}

// Any partition: aws, aws-cn, aws-us-gov, aws-iso, aws-iso-b.
const AWS_ROLE_ARN = /^arn:aws(-[a-z]+)*:iam::\d{12}:role\/.+$/;

/** An AWS IAM role ARN. Blank passes, so pair it with notBlankValidator where one is required. */
export function awsRoleArnValidator(control: AbstractControl): ValidationErrors | null {
    const value = (control.value ?? '').toString().trim();
    return !value || AWS_ROLE_ARN.test(value) ? null : { InvalidRoleArn: true };
}

// STS's own rule for AssumeRole's ExternalId, which the server applies at save.
const EXTERNAL_ID = /^[\w+=,.@:/-]{2,1224}$/;

/** An STS external ID. Blank passes: it is optional. */
export function externalIdValidator(control: AbstractControl): ValidationErrors | null {
    const value = (control.value ?? '').toString().trim();
    return !value || EXTERNAL_ID.test(value) ? null : { InvalidExternalId: true };
}
