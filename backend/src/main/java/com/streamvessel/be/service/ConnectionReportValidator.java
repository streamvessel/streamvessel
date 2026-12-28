package com.streamvessel.be.service;

import static com.streamvessel.be.util.JsonNodes.text;

import java.math.BigDecimal;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Pattern;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;

/**
 * Envelope-only validation. Everything inside {@code attempts} and {@code error} is opaque and
 * grows as providers surface new detail, so unknown keys are never a rejection reason.
 *
 * <p>The one thing checked at every depth is storability: a value Jackson parses happily but jsonb
 * refuses is a 500 an anonymous caller can repeat at will, and it stores no row, so none of the
 * three ceilings ever bounds it.
 */
@Component
public class ConnectionReportValidator {

    /**
     * Canonical form only. UUID.fromString is lenient — "1-1-1-1-1" parses — which would make the
     * stored value diverge from the string echoed back, put in the mail subject and used as the
     * attachment filename, and would let two raw strings dedupe against each other.
     */
    private static final Pattern CANONICAL_UUID =
            Pattern.compile("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$");

    /** Deliberately loose: this is a contact address, not a credential, and RFC 5322 is not. */
    private static final Pattern EMAIL = Pattern.compile("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$");

    private static final int MAX_EMAIL_LENGTH = 255;

    /**
     * Postgres numeric, which is what jsonb stores every JSON number as: at most 16383 digits after
     * the decimal point and 131072 before it. Either side is reachable from a short literal — an
     * exponent is all it takes — and beyond them the insert answers 22003.
     */
    private static final int MAX_NUMERIC_SCALE = 16383;

    private static final int MAX_NUMERIC_WEIGHT = 131072;

    public record ValidatedEnvelope(UUID reportId, String rawReportId, int schemaVersion, String contactEmail) {}

    public ValidatedEnvelope validate(JsonNode root) {
        if (root == null || !root.isObject()) {
            throw new ReportRejectedException(400, "invalid_body");
        }

        String rawReportId = text(root.get("reportId"));
        if (rawReportId == null || !CANONICAL_UUID.matcher(rawReportId).matches()) {
            throw new ReportRejectedException(400, "invalid_report_id");
        }

        // canConvertToInt as well as isIntegralNumber, and before asInt: a LongNode is integral, and
        // Jackson 3's asInt() throws rather than truncating, so 4294967297 used to escape as a
        // JsonNodeException no handler here matches — Boot's default /error 500, before any query.
        JsonNode schemaVersion = root.get("schemaVersion");
        if (schemaVersion == null
                || !schemaVersion.isIntegralNumber()
                || !schemaVersion.canConvertToInt()
                || schemaVersion.asInt() < 1) {
            throw new ReportRejectedException(400, "invalid_schema_version");
        }

        JsonNode contact = root.get("contact");
        String email = contact == null ? null : text(contact.get("email"));
        if (email == null
                || email.isBlank()
                || email.length() > MAX_EMAIL_LENGTH
                || !EMAIL.matcher(email).matches()) {
            throw new ReportRejectedException(400, "invalid_contact_email");
        }

        JsonNode attempts = root.get("attempts");
        if (attempts == null || !attempts.isArray()) {
            throw new ReportRejectedException(400, "invalid_attempts");
        }

        rejectUnstorable(root);

        return new ValidatedEnvelope(UUID.fromString(rawReportId), rawReportId, schemaVersion.asInt(), email);
    }

    /** Keys as well as values: jsonb stores both as text and refuses either for the same reasons. */
    private void rejectUnstorable(JsonNode node) {
        if (node.isString()) {
            rejectUnstorableText(node.asString());
            return;
        }
        if (node.isNumber()) {
            rejectUnstorableNumber(node);
            return;
        }
        if (node.isObject()) {
            // properties(), not fields(): Jackson 3 removed the latter.
            for (Map.Entry<String, JsonNode> field : node.properties()) {
                rejectUnstorableText(field.getKey());
                rejectUnstorable(field.getValue());
            }
            return;
        }
        if (node.isArray()) {
            node.forEach(this::rejectUnstorable);
        }
    }

    /**
     * A NUL (22P05) or a lone surrogate ("invalid input syntax for type json"), neither of which
     * Jackson objects to. The surrogate half is not merely an abuse vector: the client shortens
     * oversized strings by UTF-16 code unit, so a cut through an emoji leaves a high surrogate with
     * no low one and {@code JSON.stringify} emits it as a well-formed escape — a report that would
     * then fail on every retry, losing exactly the diagnostic this endpoint exists to collect.
     */
    private static void rejectUnstorableText(String text) {
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (c == '\0' || Character.isLowSurrogate(c)) {
                throw new ReportRejectedException(400, "invalid_payload");
            }
            if (Character.isHighSurrogate(c)) {
                if (i + 1 == text.length() || !Character.isLowSurrogate(text.charAt(i + 1))) {
                    throw new ReportRejectedException(400, "invalid_payload");
                }
                i++; // a well-formed pair: step past its low half, which is not a lone one
            }
        }
    }

    /**
     * The literal's exact decimal, which is only available because {@code SupportController} parses
     * floats as BigDecimal: a double drops the exponent, folding 1e-17000 into a plain 0.0 that
     * nothing can tell from a legitimate zero, and Postgres then refuses the insert.
     */
    private static void rejectUnstorableNumber(JsonNode node) {
        // Empty when the node holds no exact decimal at all — a double already overflowed to
        // Infinity, which is the same refusal reached by a different route.
        BigDecimal value = node.decimalValueOpt().orElse(null);
        if (value == null
                || value.scale() > MAX_NUMERIC_SCALE
                || value.precision() - value.scale() > MAX_NUMERIC_WEIGHT) {
            throw new ReportRejectedException(400, "invalid_payload");
        }
    }
}
