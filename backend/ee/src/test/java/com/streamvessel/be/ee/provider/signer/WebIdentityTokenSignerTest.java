package com.streamvessel.be.ee.provider.signer;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.crypto.RSASSAVerifier;
import com.nimbusds.jose.jwk.JWKSet;
import com.nimbusds.jose.jwk.RSAKey;
import com.nimbusds.jwt.SignedJWT;
import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.util.MutableClock;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.aot.DisabledInAotMode;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * The signer in a dedicated install in bridge mode: what a token carries, what is logged, how keys
 * are kept and rotated, and what the issuer serves.
 */
@SpringBootTest(classes = StreamVesselApplication.class)
@ActiveProfiles({"server", "dedicated-install"})
@Import(WebIdentityTokenSignerTest.Clocks.class)
@DirtiesContext
@DisabledInAotMode
@ExtendWith(OutputCaptureExtension.class)
class WebIdentityTokenSignerTest {

    private static final String ISSUER = "https://console.provider.test/be/provider/issuer";

    @TestConfiguration
    static class Clocks {
        @Bean
        @Primary
        MutableClock signerClock() {
            return new MutableClock(Instant.now().truncatedTo(ChronoUnit.SECONDS));
        }
    }

    @Autowired
    private WebIdentityTokenSigner signer;

    @Autowired
    private SigningKeyring keyring;

    @Autowired
    private SigningKeyRepository signingKeys;

    @Autowired
    private MutableClock clock;

    @Autowired
    private WebApplicationContext context;

    private final ObjectMapper json = new ObjectMapper();
    private MockMvc mvc;

    @BeforeEach
    void startFromOneKey() {
        signingKeys.deleteAll();
        keyring.addFirstKey();
        mvc = MockMvcBuilders.webAppContextSetup(context)
                .apply(SecurityMockMvcConfigurers.springSecurity())
                .build();
    }

    @Test
    void aTokenNamesTheUsersPoliciesAsTheyAreForTheStoragesAudience() throws Exception {
        Instant now = clock.instant();
        SignedToken signed = signer.sign("alice", List.of("writer", "sv-reader"), TokenPurpose.USER_REQUEST);

        SignedJWT token = SignedJWT.parse(signed.token());
        assertThat(token.getHeader().getAlgorithm()).isEqualTo(JWSAlgorithm.RS256);
        assertThat(token.verify(
                        new RSASSAVerifier(publishedKey(token.getHeader().getKeyID()))))
                .isTrue();
        var claims = token.getJWTClaimsSet();
        assertThat(claims.getIssuer()).isEqualTo(ISSUER);
        assertThat(claims.getSubject()).isEqualTo("alice");
        assertThat(claims.getAudience()).containsExactly("stream-vessel");
        assertThat(claims.getIssueTime().toInstant()).isEqualTo(now);
        assertThat(claims.getExpirationTime().toInstant()).isEqualTo(now.plus(Duration.ofMinutes(5)));
        assertThat(claims.getJWTID()).isEqualTo(signed.tokenId());
        assertThat(UUID.fromString(claims.getJWTID())).isNotNull();
        assertThat(claims.getStringListClaim("policy")).containsExactly("sv-reader", "writer");
        assertThat(claims.getClaim("groups")).isNull();
        assertThat(signed.expiresAt()).isEqualTo(now.plus(Duration.ofMinutes(5)));
    }

    @Test
    void expiresAtIsTheTokensExpiryToTheSecond() throws Exception {
        clock.advance(Duration.ofMillis(750));
        SignedToken signed = signer.sign("alice", List.of("reader"), TokenPurpose.USER_REQUEST);

        // exp holds whole seconds; a later expiresAt would let a caller present an expired token.
        assertThat(signed.expiresAt())
                .isEqualTo(SignedJWT.parse(signed.token())
                        .getJWTClaimsSet()
                        .getExpirationTime()
                        .toInstant());
    }

