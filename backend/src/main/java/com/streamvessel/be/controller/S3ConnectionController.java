package com.streamvessel.be.controller;

import com.streamvessel.be.controller.dto.StorageItemDto;
import com.streamvessel.be.controller.dto.error.ErrorResponse;
import com.streamvessel.be.controller.dto.error.FieldError;
import com.streamvessel.be.controller.dto.error.ProviderErrorDto;
import com.streamvessel.be.controller.dto.settings.CreateBucketRequest;
import com.streamvessel.be.controller.dto.settings.CreatedBucketDto;
import com.streamvessel.be.controller.dto.settings.CreatedConnectionDto;
import com.streamvessel.be.controller.dto.settings.S3ConnectionDto;
import com.streamvessel.be.controller.dto.settings.TestConnectionResultDto;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.AuthService;
import com.streamvessel.be.service.CorsOutcome;
import com.streamvessel.be.service.StorageItemService;
import com.streamvessel.be.service.account.ConnectionGrant;
import com.streamvessel.be.service.account.ConnectionGrants;
import com.streamvessel.be.service.account.InvalidConnectionFieldException;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.service.model.ConnectionTestResult;
import com.streamvessel.be.service.share.ConnectionShareService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Stream;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api/s3/connections")
@RequiredArgsConstructor
public class S3ConnectionController {

    /** {@code ?include=shared} — opts a client into seeing connections shared with it. */
    private static final String SHARED = "shared";

    private final AuthService authService;
    private final S3ConnectionService s3ConnectionService;
    private final ConnectionShareService connectionShareService;
    private final ConnectionGrants connectionGrants;
    private final StorageItemService storageItemService;

    /**
     * Own connections, plus the ones shared with the caller when {@code include=shared} is asked
     * for. Opt-in rather than merged by default: a client that doesn't know about sharing renders
     * Edit/Delete on every row it receives, which for someone else's connection is a dead button
     * and a 404. Shared entries are flagged {@code owned=false} and carry {@code bucketPath}.
     */
    @GetMapping
    public List<S3ConnectionDto> getS3Connections(@RequestParam(required = false) String include) {
        var user = authService.getUser();
        var ownedRows = s3ConnectionService.getConnections(user.getId());
        Map<UUID, ConnectionGrant> grants = connectionGrants.grantsOf(
                ownedRows.stream().map(S3ConnectionEntity::getId).toList());
        var owned = ownedRows.stream()
                .map(row -> S3ConnectionDto.fromEntityToDto(row).withGrant(grants.get(row.getId())));
        if (!SHARED.equalsIgnoreCase(include)) {
            return owned.toList();
        }
        var shared = connectionShareService.findReceived(user).stream().map(S3ConnectionDto::fromSharedConnection);
        return Stream.concat(owned, shared).toList();
    }

    /** Resolves shared access unconditionally — the explorer reads {@code bucketPath} from here to
     *  decide where to root itself, including on a deep link straight into a shared connection. */
    @GetMapping("/{connectionId}")
    public S3ConnectionDto getS3Connection(@PathVariable UUID connectionId) {
        var user = authService.getUser();
        var access = connectionShareService.resolveAccess(user, connectionId);
        if (!access.owner()) {
            return S3ConnectionDto.fromSharedConnection(connectionShareService.describe(access));
        }
        return S3ConnectionDto.fromEntityToDto(access.connection())
                .withGrant(connectionGrants
                        .grantsOf(List.of(access.connection().getId()))
                        .get(access.connection().getId()));
    }

    @PostMapping
    public ResponseEntity<?> createS3Connection(
            @RequestBody @Valid final S3ConnectionDto s3ConnectionDto,
            @RequestParam(required = false) boolean checkConnection,
            HttpServletRequest request) {
        String origin = request.getHeader(HttpHeaders.ORIGIN);
        var user = authService.getUser();
        if (checkConnection) {
            var connectionTestResult = s3ConnectionService.checkS3Connection(user.getId(), s3ConnectionDto);
            if (connectionTestResult.isSuccess()) {
                return ResponseEntity.ok(TestConnectionResultDto.from(connectionTestResult));
            }
            return getErrorResponseResponseEntity(connectionTestResult);
        }
        var saved = s3ConnectionService.createConnection(user.getId(), s3ConnectionDto, origin);
        return ResponseEntity.ok(
                new CreatedConnectionDto(S3ConnectionDto.fromEntityToDto(saved.connection()), saved.corsOutcomes()));
    }

    @PutMapping("/{connectionId}")
    public List<CorsOutcome> updateS3Connection(
            @PathVariable UUID connectionId,
            @RequestBody @Valid final S3ConnectionDto s3ConnectionDto,
            HttpServletRequest request) {
        String origin = request.getHeader(HttpHeaders.ORIGIN);
        var user = authService.getUser();
        return s3ConnectionService.updateConnection(user.getId(), connectionId, s3ConnectionDto, origin);
    }

