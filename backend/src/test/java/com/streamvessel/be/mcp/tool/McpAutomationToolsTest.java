package com.streamvessel.be.mcp.tool;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.streamvessel.be.mcp.McpCallContext;
import com.streamvessel.be.mcp.McpTestSecurityContext;
import com.streamvessel.be.mcp.McpToolException;
import com.streamvessel.be.mcp.dto.McpAutomation;
import com.streamvessel.be.mcp.dto.McpAutomationActivity;
import com.streamvessel.be.mcp.dto.McpAutomationPage;
import com.streamvessel.be.mcp.dto.McpCreatedAutomation;
import com.streamvessel.be.mcp.token.McpAutomationPermission;
import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.security.SecretDecryptionException;
import com.streamvessel.be.service.AuthService;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.UserService;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.webhook.WebhookCaller;
import com.streamvessel.be.webhook.WebhookCallers;
import com.streamvessel.be.webhook.WebhookException;
import com.streamvessel.be.webhook.WebhookSubscriptionService;
import com.streamvessel.be.webhook.WebhookTestService;
import com.streamvessel.be.webhook.dto.ActivityAction;
import com.streamvessel.be.webhook.dto.ActivityResponse;
import com.streamvessel.be.webhook.dto.ActorDto;
import com.streamvessel.be.webhook.dto.ActorType;
import com.streamvessel.be.webhook.dto.AutomationCounts;
import com.streamvessel.be.webhook.dto.AutomationKind;
import com.streamvessel.be.webhook.dto.AutomationPage;
import com.streamvessel.be.webhook.dto.AutomationResponse;
import com.streamvessel.be.webhook.dto.AutomationStatus;
import com.streamvessel.be.webhook.dto.CheckInterval;
import com.streamvessel.be.webhook.dto.CreateAutomationRequest;
import com.streamvessel.be.webhook.dto.CreatedAutomationResponse;
import com.streamvessel.be.webhook.dto.ManagedRefDto;
import com.streamvessel.be.webhook.dto.UpdateAutomationRequest;
import com.streamvessel.be.webhook.dto.WebhookErrorCode;
import jakarta.validation.Validation;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.dao.OptimisticLockingFailureException;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.server.ResponseStatusException;

/**
 * The permission gate comes before anything else, refusals read as sentences an agent can relay,
 * and the tools hand the service the token as the caller. The service's own rules are
 * {@code WebhookSubscriptionServiceTest}'s; the wire is {@code McpAutomationToolsE2ETest}'s.
 */
@ExtendWith(MockitoExtension.class)
class McpAutomationToolsTest {

    private static final Long USER_ID = 7L;
    private static final UUID CONNECTION = UUID.randomUUID();
    private static final UUID AUTOMATION = UUID.randomUUID();
    private static final String APPROVAL_URL = "https://app.example.test/automations";

    @Mock
    private UserService userService;

    @Mock
    private AuthService authService;

    @Mock
    private ConnectionShareService connectionShareService;

    @Mock
    private S3ClientProvider s3ClientProvider;

    @Mock
    private WebhookSubscriptionService service;

    @Mock
    private WebhookTestService tests;

    private McpAutomationTools tools;

    private UUID tokenId;

    @BeforeEach
    void setUp() {
        McpCallContext callContext = new McpCallContext(userService, connectionShareService, s3ClientProvider);
        tools = new McpAutomationTools(
                callContext,
                new WebhookCallers(authService, userService, callContext),
                service,
                tests,
                Validation.buildDefaultValidatorFactory().getValidator());
    }

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    // ---- the gate ---------------------------------------------------------------------------