    @Test
    void everyTokenHasItsOwnId() {
        String first = signer.sign("alice", List.of("reader"), TokenPurpose.USER_REQUEST)
                .tokenId();
        String second = signer.sign("alice", List.of("reader"), TokenPurpose.USER_REQUEST)
                .tokenId();
        assertThat(first).isNotEqualTo(second);
    }

    @Test
    void refusesABlankSubjectOrNoPurpose() {
        assertThatThrownBy(() -> signer.sign(" ", List.of("reader"), TokenPurpose.USER_REQUEST))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("needs a subject");
        assertThatThrownBy(() -> signer.sign("alice", List.of("reader"), null))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("needs a purpose");
    }

    @Test
    void refusesNoPoliciesOrANullOrBlankPolicy() {
        assertThatThrownBy(() -> signer.sign("alice", List.of(), TokenPurpose.USER_REQUEST))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("at least one policy");
        assertThatThrownBy(() -> signer.sign("alice", Arrays.asList("reader", null), TokenPurpose.USER_REQUEST))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("null policy");
        for (List<String> policies : List.of(List.of(""), List.of(" "), List.of("reader", " "))) {
            assertThatThrownBy(() -> signer.sign("alice", policies, TokenPurpose.USER_REQUEST))
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("blank policy");
        }
    }

    @Test
    void refusesControlCharactersInTheSubjectOrAPolicy() {
        // Both go into the log line, where a line break would forge another entry.
        assertThatThrownBy(() -> signer.sign("alice\nsubject=root", List.of("reader"), TokenPurpose.USER_REQUEST))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("control characters");
        assertThatThrownBy(() -> signer.sign("alice", List.of("reader\r"), TokenPurpose.USER_REQUEST))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("control characters");
    }

    @Test
    void logsEveryTokenSignedButNeverTheToken(CapturedOutput output) {
        SignedToken signed = signer.sign("carol", List.of("reader"), TokenPurpose.BACKGROUND_JOB);

        assertThat(output.getOut())
                .contains("subject=carol", "policies=[reader]", "jti=" + signed.tokenId(), "purpose=BACKGROUND_JOB")
                .doesNotContain(signed.token())
                .doesNotContain(signed.token().split("\\.")[2]);
        assertThat(signed.toString()).doesNotContain(signed.token());
    }

    @Test
    void thePrivateKeyIsStoredEncrypted() throws Exception {
        SigningKey row = signingKeys.findAllByOrderByGenerationAsc().getFirst();
        RSAKey signing = keyring.signingKey();

        assertThat(row.getPrivateKey())
                .startsWith("v2:")
                .doesNotContain(signing.getPrivateExponent().toString());
        assertThat(RSAKey.parse(row.getPublicKey()).isPrivate()).isFalse();
        assertThat(signing.getKeyID()).isEqualTo(row.getKeyId());
    }

    @Test
    void aNewKeyIsPublishedAheadThenSignsAndTheOldOneLeavesOnceItsTokensExpire() throws Exception {
        String first = onlyKeyId();
        clock.advance(Duration.ofDays(30).minus(Duration.ofHours(1)).minusSeconds(1));
        keyring.rotate();
        assertThat(signingKeys.count()).as("not due yet").isEqualTo(1);

        clock.advance(Duration.ofSeconds(1));
        keyring.rotate();
        List<SigningKey> both = signingKeys.findAllByOrderByGenerationAsc();
        assertThat(both).hasSize(2);
        String second = both.getLast().getKeyId();
        assertThat(publishedKeyIds()).containsExactly(first, second);
        // Published, not signing yet: the storage fetches it before its first token arrives.
        assertThat(keyIdOf(sign())).isEqualTo(first);

        clock.advance(Duration.ofHours(1));
        String lastTokenOfTheFirstKey = keyIdOf(sign());
        assertThat(lastTokenOfTheFirstKey).isEqualTo(second);

        // A token lifetime, then a minute's grace for clocks apart between instances.
        clock.advance(Duration.ofMinutes(6).minusSeconds(1));
        keyring.rotate();
        assertThat(publishedKeyIds()).as("a token it signed may still be valid").containsExactly(first, second);

        clock.advance(Duration.ofSeconds(1));
        keyring.rotate();
        assertThat(publishedKeyIds()).containsExactly(second);
        assertThat(keyIdOf(sign())).isEqualTo(second);
    }

