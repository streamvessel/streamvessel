import { environment } from '../../environments/environment';

/** The terms of service this build links to, or null when it links to none. */
export function termsUrl(): string | null {
    return environment.legal.termsUrl || null;
}

/** The privacy policy this build links to, or null when it links to none. */
export function privacyUrl(): string | null {
    return environment.legal.privacyUrl || null;
}
