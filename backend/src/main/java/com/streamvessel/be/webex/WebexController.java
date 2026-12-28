package com.streamvessel.be.webex;

import com.streamvessel.be.feature.FeatureSwitches;
import com.streamvessel.be.recording.RecordingController;
import com.streamvessel.be.recording.archive.ArchiveService;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.service.AuthService;
import com.streamvessel.be.webex.dto.WebexAvailability;
import java.util.UUID;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

/**
 * {@code /api/webex}: the routes of every recordings provider ({@link RecordingController}).
 * {@code meeting} is a Webex recording id, and {@code file} one of {@code video}, {@code audio},
 * {@code transcript}.
 */
@RestController
@RequestMapping(WebexController.BASE)
public class WebexController extends RecordingController {

    static final String BASE = "/api/webex";
    private static final String AVAILABILITY = "/availability";
    /** Answers while the connector is switched off, with no kind available. */
    public static final String AVAILABILITY_PATH = BASE + AVAILABILITY;

    private final WebexProperties properties;
    private final ObjectProvider<CompanyWebex> company;
    private final FeatureSwitches features;
    private final WebexBrowseService browseService;

    public WebexController(
            AuthService authService,
            WebexProperties properties,
            ObjectProvider<CompanyWebex> company,
            FeatureSwitches features,
            WebexConnectService connectService,
            WebexBrowseService browseService,
            ArchiveService archiveService) {
        super(Connector.WEBEX, AVAILABILITY_PATH, authService, connectService, browseService, archiveService);
        this.properties = properties;
        this.company = company;
        this.features = features;
        this.browseService = browseService;
    }

    @GetMapping(AVAILABILITY)
    public WebexAvailability availability() {
        return WebexAvailability.of(features.webex(), properties, company.getIfAvailable() != null);
    }

    /** Webex moves recordings to its recycle bin, never one of their files: always 400. */
    @DeleteMapping("/{connectionId}/file")
    public ResponseEntity<Void> trashFile(@PathVariable UUID connectionId) {
        browseService.requireWebex(userId(), connectionId);
        throw new ResponseStatusException(
                HttpStatus.BAD_REQUEST, "Webex moves a whole recording to the recycle bin, not one of its files");
    }

    @PostMapping("/{connectionId}/restore")
    public ResponseEntity<Void> restore(
            @PathVariable UUID connectionId,
            @RequestParam(required = false) String user,
            @RequestParam String meeting) {
        browseService.restore(userId(), connectionId, user, meeting);
        return ResponseEntity.noContent().build();
    }

    @Override
    protected String contentType(String extension) {
        return WebexNaming.contentType(extension);
    }
}
