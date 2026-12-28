package com.streamvessel.be.service.account;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.settings.S3ConnectionDto;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.service.AssumeRole;
import com.streamvessel.be.service.ConnectionRegionHints;
import com.streamvessel.be.service.ConnectionSecrets;
import com.streamvessel.be.service.CorsService;
import com.streamvessel.be.service.RoleSessionOpener;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.model.ConnectionTestResult;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.mockito.ArgumentCaptor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

class S3ConnectionServiceAssumeRoleTest {

    private static final String ENDPOINT = "https://s3.example.com";
    private static final String ROLE = "arn:aws:iam::123456789012:role/SV";
    private static final String OTHER_ROLE = "arn:aws:iam::123456789012:role/Other";

    private final S3ConnectionRepository repository = mock(S3ConnectionRepository.class);
    private final ConnectionSecrets connectionSecrets = mock(ConnectionSecrets.class);
    private final S3ClientProvider clientProvider = mock(S3ClientProvider.class);
    private final EncryptorService encryptorService = new EncryptorService("master-password", 10_000);
    private final StorageGateway gateway = mock(StorageGateway.class);
    private final S3ConnectionService service = new S3ConnectionService(
            repository,
            mock(S3Service.class),
            encryptorService,
            connectionSecrets,
            mock(CorsService.class),
            clientProvider,
            mock(ConnectionRegionHints.class),
            mock(ApplicationEventPublisher.class));

    private S3ConnectionDto dto() {
        S3ConnectionDto dto = new S3ConnectionDto();
        dto.setAccessKey("k");
        dto.setSecretKey("s");
        dto.setServiceEndpoint(ENDPOINT);
        dto.setConnectionName("n");
        return dto;
    }

    private S3ConnectionDto onARole() {
        S3ConnectionDto dto = dto();
        dto.setAssumeRole(true);
        dto.setRoleArn(ROLE);
        return dto;
    }

    private S3ConnectionEntity storedOnARole() {
        S3ConnectionEntity stored = new S3ConnectionEntity();
        stored.setId(UUID.randomUUID());
        stored.setAssumeRole(true);
        stored.setRoleArn(ROLE);
        stored.setStsEndpoint("https://sts.mycompany.local");
        stored.setExternalId("shared-with-the-trust-policy");
        return stored;
    }

    private S3ConnectionEntity saved(S3ConnectionDto dto, S3ConnectionEntity onto) {
        when(repository.save(any())).thenAnswer(invocation -> invocation.getArgument(0));
        service.saveConnection(dto, null, onto);
        ArgumentCaptor<S3ConnectionEntity> captor = ArgumentCaptor.forClass(S3ConnectionEntity.class);
        verify(repository).save(captor.capture());
        return captor.getValue();
    }

    @Test
    void theRoleSettingsRoundTrip() {
        S3ConnectionDto dto = onARole();
        dto.setStsEndpoint("https://sts.mycompany.local");
        dto.setExternalId("shared-with-the-trust-policy");

        S3ConnectionEntity connection = saved(dto, new S3ConnectionEntity());

        assertThat(connection.isAssumeRole()).isTrue();
        assertThat(connection.getRoleArn()).isEqualTo(ROLE);
        assertThat(connection.getStsEndpoint()).isEqualTo("https://sts.mycompany.local");
        assertThat(connection.getExternalId()).isEqualTo("shared-with-the-trust-policy");
    }

    @Test
    void abodyThatOmitsTheRoleKeepsTheStoredOne() {
        S3ConnectionEntity connection = saved(dto(), storedOnARole());

        assertThat(connection.isAssumeRole()).isTrue();
        assertThat(connection.getRoleArn()).isEqualTo(ROLE);
        assertThat(connection.getStsEndpoint()).isEqualTo("https://sts.mycompany.local");
        assertThat(connection.getExternalId()).isEqualTo("shared-with-the-trust-policy");
    }

    @Test
    void anEmptyValueIsTheExplicitClear() {
        S3ConnectionDto dto = dto();
        dto.setAssumeRole(false);
        dto.setRoleArn("");
        dto.setStsEndpoint("");
        dto.setExternalId("");

        S3ConnectionEntity connection = saved(dto, storedOnARole());

        assertThat(connection.isAssumeRole()).isFalse();
        assertThat(connection.getRoleArn()).isNull();
        assertThat(connection.getStsEndpoint()).isNull();
        assertThat(connection.getExternalId()).isNull();
    }

    /** On AWS, refused rather than ignored: AWS assumes nothing without an ARN. */
    @Test
    void anAwsRoleConnectionThatNamesNoRoleIsRejected() {
        when(clientProvider.isAwsEndpoint(ENDPOINT)).thenReturn(true);
        S3ConnectionDto dto = dto();
        dto.setAssumeRole(true);

        assertThatThrownBy(() -> service.saveConnection(dto, null, new S3ConnectionEntity()))
                .isInstanceOfSatisfying(InvalidConnectionFieldException.class, e -> {
                    assertThat(e.getField()).isEqualTo("roleArn");
                    assertThat(e.getErrorCode()).isEqualTo("RoleArnRequired");
                });
    }

