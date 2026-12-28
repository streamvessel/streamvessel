package com.streamvessel.be.webex;

import com.streamvessel.be.recording.oauth.OAuthApiClient;
import com.streamvessel.be.webex.api.WebexApi;
import com.streamvessel.be.webex.api.WebexApiException;
import com.streamvessel.be.webex.token.WebexTokenService;
import org.springframework.stereotype.Component;

/** Runs one Webex call with a valid access token, refreshing once on a 401 (OAuthApiClient). */
@Component
public class WebexClient extends OAuthApiClient<WebexApi> {

    public WebexClient(WebexTokenService tokens, WebexApi api) {
        super(tokens, api);
    }

    @Override
    protected boolean isUnauthorized(RuntimeException failure) {
        return failure instanceof WebexApiException e && e.isUnauthorized();
    }
}