    @DeleteMapping("/{connectionId}")
    public void deleteS3Connection(@PathVariable UUID connectionId) {
        var user = authService.getUser();
        s3ConnectionService.deleteConnection(user.getId(), connectionId);
    }

    @GetMapping("/{connectionId}/buckets")
    public List<String> getBuckets(@PathVariable UUID connectionId) {
        var user = authService.getUser();
        return s3ConnectionService.getAccessibleBuckets(connectionShareService.resolveAccess(user, connectionId));
    }

    /** Owner-only and refused on a scoped connection; see {@link S3ConnectionService#createBucket}. */
    @PostMapping("/{connectionId}/buckets")
    public CreatedBucketDto createBucket(
            @PathVariable UUID connectionId,
            @RequestBody final CreateBucketRequest createBucketRequest,
            HttpServletRequest request) {
        String origin = request.getHeader(HttpHeaders.ORIGIN);
        var user = authService.getUser();
        return s3ConnectionService.createBucket(user.getId(), connectionId, createBucketRequest, origin);
    }

    @PostMapping(path = "/{connectionId}/cors", params = "!bucket")
    public List<CorsOutcome> setCorsForAllBuckets(@PathVariable UUID connectionId, HttpServletRequest request) {
        String origin = requireOrigin(request);
        var user = authService.getUser();
        // Always 200 when the connection is reachable — per-bucket FAILED/NOT_SUPPORTED is reported
        // in the body, not as a transport error (a partial failure shouldn't look like a total one).
        return s3ConnectionService.setCorsForAllBuckets(user.getId(), connectionId, origin);
    }

    @PostMapping(path = "/{connectionId}/cors", params = "bucket")
    public CorsOutcome setCorsForBucket(
            @PathVariable UUID connectionId, @RequestParam String bucket, HttpServletRequest request) {
        String origin = requireOrigin(request);
        var user = authService.getUser();
        return s3ConnectionService.setCorsForBucket(user.getId(), connectionId, bucket, origin);
    }

    @GetMapping("/{connectionId}/cors")
    public CorsOutcome checkCorsForBucket(@PathVariable UUID connectionId, @RequestParam String bucket) {
        var user = authService.getUser();
        return s3ConnectionService.checkCors(connectionShareService.resolveAccess(user, connectionId), bucket);
    }

    /**
     * The one item {@code key} names, as a listing of its folder would stamp it: a file, a folder
     * written without its slash, or {@code exists: false}. Owner or share recipient, like a listing.
     */
    @GetMapping("/{connectionId}/item")
    public StorageItemDto describeItem(
            @PathVariable UUID connectionId, @RequestParam String bucket, @RequestParam String key) {
        return StorageItemDto.of(
                storageItemService.describe(authService.getS3Client(connectionId, bucket), bucket, key));
    }

    private static String requireOrigin(HttpServletRequest request) {
        String origin = request.getHeader(HttpHeaders.ORIGIN);
        if (origin == null || origin.isBlank()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Origin header is required to configure CORS");
        }
        return origin;
    }

    @ExceptionHandler(InvalidConnectionFieldException.class)
    public ResponseEntity<ErrorResponse> invalidField(InvalidConnectionFieldException e) {
        ErrorResponse body = new ErrorResponse();
        body.setHttpStatus(HttpStatus.BAD_REQUEST.value());
        body.setMessage(e.getReason());
        body.getFieldErrors().add(FieldError.of(e.getField(), e.getErrorCode()));
        return ResponseEntity.badRequest().body(body);
    }

    /** Without a field from the probe, the field is derived from the error code, which only works
     *  where one code means one field. */
    private static ResponseEntity<ErrorResponse> getErrorResponseResponseEntity(ConnectionTestResult result) {
        String error = result.getError();
        String field = result.getErrorField();
        FieldError fieldError = FieldError.of(field != null ? field : fieldFor(error), error);

        ErrorResponse errorResponse = new ErrorResponse();
        errorResponse.getFieldErrors().add(fieldError);
        errorResponse.setHttpStatus(HttpStatus.UNPROCESSABLE_ENTITY.value());
        errorResponse.setProvider(ProviderErrorDto.from(result.getProvider()));
        return ResponseEntity.status(HttpStatus.UNPROCESSABLE_ENTITY.value()).body(errorResponse);
    }

    private static String fieldFor(String error) {
        return switch (error) {
            case "InvalidAccessKeyId" -> "accessKey";
            case "SignatureDoesNotMatch" -> "secretKey";
            case "AccessDenied", "NoSuchBucket" -> "bucket";
            case "UnknownHost" -> "serviceEndpoint";
            case "AuthorizationHeaderMalformed" -> "region";
            default -> null;
        };
    }
}
