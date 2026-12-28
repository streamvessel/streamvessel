import { CredentialAdvice, CredentialField, getProviderTemplate, ProviderId } from '@stream-vessel/s3-endpoint-kit';

/** Credential advice as shown under its field. */
export interface ShownAdvice {
    field: CredentialField;
    text: string;
    suggestedProvider?: ProviderId;
    suggestedLabel?: string;
}

const TOKEN_TEXT = {
    cloudflare: 'This looks like a Cloudflare API token, which can\'t sign storage requests. '
        + 'In Cloudflare, open R2 › Manage API tokens and copy the Access Key ID and Secret Access Key it shows.',
    digitalocean: 'This looks like a DigitalOcean API token. Spaces needs a Spaces access key, '
        + 'created under Spaces Object Storage › Access Keys.',
};

export function adviceText(advice: CredentialAdvice, selected: ProviderId): ShownAdvice {
    const field = advice.field;
    switch (advice.kind) {
        case 'api-token':
            return { field, text: TOKEN_TEXT[advice.token] };
        case 'secret-in-access-field':
            return { field, text: 'This looks like a secret key. Put it in the Secret key field, and the Access Key ID here.' };
        case 'other-provider': {
            const label = getProviderTemplate(advice.suggestedProvider).label;
            return { field, text: `This looks like ${withArticle(label)} key.`,
                suggestedProvider: advice.suggestedProvider, suggestedLabel: label };
        }
        case 'unexpected-shape': {
            const what = field === 'accessKey' ? 'access key' : 'secret key';
            return { field, text: `This doesn't look like ${withArticle(getProviderTemplate(selected).label)} ${what}.` };
        }
    }
}

function withArticle(label: string): string {
    return `${/^[AEIOU]/i.test(label) ? 'an' : 'a'} ${label}`;
}
