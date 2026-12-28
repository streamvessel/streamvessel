package com.streamvessel.be.publiclink;

import com.streamvessel.be.publiclink.dto.AddPublicLinkRequest;
import com.streamvessel.be.publiclink.dto.AddedPublicLinkDto;
import com.streamvessel.be.publiclink.dto.CreatePublicLinkRequest;
import com.streamvessel.be.publiclink.dto.PublicLinkDto;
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
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/** The owner's public links: publish a file or folder, list them, revoke one; and adding a link
 *  someone else shared to the caller's own account. */
@RestController
@RequestMapping("/api/public-links")
@RequiredArgsConstructor
public class PublicLinkController {

    private final PublicLinkService publicLinkService;
    private final AuthService authService;

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public PublicLinkDto create(@Valid @RequestBody CreatePublicLinkRequest request) {
        return publicLinkService.create(authService.getUser(), request);
    }

    /** Every link the caller has published; narrow to one connection with {@code ?connectionId=}. */
    @GetMapping
    public List<PublicLinkDto> list(@RequestParam(required = false) UUID connectionId) {
        return publicLinkService.list(authService.getUser(), connectionId);
    }

    /**
     * Adds someone else's folder link to the caller's account, where it shows as a read-only shared
     * connection. The grant a password bought rides along as on every visitor read.
     */
    @PostMapping("/added")
    public AddedPublicLinkDto add(
            @Valid @RequestBody AddPublicLinkRequest request,
            @RequestHeader(value = PublicLinkViewController.GRANT_HEADER, required = false) String grant) {
        return publicLinkService.add(authService.getUser(), request.token(), grant);
    }

    @DeleteMapping("/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void revoke(@PathVariable UUID id) {
        publicLinkService.revoke(authService.getUser(), id);
    }
}
