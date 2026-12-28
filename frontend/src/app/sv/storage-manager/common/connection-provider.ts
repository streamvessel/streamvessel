import { ValidatorFn, Validators } from '@angular/forms';
import {
    inferProviderFromEndpoint,
    PROVIDER_TEMPLATES,
    ProviderId,
    ProviderTemplate,
} from '@stream-vessel/s3-endpoint-kit';
import { endpointValidator } from '../../common/validators/validators';

/**
 * The provider a saved connection was made with: the one it recorded, while the app still
 * knows it, and otherwise the one its endpoint names. Neither store keeps the field today —
 * both forms strip it from the payload — so editing almost always infers.
 */
export function providerOfConnection(conn: { provider?: string; serviceEndpoint?: string } | null | undefined): ProviderId {
    return knownProvider(conn?.provider) ?? inferProviderFromEndpoint(conn?.serviceEndpoint ?? '');
}

/** `id` if this app has a template for it, which a value from storage or a URL may not. */
export function knownProvider(id: string | null | undefined): ProviderId | undefined {
    return PROVIDER_TEMPLATES.find(t => t.id === id)?.id;
}

/**
 * Required only where the provider has no endpoint of its own. AWS does: a blank endpoint is
 * its global one, on the device (the SDK) and in the account (the server's `resolveTarget`) alike.
 */
export function endpointValidatorsFor(template: ProviderTemplate): ValidatorFn[] {
    return template.requiresEndpoint ? [Validators.required, endpointValidator] : [endpointValidator];
}
