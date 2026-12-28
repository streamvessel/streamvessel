package com.streamvessel.be.service.storage;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;
import org.junit.jupiter.api.Test;

/**
 * Where the 2048-byte ceiling falls for a one-letter key and a value of n Latin-1 characters. Stored,
 * the value costs 2n bytes; signed, it is base64 inside a 12-byte encoded-word, 12 + 4 * ceil(2n / 3).
 */
class UserMetadataRulesTest {

    @Test
    void storedLatin1FitsUpTo1023Characters() {
        assertThat(UserMetadataRules.firstViolation(latin1(1023))).isEmpty();
        assertThat(UserMetadataRules.firstViolation(latin1(1024))).isPresent();
    }

    @Test
    void signedLatin1FitsUpTo762Characters() {
        assertThat(UserMetadataRules.firstViolationWhenSigned(latin1(762))).isEmpty();
        assertThat(UserMetadataRules.firstViolationWhenSigned(latin1(763)))
                .hasValueSatisfying(detail -> assertThat(detail).contains("once signed"));
    }

    @Test
    void plainAsciiFitsUpTo2047CharactersStoredAndSigned() {
        Map<String, String> fits = Map.of("k", "a".repeat(2047));
        Map<String, String> over = Map.of("k", "a".repeat(2048));

        assertThat(UserMetadataRules.firstViolation(fits)).isEmpty();
        assertThat(UserMetadataRules.firstViolationWhenSigned(fits)).isEmpty();
        assertThat(UserMetadataRules.firstViolation(over)).isPresent();
        assertThat(UserMetadataRules.firstViolationWhenSigned(over)).isPresent();
    }

    /** Beyond Latin-1 a value is an encoded-word in both forms, so both rules draw the line in one place. */
    @Test
    void cjkFitsUpTo508CharactersStoredAndSigned() {
        Map<String, String> fits = Map.of("k", "日".repeat(508));
        Map<String, String> over = Map.of("k", "日".repeat(509));

        assertThat(UserMetadataRules.firstViolation(fits)).isEmpty();
        assertThat(UserMetadataRules.firstViolationWhenSigned(fits)).isEmpty();
        assertThat(UserMetadataRules.firstViolation(over)).isPresent();
        assertThat(UserMetadataRules.firstViolationWhenSigned(over)).isPresent();
    }

    /** Two UTF-16 chars and four UTF-8 bytes each: 381 emoji cost 2045 bytes, 382 cost 2053. */
    @Test
    void emojiFitUpTo381StoredAndSigned() {
        Map<String, String> fits = Map.of("k", "🎉".repeat(381));
        Map<String, String> over = Map.of("k", "🎉".repeat(382));

        assertThat(UserMetadataRules.firstViolation(fits)).isEmpty();
        assertThat(UserMetadataRules.firstViolationWhenSigned(fits)).isEmpty();
        assertThat(UserMetadataRules.firstViolation(over)).isPresent();
        assertThat(UserMetadataRules.firstViolationWhenSigned(over)).isPresent();
    }

    /** Each entry fits alone; together they cost 1602 bytes stored and 2162 signed. */
    @Test
    void entriesThatFitAloneCanTogetherExceedTheCeilingOnlyOnceSigned() {
        Map<String, String> userMetadata = Map.of("a", "é".repeat(400), "b", "é".repeat(400));

        assertThat(UserMetadataRules.firstViolation(userMetadata)).isEmpty();
        assertThat(UserMetadataRules.firstViolationWhenSigned(Map.of("a", "é".repeat(400))))
                .isEmpty();
        assertThat(UserMetadataRules.firstViolationWhenSigned(userMetadata)).isPresent();
    }

    @Test
    void theSignedRuleRefusesWhatTheStoredRuleRefuses() {
        assertThat(UserMetadataRules.firstViolationWhenSigned(Map.of("not a token", "x")))
                .isPresent()
                .isEqualTo(UserMetadataRules.firstViolation(Map.of("not a token", "x")));
    }

    private static Map<String, String> latin1(int characters) {
        return Map.of("k", "é".repeat(characters));
    }
}