    @Test
    void clearingOnlyTheArnOfAnAwsRoleIsRejected() {
        when(clientProvider.isAwsEndpoint(ENDPOINT)).thenReturn(true);
        S3ConnectionDto dto = dto();
        dto.setRoleArn("");

        assertThatThrownBy(() -> service.saveConnection(dto, null, storedOnARole()))
                .isInstanceOf(InvalidConnectionFieldException.class);
    }

    @Test
    void offAwsARoleNeedsNoArn() {
        S3ConnectionDto dto = dto();
        dto.setAssumeRole(true);

        S3ConnectionEntity connection = saved(dto, new S3ConnectionEntity());

        assertThat(connection.isAssumeRole()).isTrue();
        assertThat(connection.getRoleArn()).isNull();
    }

    /** The STS client connects under the endpoint policy, so a refused host is a field error on save. */
    @Test
    void anStsEndpointThePolicyRefusesIsRejectedAgainstItsOwnField() {
        S3ConnectionDto dto = onARole();
        dto.setStsEndpoint("http://169.254.169.254");
        when(clientProvider.stsEndpointRefusal("http://169.254.169.254"))
                .thenReturn(Optional.of("The STS endpoint must be reachable on the public internet"));

        assertThatThrownBy(() -> service.saveConnection(dto, null, new S3ConnectionEntity()))
                .isInstanceOfSatisfying(
                        InvalidConnectionFieldException.class,
                        e -> assertThat(e.getField()).isEqualTo("stsEndpoint"));
        assertThatThrownBy(() -> service.checkS3Connection(1L, dto))
                .isInstanceOf(InvalidConnectionFieldException.class);
    }

    @Test
    void aSchemeLessStsHostIsAccepted() {
        S3ConnectionDto dto = onARole();
        dto.setStsEndpoint("sts.mycompany.local:8443");

        assertThat(saved(dto, new S3ConnectionEntity()).getStsEndpoint()).isEqualTo("sts.mycompany.local:8443");
    }

    private ConnectionTestResult check(S3ConnectionDto dto) {
        when(clientProvider.createGeneralGateway(any(), any(), any(), any(), any()))
                .thenReturn(gateway);
        return service.checkS3Connection(1L, dto);
    }

    private AssumeRole roleTested(S3ConnectionDto dto) {
        check(dto);
        ArgumentCaptor<AssumeRole> captor = ArgumentCaptor.forClass(AssumeRole.class);
        verify(clientProvider).createGeneralGateway(any(), any(), any(), any(), captor.capture());
        return captor.getValue();
    }

    @Test
    void theProbeRunsOnTheRoleTheBodyNames() {
        AssumeRole role = roleTested(onARole());

        assertThat(role).isNotNull();
        assertThat(role.roleArn()).isEqualTo(ROLE);
    }

    @Test
    void aConnectionWithNoRoleProbesWithNone() {
        assertThat(roleTested(dto())).isNull();
    }

    /** The test refuses what the save would refuse, rather than probing on the bare key pair. */
    @Test
    void anAwsRoleConnectionThatNamesNoRoleIsRefusedByTheTestToo() {
        when(clientProvider.isAwsEndpoint(ENDPOINT)).thenReturn(true);
        S3ConnectionDto dto = dto();
        dto.setAssumeRole(true);

        assertThatThrownBy(() -> service.checkS3Connection(1L, dto))
                .isInstanceOf(ResponseStatusException.class)
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(HttpStatus.BAD_REQUEST);
    }

    @Test
    void offAwsTheTestAssumesARoleWithNoArn() {
        S3ConnectionDto dto = dto();
        dto.setAssumeRole(true);

        AssumeRole role = roleTested(dto);

        assertThat(role).isNotNull();
        assertThat(role.roleArn()).isNull();
    }

    /** A form that omits the external ID keeps it, so the probe uses the stored one. */
    @Test
    void anOmittedExternalIdFallsBackToTheStoredOne() {
        S3ConnectionEntity stored = storedOnARole();
        when(repository.findByIdAndUserId(any(), any())).thenReturn(Optional.of(stored));
        S3ConnectionDto dto = onARole();
        dto.setConnectionId(stored.getId());
        dto.setNewSecretKey(true);

        assertThat(roleTested(dto).externalId()).isEqualTo("shared-with-the-trust-policy");
    }

    @Test
    void aRestatedRoleOutranksTheStoredOne() {
        S3ConnectionEntity stored = storedOnARole();
        when(repository.findByIdAndUserId(any(), any())).thenReturn(Optional.of(stored));
        S3ConnectionDto dto = onARole();
        dto.setConnectionId(stored.getId());
        dto.setNewSecretKey(true);
        dto.setRoleArn(OTHER_ROLE);

        assertThat(roleTested(dto).roleArn()).isEqualTo(OTHER_ROLE);
    }

