import { Injectable } from '@angular/core';
import { environment } from "../../environments/environment";
import { FeatureOverrides, FlagState, flagState, resolveFeatureOverrides, sessionOverrideStorage } from "./feature-overrides";


/**
 * The one reader of environment.features: what this client build offers. Flags are listed in
 * docs/feature-flags.md. A server feature also needs the server to serve it: ask `ServerFeatures`.
 */
@Injectable({
    providedIn: 'root'
})
export class FeaturesService {

    private readonly overrides: FeatureOverrides;

    constructor() {
        this.overrides = resolveFeatureOverrides(window.location.href, sessionOverrideStorage());
        if (Object.keys(this.overrides).length > 0) {
            console.info('[features] overrides active for this session:', this.overrides);
        }
    }

    state(feature: string): FlagState {
        return Object.hasOwn(this.overrides, feature)
            ? this.overrides[feature]
            : flagState((environment?.features as Record<string, unknown> | undefined)?.[feature]);
    }

    isEnabled(feature: string): boolean {
        return this.state(feature) === 'on';
    }

}
