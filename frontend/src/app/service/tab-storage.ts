/**
 * The tab's sessionStorage, for small conveniences that may be lost: a private window or blocked
 * site data refuses it, and then a read finds nothing and a write or removal does nothing.
 */
export const tabStorage = {
    get(key: string): string | null {
        try {
            return sessionStorage.getItem(key);
        } catch {
            return null;
        }
    },
    set(key: string, value: string): void {
        try {
            sessionStorage.setItem(key, value);
        } catch {
            // Refused storage only loses the convenience.
        }
    },
    remove(key: string): void {
        try {
            sessionStorage.removeItem(key);
        } catch {
            // Nothing stored, nothing to remove.
        }
    },
};
