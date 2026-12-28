package com.streamvessel.be.ingest;

import com.streamvessel.be.feature.ConditionalOnSwitch;
import com.streamvessel.be.feature.FeatureSwitch;
import com.streamvessel.be.ingest.dto.LeaseRequest;
import com.streamvessel.be.ingest.dto.LeaseResponse;
import com.streamvessel.be.ingest.dto.UploadRequest;
import com.streamvessel.be.ingest.dto.UploadResponse;
import lombok.RequiredArgsConstructor;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

/** Reachable only with an {@code svla_} bearer: IngestSecurityConfig requires ROLE_LOG_AGENT. */
@RestController
@RequiredArgsConstructor
@ConditionalOnSwitch(FeatureSwitch.LOG_INGEST)
public class IngestUploadController {

    private final IngestUploadService uploads;

    @PostMapping("/ingest/uploads")
    public ResponseEntity<UploadResponse> upload(
            LogAgentAuthentication authentication, @RequestBody UploadRequest request) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(uploads.upload(authentication.getAgent(), request));
    }

    @PostMapping("/ingest/leases")
    public ResponseEntity<LeaseResponse> lease(
            LogAgentAuthentication authentication, @RequestBody LeaseRequest request) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(uploads.lease(authentication.getAgent(), request.instance()));
    }
}
