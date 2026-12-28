package com.streamvessel.be.webhook.dto;

import static org.assertj.core.api.Assertions.assertThat;

import jakarta.validation.ConstraintViolation;
import jakarta.validation.Validation;
import jakarta.validation.Validator;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Test;

class WebhookRequestValidationTest {

    private static final Validator VALIDATOR =
            Validation.buildDefaultValidatorFactory().getValidator();
    /** whsec_ and the base64 of 24 bytes, the shortest secret allowed. */
    private static final String SECRET_24_BYTES = whsec(24);

    private static Set<String> failing(Object request) {
        return VALIDATOR.validate(request).stream()
                .map(ConstraintViolation::getPropertyPath)
                .map(Object::toString)
                .collect(Collectors.toSet());
    }

    private static CreateAutomationRequest create(
            String targetUrl, Integer linkMinutes, Boolean signature, String secret, HeaderRequest header) {
        return new CreateAutomationRequest(
                "Thumbnails",
                UUID.randomUUID(),
                "photos",
                "raw/",
                null,
                "*.jpg",
                null,
                targetUrl,
                linkMinutes,
                signature,
                secret,
                header,
                null,
                null);
    }

    private static CreateAutomationRequest managed(ManagedRefDto ref) {
        return new CreateAutomationRequest(
                "n8n",
                UUID.randomUUID(),
                "media",
                "",
                null,
                null,
                null,
                "https://a.app.n8n.cloud/webhook/x",
                null,
                null,
                null,
                null,
                ManagedBy.N8N,
                ref);
    }

    private static CreateAutomationRequest create() {
        return create("https://hooks.example.com/thumbs", null, null, null, null);
    }

    @Test
    void theFormsDefaultsPass() {
        assertThat(failing(create())).isEmpty();
    }

    @Test
    void theRequiredFieldsAreRequired() {
        assertThat(failing(new CreateAutomationRequest(
                        " ", null, "", null, null, null, null, null, null, null, null, null, null, null)))
                .containsExactlyInAnyOrder("name", "connectionId", "bucket", "prefix", "targetUrl");
    }

    @Test
    void onlyHttpsTargetsAreAccepted() {
        assertThat(failing(create("http://hooks.example.com/", null, null, null, null)))
                .containsExactly("targetUrl");
        assertThat(failing(create("hooks.example.com", null, null, null, null))).containsExactly("targetUrl");
        assertThat(failing(create("HTTPS://hooks.example.com/x", null, null, null, null)))
                .isEmpty();
    }

    @Test
    void theLinkIsOffOrFiveToSixtyMinutes() {
        assertThat(failing(create("https://h.example.com/", 0, null, null, null)))
                .isEmpty();
        assertThat(failing(create("https://h.example.com/", 5, null, null, null)))
                .isEmpty();
        assertThat(failing(create("https://h.example.com/", 60, null, null, null)))
                .isEmpty();
        assertThat(failing(create("https://h.example.com/", 4, null, null, null)))
                .containsExactly("linkMinutesValid");
        assertThat(failing(create("https://h.example.com/", 61, null, null, null)))
                .containsExactly("linkMinutesValid");
        assertThat(failing(create("https://h.example.com/", -1, null, null, null)))
                .containsExactly("linkMinutesValid");
    }

    @Test
    void aReceiverNeedsASignatureOrAHeader() {
        assertThat(failing(create("https://h.example.com/", null, false, null, null)))
                .containsExactly("receiverAuthenticated");
        assertThat(failing(create("https://h.example.com/", null, false, null, new HeaderRequest("X-Api-Key", "k"))))
                .isEmpty();
    }

    @Test
    void anOwnSecretIsAWhsecSecretAndNeedsTheSignature() {
        assertThat(failing(create("https://h.example.com/", null, null, SECRET_24_BYTES, null)))
                .isEmpty();
        assertThat(failing(create("https://h.example.com/", null, null, "s".repeat(40), null)))
                .containsExactly("secret");
        assertThat(failing(create(
                        "https://h.example.com/", null, false, SECRET_24_BYTES, new HeaderRequest("X-Api-Key", "k"))))
                .containsExactly("secretWithSignature");
    }

    @Test
    void headerNamesAreHttpTokensAndValuesAreOneLine() {
        assertThat(failing(new HeaderRequest("Authorization", "Bearer abc"))).isEmpty();
        assertThat(failing(new HeaderRequest("X Api Key", "k"))).containsExactly("name");
        assertThat(failing(new HeaderRequest("X-Api-Key:", "k"))).containsExactly("name");
        assertThat(failing(new HeaderRequest("X-Api-Key", "k\r\nHost: evil"))).containsExactly("value");
        assertThat(failing(create("https://h.example.com/", null, null, null, new HeaderRequest("", "k"))))
                .containsExactly("header.name");
    }

