package com.streamvessel.be.controller.dto.settings;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.share.SharedConnection;
import jakarta.validation.ConstraintViolation;
import jakarta.validation.Validation;
import jakarta.validation.ValidatorFactory;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;

class ConnectionRoleDtoTest {

    private static final String ROLE = "arn:aws:iam::123456789012:role/SV";

    private final ObjectMapper mapper = new ObjectMapper();

    private static S3ConnectionEntity connectionOnARole() {
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setId(UUID.randomUUID());
        connection.setSecretKey("sealed-secret");
        connection.setAssumeRole(true);
        connection.setRoleArn(ROLE);
        connection.setStsEndpoint("https://sts.mycompany.local");
        connection.setExternalId("shared-with-the-trust-policy");
        return connection;
    }

    private String jsonFor(S3ConnectionEntity connection) {
        return mapper.writeValueAsString(S3ConnectionDto.fromEntityToDto(connection));
    }

    @Test
    void theRoleSettingsComeBackToTheOwner() {
        S3ConnectionDto dto = S3ConnectionDto.fromEntityToDto(connectionOnARole());

        assertThat(dto.getAssumeRole()).isTrue();
        assertThat(dto.getRoleArn()).isEqualTo(ROLE);
        assertThat(dto.getStsEndpoint()).isEqualTo("https://sts.mycompany.local");
        assertThat(jsonFor(connectionOnARole())).contains("\"externalId\":\"shared-with-the-trust-policy\"");
    }

    /** STS reports a bad external ID as ValidationError, which reads as a bad ARN, so it is refused here. */
    @Test
    void anExternalIdStsWouldRejectIsRefusedBeforeItIsSent() {
        assertThat(violationsOn("x"))
                .as("one character; STS requires at least two")
                .isNotEmpty();
        assertThat(violationsOn("has spaces")).isNotEmpty();
        assertThat(violationsOn("a".repeat(1225))).isNotEmpty();
    }

    @Test
    void anExternalIdStsWouldAcceptIsAllowedThrough() {
        assertThat(violationsOn("shared-with_the.trust:policy/2024+x=y,z@w")).isEmpty();
        assertThat(violationsOn("ab")).isEmpty();
        assertThat(violationsOn("a".repeat(1224))).isEmpty();
    }

    /** Empty is how the field is cleared, so the minimum length must not apply to it. */
    @Test
    void anEmptyExternalIdStaysValidBecauseItIsTheClear() {
        assertThat(violationsOn("")).isEmpty();
        assertThat(violationsOn(null)).isEmpty();
    }

    private Set<ConstraintViolation<S3ConnectionDto>> violationsOn(String externalId) {
        S3ConnectionDto dto = new S3ConnectionDto();
        dto.setExternalId(externalId);
        try (ValidatorFactory factory = Validation.buildDefaultValidatorFactory()) {
            return factory.getValidator().validateProperty(dto, "externalId");
        }
    }

    /** A recipient holds no credentials, so how the owner obtains theirs is not theirs to see. */
    @Test
    void aSharedConnectionSaysNothingAboutTheOwnersRole() {
        S3ConnectionDto dto = S3ConnectionDto.fromSharedConnection(
                new SharedConnection(connectionOnARole(), "owner@test.com", List.of(), new Grant(List.of())));

        assertThat(dto.getAssumeRole()).isNull();
        assertThat(dto.getRoleArn()).isNull();
        assertThat(dto.getStsEndpoint()).isNull();
        assertThat(dto.getExternalId()).isNull();
    }
}
