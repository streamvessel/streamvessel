import { Injectable } from '@angular/core';
import { map, Observable } from 'rxjs';
import { FeaturesService } from '../features.service';
import { FlagState } from '../feature-overrides';
import { ServerConfigStateService } from './server-config-state.service';
import { isDedicatedInstall, ServerConfigState, ServerSignIn, serverServes } from './server-config';
import { chromeExtension, desktopApp, packagedApp } from '../target';

interface ServerFeatureRule {
    /** The build flag that offers it. */
    flag: string;
    /** The key the server answers it under. */
    key: string;
    /** Targets that never show it, whatever the flag and the server say. */
    hiddenOn?: () => boolean;
    /** Targets that show it as Coming soon where it would otherwise be shown. */
    soonOn?: () => boolean;
    /** Shown only on the server's answer, never on the build flag alone. */
    needsAnswer?: boolean;
}

/**
 * The features a server can switch off. A target rule lives here, not beside a call site, so no
 * reader of `ServerFeatures` can skip it.
 */
export const SERVER_FEATURES = {
    sharing: { flag: 'CONNECTION_SHARING', key: 'sharing' },
    receiveShares: { flag: 'RECEIVE_SHARED_CONNECTIONS', key: 'sharing' },
    publicLinks: { flag: 'PUBLIC_LINKS', key: 'publicLinks' },
    mcp: { flag: 'MCP', key: 'mcp' },
    // The backend refuses a packaged app's token for webhooks.
    automations: { flag: 'AUTOMATIONS', key: 'automations', hiddenOn: packagedApp },
    logIngest: { flag: 'LOG_AGENTS', key: 'logIngest' },
    // Desktop's WebAuthFlow has no redirect address registered with them yet.
    zoom: { flag: 'ZOOM', key: 'zoom', soonOn: desktopApp },
    webex: { flag: 'WEBEX', key: 'webex', soonOn: desktopApp },
    // Not offered on desktop yet.
    connectionReports: { flag: 'CONNECTION_ISSUE_REPORT', key: 'connectionReports', hiddenOn: desktopApp },
    maintenance: { flag: 'MAINTENANCE', key: 'maintenance' },
    // It works on an account's connections alone. A server with no answer to give, or the desktop app
    // signed out, has none of it to offer.
    assistant: { flag: 'ASSISTANT', key: 'assistant', hiddenOn: chromeExtension, needsAnswer: true },
} satisfies Record<string, ServerFeatureRule>;

export type ServerFeature = keyof typeof SERVER_FEATURES;

/** What a surface does with a feature: shows it, shows a disabled entry tagged Coming soon, or leaves it out. */
export type Visibility = 'shown' | 'coming-soon' | 'hidden';

/**
 * Build flag and server together (docs/feature-flags.md § The server decides):
 *
 * | build flag  | server on   | server off | no answer from the server |
 * |-------------|-------------|------------|---------------------------|
 * | on          | shown       | hidden     | shown                     |
 * | coming-soon | coming-soon | hidden     | coming-soon               |
 * | off         | hidden      | hidden     | hidden                    |
 *
 * "No answer" is an older server (no such route), a packaged app signed out, or no answer and
 * nothing kept: the build flag alone decides, except for a feature that `needsAnswer`, hidden there.
 */
export function visibility(build: FlagState, served: boolean | null): Visibility {
    if (build === 'off' || served === false) {
        return 'hidden';
    }
    return build === 'on' ? 'shown' : 'coming-soon';
}

/** Whether the server serves a feature: true or false from its answer, null when there is none to go by. */
function served(state: ServerConfigState, feature: ServerFeature): boolean | null {
    return state.kind === 'config' ? serverServes(state.config, SERVER_FEATURES[feature].key) : null;
}

/**
 * The one reader of what the server serves, combined with what this build offers. Read it at the
 * moment of use (getters, guards at match time) or follow `changes$`: the answer arrives after
 * startup on a packaged app, and changes on sign-in and on a change of server.
 */
@Injectable({ providedIn: 'root' })
export class ServerFeatures {

    /** Emits at once and whenever the server's answer changes. */
    readonly changes$: Observable<void>;

    constructor(private features: FeaturesService, private store: ServerConfigStateService) {
        this.changes$ = store.state$.pipe(map(() => undefined));
    }

    state(feature: ServerFeature): Visibility {
        const rule: ServerFeatureRule = SERVER_FEATURES[feature];
        if (rule.hiddenOn?.()) return 'hidden';
        if (rule.needsAnswer && this.store.state.kind !== 'config') return 'hidden';
        const state = visibility(this.buildState(rule.flag), served(this.store.state, feature));
        return state === 'shown' && rule.soonOn?.() ? 'coming-soon' : state;
    }

    /** A build flag with no server switch, as a surface shows it. */
    buildVisibility(flag: string): Visibility {
        return visibility(this.buildState(flag), null);
    }

    /** Shown: on in this build and served (or no answer to go by). */
    shown(feature: ServerFeature): boolean {
        return this.state(feature) === 'shown';
    }

    /** The server answered that it does not serve this, whatever the build says. */
    switchedOff(feature: ServerFeature): boolean {
        return served(this.store.state, feature) === false;
    }

    /** Switched off by an answer from this session, not one kept from an earlier session that may be stale. */
    switchedOffNow(feature: ServerFeature): boolean {
        const state = this.store.state;
        return state.kind === 'config' && state.fresh && this.switchedOff(feature);
    }

    /** A storage provider's dedicated install, branded or not; false with no answer from the server. */
    dedicatedInstall(): boolean {
        return isDedicatedInstall(this.store.state);
    }

    /**
     * A shared connection's History: the server's answer says its shares carry it. False with no
     * answer, since an older server would drop the choice.
     */
    servesShareHistory(): boolean {
        return this.answered('shareHistory');
    }

    /**
     * An AI app key's History control: the server's answer says its keys take See history and Purge
     * history. False with no answer, since an older server would refuse a key holding them.
     */
    servesKeyHistory(): boolean {
        return this.answered('keyHistory');
    }

    /** True only where the server's answer names `feature` on; no answer, or an older server's, is false. */
    private answered(feature: string): boolean {
        const state = this.store.state;
        return state.kind === 'config' && state.config.features[feature] === true;
    }

    /** Not on a provider's install, whose terms cover its users. */
    profilePage(): boolean {
        return !this.dedicatedInstall();
    }

    /** How this server signs people in; null with no answer, where the default rule applies. */
    signIn(): ServerSignIn | null {
        const state = this.store.state;
        return state.kind === 'config' ? state.config.signIn : null;
    }

    /**
     * What this build offers, read through the one reader of the flags. `isEnabled` answers "on";
     * a FeaturesService double that implements only `isEnabled` reads everything else as off.
     */
    buildState(flag: string): FlagState {
        if (this.features.isEnabled(flag)) return 'on';
        return this.features.state?.(flag) === 'coming-soon' ? 'coming-soon' : 'off';
    }
}
