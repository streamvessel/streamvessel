package com.streamvessel.be.service.storage.azure;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatIllegalArgumentException;

import java.time.Instant;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class AzureCredentialTest {

    private static final String TOKEN = "sv=2021-12-02&se=2030-01-01T00%3A00%3A00Z&sig=a%2Bb%3D";

    @ParameterizedTest
    @ValueSource(strings = {TOKEN, "?" + TOKEN, "  " + TOKEN + "\n", "https://acc.blob.core.windows.net/logs?" + TOKEN})
    void aTokenIsReadHoweverItWasPasted(String pasted) {
        assertThat(AzureCredential.normalise(pasted)).isEqualTo(TOKEN);
        assertThat(AzureCredential.parse(pasted))
                .isEqualTo(new AzureCredential.SasToken(
                        Map.of("sv", "2021-12-02", "se", "2030-01-01T00:00:00Z", "sig", "a+b=")));
    }

    @Test
    void aSignaturePastedUnencodedKeepsItsPlus() {
        assertThat(AzureCredential.parse("sig=a+b=")).isEqualTo(new AzureCredential.SasToken(Map.of("sig", "a+b=")));
    }

    @Test
    void anythingElseInBase64IsAnAccountKey() {
        assertThat(AzureCredential.parse(" c2VjcmV0 ")).isEqualTo(new AzureCredential.AccountKey("c2VjcmV0"));
    }

    /** About one key in sixteen thousand ends this way. */
    @Test
    void aKeyWhoseBase64EndsLikeASignatureIsStillAKey() {
        assertThat(AzureCredential.parse("abcsig==")).isEqualTo(new AzureCredential.AccountKey("abcsig=="));
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "",
                "   ",
                "100%zz=1",
                "not a key!",
                "?sv=2021-12-02&sp=r",
                "https://acc.blob.core.windows.net/logs"
            })
    void refusesWhatIsNeitherWithoutRepeatingIt(String secret) {
        assertThatIllegalArgumentException()
                .isThrownBy(() -> AzureCredential.normalise(secret))
                .satisfies(e -> {
                    if (!secret.isBlank()) {
                        assertThat(e.getMessage()).doesNotContain(secret);
                    }
                });
    }

    @Test
    void aTokenSaysWhenItExpiresInEitherForm() {
        assertThat(expiryOf("se=2030-01-01T00%3A00%3A00Z&sig=x")).isEqualTo(Instant.parse("2030-01-01T00:00:00Z"));
        assertThat(expiryOf("se=2030-01-01&sig=x")).isEqualTo(Instant.parse("2030-01-01T00:00:00Z"));
        assertThat(((AzureCredential.SasToken) AzureCredential.parse("si=policy&sig=x")).expiresAt())
                .isEmpty();
    }

    private static Instant expiryOf(String token) {
        return ((AzureCredential.SasToken) AzureCredential.parse(token))
                .expiresAt()
                .orElseThrow();
    }

    @Test
    void neitherPrintsItsSecret() {
        assertThat(AzureCredential.parse(TOKEN).toString()).doesNotContain("a+b");
        assertThat(AzureCredential.parse("c2VjcmV0").toString()).doesNotContain("c2VjcmV0");
    }
}
