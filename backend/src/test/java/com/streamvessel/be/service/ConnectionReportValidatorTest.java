package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.catchThrowableOfType;

import org.junit.jupiter.api.Test;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;

class ConnectionReportValidatorTest {

    /**
     * Configured exactly as SupportController's is: with plain doubles an exponent is lost before
     * the validator ever sees it, so the numeric cases below would not reproduce here.
     */
    private static final ObjectMapper MAPPER = JsonMapper.builder()
            .enable(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS)
            .build();

    private static final String ID = "3f1a5c88-3e5a-4c6e-9a1b-2d7e4f8a0b13";

    private final ConnectionReportValidator validator = new ConnectionReportValidator();

    private JsonNode parse(String json) throws Exception {
        return MAPPER.readTree(json);
    }

    private String envelope(String reportId, String schemaVersion, String contact, String attempts) {
        return """
                {"reportId":%s,"schemaVersion":%s,"contact":%s,"attempts":%s}""".formatted(reportId, schemaVersion, contact, attempts);
    }

    private String valid() {
        return envelope("\"" + ID + "\"", "1", "{\"email\":\"user@example.com\"}", "[]");
    }

    @Test
    void acceptsAMinimalValidEnvelope() throws Exception {
        var result = validator.validate(parse(valid()));

        assertThat(result.reportId().toString()).isEqualTo(ID);
        assertThat(result.rawReportId()).isEqualTo(ID);
        assertThat(result.schemaVersion()).isEqualTo(1);
        assertThat(result.contactEmail()).isEqualTo("user@example.com");
    }

    @Test
    void rejectsABodyThatIsNotAnObject() throws Exception {
        assertThatThrownBy(() -> validator.validate(parse("[1,2,3]"))).isInstanceOf(ReportRejectedException.class);
        assertThatThrownBy(() -> validator.validate(parse("\"a string\""))).isInstanceOf(ReportRejectedException.class);
    }

    @Test
    void rejectsAMissingOrNonCanonicalReportId() throws Exception {
        // UUID.fromString would accept "1-1-1-1-1", canonicalizing it — so the stored value would
        // diverge from the string we echo, and two raw strings would dedupe against each other.
        for (String bad : new String[] {"null", "\"\"", "\"1-1-1-1-1\"", "\"not-a-uuid\"", "42"}) {
            var thrown = catchThrowableOfType(
                    ReportRejectedException.class,
                    () -> validator.validate(parse(envelope(bad, "1", "{\"email\":\"user@example.com\"}", "[]"))));
            assertThat(thrown).as("reportId %s", bad).isNotNull();
            assertThat(thrown.getCode()).isEqualTo("invalid_report_id");
        }
    }

    @Test
    void rejectsAMissingOrNonPositiveSchemaVersion() throws Exception {
        // The out-of-int pair is the regression: isIntegralNumber is true for a LongNode and
        // Jackson 3's asInt() throws instead of truncating, so these escaped every handler as a
        // JsonNodeException — Boot's default /error 500, reachable before any query touches the DB.
        for (String bad : new String[] {"null", "0", "-1", "\"1\"", "4294967297", "-4294967297"}) {
            var thrown = catchThrowableOfType(
                    ReportRejectedException.class,
                    () -> validator.validate(
                            parse(envelope("\"" + ID + "\"", bad, "{\"email\":\"user@example.com\"}", "[]"))));
            assertThat(thrown).as("schemaVersion %s", bad).isNotNull();
            assertThat(thrown.getStatus()).as("schemaVersion %s", bad).isEqualTo(400);
            assertThat(thrown.getCode()).as("schemaVersion %s", bad).isEqualTo("invalid_schema_version");
        }
    }

    @Test
    void acceptsASchemaVersionAboveOne() throws Exception {
        // Pinning to 1 would break reporting the moment the frontend bumps it.
        var result =
                validator.validate(parse(envelope("\"" + ID + "\"", "2", "{\"email\":\"user@example.com\"}", "[]")));

        assertThat(result.schemaVersion()).isEqualTo(2);
    }

    @Test
    void rejectsAMissingOrMalformedContactEmail() throws Exception {
        for (String bad :
                new String[] {"{}", "{\"email\":\"\"}", "{\"email\":\"  \"}", "{\"email\":\"no-at-sign\"}", "null"}) {
            assertThatThrownBy(() -> validator.validate(parse(envelope("\"" + ID + "\"", "1", bad, "[]"))))
                    .as("contact %s", bad)
                    .isInstanceOf(ReportRejectedException.class);
        }
    }

    @Test
    void rejectsAnEmailOver255Characters() throws Exception {
        String long_ = "a".repeat(250) + "@example.com";
        assertThatThrownBy(() -> validator.validate(
                        parse(envelope("\"" + ID + "\"", "1", "{\"email\":\"" + long_ + "\"}", "[]"))))
                .isInstanceOf(ReportRejectedException.class);
    }

    @Test
    void rejectsMissingAttemptsOrANonArray() throws Exception {
        for (String bad : new String[] {"null", "{}", "\"[]\""}) {
            assertThatThrownBy(() -> validator.validate(
                            parse(envelope("\"" + ID + "\"", "1", "{\"email\":\"user@example.com\"}", bad))))
                    .as("attempts %s", bad)
                    .isInstanceOf(ReportRejectedException.class);
        }
    }

