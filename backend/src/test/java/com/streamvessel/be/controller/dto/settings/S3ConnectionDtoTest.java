package com.streamvessel.be.controller.dto.settings;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.share.ShareScope;
import com.streamvessel.be.service.share.SharedConnection;
import jakarta.validation.Validation;
import jakarta.validation.Validator;
import jakarta.validation.ValidatorFactory;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * What a connection looks like on the wire. Reached from the list, the single get and both write
 * responses, so anything that throws here takes all four down.
 */
class S3ConnectionDtoTest {

    private static final ObjectMapper JSON = new ObjectMapper();

    private static S3ConnectionEntity entity() {
        S3ConnectionEntity entity = new S3ConnectionEntity();
        entity.setId(UUID.randomUUID());
        entity.setUserId(1L);
        entity.setConnectionName("my-minio");
        entity.setAccessKey("AKIAEXAMPLE");
        entity.setSecretKey("ciphertext");
        entity.setServiceEndpoint("https://s3.example.invalid");
        return entity;
    }

    /** The mask is the same for every key: one star per stored character told its length. */
    @Test
    void theStoredSecretIsAFixedMaskWhateverItsLength() {
        S3ConnectionEntity longer = entity();
        longer.setSecretKey("a-much-longer-ciphertext-than-the-other-one");

        assertThat(S3ConnectionDto.fromEntityToDto(entity()).getSecretKey()).isEqualTo(S3ConnectionDto.SECRET_KEY_MASK);
        assertThat(S3ConnectionDto.fromEntityToDto(longer).getSecretKey()).isEqualTo(S3ConnectionDto.SECRET_KEY_MASK);
    }

    /**
     * Every field an owner's connection sends. A new one has to be added here on purpose, so a
     * credential cannot reach the browser by being added to the entity mapping.
     */
    @Test
    void anOwnedConnectionSendsTheAccessKeyIdAndTheMaskButNoSecret() {
        S3ConnectionEntity entity = entity();
        entity.setSalt("salt-value");

        JsonNode json = JSON.valueToTree(S3ConnectionDto.fromEntityToDto(entity));

        assertThat(json.propertyNames())
                .containsExactlyInAnyOrder(
                        "connectionId",
                        "connector",
                        "accessKey",
                        "secretKey",
                        "serviceEndpoint",
                        "connectionName",
                        "newSecretKey",
                        "corsAllowed",
                        "assumeRole",
                        "credentialMode",
                        "owned",
                        "permission");
        assertThat(json.get("accessKey").asString()).isEqualTo("AKIAEXAMPLE");
        assertThat(json.get("secretKey").asString()).isEqualTo(S3ConnectionDto.SECRET_KEY_MASK);
        assertThat(json.toString()).doesNotContain("ciphertext").doesNotContain("salt-value");
    }

    /** A recipient gets neither key, not even the mask: the fields are absent or null. */
    @Test
    void aSharedConnectionSendsNoKeyAtAll() {
        Grant grant = new Grant(List.of(new ShareScope("bucket", "logs/", SharePermission.READ)));

        JsonNode json = JSON.valueToTree(S3ConnectionDto.fromSharedConnection(
                new SharedConnection(entity(), "owner@example.invalid", List.of(), grant)));

        assertThat(json.path("accessKey").isNull() || json.path("accessKey").isMissingNode())
                .isTrue();
        assertThat(json.path("secretKey").isNull() || json.path("secretKey").isMissingNode())
                .isTrue();
        assertThat(json.toString()).doesNotContain("AKIAEXAMPLE").doesNotContain("ciphertext");
    }

    /**
     * A connector with no credentials stores no secret, and masking one character at a time on a
     * null throws. The list, the single get and both write responses all come through here.
     */
    @Test
    void aConnectionWithNoStoredSecretMasksNothingRatherThanThrowing() {
        S3ConnectionEntity entity = entity();
        entity.setSecretKey(null);

        assertThat(S3ConnectionDto.fromEntityToDto(entity).getSecretKey()).isNull();
    }

    @Test
    void anOwnedConnectionCarriesItsConnectorAndAccount() {
        S3ConnectionEntity entity = entity();
        entity.setConnector(Connector.GITHUB);
        entity.setAccount("octocat");

        S3ConnectionDto dto = S3ConnectionDto.fromEntityToDto(entity);

        assertThat(dto.getConnector()).isEqualTo(Connector.GITHUB);
        assertThat(dto.getAccount()).isEqualTo("octocat");
    }

    @Test
    void anS3ConnectionSerialisesItsConnectorAsTheLowercaseWireValue() {
        String json = JSON.writeValueAsString(S3ConnectionDto.fromEntityToDto(entity()));

        assertThat(json).contains("\"connector\":\"s3\"");
    }

    /**
     * The shared mapper sets no credentials, so a connector it never set would emit an explicit
     * null — a value the client would have to special-case rather than read as "s3". Read off the
     * row rather than left to the field's default, which is why the fixture names a connector the
     * default could not have produced.
     */
    @Test
    void aSharedConnectionCarriesTheConnectorOfTheRowRatherThanANull() {
        S3ConnectionEntity entity = entity();
        entity.setConnector(Connector.DRIVE);
        Grant grant = new Grant(List.of(new ShareScope("bucket", "logs/", SharePermission.READ)));

        S3ConnectionDto dto = S3ConnectionDto.fromSharedConnection(
                new SharedConnection(entity, "owner@example.invalid", List.of(), grant));

        assertThat(dto.getConnector()).isEqualTo(Connector.DRIVE);
        assertThat(JSON.writeValueAsString(dto)).contains("\"connector\":\"drive\"");
    }

    /**
     * Two fields moved out of bean validation and one did not. The name is not a credential and
     * every connector needs one; which credentials a connector needs is conditional, and is
     * decided in the service where the connector is known.
     */
    @Test
    void onlyTheNameIsRequiredOfEveryConnector() {
        try (ValidatorFactory factory = Validation.buildDefaultValidatorFactory()) {
            Validator validator = factory.getValidator();

            assertThat(validator.validate(new S3ConnectionDto()))
                    .extracting(violation -> violation.getPropertyPath().toString())
                    .containsExactly("connectionName");
        }
    }

    /** A secret key never carried a constraint and must not gain one: an update omits it to keep
     *  the stored one. */
    @Test
    void aConnectionWithANameAndNothingElseViolatesNothing() {
        S3ConnectionDto dto = new S3ConnectionDto();
        dto.setConnectionName("n");

        try (ValidatorFactory factory = Validation.buildDefaultValidatorFactory()) {
            assertThat(factory.getValidator().validate(dto)).isEmpty();
        }
    }

    /** An older client sends no connector at all, and that has to read as an S3 connection. */
    @Test
    void anAbsentConnectorOnTheRequestReadsAsS3() {
        S3ConnectionDto dto = JSON.readValue("{\"connectionName\":\"n\"}", S3ConnectionDto.class);

        assertThat(dto.getConnector()).isEqualTo(Connector.S3);
    }
}
