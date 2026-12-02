/*
 * Copyright (c) 2026, WSO2 LLC. (http://www.wso2.com).
 *
 * All rights reserved. This program and the accompanying materials
 * are made available under the terms of the Eclipse Public License v2.0
 * which accompanies this distribution, and is available at
 * http://www.eclipse.org/legal/epl-v20.html
 *
 * SPDX-License-Identifier: EPL-2.0
 *
 * Contributors:
 *     WSO2 LLC - support for WSO2 Micro Integrator Configuration
 */
package org.eclipse.lemminx.customservice.synapse.parser.pom;

import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.NodeList;

import javax.xml.parsers.DocumentBuilderFactory;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.StandardCopyOption;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.logging.Level;
import java.util.logging.Logger;

/**
 * Fetches artifacts from {@code file://} and unauthenticated {@code https://} Maven repositories,
 * including timestamped snapshots. Like Maven, plain {@code http://} is only allowed for localhost.
 */
public class MavenRepositoryFetcher {

    private static final Logger LOGGER = Logger.getLogger(MavenRepositoryFetcher.class.getName());
    private static final String FILE_SCHEME = "file:";
    private static final String HTTP_SCHEME = "http://";
    private static final String HTTPS_SCHEME = "https://";
    private static final String SNAPSHOT_SUFFIX = "-SNAPSHOT";
    private static final String MAVEN_METADATA = "maven-metadata.xml";
    private static final int CONNECT_TIMEOUT_MS = 10_000;
    private static final int READ_TIMEOUT_MS = 30_000;

    private MavenRepositoryFetcher() {

    }

    /**
     * Returns whether the URL is a {@code file:} repository.
     *
     * @param repositoryUrl the repository URL
     * @return {@code true} for {@code file:} repositories
     */
    public static boolean isFileRepository(String repositoryUrl) {

        return repositoryUrl != null && repositoryUrl.toLowerCase(Locale.ROOT).startsWith(FILE_SCHEME);
    }

    /**
     * Copies the artifact from the first repository that has it. Repositories whose release or snapshot policy
     * does not allow the version are skipped, as in Maven.
     *
     * @param repositories   the repositories to try, in order
     * @param groupId        the group ID
     * @param artifactId     the artifact ID
     * @param version        the version (may be a {@code -SNAPSHOT} version)
     * @param type           the artifact extension (e.g. {@code car})
     * @param targetFile     the file to write the artifact to
     * @return {@code true} if the artifact was fetched
     */
    public static boolean fetch(List<MavenRepository> repositories, String groupId, String artifactId,
                                String version, String type, File targetFile) {

        if (repositories == null) {
            return false;
        }
        Set<String> triedUrls = new HashSet<>();
        for (MavenRepository repository : repositories) {
            String repositoryUrl = repository.getUrl();
            if (!repository.allows(version) || !triedUrls.add(repositoryUrl)) {
                continue;
            }
            try {
                if (fetchFromRepository(repositoryUrl, groupId, artifactId, version, type, targetFile)) {
                    LOGGER.log(Level.INFO, "Fetched " + artifactId + "-" + version + "." + type
                            + " from repository " + repositoryUrl);
                    return true;
                }
            } catch (Exception e) {
                LOGGER.log(Level.WARNING, "Error fetching " + artifactId + "-" + version + " from repository "
                        + repositoryUrl + ": " + e.getMessage());
            }
        }
        return false;
    }

    private static boolean fetchFromRepository(String repositoryUrl, String groupId, String artifactId,
                                               String version, String type, File targetFile) throws IOException {

        String versionDir = groupId.replace('.', '/') + "/" + artifactId + "/" + version + "/";
        String baseFileName = artifactId + "-" + version + "." + type;
        if (copyArtifact(repositoryUrl, versionDir + baseFileName, targetFile)) {
            return true;
        }
        if (version.endsWith(SNAPSHOT_SUFFIX)) {
            // Deployed snapshots are timestamped, e.g. artifact-1.0.0-20260101.101010-1.car
            String snapshotVersion = readSnapshotVersion(repositoryUrl, versionDir + MAVEN_METADATA, version, type);
            if (snapshotVersion != null) {
                return copyArtifact(repositoryUrl, versionDir + artifactId + "-" + snapshotVersion + "." + type,
                        targetFile);
            }
        }
        return false;
    }

    private static boolean copyArtifact(String repositoryUrl, String relativePath, File targetFile)
            throws IOException {

        try (InputStream inputStream = open(repositoryUrl, relativePath)) {
            if (inputStream == null) {
                return false;
            }
            Path tempFile = Files.createTempFile(targetFile.getParentFile().toPath(), targetFile.getName(), ".part");
            try {
                Files.copy(inputStream, tempFile, StandardCopyOption.REPLACE_EXISTING);
                Files.move(tempFile, targetFile.toPath(), StandardCopyOption.REPLACE_EXISTING);
            } finally {
                Files.deleteIfExists(tempFile);
            }
            return true;
        }
    }

