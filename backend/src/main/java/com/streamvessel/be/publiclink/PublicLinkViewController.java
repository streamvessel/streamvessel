package com.streamvessel.be.publiclink;

import com.streamvessel.be.publiclink.dto.PublicFileLinkDto;
import com.streamvessel.be.publiclink.dto.PublicLinkInfoDto;
import com.streamvessel.be.publiclink.dto.PublicListPageDto;
import com.streamvessel.be.publiclink.dto.UnlockRequest;
import com.streamvessel.be.publiclink.dto.UnlockResponse;
import jakarta.servlet.http.HttpServletRequest;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * What a visitor holding a public link may do: read its description, give its password, list the
 * shared folder and get a short-lived link to a file. Anonymous and CSRF-exempt (OAuthSecurityConfig):
 * nothing here creates a session or changes data. Not under /api/, whose 401 the frontend answers
 * by sending the user to sign in.
 */
@RestController
@RequestMapping(PublicLinkViewController.PATH + "/{token}")
@RequiredArgsConstructor
public class PublicLinkViewController {

    public static final String PATH = "/public/links";
    public static final String GRANT_HEADER = "X-Link-Grant";

    private final PublicLinkService publicLinkService;

    @GetMapping
    public PublicLinkInfoDto info(
            @PathVariable String token, @RequestHeader(value = GRANT_HEADER, required = false) String grant) {
        return publicLinkService.info(token, grant);
    }

    @PostMapping("/unlock")
    public UnlockResponse unlock(
            @PathVariable String token, @RequestBody UnlockRequest request, HttpServletRequest http) {
        return new UnlockResponse(publicLinkService.unlock(token, request.password(), http.getRemoteAddr()));
    }

    @GetMapping("/list")
    public PublicListPageDto list(
            @PathVariable String token,
            @RequestHeader(value = GRANT_HEADER, required = false) String grant,
            @RequestParam(required = false) String path,
            @RequestParam(required = false) String continuationToken) {
        return publicLinkService.list(token, grant, path, continuationToken);
    }

    @GetMapping("/file")
    public PublicFileLinkDto file(
            @PathVariable String token,
            @RequestHeader(value = GRANT_HEADER, required = false) String grant,
            @RequestParam(required = false) String path,
            @RequestParam(required = false) boolean inline) {
        return publicLinkService.fileLink(token, grant, path, inline);
    }
}
