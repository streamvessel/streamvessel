package com.streamvessel.be.mcp;

import com.streamvessel.be.provider.federation.FederatedKeysUnavailableException;
import com.streamvessel.be.security.SecretDecryptionException;
import com.streamvessel.be.service.MultipartUploadException;
import com.streamvessel.be.service.storage.FileOperation;
import com.streamvessel.be.service.storage.FileOperationDeniedException;
import com.streamvessel.be.service.storage.NameTakenException;
import com.streamvessel.be.service.storage.ScopeDeniedException;
import com.streamvessel.be.service.storage.ScopedStorageGateway;
import com.streamvessel.be.service.storage.StorageException;
import java.util.Locale;
import java.util.UUID;
import java.util.function.Supplier;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

/**
 * Turns a service-layer failure into a tool error the model can act on.
 *
 * <p><strong>The thrown {@link McpToolException} must carry no cause.</strong> Spring AI builds the
 * tool-error text from the <em>root</em> of the cause chain, so attaching one silently discards the
 * curated message in favour of raw SDK text. The detail is logged here instead.
 */
@Slf4j
public final class McpStorageErrors {

    /** Says the remedy is a human action, so a model does not keep retrying a doomed call. */
    private static final String UNREADABLE_SECRET = "The stored secret for this connection could not be read. "
            + "The user must re-enter it; retrying will not help.";

    public static final String FEDERATED_KEYS_UNAVAILABLE =
            "Keys for this connection could not be fetched from the storage provider. Retrying will not help.";

    /** The gateway's create-only refusal. Says no more than that the name is taken: a token without
     *  Open must not learn anything else about the file. */
    public static final String NAME_TAKEN = "A file already has that name, and this token may only create new "
            + "files. Nothing was written; choose another name.";

    /** What the model is told when the reason behind a failure was never vetted for disclosure. */
    public static final String UNEXPLAINED = "The request could not be completed.";

    private McpStorageErrors() {}

    public static <T> T mapped(Long userId, UUID connectionId, Supplier<T> call) {
        try {
            return call.get();
        } catch (McpToolException e) {
            // Already curated (e.g. McpCallContext's scope gate) — must reach the model untouched.
            throw e;
        } catch (StorageException e) {
            log.warn("MCP storage call failed (userId={}, connectionId={}): {}", userId, connectionId, e.summary());
            throw new McpToolException(describe(e));
        } catch (ScopeDeniedException e) {
            log.warn(
                    "MCP call refused by scope (userId={}, connectionId={}, scoping={})",
                    userId,
                    connectionId,
                    e.getScoping());
            throw new McpToolException(describe(e));
        } catch (NameTakenException e) {
            log.warn("MCP write refused, name taken (userId={}, connectionId={})", userId, connectionId);
            throw new McpToolException(NAME_TAKEN);
        } catch (MultipartUploadException e) {
            // Its reason is the provider's own error code, which is the actionable part — and
            // without this branch the ResponseStatusException case below flattens every one of
            // them to "the request could not be completed", in front of a model that would then
            // retry the identical call.
            log.warn(
                    "MCP multipart completion refused (userId={}, connectionId={}, code={})",
                    userId,
                    connectionId,
                    e.getS3ErrorCode());
            throw new McpToolException(describe(e));
        } catch (ResponseStatusException e) {
            log.warn(
                    "MCP connection lookup failed (userId={}, connectionId={}, status={})",
                    userId,
                    connectionId,
                    e.getStatusCode(),
                    e);
            throw new McpToolException(describe(e));
        } catch (FederatedKeysUnavailableException e) {
            log.warn("MCP call found no keys (userId={}, connectionId={})", userId, connectionId);
            throw new McpToolException(FEDERATED_KEYS_UNAVAILABLE);
        } catch (SecretDecryptionException e) {
            // ConnectionSecrets already recorded this with both ids and no stack trace; logging it
            // again would log the same failure twice.
            throw new McpToolException(UNREADABLE_SECRET);
        } catch (RuntimeException e) {
            // Anything else would otherwise reach the model as its own root-cause message.
            log.warn("MCP storage call failed unexpectedly (userId={}, connectionId={})", userId, connectionId, e);
            throw new McpToolException(UNEXPLAINED);
        }
    }

    /**
     * Either failure a prefix walk can end on, for a tool that stopped part-way and has to compose
     * the reason into a wider sentence rather than let {@link #mapped} replace its whole message.
     */
    public static String describeRunFailure(RuntimeException e) {
        if (e instanceof StorageException storage) {
            return describe(storage);
        }
        if (e instanceof ScopeDeniedException denied) {
            return describe(denied);
        }
        if (e instanceof NameTakenException) {
            return NAME_TAKEN;
        }
        return UNEXPLAINED;
    }

