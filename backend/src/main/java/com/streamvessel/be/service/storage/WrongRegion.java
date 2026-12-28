package com.streamvessel.be.service.storage;

import java.nio.charset.StandardCharsets;
import java.util.Optional;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import software.amazon.awssdk.awscore.exception.AwsErrorDetails;
import software.amazon.awssdk.services.s3.model.S3Exception;

/**
 * The region a refusal says the request should have been signed for, when it is a wrong-region
 * refusal at all. Read the way the frontend's {@code parseRegionFromError} reads it: the phrase
 * AWS and its imitators put in the message ({@code the region 'us-east-1' is wrong; expecting
 * 'eu-cz-1'}, under {@code AuthorizationHeaderMalformed} or, as some providers send it, under a
 * 401 {@code AccessDenied}), then the {@code Region} element of the error body, then the
 * {@code x-amz-bucket-region} header. The last two only on a refusal that is about the region,
 * since AWS sends that header on answers that are not.
 *
 * The phrase is matched loosely because providers vary it: MinIO leaves out the region it
 * refused ({@code the region is wrong; expecting 'eu-west-1'.}), Oracle drops the quotes
 * ({@code the region eu-west-1 is wrong; expecting eu-frankfurt-1;}), and RunPod sends its quotes
 * as entities.
 *
 * The region comes off the wire and ends up in a signature, a stored hint and a message to the
 * user, so anything that is not a plain region name is no answer.
 */
final class WrongRegion {

    /** A quoted region is taken whole and judged by {@link PlainRegion#of}; a bare one must end at a separator, so
     *  {@code expecting evil.example.com} is no answer rather than {@code evil}. */
    private static final String REGION = "(?:'([^']*)'|\"([^\"]*)\"|([A-Za-z0-9_-]+)(?=[\\s;,]|\\.(?:\\s|$)|$))";

    private static final Pattern EXPECTING =
            Pattern.compile("is wrong;\\s*expecting\\s+" + REGION, Pattern.CASE_INSENSITIVE);
    private static final Pattern SIGNED =
            Pattern.compile("region\\s+" + REGION + "\\s+is wrong", Pattern.CASE_INSENSITIVE);
    private static final Pattern REGION_ELEMENT = Pattern.compile("<Region>([^<]+)</Region>");

    /** The only statuses a region refusal is sent with; anything else is not parsed at all. */
    private static final Set<Integer> REFUSAL_STATUSES = Set.of(301, 400, 401, 403);

    private WrongRegion() {}

    /** The refusal as a {@link RegionMismatch}, the signed region filled in only where the message names it. */
    static Optional<RegionMismatch> of(S3Exception e) {
        Matcher signed = SIGNED.matcher(message(e));
        String signedRegion = signed.find() ? quotedOrBare(signed).orElse(null) : null;
        // A refusal that expects the region it was signed for is the provider's own fault, not a mismatch.
        return expectedRegion(e)
                .filter(expected -> !expected.equals(signedRegion))
                .map(expected -> new RegionMismatch(signedRegion, expected));
    }

    static Optional<String> expectedRegion(S3Exception e) {
        if (!REFUSAL_STATUSES.contains(e.statusCode())) {
            return Optional.empty();
        }
        Matcher m = EXPECTING.matcher(message(e));
        if (m.find()) {
            return quotedOrBare(m);
        }
        AwsErrorDetails details = e.awsErrorDetails();
        if (details == null || !aboutRegion(details.errorCode(), e.statusCode())) {
            return Optional.empty();
        }
        if (details.rawResponse() != null) {
            Matcher element = REGION_ELEMENT.matcher(details.rawResponse().asString(StandardCharsets.UTF_8));
            if (element.find()) {
                return PlainRegion.of(element.group(1));
            }
        }
        return details.sdkHttpResponse() == null
                ? Optional.empty()
                : details.sdkHttpResponse()
                        .firstMatchingHeader("x-amz-bucket-region")
                        .flatMap(PlainRegion::of);
    }

    private static boolean aboutRegion(String errorCode, int status) {
        return "AuthorizationHeaderMalformed".equals(errorCode)
                // A presigned URL's refusal: Swift's s3api sends it with the Region element.
                || "AuthorizationQueryParametersError".equals(errorCode)
                || "PermanentRedirect".equals(errorCode)
                || status == 301;
    }

    private static Optional<String> quotedOrBare(Matcher m) {
        for (int group = 1; group <= 3; group++) {
            if (m.group(group) != null) {
                return PlainRegion.of(m.group(group));
            }
        }
        return Optional.empty();
    }

    private static String message(S3Exception e) {
        return String.valueOf(e.getMessage())
                .replace("&#39;", "'")
                .replace("&apos;", "'")
                .replace("&quot;", "\"");
    }
}
