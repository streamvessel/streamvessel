package com.streamvessel.be.service.storage;

import java.util.Collection;
import java.util.Comparator;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

/**
 * Hides the connection owner's cloud account in a provider's error text, for someone acting with
 * the owner's credentials who is not the owner: a share recipient, or a public link's visitor.
 *
 * AWS names the requesting principal in an AccessDenied, as in
 * {@code User: arn:aws:iam::123456789012:user/app is not authorized to perform: s3:GetObject},
 * and an explicit deny names the policy, organization id included. In an ARN the account becomes
 * {@code ***}, and so does every name after the type in an IAM, STS or Organizations resource,
 * one {@code ***} per name; the word {@code root} names no one and stays. Any other ARN keeps its
 * resource, and an ARN with no account, such as the S3 object {@code arn:aws:s3:::bucket/key}, is
 * left whole, digits in its key included. A 12-digit account id outside an ARN, alone or written
 * {@code 1234-5678-9012}, is masked too.
 */
public final class OwnerAccountMask {

    static final String MASK = "***";

    /** Services whose resource names the owner's principals or organization rather than data. */
    private static final Set<String> OWNER_PRIVATE_SERVICES = Set.of("iam", "sts", "organizations");

    /**
     * An ARN, taken whole so a number inside its resource is never read as a bare account id, or a
     * bare account id not part of a longer word; one between hyphens, as in an access point's host
     * {@code my-ap-123456789012.s3-accesspoint...}, is still masked. A resource ends before closing
     * punctuation. AWS writes ARNs in lower case; another provider may not.
     */
    private static final Pattern ARN_OR_ACCOUNT_ID = Pattern.compile(
            "(?<prefix>(?i:arn:aws[a-z-]*):(?<service>(?i:[a-z0-9-]+)):(?i:[a-z0-9-]*):)(?<account>\\d{12})?:"
                    + "(?<resource>[^\\s\"'<>()]*[^\\s\"'<>().,;:])?"
                    + "|(?<!\\w)\\d{12}(?!\\w)"
                    + "|(?<![\\w-])\\d{4}-\\d{4}-\\d{4}(?![\\w-])");

    private OwnerAccountMask() {}

    /** {@code text} with the owner's account and principal names replaced by {@code ***}; null stays null. */
    public static String mask(String text) {
        if (text == null) {
            return null;
        }
        Matcher match = ARN_OR_ACCOUNT_ID.matcher(text);
        StringBuilder masked = new StringBuilder();
        while (match.find()) {
            match.appendReplacement(masked, Matcher.quoteReplacement(masked(match)));
        }
        match.appendTail(masked);
        return masked.toString();
    }

    /**
     * As above, and each of {@code names} masked too where it stands as a word of its own: what an owner's
     * account is called by a storage that has no account id to recognise, such as Azure.
     */
    static String mask(String text, Collection<String> names) {
        String masked = mask(text);
        if (masked == null || names.isEmpty()) {
            return masked;
        }
        // The longest first: an address holds the account's name.
        String any = names.stream()
                .sorted(Comparator.comparingInt(String::length).reversed())
                .map(Pattern::quote)
                .collect(Collectors.joining("|"));
        return Pattern.compile("(?i)(?<![a-z0-9])(?:" + any + ")(?![a-z0-9])")
                .matcher(masked)
                .replaceAll(Matcher.quoteReplacement(MASK));
    }

    private static String masked(Matcher match) {
        if (match.group("prefix") == null) {
            return MASK;
        }
        if (match.group("account") == null) {
            return match.group();
        }

        String account = match.group("account");
        return match.group("prefix") + MASK + ":"
                + maskedResource(match.group("service"), match.group("resource"), account);
    }

    /**
     * {@code user/name}, {@code role/path/name}, {@code assumed-role/role/session} (a session name
     * is often an email), {@code policy/o-org/service_control_policy/p-id}: the type stays, each
     * name after it goes. Any other resource is kept, but for the account wherever it repeats
     * the ARN's own, as in an access point named {@code my-ap-123456789012}.
     */
    private static String maskedResource(String service, String resource, String account) {
        if (resource == null) {
            return "";
        }
        if ("root".equalsIgnoreCase(resource)) {
            return resource;
        }
        if (!OWNER_PRIVATE_SERVICES.contains(service.toLowerCase(Locale.ROOT))) {
            return resource.replace(account, MASK);
        }
        String[] segments = resource.split("/", -1);
        if (segments.length == 1) {
            return MASK;
        }
        return segments[0] + ("/" + MASK).repeat(segments.length - 1);
    }
}