    @Test
    void theHighestFileTierDoesNotGrantTheAutomationsPermission() {
        authenticate(McpScope.FULL, McpAutomationPermission.NONE);

        assertThatThrownBy(() -> tools.listAutomations(null, null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessage(McpCallContext.AUTOMATIONS_REFUSAL);
        verifyNoInteractions(service, userService);
    }

    @Test
    void aViewTokenIsRefusedEveryChangeBeforeItsArgumentsAreValidated() {
        authenticate(McpScope.READ, McpAutomationPermission.VIEW);

        // An invalid interval would otherwise be the refusal: the permission must come first.
        assertThatThrownBy(() -> create("n", "http://x", "2m", null, null, null))
                .hasMessage(McpCallContext.AUTOMATIONS_REFUSAL);
        assertThatThrownBy(() -> tools.deleteAutomation(AUTOMATION)).hasMessage(McpCallContext.AUTOMATIONS_REFUSAL);
        assertThatThrownBy(() -> tools.revealAutomationSecret(AUTOMATION))
                .hasMessage(McpCallContext.AUTOMATIONS_REFUSAL);
        verifyNoInteractions(service, userService);
    }

    /** Without an MCP token, WebhookCallers would treat the call as the web session, which holds every permission. */
    @Test
    void aCallWithNoMcpTokenIsRefusedAndNeverTakenForTheWebSession() {
        assertThatThrownBy(() -> tools.getAutomation(AUTOMATION)).hasMessage(McpCallContext.AUTOMATIONS_REFUSAL);
        verifyNoInteractions(service, authService);
    }

    // ---- what the tools say -----------------------------------------------------------------

    @Test
    void anAutomationWaitingForApprovalSaysWhoApprovesItAndWhere() {
        authenticate(McpScope.READ, McpAutomationPermission.VIEW);
        when(service.approvalUrl()).thenReturn(APPROVAL_URL);
        when(service.list(any(), eq("attention"), eq(null), eq(0), anyInt()))
                .thenReturn(new AutomationPage(
                        List.of(automation(AutomationStatus.PENDING_APPROVAL)),
                        0,
                        25,
                        1,
                        new AutomationCounts(3, 1, 0)));

        McpAutomationPage page = tools.listAutomations("attention", null, null);

        McpAutomation listed = page.automations().getFirst();
        assertThat(listed.status()).isEqualTo("pending_approval");
        assertThat(listed.interval()).isEqualTo("5m");
        assertThat(listed.kind()).isEqualTo("custom");
        assertThat(listed.note())
                .contains("hooks.example.test")
                .contains(APPROVAL_URL)
                .contains("Only the user can approve it");
        assertThat(page.attention()).isEqualTo(1);
    }

    @Test
    void anActiveCustomAutomationCarriesNoNote() {
        authenticate(McpScope.READ, McpAutomationPermission.VIEW);
        when(service.get(any(), eq(AUTOMATION))).thenReturn(automation(AutomationStatus.ACTIVE));

        assertThat(tools.getAutomation(AUTOMATION).note()).isNull();
    }

    @Test
    void aManagedAutomationSaysItIsChangedInN8n() {
        authenticate(McpScope.READ, McpAutomationPermission.VIEW);
        AutomationResponse managed = automation(AutomationStatus.ACTIVE, AutomationKind.MANAGED);
        when(service.get(any(), eq(AUTOMATION))).thenReturn(managed);

        McpAutomation got = tools.getAutomation(AUTOMATION);

        assertThat(got.kind()).isEqualTo("managed");
        assertThat(got.workflowName()).isEqualTo("Invoices");
        assertThat(got.note()).contains("n8n workflow");
    }

    /** The worker's turn-off rows (checks_failed, access_lost) have no actor. */
    @Test
    void anActivityRowTheServerWroteHasNoActor() {
        authenticate(McpScope.READ, McpAutomationPermission.VIEW);
        when(service.activity(any(), eq(AUTOMATION)))
                .thenReturn(new ActivityResponse(List.of(
                        new ActivityResponse.ActivityEntry(
                                Instant.parse("2026-11-04T12:00:00Z"), ActivityAction.CHECKS_FAILED, null),
                        new ActivityResponse.ActivityEntry(
                                Instant.parse("2026-11-01T12:00:00Z"),
                                ActivityAction.CREATED,
                                new ActorDto(ActorType.TOKEN, UUID.randomUUID(), "agent")))));

        assertThat(tools.listAutomationActivity(AUTOMATION))
                .extracting(
                        McpAutomationActivity::action,
                        McpAutomationActivity::actorType,
                        McpAutomationActivity::actorName)
                .containsExactly(tuple("checks_failed", null, null), tuple("created", "token", "agent"));
    }

    @Test
    void theServicesRefusalOfAManagedAutomationReachesTheAgentAsItsSentence() {
        authenticate(McpScope.READ, McpAutomationPermission.MANAGE);
        when(service.revealSecret(any(), eq(AUTOMATION)))
                .thenThrow(new WebhookException(
                        WebhookErrorCode.AutomationManaged,
                        "This automation is managed by n8n; change it in the workflow."));

        assertThatThrownBy(() -> tools.revealAutomationSecret(AUTOMATION))
                .isInstanceOf(McpToolException.class)
                .hasMessage("This automation is managed by n8n; change it in the workflow.");
    }

    @Test
    void anUnapprovedAddressTellsTheAgentOnlyTheUserCanApproveItAndWhere() {
        authenticate(McpScope.READ, McpAutomationPermission.MANAGE);
        when(service.approvalUrl()).thenReturn(APPROVAL_URL);
        when(service.resume(any(), eq(AUTOMATION)))
                .thenThrow(new WebhookException(
                        WebhookErrorCode.AddressNotApproved,
                        "Approve sending to hooks.example.test on the Automations page first."));

        assertThatThrownBy(() -> tools.resumeAutomation(AUTOMATION))
                .hasMessageContaining("hooks.example.test")
                .hasMessageContaining(APPROVAL_URL)
                .hasMessageContaining("this token cannot");
    }

    @Test
    void anIdOutsideTheTokensReachIsNotFoundAndPointsBackAtTheListing() {
        authenticate(McpScope.READ, McpAutomationPermission.VIEW);
        when(service.get(any(), eq(AUTOMATION)))
                .thenThrow(new ResponseStatusException(HttpStatus.NOT_FOUND, "Automation not found"));

        assertThatThrownBy(() -> tools.getAutomation(AUTOMATION))
                .hasMessageStartingWith("Automation not found.")
                .hasMessageContaining("list_automations");
    }

    @Test
    void anUnexpectedFailureNeverReachesTheAgentAsItsOwnText() {
        authenticate(McpScope.READ, McpAutomationPermission.VIEW);
        when(service.get(any(), eq(AUTOMATION))).thenThrow(new IllegalStateException("jdbc:postgresql://db/internal"));

        assertThatThrownBy(() -> tools.getAutomation(AUTOMATION)).hasMessage("The request could not be completed.");
    }

    @Test
    void aTestThatCannotListTheFolderSaysWhatStorageAnswered() {
        authenticate(McpScope.READ, McpAutomationPermission.MANAGE);
        when(tests.test(any(), eq(AUTOMATION))).thenThrow(StorageException.service("NoSuchBucket", 404, "gone", null));

        assertThatThrownBy(() -> tools.testAutomation(AUTOMATION)).hasMessage("Storage error NoSuchBucket (HTTP 404).");
    }

    @Test
    void anUnreadableConnectionKeyIsNotBlamedOnTheAutomationsSecret() {
        authenticate(McpScope.READ, McpAutomationPermission.MANAGE);
        when(tests.test(any(), eq(AUTOMATION))).thenThrow(SecretDecryptionException.forConnection(UUID.randomUUID()));

        assertThatThrownBy(() -> tools.testAutomation(AUTOMATION))
                .hasMessageContaining("connection could not be read")
                .hasMessageContaining("re-enter");
    }

    // ---- create and update ------------------------------------------------------------------

    @Test
    void createActsAsTheTokenAndFillsTheFormsDefaults() {
        authenticate(McpScope.READ, McpAutomationPermission.MANAGE);
        when(service.create(any(), any()))
                .thenReturn(new CreatedAutomationResponse(
                        automation(AutomationStatus.PENDING_APPROVAL), "whsec_generated", APPROVAL_URL));
        when(service.approvalUrl()).thenReturn(APPROVAL_URL);

        McpCreatedAutomation created = tools.createAutomation(
                CONNECTION,
                "media",
                "inbox",
                "Invoices",
                "https://hooks.example.test/x",
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null);

        ArgumentCaptor<WebhookCaller> caller = ArgumentCaptor.forClass(WebhookCaller.class);
        ArgumentCaptor<CreateAutomationRequest> request = ArgumentCaptor.forClass(CreateAutomationRequest.class);
        verify(service).create(caller.capture(), request.capture());
        assertThat(caller.getValue().tokenId()).isEqualTo(tokenId);
        assertThat(caller.getValue().type()).isEqualTo(ActorType.TOKEN);
        assertThat(caller.getValue().name()).isEqualTo("agent");
        assertThat(request.getValue().managedBy())
                .as("an agent creates custom automations only")
                .isNull();
        assertThat(request.getValue().interval()).isEqualTo(CheckInterval.FIVE_MINUTES);
        assertThat(request.getValue().recursive()).isTrue();
        assertThat(request.getValue().signatureEnabled()).isTrue();
        assertThat(created.secret()).isEqualTo("whsec_generated");
        assertThat(created.approvalUrl()).isEqualTo(APPROVAL_URL);
    }

    @Test
    void anInvalidFormIsRefusedInWordsBeforeTheService() {
        authenticate(McpScope.READ, McpAutomationPermission.MANAGE);

        assertThatThrownBy(() -> create("", "http://plain.example", null, 3, null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("targetUrl must be an https:// URL")
                .hasMessageContaining("name must not be blank")
                .hasMessageContaining("linkMinutes must be 0, or 5 to 60");
        verify(service, never()).create(any(), any());
    }

    /** "1" too: Jackson would read it as an enum index and quietly make it 5m. */
    @ParameterizedTest
    @ValueSource(strings = {"2m", "1"})
    void anUnknownIntervalNamesTheOnesThatExist(String interval) {
        authenticate(McpScope.READ, McpAutomationPermission.MANAGE);

        assertThatThrownBy(() -> create("n", "https://h.example.test", interval, null, null, null))
                .hasMessage("interval is one of '1m', '5m', '15m', '1h', '1d'.");
        verify(service, never()).create(any(), any());
    }

    @Test
    void aHeaderNeedsBothItsNameAndItsValue() {
        authenticate(McpScope.READ, McpAutomationPermission.MANAGE);

        assertThatThrownBy(() -> create("n", "https://h.example.test", null, null, false, "X-Api-Key"))
                .hasMessageContaining("headerName and headerValue together");
    }

    @Test
    void updateChangesOnlyWhatTheCallNamesAndOnlyIfTheSettingsAreStillAsRead() {
        authenticate(McpScope.READ, McpAutomationPermission.MANAGE);
        when(service.form(any(), eq(AUTOMATION))).thenReturn(AS_READ);
        when(service.update(
                        any(), eq(AUTOMATION), any(UpdateAutomationRequest.class), any(UpdateAutomationRequest.class)))
                .thenReturn(automation(AutomationStatus.ACTIVE));

        tools.updateAutomation(AUTOMATION, null, null, null, null, null, null, "1h", null, null, null);

        ArgumentCaptor<UpdateAutomationRequest> request = ArgumentCaptor.forClass(UpdateAutomationRequest.class);
        ArgumentCaptor<UpdateAutomationRequest> expected = ArgumentCaptor.forClass(UpdateAutomationRequest.class);
        verify(service).update(any(), eq(AUTOMATION), request.capture(), expected.capture());
        assertThat(expected.getValue()).isEqualTo(AS_READ);
        assertThat(request.getValue())
                .isEqualTo(new UpdateAutomationRequest(
                        "Invoices",
                        CONNECTION,
                        "media",
                        "inbox/",
                        true,
                        "*.pdf",
                        CheckInterval.ONE_HOUR,
                        "https://hooks.example.test/x",
                        60,
                        true));
    }

    @Test
    void anEditThatLeavesTheFormInvalidIsRefusedInWordsBeforeTheService() {
        authenticate(McpScope.READ, McpAutomationPermission.MANAGE);
        when(service.form(any(), eq(AUTOMATION))).thenReturn(AS_READ);

        assertThatThrownBy(() -> tools.updateAutomation(
                        AUTOMATION, null, null, null, null, null, null, null, "http://plain.example", null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("targetUrl must be an https:// URL");
        verify(service, never())
                .update(any(), any(), any(UpdateAutomationRequest.class), any(UpdateAutomationRequest.class));
    }

    @Test
    void anEditThatLostARaceAsksTheAgentToReadAgainRatherThanRetryBlindly() {
        authenticate(McpScope.READ, McpAutomationPermission.MANAGE);
        when(service.form(any(), eq(AUTOMATION))).thenReturn(AS_READ);
        when(service.update(
                        any(), eq(AUTOMATION), any(UpdateAutomationRequest.class), any(UpdateAutomationRequest.class)))
                .thenThrow(new OptimisticLockingFailureException("changed"));

        assertThatThrownBy(() -> tools.updateAutomation(
                        AUTOMATION, "Renamed", null, null, null, null, null, null, null, null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("changed while this call ran")
                .hasMessageContaining("get_automation");
    }

    @Test
    void aSecretInTheWrongFormIsRefusedBeforeTheService() {
        authenticate(McpScope.READ, McpAutomationPermission.MANAGE);

        assertThatThrownBy(() -> tools.setAutomationSecret(AUTOMATION, "plain-secret"))
                .hasMessageContaining("secret must be 'whsec_'");
        verify(service, never()).setSecret(any(), any(), any());
    }

    @Test
    void aHeaderNameThatIsNoHttpTokenIsRefusedByItsArgumentName() {
        authenticate(McpScope.READ, McpAutomationPermission.MANAGE);

        assertThatThrownBy(() -> tools.setAutomationHeader(AUTOMATION, "Bad Header", "v"))
                .hasMessageContaining("headerName must be an HTTP header name");
    }

    // ---- fixtures ---------------------------------------------------------------------------

    private static final UpdateAutomationRequest AS_READ = new UpdateAutomationRequest(
            "Invoices",
            CONNECTION,
            "media",
            "inbox/",
            true,
            "*.pdf",
            CheckInterval.FIVE_MINUTES,
            "https://hooks.example.test/x",
            60,
            true);

    /** A create on {@code media}'s whole bucket, naming only what a test varies. */
    private McpCreatedAutomation create(
            String name,
            String targetUrl,
            String interval,
            Integer linkMinutes,
            Boolean signatureEnabled,
            String headerName) {
        return tools.createAutomation(
                CONNECTION,
                "media",
                "",
                name,
                targetUrl,
                null,
                null,
                interval,
                linkMinutes,
                signatureEnabled,
                null,
                headerName,
                null);
    }

    private void authenticate(McpScope tier, McpAutomationPermission automations) {
        tokenId = McpTestSecurityContext.authenticate(USER_ID, tier, automations);
        User user = new User();
        user.setId(USER_ID);
        lenient().when(userService.getUserById(USER_ID)).thenReturn(user);
    }

    private static AutomationResponse automation(AutomationStatus status) {
        return automation(status, AutomationKind.CUSTOM);
    }

    private static AutomationResponse automation(AutomationStatus status, AutomationKind kind) {
        return new AutomationResponse(
                AUTOMATION,
                "Invoices",
                CONNECTION,
                "Media",
                "media",
                "inbox/",
                true,
                "*.pdf",
                CheckInterval.FIVE_MINUTES,
                "https://hooks.example.test/x",
                "hooks.example.test",
                60,
                true,
                null,
                kind,
                kind == AutomationKind.MANAGED ? new ManagedRefDto("wf-1", "Invoices", null) : null,
                status,
                null,
                null,
                null,
                null,
                null,
                0,
                null,
                Instant.parse("2026-11-01T00:00:00Z"),
                new ActorDto(ActorType.TOKEN, UUID.randomUUID(), "agent"));
    }
}
