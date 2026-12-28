package com.streamvessel.be.mcp.token;

import com.streamvessel.be.controller.dto.error.CodedErrorResponse;
import com.streamvessel.be.controller.dto.error.ErrorResponse;
import com.streamvessel.be.controller.dto.error.FieldError;
import com.streamvessel.be.mcp.token.dto.CreateMcpTokenRequest;
import com.streamvessel.be.mcp.token.dto.CreatedMcpTokenDto;
import com.streamvessel.be.mcp.token.dto.McpTokenDto;
import com.streamvessel.be.mcp.token.dto.McpTokenOnMyConnectionsDto;
import com.streamvessel.be.mcp.token.dto.McpTokenScopeDto;
import com.streamvessel.be.service.AuthService;
import jakarta.validation.Valid;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api/mcp/tokens")
@RequiredArgsConstructor
public class McpTokenController {

    private final AuthService authService;
    private final McpTokenService mcpTokenService;
    private final TokenScopeRows tokenScopeRows;
    private final McpTokenScopeService mcpTokenScopeService;

    @PostMapping
    public CreatedMcpTokenDto create(@RequestBody @Valid CreateMcpTokenRequest request) {
        var user = authService.getUser();
        MintedToken minted = mcpTokenService.mint(
                user.getId(),
                request.name(),
                request.requestedFilePermissions(),
                request.expiresAt(),
                tokenScopeRows.resolve(user, request.scopes()),
                request.automations(),
                request.purpose());
        return new CreatedMcpTokenDto(
                minted.token().getId(),
                minted.token().getName(),
                List.copyOf(minted.token().getFilePermissions().granted()),
                minted.token().getFilePermissions().nearestTier(),
                minted.token().getAutomations(),
                minted.token().getExpiresAt(),
                minted.plaintext());
    }

    @GetMapping
    public List<McpTokenDto> list() {
        var user = authService.getUser();
        List<McpAccessToken> tokens = mcpTokenService.list(user.getId());
        Map<UUID, List<McpTokenScope>> scopes = mcpTokenService.scopesByToken(tokens);
        return tokens.stream()
                .map(token -> McpTokenDto.from(
                        token,
                        scopes.getOrDefault(token.getId(), List.of()).stream()
                                .map(McpTokenScopeDto::from)
                                .toList()))
                .toList();
    }

    @DeleteMapping("/{tokenId}")
    public void revoke(@PathVariable UUID tokenId) {
        var user = authService.getUser();
        // A cross-user id resolves to 404, never a bare 500 — same rule as S3ConnectionService.
        if (!mcpTokenService.revoke(user.getId(), tokenId)) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        }
    }

    /** Web session only, so no bearer can widen what a key reaches. */
    @PostMapping("/{tokenId}/scopes")
    public McpTokenDto addScope(@PathVariable UUID tokenId, @RequestBody McpTokenScopeDto place) {
        authService.requireWebSession();
        return mcpTokenScopeService.add(authService.getUser(), tokenId, place);
    }

    @DeleteMapping("/{tokenId}/scopes/{scopeId}")
    public McpTokenDto removeScope(@PathVariable UUID tokenId, @PathVariable UUID scopeId) {
        authService.requireWebSession();
        return mcpTokenScopeService.remove(authService.getUser(), tokenId, scopeId);
    }

    @GetMapping("/on-my-connections")
    public List<McpTokenOnMyConnectionsDto> onMyConnections() {
        return mcpTokenScopeService.onConnectionsOf(authService.getUser().getId());
    }

    @ExceptionHandler(McpTokenScopeConflictException.class)
    public ResponseEntity<ErrorResponse> refused(McpTokenScopeConflictException e) {
        CodedErrorResponse body = new CodedErrorResponse();
        body.setHttpStatus(HttpStatus.CONFLICT.value());
        body.setMessage(e.getMessage());
        body.setErrorCode(e.getConflict().name());
        body.getFieldErrors().add(FieldError.of(null, e.getConflict().name()));
        return ResponseEntity.status(HttpStatus.CONFLICT).body(body);
    }
}
