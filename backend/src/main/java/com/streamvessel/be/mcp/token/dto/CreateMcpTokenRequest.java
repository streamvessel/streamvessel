package com.streamvessel.be.mcp.token.dto;

import com.streamvessel.be.mcp.token.FilePermission;
import com.streamvessel.be.mcp.token.FilePermissions;
import com.streamvessel.be.mcp.token.McpAutomationPermission;
import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.mcp.token.McpTokenPurpose;
import com.streamvessel.be.mcp.token.TokenScopeRows;
import jakarta.validation.Valid;
import jakarta.validation.constraints.AssertTrue;
import jakarta.validation.constraints.Future;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.time.Instant;
import java.util.List;
import java.util.Objects;

/**
 * @param filePermissions what the token may do with files; at least one. Takes precedence over
 *                        {@code scope} when both are sent.
 * @param scope           the old tier, still accepted and read as its preset ({@link
 *                        McpScope#filePermissions}) from a client that sends no {@code filePermissions}
 * @param expiresAt absent means the server's default lifetime, not "never"; the ceiling is enforced
 *                  at mint time, in {@code McpTokenService}, so no other caller can skip it.
 * @param scopes    where the token may operate. Absent or empty means the whole account, which is
 *                  what every token minted before scoping existed is — so an unchanged client keeps
 *                  getting exactly the token it got before.
 * @param automations what the token may do with automations; absent means {@code NONE}
 * @param purpose     where the token is listed; absent means {@code AGENT}
 */
public record CreateMcpTokenRequest(
        @NotBlank @Size(max = 100) String name,
        List<FilePermission> filePermissions,
        McpScope scope,
        @Future Instant expiresAt,
        @Valid @Size(max = TokenScopeRows.MAX_SCOPES) List<McpTokenScopeDto> scopes,
        McpAutomationPermission automations,
        McpTokenPurpose purpose) {

    public CreateMcpTokenRequest {
        automations = automations == null ? McpAutomationPermission.NONE : automations;
        purpose = purpose == null ? McpTokenPurpose.AGENT : purpose;
    }

    /**
     * What to mint: the permissions sent, or the old tier's preset when no list was sent. A list sent
     * empty stays empty, so it is refused rather than widened by {@code scope}.
     */
    public FilePermissions requestedFilePermissions() {
        if (filePermissions != null) {
            // A JSON null in the list is no permission, not a server error.
            return FilePermissions.of(
                    filePermissions.stream().filter(Objects::nonNull).toList());
        }
        return scope == null ? FilePermissions.of() : scope.filePermissions();
    }

    /** Refused as a 400 by Bean Validation, before anything is resolved. */
    @AssertTrue(message = "Choose at least one file permission")
    public boolean isSomeFilePermissionChosen() {
        return !requestedFilePermissions().isEmpty();
    }
}
