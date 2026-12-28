package com.streamvessel.be.mcp.suggestion;

import com.streamvessel.be.mcp.suggestion.dto.SuggestedPlaceDto;
import com.streamvessel.be.mcp.token.dto.McpTokenScopeDto;
import com.streamvessel.be.service.AuthService;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** The extension picks the place and the browser's consent page reads it; an AI app may not pick its own. */
@RestController
@RequestMapping("/api/mcp/suggested-place")
@RequiredArgsConstructor
public class SuggestedPlaceController {

    private final AuthService authService;
    private final SuggestedPlaceService service;

    @PutMapping
    public ResponseEntity<Void> suggest(@RequestBody McpTokenScopeDto place) {
        authService.refuseMcpToken();
        service.suggest(authService.getUser(), place);
        return ResponseEntity.noContent().build();
    }

    /** 204 when there is none, or it has expired. */
    @GetMapping
    public ResponseEntity<SuggestedPlaceDto> current() {
        authService.refuseMcpToken();
        return service.current(authService.getUser().getId())
                .map(ResponseEntity::ok)
                .orElseGet(() -> ResponseEntity.noContent().build());
    }

    @DeleteMapping
    public ResponseEntity<Void> clear() {
        authService.refuseMcpToken();
        service.clear(authService.getUser().getId());
        return ResponseEntity.noContent().build();
    }
}