    /** The test trims the body as the save does, so neither refuses what the other accepts. */
    @Test
    void aPaddedStsEndpointIsTestedAsTheSaveWouldStoreIt() {
        S3ConnectionDto dto = onARole();
        dto.setStsEndpoint("  https://sts.mycompany.local ");

        assertThat(roleTested(dto).stsEndpoint()).isEqualTo("https://sts.mycompany.local");
        verify(clientProvider).stsEndpointRefusal("https://sts.mycompany.local");
    }

    /** An STS endpoint left behind on a connection off its role does not block unrelated edits. */
    @Test
    void anUnusedStsEndpointIsNotJudged() {
        S3ConnectionEntity stored = storedOnARole();
        stored.setAssumeRole(false);

        saved(dto(), stored);

        verify(clientProvider, never()).stsEndpointRefusal(any());
    }

    private ConnectionTestResult failingWith(String errorCode) {
        StorageException refused =
                StorageException.service(errorCode, 403, errorCode, null).fromSts(true);
        when(gateway.listBuckets()).thenThrow(refused);
        when(gateway.listPage(any(), any(), any(), anyInt(), any())).thenThrow(refused);
        return check(onARole());
    }

    /** AssumeRole runs inside the probe's first S3 call, so no separate STS round trip is needed. */
    @Test
    void aRefusedRoleIsReportedAgainstTheRoleArnField() {
        ConnectionTestResult result = failingWith(RoleSessionOpener.ASSUME_ROLE_DENIED);

        assertThat(result.isSuccess()).isFalse();
        assertThat(result.getError()).isEqualTo(RoleSessionOpener.ASSUME_ROLE_DENIED);
        assertThat(result.getErrorField()).isEqualTo("roleArn");
    }

    @Test
    void anUnparseableArnIsReportedAgainstTheRoleArnFieldToo() {
        assertThat(failingWith(RoleSessionOpener.INVALID_ROLE_ARN).getErrorField())
                .isEqualTo("roleArn");
    }

    @Test
    void aScopedConnectionOnARefusedRoleAlsoNamesTheRoleArn() {
        S3ConnectionDto dto = onARole();
        dto.setBucketPath("mybucket/team/");
        when(gateway.listPage(eq("mybucket"), eq("team/"), any(), anyInt(), any()))
                .thenThrow(StorageException.service(RoleSessionOpener.ASSUME_ROLE_DENIED, 403, "denied", null)
                        .fromSts(true));

        ConnectionTestResult result = check(dto);

        assertThat(result.getError()).isEqualTo(RoleSessionOpener.ASSUME_ROLE_DENIED);
        assertThat(result.getErrorField()).isEqualTo("roleArn");
    }

    /** What STS answers a scoped probe is never about the bucket the scope names. */
    @Test
    void aScopedConnectionOnAnStsRefusalDoesNotBlameTheBucketPath() {
        S3ConnectionDto dto = onARole();
        dto.setBucketPath("mybucket/team/");
        when(gateway.listPage(eq("mybucket"), eq("team/"), any(), anyInt(), any()))
                .thenThrow(StorageException.service("RegionDisabledException", 403, "disabled", null)
                        .fromSts(true));

        ConnectionTestResult result = check(dto);

        assertThat(result.getError()).isEqualTo("RegionDisabledException");
        assertThat(result.getErrorField()).isNull();
    }

    /** A key pair STS rejects is not the role's fault, and must not be reported as if it were. */
    @Test
    void aRejectedKeyPairIsLeftToTheControllersOwnFieldMapping() {
        ConnectionTestResult result = failingWith("InvalidAccessKeyId");

        assertThat(result.getError()).isEqualTo("InvalidAccessKeyId");
        assertThat(result.getErrorField()).isNull();
    }

    /** Two endpoints on one connection: an STS that never answered names the STS endpoint, whatever the cause. */
    @ParameterizedTest
    @CsvSource({"UNKNOWN_HOST, UnknownHost", "UNREACHABLE, StorageUnreachable", "TLS, StorageTlsFailed"})
    void anStsThatNeverAnsweredIsReportedAgainstTheStsEndpoint(StorageException.ClientCause cause, String code) {
        when(gateway.listBuckets())
                .thenThrow(StorageException.client(cause, "no answer", null).fromSts(true));

        ConnectionTestResult result = check(onARole());

        assertThat(result.getError()).isEqualTo(code);
        assertThat(result.getErrorField()).isEqualTo("stsEndpoint");
    }

    /** The S3 endpoint keeps the code and the field mapping it has always had. */
    @Test
    void anUnreachableServiceEndpointIsStillReportedTheWayItWas() {
        when(gateway.listBuckets()).thenThrow(StorageException.client(true, "no such host", null));

        ConnectionTestResult result = check(onARole());

        assertThat(result.getError()).isEqualTo("UnknownHost");
        assertThat(result.getErrorField()).isNull();
    }
}
