package com.streamvessel.be.ingest;

import com.streamvessel.be.feature.ConditionalOnSwitch;
import com.streamvessel.be.feature.FeatureSwitch;
import com.streamvessel.be.ingest.dto.CreateLogAgentRequest;
import com.streamvessel.be.ingest.dto.CreateSecretRequest;
import com.streamvessel.be.ingest.dto.CreatedLogAgentDto;
import com.streamvessel.be.ingest.dto.CreatedSecretDto;
import com.streamvessel.be.ingest.dto.LogAgentDto;
import com.streamvessel.be.service.AuthService;
import jakarta.validation.Valid;
import java.util.List;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/**
 * Managing agents from the account. Reached by the web session and by an {@code svcs_} bearer (the
 * client-token chain claims /api/**), but the routes that mint a credential are session-only.
 */
@RestController
@RequestMapping("/api/ingest/agents")
@RequiredArgsConstructor
@ConditionalOnSwitch(FeatureSwitch.LOG_INGEST)
public class LogAgentController {

    private final AuthService authService;
    private final LogAgentService agents;

    @PostMapping
    public CreatedLogAgentDto create(@RequestBody @Valid CreateLogAgentRequest request) {
        authService.requireWebSession();
        return agents.create(authService.getUser().getId(), request);
    }

    @GetMapping
    public List<LogAgentDto> list() {
        return agents.list(authService.getUser().getId());
    }

    @PostMapping("/{agentId}/secrets")
    public CreatedSecretDto addSecret(
            @PathVariable UUID agentId, @RequestBody(required = false) CreateSecretRequest request) {
        authService.requireWebSession();
        return agents.addSecret(authService.getUser().getId(), agentId, request == null ? null : request.expiresAt());
    }

    @DeleteMapping("/{agentId}/secrets/{secretId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void deleteSecret(@PathVariable UUID agentId, @PathVariable UUID secretId) {
        agents.deleteSecret(authService.getUser().getId(), agentId, secretId);
    }

    @DeleteMapping("/{agentId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void revoke(@PathVariable UUID agentId) {
        agents.revoke(authService.getUser().getId(), agentId);
    }
}
