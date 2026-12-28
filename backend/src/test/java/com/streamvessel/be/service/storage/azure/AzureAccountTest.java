package com.streamvessel.be.service.storage.azure;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatExceptionOfType;
import static org.assertj.core.api.Assertions.assertThatIllegalArgumentException;

import com.streamvessel.be.service.storage.StorageException;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class AzureAccountTest {

    @Test
    void aBlankEndpointIsThePublicCloudsForTheAccount() {
        assertThat(AzureAccount.endpointOf("acc", null)).isEqualTo("https://acc.blob.core.windows.net");
        assertThat(AzureAccount.endpointOf("acc", "  ")).isEqualTo("https://acc.blob.core.windows.net");
    }

    @Test
    void aGivenEndpointKeepsItsPathAndLosesItsTrailingSlash() {
        assertThat(AzureAccount.endpointOf("acc", "acc.blob.core.example.test/"))
                .isEqualTo("https://acc.blob.core.example.test");
        assertThat(AzureAccount.endpointOf("acc", "http://127.0.0.1:10000/acc"))
                .isEqualTo("http://127.0.0.1:10000/acc");
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "http://acc.blob.core.example.test",
                "http://8.8.8.8/acc",
                "https://acc.blob.core.example.test/?sig=x",
                "https://user@acc.blob.core.example.test",
                "https://not a host"
            })
    void refusesAnEndpointThatWouldLeakTheTokenOrNamesNoHost(String endpoint) {
        assertThatIllegalArgumentException().isThrownBy(() -> AzureAccount.endpointOf("acc", endpoint));
    }

    @Test
    void encodesTheSlashesTheHttpClientWouldMerge() {
        AzureAccount account = AzureAccount.of("acc", null, "c2VjcmV0");

        assertThat(account.pathOf("c", "a/b c")).isEqualTo("/c/a/b%20c");
        assertThat(account.pathOf("c", "/a//b/")).isEqualTo("/c/%2Fa/%2Fb/");
        assertThat(account.pathOf("c", null)).isEqualTo("/c");
        assertThat(account.pathOf(null, null)).isEqualTo("/");
    }

    /** The address would drop the segment and reach a blob beside the folder a caller was given. */
    @ParameterizedTest
    @ValueSource(strings = {"shared/../secret", "..", "shared/./a", "shared/..", "shared\\..\\secret"})
    void refusesANameWithADotSegment(String name) {
        AzureAccount account = AzureAccount.of("acc", null, "c2VjcmV0");

        assertThatExceptionOfType(StorageException.class)
                .isThrownBy(() -> account.pathOf("c", name))
                .satisfies(refusal -> assertThat(refusal.getStatusCode()).isEqualTo(400));
        assertThatExceptionOfType(StorageException.class).isThrownBy(() -> account.pathOf(name, "a"));
    }

    @Test
    void dotsInsideANameAreFine() {
        assertThat(AzureAccount.of("acc", null, "c2VjcmV0").pathOf("c", "a..b/.c/d..."))
                .isEqualTo("/c/a..b/.c/d...");
    }
}
