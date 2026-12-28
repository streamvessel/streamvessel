package com.streamvessel.be.mcp.oauth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.security.outbound.GuardedHttps;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.Mockito;

class ClientMetadataDocumentsTest {

    private static final String URL = "https://client.example/oauth/metadata.json";
    private static final String CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";

    private final RedirectUriPolicy redirects =
            new RedirectUriPolicy(List.of(CLAUDE_CALLBACK), Mockito.mock(TrustedRedirectUris.class));

    @Test
    void aDocumentNamingItsOwnUrlDescribesTheClient() throws Exception {
        ClientMetadataDocuments.Document document = resolve(URL, """
                {"client_id": "%s", "client_name": "Claude\\u0007", "redirect_uris": ["%s", "http://localhost/cb"],
                 "token_endpoint_auth_method": "none", "grant_types": ["authorization_code"], "logo_uri": "x"}
                """.formatted(URL, CLAUDE_CALLBACK));

        assertThat(document.clientName()).isEqualTo("Claude");
        assertThat(document.redirectUris()).containsExactly(CLAUDE_CALLBACK, "http://localhost/cb");
    }

    @Test
    void aDocumentWithoutANameIsShownAsUnnamed() throws Exception {
        assertThat(resolve(URL, document(URL, CLAUDE_CALLBACK)).clientName()).isEqualTo("Unnamed client");
    }

    @Test
    void aDocumentForAnotherUrlIsRefused() {
        // One site cannot describe a client id another site's URL names.
        assertThatThrownBy(() -> resolve(URL, document("https://other.example/oauth/metadata.json", CLAUDE_CALLBACK)))
                .isInstanceOf(ClientMetadataDocuments.Invalid.class)
                .hasMessageContaining("client_id");
    }

    @Test
    void aRedirectARegistrationCouldNotNameIsRefused() {
        assertThatThrownBy(() -> resolve(URL, document(URL, "http://attacker.example/callback")))
                .isInstanceOf(ClientMetadataDocuments.Invalid.class)
                .hasMessageContaining("redirect");
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "\"redirect_uris\": []",
                "\"redirect_uris\": \"https://claude.ai/api/mcp/auth_callback\"",
                "\"redirect_uris\": [1]",
                "\"redirect_uris\": [\"http://localhost/1\", \"http://localhost/2\", \"http://localhost/3\","
                        + " \"http://localhost/4\", \"http://localhost/5\", \"http://localhost/6\"]",
                "\"redirect_uris\": [\"https://claude.ai/api/mcp/auth_callback\"], \"client_secret\": \"s\"",
                "\"redirect_uris\": [\"https://claude.ai/api/mcp/auth_callback\"],"
                        + " \"token_endpoint_auth_method\": \"private_key_jwt\""
            })
    void aDocumentThatIsNotAPublicClientWithAllowedRedirectsIsRefused(String fields) {
        assertThatThrownBy(() -> resolve(URL, "{\"client_id\": \"" + URL + "\", " + fields + "}"))
                .isInstanceOf(ClientMetadataDocuments.Invalid.class);
    }

    @ParameterizedTest
    @ValueSource(
            strings = {"not json", "[]", "\"https://client.example/oauth/metadata.json\"", "{\"error\":\"bad gateway\"}"
            })
    void aBodyThatIsNotAJsonObjectIsNoDocumentAtAll(String body) {
        // A CDN error page served with 200 is an outage, not a changed document: the caller keeps
        // its copy for this, and drops it only for an Invalid.
        assertThatThrownBy(() -> resolve(URL, body)).isInstanceOf(GuardedHttps.Refused.class);
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "https://client.example",
                "https://client.example/",
                "https://client.example/a/../metadata.json",
                "https://client.example/./metadata.json",
                "https://client.example/metadata.json?v=1",
                "https://client.example/metadata.json#frag",
                "https://user@client.example/metadata.json",
                "https://client.example:8443/metadata.json",
                "https://client.example/has space",
            })
    void aUrlTheDraftDoesNotAllowIsNeverFetched(String clientId) {
        ClientMetadataDocuments documents = new ClientMetadataDocuments(
                uri -> {
                    throw new AssertionError("fetched " + uri);
                },
                redirects);

        assertThatThrownBy(() -> documents.resolve(clientId)).isInstanceOf(ClientMetadataDocuments.Invalid.class);
    }

    @Test
    void aUrlLongerThanTheColumnIsNeverFetched() {
        String tooLong = "https://client.example/" + "a".repeat(ClientMetadataDocuments.MAX_CLIENT_ID_LENGTH);

        assertThatThrownBy(() -> ClientMetadataDocuments.requireClientIdUrl(tooLong))
                .isInstanceOf(ClientMetadataDocuments.Invalid.class);
    }

    @Test
    void onlyAnHttpsClientIdNamesADocument() {
        assertThat(ClientMetadataDocuments.isDocumentUrl(URL)).isTrue();
        assertThat(ClientMetadataDocuments.isDocumentUrl("Xk2c9-opaque-dcr-id")).isFalse();
        assertThat(ClientMetadataDocuments.isDocumentUrl("http://client.example/metadata.json"))
                .isFalse();
        assertThat(ClientMetadataDocuments.isDocumentUrl(null)).isFalse();
    }

    private ClientMetadataDocuments.Document resolve(String clientId, String body) throws Exception {
        return new ClientMetadataDocuments(uri -> body.getBytes(StandardCharsets.UTF_8), redirects).resolve(clientId);
    }

    private static String document(String clientId, String redirectUri) {
        return "{\"client_id\": \"" + clientId + "\", \"redirect_uris\": [\"" + redirectUri + "\"]}";
    }
}
