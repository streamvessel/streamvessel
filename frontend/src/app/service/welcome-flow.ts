import { InjectionToken, Type } from '@angular/core';
import type { ProviderId } from '@stream-vessel/s3-endpoint-kit';

/**
 * What the first-run welcome page says and offers. The page itself (`WelcomeComponent`) owns the
 * behaviour behind each call to action; a flow owns only the words, the order of steps and
 * whether the sign-in path is offered, so a build can change those without forking the page.
 *
 * Lives at app root rather than beside the lazy welcome page so a provider in an eager module
 * can replace it without pulling `SvModule` into the initial bundle.
 */
export interface WelcomeFlow {
    readonly title: string;
    readonly tagline: string;
    /** The reassurance card: `lead` in bold, `body` after it. */
    readonly assurance: { readonly lead: string; readonly body: string };
    /**
     * Heads the choice of what to connect: a button per kind of storage, S3 picked to start
     * with, and under it a tile per service of that kind. Each tile opens its dialog on it.
     * The kind buttons show only where the build has WebDAV; without it, S3's tiles alone.
     */
    readonly connectPrompt: string;
    readonly kindLabels: { readonly s3: string; readonly webdav: string };
    /** Head the S3 and WebDAV tiles. */
    readonly s3Prompt: string;
    readonly webdavPrompt: string;
    /**
     * Under the S3 tiles, opens a key-creation guide in a new tab: asks which provider first
     * (`setupGuidePrompt` heads a list of the providers in `setupGuides`, and "Other…", which
     * opens `setupGuideUrl`). With no `setupGuides` at all it opens `setupGuideUrl` straight away.
     */
    readonly setupGuideLabel: string;
    /** Under the WebDAV tiles: where to find the address and which password to use. */
    readonly webdavGuideLabel: string;
    readonly webdavGuideUrl: string;
    readonly setupGuideUrl: string;
    readonly setupGuides: Readonly<Partial<Record<ProviderId, string>>>;
    readonly setupGuidePrompt: string;
    /**
     * The sign-in line: `link` is the clickable part, `rest` the sentence after it. Null hides
     * the line. It is never shown where the build has no login, whatever the flow says.
     */
    readonly signIn: { readonly link: string; readonly rest: string } | null;
    readonly skipLabel: string;
    /**
     * Pages shown in order before the page above, which is always the last. Each moves on by
     * calling `WelcomeStepper.next()`. `welcome_shown` is reported once, for the flow, not per step.
     * The same class twice in a row keeps one instance, and its state, across both.
     */
    readonly steps: readonly Type<unknown>[];
}

/** Advances a welcome flow past the step currently on screen. Provided to every step. */
export abstract class WelcomeStepper {
    abstract next(): void;
}

export const DEFAULT_WELCOME_FLOW: WelcomeFlow = {
    title: 'Stream Vessel is installed',
    tagline: 'Browse and manage the files on your own storage.',
    assurance: {
        lead: 'Your credentials stay on this device.',
        body: 'Stream Vessel connects from your browser straight to your storage. '
            + 'We don\'t proxy your data through our servers and we don\'t see your keys or passwords.'
    },
    connectPrompt: 'What do you want to connect?',
    kindLabels: { s3: 'S3 storage', webdav: 'WebDAV server' },
    s3Prompt: 'Which service?',
    webdavPrompt: 'Which server?',
    setupGuideLabel: 'No access key yet? How to create one',
    webdavGuideLabel: 'Where to find your server\'s address and password',
    webdavGuideUrl: 'https://streamvessel.com/webdav-browser#connect',
    setupGuideUrl: 'https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_access-keys.html',
    // The provider pages on streamvessel.com, each with its "Set up" steps for a key.
    setupGuides: {
        aws: 'https://streamvessel.com/aws-s3-browser',
        r2: 'https://streamvessel.com/cloudflare-r2-browser',
        b2: 'https://streamvessel.com/backblaze-b2-browser',
        minio: 'https://streamvessel.com/minio-browser',
        wasabi: 'https://streamvessel.com/wasabi-browser',
        do_spaces: 'https://streamvessel.com/digitalocean-spaces-browser',
    },
    setupGuidePrompt: 'Which provider are the keys for?',
    signIn: {
        link: 'Sign in or sign up',
        rest: 'to a Stream Vessel Cloud account — it keeps your connections on every browser '
            + 'you use, and lets AI agents reach your storage over MCP. Signing up is free.'
    },
    skipLabel: 'Skip for now',
    steps: []
};

/**
 * The flow the welcome page runs. Today's flow unless a build provides its own, for instance
 * `{ provide: WELCOME_FLOW, useValue: { ...DEFAULT_WELCOME_FLOW, steps: [CloudAccountStep] } }`.
 */
export const WELCOME_FLOW = new InjectionToken<WelcomeFlow>('WELCOME_FLOW', {
    providedIn: 'root',
    factory: () => DEFAULT_WELCOME_FLOW
});
