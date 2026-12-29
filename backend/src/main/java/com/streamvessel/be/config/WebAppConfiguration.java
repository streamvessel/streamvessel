package com.streamvessel.be.config;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpFilter;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import lombok.extern.slf4j.Slf4j;
import org.apache.catalina.Context;
import org.apache.catalina.Host;
import org.apache.catalina.core.StandardContext;
import org.apache.catalina.servlets.DefaultServlet;
import org.apache.catalina.startup.Tomcat;
import org.apache.tomcat.util.descriptor.web.FilterDef;
import org.apache.tomcat.util.descriptor.web.FilterMap;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.tomcat.servlet.TomcatServletWebServerFactory;
import org.springframework.boot.web.server.WebServerFactoryCustomizer;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * Serves a built web app from {@code app.web-app.dir} at the root of the app port, beside the API
 * under the context path, so one process serves both. Off while the setting is blank.
 *
 * The web app is a plain Tomcat context next to the API's: none of Spring's filters, security
 * included, run for it, and it serves only the files in that directory. A path that names no file
 * and has no extension is one of the app's own routes, so it gets index.html.
 */
@Configuration
@Slf4j
public class WebAppConfiguration {

    static final String INDEX = "/index.html";

    @Bean
    WebServerFactoryCustomizer<TomcatServletWebServerFactory> webAppContext(@Value("${app.web-app.dir:}") String dir) {
        return factory -> {
            if (dir.isBlank()) {
                return;
            }
            Path root = Path.of(dir).toAbsolutePath().normalize();
            if (!Files.isRegularFile(root.resolve("index.html"))) {
                throw new IllegalStateException("app.web-app.dir has no index.html: " + root);
            }
            // Runs after the API's context joins the host and before the server starts.
            factory.addContextCustomizers(api -> {
                if (api.getPath().isEmpty()) {
                    throw new IllegalStateException(
                            "app.web-app.dir needs a server.servlet.context-path: the web app takes the root");
                }
                ((Host) api.getParent()).addChild(webApp(root));
                log.info("Serving the web app from {}", root);
            });
        };
    }

    private static Context webApp(Path root) {
        StandardContext context = new StandardContext();
        context.setName("web-app");
        context.setPath("");
        context.setDocBase(root.toString());
        context.setParentClassLoader(WebAppConfiguration.class.getClassLoader());
        context.addLifecycleListener(new Tomcat.FixContextListener());
        Tomcat.addDefaultMimeTypeMappings(context);
        context.addWelcomeFile("index.html");

        Tomcat.addServlet(context, "default", new DefaultServlet());
        context.addServletMappingDecoded("/", "default");

        FilterDef routes = new FilterDef();
        routes.setFilterName("app-routes");
        routes.setFilter(new AppRoutes());
        context.addFilterDef(routes);
        FilterMap map = new FilterMap();
        map.setFilterName("app-routes");
        map.addURLPattern("/*");
        context.addFilterMap(map);
        return context;
    }

    static final class AppRoutes extends HttpFilter {

        @Override
        protected void doFilter(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
                throws IOException, ServletException {
            String path = request.getServletPath() + (request.getPathInfo() == null ? "" : request.getPathInfo());
            response.setHeader("X-Content-Type-Options", "nosniff");
            // Not DENY: the PDF and Office viewers show the app's own pages in an iframe.
            response.setHeader("X-Frame-Options", "SAMEORIGIN");
            if (path.equals("/") || path.equals(INDEX)) {
                // A new release changes the bundle names index.html points at.
                response.setHeader("Cache-Control", "no-cache");
            } else if (isAppRoute(request, path)) {
                response.setHeader("Cache-Control", "no-cache");
                request.getRequestDispatcher(INDEX).forward(request, response);
                return;
            }
            chain.doFilter(request, response);
        }

        private static boolean isAppRoute(HttpServletRequest request, String path) throws IOException {
            if (!request.getMethod().equals("GET") && !request.getMethod().equals("HEAD")) {
                return false;
            }
            // Protocol discovery paths stay a plain 404 rather than an HTML page.
            if (path.startsWith("/.well-known/")) {
                return false;
            }
            String last = path.substring(path.lastIndexOf('/') + 1);
            return !last.contains(".") && request.getServletContext().getResource(path) == null;
        }
    }
}
