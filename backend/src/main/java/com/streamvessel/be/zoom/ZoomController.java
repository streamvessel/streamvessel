package com.streamvessel.be.zoom;

import com.streamvessel.be.feature.FeatureSwitches;
import com.streamvessel.be.recording.RecordingController;
import com.streamvessel.be.recording.archive.ArchiveService;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.service.AuthService;
import com.streamvessel.be.zoom.dto.ZoomAvailability;
import java.util.UUID;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * {@code /api/zoom}: the routes of every recordings provider ({@link RecordingController}), and those
 * that act on one file of a meeting. {@code meeting} is the meeting UUID.
 */
@RestController
@RequestMapping(ZoomController.BASE)
public class ZoomController extends RecordingController {

    static final String BASE = "/api/zoom";
    private static final String AVAILABILITY = "/availability";
    /** Answers while the connector is switched off, with no kind available. */
    public static final String AVAILABILITY_PATH = BASE + AVAILABILITY;

    private final ZoomProperties properties;
    private final ObjectProvider<CompanyZoom> company;
    private final FeatureSwitches features;
    private final ZoomBrowseService browseService;

    public ZoomController(
            AuthService authService,
            ZoomProperties properties,
            ObjectProvider<CompanyZoom> company,
            FeatureSwitches features,
            ZoomConnectService connectService,
            ZoomBrowseService browseService,
            ArchiveService archiveService) {
        super(Connector.ZOOM, AVAILABILITY_PATH, authService, connectService, browseService, archiveService);
        this.properties = properties;
        this.company = company;
        this.features = features;
        this.browseService = browseService;
    }

    @GetMapping(AVAILABILITY)
    public ZoomAvailability availability() {
        return ZoomAvailability.of(features.zoom(), properties, company.getIfAvailable() != null);
    }

    @DeleteMapping("/{connectionId}/file")
    public ResponseEntity<Void> trashFile(
            @PathVariable UUID connectionId,
            @RequestParam(required = false) String user,
            @RequestParam String meeting,
            @RequestParam String file) {
        browseService.trashFile(userId(), connectionId, user, meeting, file);
        return ResponseEntity.noContent().build();
    }

    @PostMapping("/{connectionId}/restore")
    public ResponseEntity<Void> restore(
            @PathVariable UUID connectionId,
            @RequestParam(required = false) String user,
            @RequestParam String meeting,
            @RequestParam(required = false) String file) {
        browseService.restore(userId(), connectionId, user, meeting, file);
        return ResponseEntity.noContent().build();
    }

    @Override
    protected String contentType(String extension) {
        return ZoomNaming.contentType(extension);
    }
}
