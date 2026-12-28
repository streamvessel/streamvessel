import { detectBucketInEndpoint, EndpointBucketDetection, ProviderId } from '@stream-vessel/s3-endpoint-kit';
import { AnalyticsService } from '../../../../service/analytics.service';
import { ConnectionType } from '../../service/dto/S3Connection';

/** The two form values an offer is derived from. */
export interface EndpointBucketOfferInput {
    provider?: ProviderId;
    serviceEndpoint?: string;
}

/**
 * The bucket-in-endpoint offer of one connection form: the typing-time hint, the confirmation a
 * test can bring back, and the telemetry that counts them. Shared by both forms so the counting
 * rules, which are easy to get subtly wrong, live in one place.
 *
 * The form keeps the patch itself (`serviceEndpoint` and `bucketPath` are its controls); this
 * only decides what is offered and reports it.
 */
export class EndpointBucketOffer {
    /** Detected from the endpoint as typed. */
    hint: EndpointBucketDetection | null = null;
    /**
     * Bucket-in-endpoint confirmed by a test response. Held apart from the test result because a
     * bucket-scoped endpoint frequently makes the test *fail*, and that is precisely when the fix
     * is most useful.
     */
    confirmed: EndpointBucketDetection | null = null;
    /**
     * `provider:serviceEndpoint` the user last waved the hint off for, or null. Keyed rather than
     * a bare flag because the form re-derives on every control's change — a boolean would
     * resurrect the hint as soon as the user typed into the secret-key field.
     */
    private dismissedHostKey: string | null = null;
    /** Whether the offer currently on screen has already been counted. */
    private reported = false;

    /**
     * @param hintOnScreen whether the hint, when there is one, would actually render. It renders
     *        inside the Service endpoint field, which a provider such as AWS hides — and a
     *        detection behind a hidden field is no offer at all.
     */
    constructor(private analytics: AnalyticsService,
                private connectionType: ConnectionType,
                private hintOnScreen: () => boolean) {
    }

    /** Re-derive after any form change. A confirmation belonged to the values it was tested with. */
    update(values: EndpointBucketOfferInput): void {
        this.confirmed = null;
        const hostKey = EndpointBucketOffer.hostKey(values);
        if (hostKey === this.dismissedHostKey) {
            this.hint = null;
        } else {
            // Key moved on — re-arm, so returning to a previously dismissed endpoint shows it again.
            this.dismissedHostKey = null;
            this.hint = detectBucketInEndpoint(values.serviceEndpoint ?? '', values.provider ?? 'aws');
        }
        // Sync on both paths: the dismissed branch is what takes the offer off screen, and
        // failing to reset there would suppress the report when the offer is later re-shown.
        this.sync();
    }

    dismiss(values: EndpointBucketOfferInput): void {
        this.dismissedHostKey = EndpointBucketOffer.hostKey(values);
        if (this.hint) {
            this.analytics.trackBucketSplitDismissed(this.connectionType);
        }
        this.hint = null;
        this.sync();
    }

    /** What a test response said about the endpoint, or null when it said nothing. */
    confirm(detection: EndpointBucketDetection | null): void {
        this.confirmed = detection;
        this.sync();
    }

    applied(source: 'hint' | 'banner'): void {
        this.analytics.trackBucketSplitApplied(source, this.connectionType);
    }

    /** The detection a report should describe: the confirmed one, else the hint. */
    get detection(): EndpointBucketDetection | null {
        return this.confirmed ?? this.hint;
    }

    /**
     * Whether an offer is actually on screen right now — mirroring the templates, where the
     * banner replaces the hint once a test confirms the endpoint, so the two are never visible
     * at once.
     */
    private get onScreen(): boolean {
        if (this.confirmed) return true;
        return !!this.hint && this.hintOnScreen();
    }

    /**
     * Reports one offer per period of visibility, on the rising edge.
     *
     * Counting detections instead would be wrong in four ways, all of which distort the accept
     * rate rather than merely limit it: an offer that moves from hint to banner is one offer,
     * not two, while `bucket_split_applied` fires once; a detection behind a hidden endpoint
     * field is no offer at all; editing the bucket portion of a URL re-detects on every keypress
     * while the hint stays up; and a Set keyed on detection content never re-arms, so a second
     * dismissal of a re-shown offer could push `ignored` negative.
     */
    private sync(): void {
        if (!this.onScreen) {
            this.reported = false;
            return;
        }
        if (this.reported) return;
        this.reported = true;
        this.analytics.trackBucketSplitSuggested(this.connectionType);
    }

    private static hostKey(values: EndpointBucketOfferInput): string {
        return `${values.provider}:${values.serviceEndpoint}`;
    }
}
