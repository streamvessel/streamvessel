package com.streamvessel.be.email;

import static com.streamvessel.be.util.KeyPrefixes.stripTrailingSlash;

import java.net.URI;
import java.net.URISyntaxException;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * The frame every email the server sends is drawn in: the sign-in email, the share invite and the
 * trusted redirect notice.
 *
 * Nothing here escapes anything, and nothing here may start to. The body arrives already
 * assembled and already escaped through {@link MailText}; the only other interpolations are
 * configured: the host, the site and the logo. Every other value in the frame is a literal, so no
 * caller-controlled value reaches an attribute, where URL-context encoding would be needed rather
 * than HTML escaping. An edit that starts taking a colour, a width or a URL from a caller breaks
 * that and needs its own argument.
 *
 * Attributes stay quoted. {@code ShareNotificationMailerTest} proves a sharer's payload was
 * escaped by asserting the body holds no {@code <img src=x} — unquoted, which this frame's own
 * image tag misses only by the quote character.
 *
 * The logo and footer link to {@code app.email.site-url}, the deployment's public site, and to
 * the web app itself when that is unset. The footer names the link by its host. The logo image is
 * {@code app.email.logo-url} (docs/configuration.md).
 */
@Component
public class EmailShell {

    private static final String DEFAULT_LOGO_URL = "https://streamvessel.com/images/sv-logo-refined.png";

    private final String logoUrl;
    private final String siteUrl;
    private final String siteLabel;

    public EmailShell(
            @Value("${app.front-end.base-url}") String baseUrl,
            @Value("${app.email.site-url:}") String siteUrl,
            @Value("${app.email.logo-url:}") String logoUrl) {
        String host = stripTrailingSlash(baseUrl);
        this.logoUrl = logoUrl.isBlank() ? DEFAULT_LOGO_URL : logoUrl.strip();
        this.siteUrl = siteUrl.isBlank() ? host : stripTrailingSlash(siteUrl.strip());
        this.siteLabel = hostOf(this.siteUrl);
    }

    /** A value that will not parse as a URI is shown whole rather than failing startup. */
    private static String hostOf(String url) {
        try {
            String host = new URI(url).getHost();
            return host == null ? url : host;
        } catch (URISyntaxException e) {
            return url;
        }
    }

    public String wrap(String bodyHtml) {
        return """
                <!doctype html>
                <html lang="en">
                <head><meta charset="utf-8"></head>
                <body style="margin:0;padding:24px;background:#ffffff;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
                <table role="presentation" width="100%%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center">
                <table role="presentation" width="520" cellpadding="0" cellspacing="0" border="0" style="width:520px;max-width:100%%;">
                  <tr><td style="padding-bottom:28px;">
                    <a href="%s" style="text-decoration:none;">
                      <img src="%s" width="180" height="23" alt="Stream Vessel"
                           style="display:block;border:0;font-size:18px;font-weight:700;color:#1f2328;">
                    </a>
                  </td></tr>
                  <tr><td style="font-size:15px;line-height:24px;color:#1f2328;padding-bottom:28px;">
                %s
                  </td></tr>
                  <tr><td style="border-top:1px solid #d1d9e0;padding-top:16px;font-size:12px;line-height:18px;color:#59636e;">
                    Stream Vessel &middot; <a href="%s" style="color:#59636e;">%s</a>
                  </td></tr>
                </table>
                </td></tr></table>
                </body>
                </html>
                """.formatted(siteUrl, logoUrl, bodyHtml, siteUrl, siteLabel);
    }
}