    @Test
    void rejectsNulInAStringValue() throws Exception {
        // Postgres rejects a NUL inside a jsonb string (22P05) while Jackson decodes it happily.
        String body = envelope("\"" + ID + "\"", "1", "{\"email\":\"user@example.com\"}", "[{\"name\":\"a\\u0000b\"}]");

        var thrown = catchThrowableOfType(ReportRejectedException.class, () -> validator.validate(parse(body)));

        assertThat(thrown).isNotNull();
        assertThat(thrown.getCode()).isEqualTo("invalid_payload");
    }

    @Test
    void rejectsNulInAnObjectKey() throws Exception {
        // jsonb stores keys as text too, so a values-only walk would miss this and 500 on insert.
        String body = envelope("\"" + ID + "\"", "1", "{\"email\":\"user@example.com\"}", "[{\"a\\u0000b\":1}]");

        assertThatThrownBy(() -> validator.validate(parse(body))).isInstanceOf(ReportRejectedException.class);
    }

    @Test
    void acceptsAnEscapedBackslashFollowedByU0000() throws Exception {
        // "\\u0000" decodes to six ordinary characters, not a NUL — a raw-text grep cannot tell
        // these apart, which is why the walk inspects decoded strings.
        String body =
                envelope("\"" + ID + "\"", "1", "{\"email\":\"user@example.com\"}", "[{\"name\":\"a\\\\u0000b\"}]");

        assertThat(validator.validate(parse(body)).reportId()).isNotNull();
    }

    @Test
    void rejectsALoneSurrogateInAStringValue() throws Exception {
        // Jackson parses a lone surrogate escape without complaint; jsonb answers "invalid input
        // syntax for type json". Both halves, because the two are separate checks.
        for (String bad :
                new String[] {"\\ud800", "a\\ud800", "\\udc00", "a\\udc00b", "\\ud800\\ud800", "\\udc00\\ud800"}) {
            var thrown = catchThrowableOfType(
                    ReportRejectedException.class,
                    () -> validator.validate(parse(envelope(
                            "\"" + ID + "\"", "1", "{\"email\":\"user@example.com\"}", "[{\"m\":\"" + bad + "\"}]"))));
            assertThat(thrown).as("value %s", bad).isNotNull();
            assertThat(thrown.getCode()).as("value %s", bad).isEqualTo("invalid_payload");
        }
    }

    @Test
    void aLoneSurrogateInAnObjectKeyNeverParses() {
        // Jackson 3.1.8 refuses these itself, so the request is a 400 invalid_body before validation.
        for (String bad : new String[] {"a\\ud800", "a\\udc00b"}) {
            String body = envelope("\"" + ID + "\"", "1", "{\"email\":\"user@example.com\"}", "[{\"" + bad + "\":1}]");
            assertThatThrownBy(() -> parse(body)).as("key %s", bad).isInstanceOf(JacksonException.class);
        }
    }

    @Test
    void acceptsAPairedSurrogate() throws Exception {
        // The case that matters most: refusing astral-plane characters would be worse than the bug,
        // and an emoji is two code units, so a walk that flinches at any surrogate would drop it.
        // Escaped and literal, plus a pair mid-string, so the "step past the low half" is exercised.
        String body = envelope(
                "\"" + ID + "\"",
                "1",
                "{\"email\":\"user@example.com\"}",
                "[{\"escaped\":\"\\ud83d\\ude00\",\"literal\":\"😀 ok\"," + "\"😀key\":\"a😀b😀\"}]");

        assertThat(validator.validate(parse(body)).rawReportId()).isEqualTo(ID);
    }

    @Test
    void rejectsANumberPostgresNumericCannotHold() throws Exception {
        // jsonb stores numbers as numeric: 1e1000000 overflows it and 1e-17000 underruns its scale,
        // both "value overflows numeric format" on the insert — a 500 storing no row, so no ceiling
        // ever bounds the repeat rate.
        for (String bad : new String[] {"1e1000000", "-1e1000000", "1e-1000000", "1e-16384", "1e131072"}) {
            var thrown = catchThrowableOfType(
                    ReportRejectedException.class,
                    () -> validator.validate(parse(envelope(
                            "\"" + ID + "\"", "1", "{\"email\":\"user@example.com\"}", "[{\"n\":" + bad + "}]"))));
            assertThat(thrown).as("number %s", bad).isNotNull();
            assertThat(thrown.getCode()).as("number %s", bad).isEqualTo("invalid_payload");
        }
    }

    @Test
    void acceptsNumbersPostgresCanStore() throws Exception {
        // The boundaries are Postgres's own, not a guess: an over-strict rule here would refuse
        // ordinary payloads. 1e400 in particular is fine — it is 401 digits, well inside numeric.
        for (String good :
                new String[] {"0", "-0.0", "42", "1.5", "4294967297", "1e400", "1e-16383", "1e131071", "1e-400"}) {
            assertThat(validator
                            .validate(parse(envelope(
                                    "\"" + ID + "\"",
                                    "1",
                                    "{\"email\":\"user@example.com\"}",
                                    "[{\"n\":" + good + "}]")))
                            .rawReportId())
                    .as("number %s", good)
                    .isEqualTo(ID);
        }
    }

    @Test
    void ignoresUnknownKeysAtAnyDepth() throws Exception {
        String body = """
                {"reportId":"%s","schemaVersion":1,"createdAt":"whatever-the-client-says",
                 "contact":{"email":"user@example.com","note":"hi","surprise":true},
                 "client":{"target":"extension"},
                 "attempts":[{"error":{"name":"NoSuchBucket","brandNewField":{"deep":[1,2]}}}],
                 "omittedAttempts":40,"somethingElse":"ignored"}""".formatted(ID);

        assertThat(validator.validate(parse(body)).contactEmail()).isEqualTo("user@example.com");
    }
}
