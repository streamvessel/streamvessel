import { Injectable } from '@angular/core';

/**
 * "Sign in again" for a federated connection whose provider sign-in expired (`FederatedSignInRequired`).
 * This default has nowhere to send the user, so no button is offered and the message alone says what
 * to do. `EeModule` binds the provider's sign-in, which `implements` this class.
 */
@Injectable({ providedIn: 'root' })
export class FederatedSignIn {

    /** Whether Sign in again has somewhere to go. Read per use. */
    get available(): boolean {
        return false;
    }

    signIn(): void {
        // Nowhere to go: `available` is false, so nothing offers it.
    }
}