    /**
     * What to log about a failure a tool reports per entry. A storage failure logs its
     * {@link StorageException#summary()}, the provider's whole text, which for a share recipient's
     * call {@code getMessage()} no longer carries.
     */
    public static String logDetail(RuntimeException e) {
        return e instanceof StorageException storage ? storage.summary() : e.getMessage();
    }

    /**
     * What the provider said about the parts, and what to do about it. {@code EntityTooSmall} is
     * futile to retry and {@code InvalidPart} is not, which is the whole reason the code is carried
     * this far.
     */
    private static String describe(MultipartUploadException e) {
        return switch (e.getS3ErrorCode()) {
            case null -> "The provider refused the request without naming a reason.";
            case "EntityTooSmall" ->
                "A part was below the 5 MiB minimum every part but the last "
                        + "must meet. Retrying will not help: start again with larger parts.";
            case "InvalidPart" ->
                "One of the parts does not match what the provider holds - an "
                        + "eTag is wrong, or that part was never uploaded. Re-upload the parts you are "
                        + "unsure of and complete again with their new eTags.";
            case "InvalidPartOrder" -> "The parts were not in ascending order by part number.";
            default -> "The provider rejected the parts (%s).".formatted(e.getS3ErrorCode());
        };
    }

    /**
     * The provider's own error code is the actionable part — {@code NoSuchBucket},
     * {@code AccessDenied}. Public so a tool that fails <em>partway</em> can compose this sentence
     * into a wider one instead of letting the mapper above replace its whole message.
     */
    public static String describe(StorageException e) {
        if (e.getKind() == StorageException.Kind.SERVICE) {
            if ("InvalidBlobName".equals(e.getErrorCode())) {
                return "Azure cannot reach that name: a part of its path is “.” or “..”. Use the full name as "
                        + "a listing shows it.";
            }
            if ("InvalidMetadata".equals(e.getErrorCode())) {
                return "Azure refused the metadata. It keeps names in lowercase letters, digits and _ only, so "
                        + "names that differ in anything else are one name: read the metadata and use the "
                        + "stored name.";
            }
            if ("BlobArchived".equals(e.getErrorCode())) {
                return "That file or version is in Azure's Archive tier, which cannot be read or copied. The user "
                        + "must move it to another tier in the Azure portal first.";
            }
            // Not e.getMessage(): its Request ID / SDK Attempt Count tail is noise to the model.
            return e.getErrorCode() == null
                    ? "Storage request failed with HTTP %d.".formatted(e.getStatusCode())
                    : "Storage error %s (HTTP %d).".formatted(e.getErrorCode(), e.getStatusCode());
        }
        String endpoint =
                e.getFailedService() == StorageException.FailedService.STS ? "STS endpoint" : "Storage endpoint";
        if (e.isUnknownHost()) {
            return endpoint + " could not be resolved for this connection.";
        }
        // Not e.getMessage() here either: it nests the raw socket/TLS failure. See the WARN above.
        return endpoint + " could not be reached for this connection.";
    }

    /**
     * A 404's reason is echoed — it is written to be safe for the model to read, and is
     * deliberately identical for a missing and a cross-user id. Every other status gets a fixed
     * line: its reason could carry internal detail never reviewed for disclosure.
     */
    private static String describe(ResponseStatusException e) {
        if (e.getStatusCode().value() != HttpStatus.NOT_FOUND.value()) {
            return UNEXPLAINED;
        }
        return e.getReason() == null ? "Not found." : e.getReason() + ".";
    }

    /** What a token without {@code operation} may not do, in words a model can relay. */
    private static String deniedWork(FileOperation operation) {
        return switch (operation) {
            case HISTORY -> "see the history of files";
            case PURGE -> "delete versions forever";
            default -> operation.name().toLowerCase(Locale.ROOT) + " files";
        };
    }

    /**
     * Matched on the refusal's type, not its wording. Both say the boundary is the problem, so a
     * model stops re-aiming at it, and send it to {@code list_connections} — which reports the
     * reachable {@code bucketPath} and the level held.
     */
    private static String describe(ScopeDeniedException e) {
        if (e instanceof FileOperationDeniedException denied) {
            return "This token is not allowed to %s. Call list_connections for what it is allowed; "
                            .formatted(deniedWork(denied.operation()))
                    + "only the user can give it more, with a new token or by reconnecting.";
        }
        if (e.getScoping() == ScopedStorageGateway.Scoping.SHARE) {
            return "This connection was shared with the user at a level that does not allow that, "
                    + "or the key is outside what was shared. Call list_connections for the "
                    + "allowed operations and bucketPath held on it; only its owner can widen either.";
        }
        return "That is outside the part of the storage this connection reaches. "
                + "Call list_connections and use the bucketPath it reports for this connection; "
                + "retrying with a different bucket or key outside it will fail the same way.";
    }
}