    @Test
    void anInstanceStartingAfterAnotherAddedTheFirstKeyAddsNoOther() {
        String first = onlyKeyId();
        // What a second instance does when it saw the table empty but loses the insert.
        ReflectionTestUtils.invokeMethod(keyring, "addNext", List.of(), clock.instant());

        assertThat(signingKeys.findAllByOrderByGenerationAsc())
                .extracting(SigningKey::getKeyId)
                .containsExactly(first);
    }

    @Test
    void twoInstancesCannotBothAddTheSameGeneration() {
        SigningKey first = signingKeys.findAllByOrderByGenerationAsc().getFirst();
        SigningKey duplicate = new SigningKey();
        duplicate.setKeyId(UUID.randomUUID().toString());
        duplicate.setGeneration(first.getGeneration());
        duplicate.setPrivateKey(first.getPrivateKey());
        duplicate.setSalt(first.getSalt());
        duplicate.setPublicKey(first.getPublicKey());
        duplicate.setSignsFrom(first.getSignsFrom());
        duplicate.setCreatedAt(first.getCreatedAt());
        assertThatThrownBy(() -> signingKeys.saveAndFlush(duplicate))
                .isInstanceOf(org.springframework.dao.DataIntegrityViolationException.class);
        assertThat(signingKeys.count()).isEqualTo(1);
    }

    @Test
    void theIssuerServesDiscoveryAndTheJwksToAnyoneAndNothingElse() throws Exception {
        MockHttpServletResponse discovery =
                mvc.perform(get(IssuerController.DISCOVERY)).andReturn().getResponse();
        assertThat(discovery.getStatus()).isEqualTo(200);
        JsonNode document = json.readTree(discovery.getContentAsString());
        assertThat(document.path("issuer").asString()).isEqualTo(ISSUER);
        assertThat(document.path("jwks_uri").asString()).isEqualTo(ISSUER + "/jwks");
        // No authorization or token endpoint: the storage offers no console sign-in through it.
        assertThat(document.has("authorization_endpoint")).isFalse();
        assertThat(document.has("token_endpoint")).isFalse();

        MockHttpServletResponse jwks =
                mvc.perform(get(IssuerController.JWKS)).andReturn().getResponse();
        assertThat(jwks.getStatus()).isEqualTo(200);
        JWKSet published = JWKSet.parse(jwks.getContentAsString());
        assertThat(published.getKeys()).singleElement().satisfies(key -> {
            assertThat(key.isPrivate()).isFalse();
            assertThat(key.getKeyID()).isEqualTo(onlyKeyId());
        });

        assertThat(mvc.perform(post(IssuerController.JWKS))
                        .andReturn()
                        .getResponse()
                        .getStatus())
                .isNotEqualTo(200);
        assertThat(mvc.perform(get(IssuerController.DISCOVERY.replace("/provider/issuer", "/provider/issuer/x")))
                        .andReturn()
                        .getResponse()
                        .getStatus())
                .isNotEqualTo(200);
    }

    private SignedJWT sign() throws Exception {
        return SignedJWT.parse(signer.sign("alice", List.of("reader"), TokenPurpose.USER_REQUEST)
                .token());
    }

    private static String keyIdOf(SignedJWT token) {
        return token.getHeader().getKeyID();
    }

    private String onlyKeyId() {
        return signingKeys.findAllByOrderByGenerationAsc().getFirst().getKeyId();
    }

    private List<String> publishedKeyIds() {
        return keyring.published().getKeys().stream().map(key -> key.getKeyID()).toList();
    }

    private RSAKey publishedKey(String keyId) {
        return (RSAKey) keyring.published().getKeyByKeyId(keyId);
    }
}
