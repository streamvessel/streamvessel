package com.streamvessel.be.zoom;

import com.streamvessel.be.recording.oauth.OAuthApiClient;
import com.streamvessel.be.zoom.api.ZoomApi;
import com.streamvessel.be.zoom.api.ZoomApiException;
import com.streamvessel.be.zoom.token.ZoomTokenService;
import org.springframework.stereotype.Component;

/** Runs one Zoom call with a valid access token, refreshing once on a 401 (OAuthApiClient). */
@Component
public class ZoomClient extends OAuthApiClient<ZoomApi> {

    public ZoomClient(ZoomTokenService tokens, ZoomApi api) {
        super(tokens, api);
    }

    @Override
    protected boolean isUnauthorized(RuntimeException failure) {
        return failure instanceof ZoomApiException e && e.isUnauthorized();
    }
}