    @Test
    void headerValuesAreVisibleAsciiSpacesAndTabs() {
        assertThat(failing(new HeaderRequest("X-Api-Key", "a b\tc~"))).isEmpty();
        assertThat(failing(new HeaderRequest("X-Api-Key", "a\u0000b"))).containsExactly("value");
        assertThat(failing(new HeaderRequest("X-Api-Key", "a\u007fb"))).containsExactly("value");
        assertThat(failing(new HeaderRequest("X-Api-Key", "€uro"))).containsExactly("value");
    }

    @Test
    void aBlankPatternMeansEveryFile() {
        assertThat(create("https://h.example.com/", null, null, null, null).glob())
                .isEqualTo("*.jpg");
        assertThat(new CreateAutomationRequest(
                                "n",
                                UUID.randomUUID(),
                                "b",
                                "",
                                null,
                                " ",
                                null,
                                "https://h.example.com/",
                                null,
                                null,
                                null,
                                null,
                                null,
                                null)
                        .glob())
                .isNull();
        assertThat(new UpdateAutomationRequest(
                                "n",
                                UUID.randomUUID(),
                                "b",
                                "",
                                true,
                                "",
                                CheckInterval.ONE_HOUR,
                                "https://h.example.com/",
                                0,
                                true)
                        .glob())
                .isNull();
    }

    @Test
    void anEditorLinkIsHttpsInAnyCase() {
        assertThat(failing(new ManagedRefDto("wf", null, "HTTPS://a.app.n8n.cloud/workflow/wf")))
                .isEmpty();
        assertThat(failing(new ManagedRefDto("wf", null, "http://a.app.n8n.cloud/workflow/wf")))
                .containsExactly("editorUrl");
    }

    @Test
    void managedByComesWithItsWorkflowAndAnEmptyPrefixWatchesTheBucket() {
        assertThat(failing(managed(new ManagedRefDto("wf-42", "Invoice OCR", null))))
                .isEmpty();
        assertThat(failing(managed(null))).containsExactly("managedComplete");
        assertThat(failing(managed(new ManagedRefDto("", null, null)))).containsExactly("managedRef.workflowId");
    }

    @Test
    void anUpdateIsTheWholeForm() {
        assertThat(failing(new UpdateAutomationRequest(
                        "Thumbnails",
                        UUID.randomUUID(),
                        "photos",
                        "raw/",
                        true,
                        null,
                        CheckInterval.ONE_MINUTE,
                        "https://h.example.com/",
                        0,
                        true)))
                .isEmpty();
        assertThat(failing(new UpdateAutomationRequest(
                        "Thumbnails",
                        UUID.randomUUID(),
                        "photos",
                        "raw/",
                        null,
                        null,
                        null,
                        "https://h.example.com/",
                        null,
                        null)))
                .containsExactlyInAnyOrder("recursive", "interval", "linkMinutes", "signatureEnabled");
        assertThat(failing(new UpdateAutomationRequest(
                        "Thumbnails",
                        UUID.randomUUID(),
                        "photos",
                        "raw/",
                        true,
                        null,
                        CheckInterval.ONE_MINUTE,
                        "https://h.example.com/",
                        90,
                        true)))
                .containsExactly("linkMinutesValid");
    }

    @Test
    void anOwnSecretSetLaterFollowsTheSameRule() {
        assertThat(failing(new SetSecretRequest(SECRET_24_BYTES))).isEmpty();
        assertThat(failing(new SetSecretRequest(whsec(64)))).isEmpty();
        assertThat(failing(new SetSecretRequest(whsec(32)))).isEmpty();
        assertThat(failing(new SetSecretRequest(whsec(25)))).isEmpty();
        assertThat(failing(new SetSecretRequest(whsec(26)))).isEmpty();
        assertThat(failing(new SetSecretRequest(whsec(23)))).containsExactly("secret");
        assertThat(failing(new SetSecretRequest(whsec(65)))).containsExactly("secret");
        assertThat(failing(new SetSecretRequest(whsec(66)))).containsExactly("secret");
        // Not whsec_, so a sender and a target could read different keys from it.
        assertThat(failing(new SetSecretRequest("my-own-target-secret-0123456789abcdef")))
                .containsExactly("secret");
        assertThat(failing(new SetSecretRequest(whsec(32).substring("whsec_".length()))))
                .containsExactly("secret");
        assertThat(failing(new SetSecretRequest("whsec_" + "*".repeat(44)))).containsExactly("secret");
        assertThat(failing(new SetSecretRequest(whsec(32).replace("=", "")))).containsExactly("secret");
    }

    @Test
    void approvingAnAddressNeedsItTyped() {
        assertThat(failing(new ApproveAddressRequest("crm.example.org", "crm.example.org")))
                .isEmpty();
        assertThat(failing(new ApproveAddressRequest("crm.example.org", ""))).containsExactly("confirmation");
    }

    private static String whsec(int bytes) {
        byte[] key = new byte[bytes];
        java.util.Arrays.fill(key, (byte) 0x5a);
        return "whsec_" + java.util.Base64.getEncoder().encodeToString(key);
    }
}