    /**
     * Reads the timestamped snapshot version from {@code maven-metadata.xml}.
     */
    private static String readSnapshotVersion(String repositoryUrl, String metadataPath, String version,
                                              String type) {

        try (InputStream inputStream = open(repositoryUrl, metadataPath)) {
            if (inputStream == null) {
                return null;
            }
            DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
            factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
            Document document = factory.newDocumentBuilder().parse(inputStream);
            NodeList snapshotVersions = document.getElementsByTagName("snapshotVersion");
            for (int i = 0; i < snapshotVersions.getLength(); i++) {
                Element snapshotVersion = (Element) snapshotVersions.item(i);
                String classifier = getText(snapshotVersion, "classifier");
                if (type.equals(getText(snapshotVersion, "extension"))
                        && (classifier == null || classifier.isEmpty())) {
                    return getText(snapshotVersion, "value");
                }
            }
            if (snapshotVersions.getLength() == 0) {
                // Older metadata only has <snapshot><timestamp> and <buildNumber>.
                NodeList snapshots = document.getElementsByTagName("snapshot");
                if (snapshots.getLength() > 0) {
                    Element snapshot = (Element) snapshots.item(0);
                    String timestamp = getText(snapshot, "timestamp");
                    String buildNumber = getText(snapshot, "buildNumber");
                    if (timestamp != null && !timestamp.isEmpty() && buildNumber != null && !buildNumber.isEmpty()) {
                        return version.substring(0, version.length() - SNAPSHOT_SUFFIX.length()) + "-" + timestamp
                                + "-" + buildNumber;
                    }
                }
            }
        } catch (Exception e) {
            LOGGER.log(Level.FINE, "Could not read snapshot metadata " + metadataPath + " from " + repositoryUrl
                    + ": " + e.getMessage());
        }
        return null;
    }

    /**
     * Opens the path in the repository, or returns {@code null} if missing.
     */
    private static InputStream open(String repositoryUrl, String relativePath) throws IOException {

        String lowerCaseUrl = repositoryUrl.toLowerCase(Locale.ROOT);
        if (lowerCaseUrl.startsWith(FILE_SCHEME)) {
            Path file = toLocalPath(repositoryUrl).resolve(relativePath);
            return Files.isRegularFile(file) ? Files.newInputStream(file) : null;
        }
        if (lowerCaseUrl.startsWith(HTTP_SCHEME) && !isLocalHost(repositoryUrl)) {
            LOGGER.log(Level.WARNING, "Skipping insecure http repository " + repositoryUrl + ". Use https instead.");
            return null;
        }
        if (lowerCaseUrl.startsWith(HTTP_SCHEME) || lowerCaseUrl.startsWith(HTTPS_SCHEME)) {
            String base = repositoryUrl.endsWith("/") ? repositoryUrl : repositoryUrl + "/";
            HttpURLConnection connection = (HttpURLConnection) new URL(base + relativePath).openConnection();
            connection.setConnectTimeout(CONNECT_TIMEOUT_MS);
            connection.setReadTimeout(READ_TIMEOUT_MS);
            connection.setInstanceFollowRedirects(true);
            int status = connection.getResponseCode();
            if (status == HttpURLConnection.HTTP_OK) {
                return connection.getInputStream();
            }
            connection.disconnect();
            return null;
        }
        LOGGER.log(Level.FINE, "Unsupported repository URL: " + repositoryUrl);
        return null;
    }

    private static boolean isLocalHost(String repositoryUrl) {

        try {
            String host = new URL(repositoryUrl).getHost();
            return "localhost".equalsIgnoreCase(host) || "127.0.0.1".equals(host) || "[::1]".equals(host);
        } catch (Exception e) {
            return false;
        }
    }

    /**
     * Converts a {@code file:} URL to a path, including lenient forms such as {@code file://C:\path}.
     */
    static Path toLocalPath(String fileUrl) {

        try {
            return Paths.get(new URI(fileUrl));
        } catch (Exception e) {
            String path = fileUrl.substring(FILE_SCHEME.length());
            while (path.startsWith("//")) {
                path = path.substring(1);
            }
            // "/C:/path" -> "C:/path" on Windows
            if (path.length() > 2 && path.charAt(0) == '/' && path.charAt(2) == ':') {
                path = path.substring(1);
            }
            return new File(path).toPath();
        }
    }

    private static String getText(Element parent, String tagName) {

        NodeList list = parent.getElementsByTagName(tagName);
        return list.getLength() > 0 ? list.item(0).getTextContent().trim() : null;
    }
}
