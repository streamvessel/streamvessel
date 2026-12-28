/**
 * The storage provider's name, as a dedicated install's branding gives it (`BrandingService`), for
 * the sentences that must name who to contact: a federated connection's errors. Kept here,
 * set as the branding arrives, so those sentences stay pure functions, as `backend-url.ts` keeps
 * the server for `backendOrigin()`. Null on every other install, and before the server answers.
 */
let current: string | null = null;

/** "Acme Cloud", or "your storage provider" where the install named none. */
export function providerNameOrDefault(): string {
    return current ?? 'your storage provider';
}

/** The same, to start a sentence: "Your storage provider". */
export function providerNameAtStart(): string {
    const name = providerNameOrDefault();
    return name.charAt(0).toUpperCase() + name.slice(1);
}

/** Called by the bound `BrandingService` only (and by specs, which reset it to null). */
export function setProviderName(name: string | null): void {
    current = name || null;
}
