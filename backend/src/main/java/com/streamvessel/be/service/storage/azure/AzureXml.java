package com.streamvessel.be.service.storage.azure;

import com.streamvessel.be.service.storage.CorsRule;
import com.streamvessel.be.service.storage.StorageException;
import java.io.IOException;
import java.io.InputStream;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import javax.xml.XMLConstants;
import javax.xml.parsers.DocumentBuilder;
import javax.xml.parsers.DocumentBuilderFactory;
import javax.xml.parsers.ParserConfigurationException;
import org.springframework.web.util.HtmlUtils;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.Node;
import org.xml.sax.ErrorHandler;
import org.xml.sax.SAXException;
import org.xml.sax.SAXParseException;

/** Reads the Blob service's XML, which comes from an address a user typed, and writes the little it takes. */
final class AzureXml {

    /** Seconds a browser may keep a preflight's answer. */
    private static final int CORS_MAX_AGE_SECONDS = 3000;

    private AzureXml() {}

    /** Refuses a document type outright, which is where every entity attack starts. */
    static Document parse(InputStream xml) throws IOException {
        try {
            DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
            factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
            factory.setFeature(XMLConstants.FEATURE_SECURE_PROCESSING, true);
            factory.setXIncludeAware(false);
            factory.setExpandEntityReferences(false);
            DocumentBuilder builder = factory.newDocumentBuilder();
            builder.setErrorHandler(SILENT);
            return builder.parse(xml);
        } catch (SAXException e) {
            throw StorageException.client(false, "The storage answered with something other than Azure's XML", e);
        } catch (ParserConfigurationException e) {
            throw new IllegalStateException(e);
        }
    }

    /** The default one prints to standard error. */
    private static final ErrorHandler SILENT = new ErrorHandler() {
        @Override
        public void warning(SAXParseException e) {}

        @Override
        public void error(SAXParseException e) {}

        @Override
        public void fatalError(SAXParseException e) throws SAXException {
            throw e;
        }
    };

    static List<Element> children(Element parent, String name) {
        List<Element> found = new ArrayList<>();
        if (parent == null) {
            return found;
        }
        for (Node node = parent.getFirstChild(); node != null; node = node.getNextSibling()) {
            if (node instanceof Element element && name.equals(element.getTagName())) {
                found.add(element);
            }
        }
        return found;
    }

    static Element child(Element parent, String name) {
        for (Node node = parent == null ? null : parent.getFirstChild(); node != null; node = node.getNextSibling()) {
            if (node instanceof Element element && name.equals(element.getTagName())) {
                return element;
            }
        }
        return null;
    }

    /** The child's text, or null when there is no such child or it is empty. */
    static String text(Element parent, String name) {
        Element child = child(parent, name);
        String text = child == null ? null : child.getTextContent();
        return text == null || text.isEmpty() ? null : text;
    }

    /** A blob's or prefix's name, which Azure percent-encodes when XML cannot carry it. */
    static String name(Element item) {
        Element name = child(item, "Name");
        if (name == null) {
            return "";
        }
        String text = name.getTextContent();
        return "true".equalsIgnoreCase(name.getAttribute("Encoded"))
                ? URLDecoder.decode(text.replace("+", "%2B"), StandardCharsets.UTF_8)
                : text;
    }

    static String blockList(List<String> blockIds) {
        StringBuilder xml = new StringBuilder("<?xml version=\"1.0\" encoding=\"utf-8\"?><BlockList>");
        blockIds.forEach(id -> xml.append("<Latest>").append(escape(id)).append("</Latest>"));
        return xml.append("</BlockList>").toString();
    }

    /** Azure keeps no id on a rule, so one comes back with none. */
    static List<CorsRule> corsRules(Element serviceProperties) {
        return children(child(serviceProperties, "Cors"), "CorsRule").stream()
                .map(rule -> new CorsRule(
                        null,
                        commaSeparated(rule, "AllowedMethods"),
                        commaSeparated(rule, "AllowedHeaders"),
                        commaSeparated(rule, "ExposedHeaders"),
                        commaSeparated(rule, "AllowedOrigins"),
                        maxAge(rule)))
                .toList();
    }

    private static Integer maxAge(Element rule) {
        String seconds = text(rule, "MaxAgeInSeconds");
        return seconds == null || seconds.isBlank() ? null : Integer.valueOf(seconds.strip());
    }

    /** The service properties holding CORS alone: Azure leaves every property not named as it was. */
    static String corsProperties(List<CorsRule> rules) {
        StringBuilder xml =
                new StringBuilder("<?xml version=\"1.0\" encoding=\"utf-8\"?><StorageServiceProperties><Cors>");
        for (CorsRule rule : rules) {
            xml.append("<CorsRule>");
            element(xml, "AllowedOrigins", rule.getAllowedOrigins());
            element(xml, "AllowedMethods", rule.getAllowedMethods());
            // Azure requires one, and ours comes with none.
            int maxAge = rule.getMaxAgeSeconds() == null ? CORS_MAX_AGE_SECONDS : rule.getMaxAgeSeconds();
            xml.append("<MaxAgeInSeconds>").append(maxAge).append("</MaxAgeInSeconds>");
            element(xml, "ExposedHeaders", rule.getExposedHeaders());
            element(xml, "AllowedHeaders", rule.getAllowedHeaders());
            xml.append("</CorsRule>");
        }
        return xml.append("</Cors></StorageServiceProperties>").toString();
    }

    private static void element(StringBuilder xml, String name, List<String> values) {
        xml.append('<').append(name).append('>');
        xml.append(escape(String.join(",", values == null ? List.of() : values)));
        xml.append("</").append(name).append('>');
    }

    private static List<String> commaSeparated(Element rule, String name) {
        String text = text(rule, name);
        return text == null
                ? List.of()
                : Arrays.stream(text.split(","))
                        .map(String::strip)
                        .filter(value -> !value.isEmpty())
                        .toList();
    }

    private static String escape(String text) {
        return HtmlUtils.htmlEscape(text, "UTF-8");
    }
}
