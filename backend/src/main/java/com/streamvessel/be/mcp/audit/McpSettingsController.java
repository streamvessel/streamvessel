package com.streamvessel.be.mcp.audit;

import com.streamvessel.be.mcp.audit.dto.McpSettingsDto;
import com.streamvessel.be.mcp.token.McpTokenService;
import com.streamvessel.be.service.AuthService;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/mcp/settings")
@RequiredArgsConstructor
public class McpSettingsController {

    private final AuthService authService;
    private final McpTokenService mcpTokenService;

    @GetMapping
    public McpSettingsDto get() {
        return new McpSettingsDto(authService.getUser().getAuditLogEnabled());
    }

    /**
     * Takes effect from the next MCP request: the flag is read once per request with the token.
     * Switching it off needs the web session, so a packaged client's stolen bearer cannot silence
     * the trail; switching it on is harmless from anywhere.
     */
    @PutMapping
    public McpSettingsDto update(@RequestBody @Valid McpSettingsDto request) {
        if (!request.auditLogEnabled()) {
            authService.requireWebSession();
        }
        mcpTokenService.setAuditLogEnabled(authService.getUser().getId(), request.auditLogEnabled());
        return request;
    }
}
