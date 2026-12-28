package com.streamvessel.be.webhook;

import static com.streamvessel.be.mcp.token.McpAutomationPermission.MANAGE;
import static com.streamvessel.be.mcp.token.McpAutomationPermission.VIEW;

import com.streamvessel.be.feature.ConditionalOnSwitch;
import com.streamvessel.be.feature.FeatureSwitch;
import com.streamvessel.be.webhook.dto.ActivityResponse;
import com.streamvessel.be.webhook.dto.ApproveAddressRequest;
import com.streamvessel.be.webhook.dto.ApprovedAddressList;
import com.streamvessel.be.webhook.dto.ApprovedAddressResult;
import com.streamvessel.be.webhook.dto.AutomationPage;
import com.streamvessel.be.webhook.dto.AutomationResponse;
import com.streamvessel.be.webhook.dto.CreateAutomationRequest;
import com.streamvessel.be.webhook.dto.CreatedAutomationResponse;
import com.streamvessel.be.webhook.dto.DeliveryList;
import com.streamvessel.be.webhook.dto.HeaderRequest;
import com.streamvessel.be.webhook.dto.HeaderResponse;
import com.streamvessel.be.webhook.dto.RemovedAddressResult;
import com.streamvessel.be.webhook.dto.SecretResponse;
import com.streamvessel.be.webhook.dto.SetSecretRequest;
import com.streamvessel.be.webhook.dto.TestResult;
import com.streamvessel.be.webhook.dto.UpdateAutomationRequest;
import jakarta.validation.Valid;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/**
 * Automations, for the web session or an MCP bearer with the automations permission ({@code VIEW}
 * to read, {@code MANAGE} to change). Off unless {@code app.automations.enabled}.
 * See {@code docs/design-notes/webhook-api.md}.
 */
@RestController
@RequestMapping("/api/webhooks")
@ConditionalOnSwitch(FeatureSwitch.AUTOMATIONS)
@RequiredArgsConstructor
public class WebhookController {

    private final WebhookSubscriptionService service;
    private final WebhookTestService tests;
    private final WebhookCallers callers;

    @GetMapping
    public AutomationPage list(
            @RequestParam(defaultValue = "all") String filter,
            @RequestParam(required = false) String q,
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "25") int size) {
        return service.list(callers.require(VIEW), filter, q, page, size);
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public CreatedAutomationResponse create(@Valid @RequestBody CreateAutomationRequest request) {
        return service.create(callers.require(MANAGE), request);
    }

    @GetMapping("/{id}")
    public AutomationResponse get(@PathVariable UUID id) {
        return service.get(callers.require(VIEW), id);
    }

    @PutMapping("/{id}")
    public AutomationResponse update(@PathVariable UUID id, @Valid @RequestBody UpdateAutomationRequest request) {
        return service.update(callers.require(MANAGE), id, request);
    }

    @DeleteMapping("/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void delete(@PathVariable UUID id) {
        service.delete(callers.require(MANAGE), id);
    }

    @PostMapping("/{id}/pause")
    public AutomationResponse pause(@PathVariable UUID id) {
        return service.pause(callers.require(MANAGE), id);
    }

    @PostMapping("/{id}/resume")
    public AutomationResponse resume(@PathVariable UUID id) {
        return service.resume(callers.require(MANAGE), id);
    }

    @PostMapping("/{id}/test")
    public TestResult test(@PathVariable UUID id) {
        return tests.test(callers.require(MANAGE), id);
    }

    @PostMapping("/test")
    public TestResult draftTest(@Valid @RequestBody CreateAutomationRequest request) {
        return tests.draftTest(callers.require(MANAGE), request);
    }

    @GetMapping("/{id}/deliveries")
    public DeliveryList deliveries(@PathVariable UUID id, @RequestParam(defaultValue = "all") String status) {
        return service.deliveries(callers.require(VIEW), id, status);
    }

    @GetMapping("/{id}/activity")
    public ActivityResponse activity(@PathVariable UUID id) {
        return service.activity(callers.require(VIEW), id);
    }

    @PostMapping("/{id}/secret/reveal")
    public SecretResponse revealSecret(@PathVariable UUID id) {
        return service.revealSecret(callers.require(MANAGE), id);
    }

    @PostMapping("/{id}/secret/rotate")
    public SecretResponse rotateSecret(@PathVariable UUID id) {
        return service.rotateSecret(callers.require(MANAGE), id);
    }

    @PutMapping("/{id}/secret")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void setSecret(@PathVariable UUID id, @Valid @RequestBody SetSecretRequest request) {
        service.setSecret(callers.require(MANAGE), id, request.secret());
    }

    @PutMapping("/{id}/header")
    public AutomationResponse setHeader(@PathVariable UUID id, @Valid @RequestBody HeaderRequest request) {
        return service.setHeader(callers.require(MANAGE), id, request);
    }

    @DeleteMapping("/{id}/header")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void clearHeader(@PathVariable UUID id) {
        service.clearHeader(callers.require(MANAGE), id);
    }

    @PostMapping("/{id}/header/reveal")
    public HeaderResponse revealHeader(@PathVariable UUID id) {
        return service.revealHeader(callers.require(MANAGE), id);
    }

    @GetMapping("/addresses")
    public ApprovedAddressList addresses() {
        return service.addresses(callers.require(VIEW));
    }

    @PostMapping("/addresses")
    @ResponseStatus(HttpStatus.CREATED)
    public ApprovedAddressResult approve(@Valid @RequestBody ApproveAddressRequest request) {
        return service.approve(callers.requireWebSession(), request);
    }

    @DeleteMapping("/addresses/{id}")
    public RemovedAddressResult remove(@PathVariable UUID id) {
        return service.remove(callers.requireWebSession(), id);
    }
}
