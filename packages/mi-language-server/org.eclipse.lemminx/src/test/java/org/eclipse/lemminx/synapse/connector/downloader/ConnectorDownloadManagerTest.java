/*
 * Copyright (c) 2025, WSO2 LLC. (http://www.wso2.com).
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

package org.eclipse.lemminx.synapse.connector.downloader;

import org.eclipse.lemminx.customservice.synapse.connectors.ConnectorHolder;
import org.eclipse.lemminx.customservice.synapse.connectors.entity.Connector;
import org.eclipse.lemminx.customservice.synapse.parser.ConnectorDownloadManager;
import org.eclipse.lemminx.customservice.synapse.parser.DependencyDetails;
import org.eclipse.lemminx.customservice.synapse.parser.ConnectorDependencyDownloadResult;
import org.eclipse.lemminx.customservice.synapse.parser.OverviewPageDetailsResponse;
import org.eclipse.lemminx.customservice.synapse.utils.Constant;
import org.eclipse.lemminx.customservice.synapse.utils.Utils;
import org.eclipse.lemminx.synapse.TestUtils;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockito.MockedStatic;

import com.sun.net.httpserver.HttpServer;

import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.eclipse.lemminx.customservice.synapse.parser.pom.PomParser.getPomDetails;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.any;
import static org.mockito.Mockito.mockStatic;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;

public class ConnectorDownloadManagerTest {

    private ConnectorDownloadManager connectorDownloadManager;
    private static MockedStatic<Utils> utilsMock;

    @BeforeEach
    void setUp() {
        connectorDownloadManager = new ConnectorDownloadManager();
        utilsMock = mockStatic(Utils.class);
        // Keep tests offline: remote POM repositories (e.g. WSO2 Nexus in test poms) are skipped with local Maven.
        utilsMock.when(() -> Utils.useLocalMaven(any())).thenReturn(true);
        utilsMock.when(Utils::newSecureDocumentBuilder).thenCallRealMethod();
        ConnectorHolder.getInstance().clearConnectors();
    }

    @AfterEach
    void tearDown() {
        ConnectorHolder.getInstance().clearConnectors();
        if (utilsMock != null) {
            utilsMock.close();
        }
    }

    @Test
    void downloadConnectorsWithValidDependencies() {
        String path = ConnectorDownloadManagerTest.class.getResource("/synapse/pom.parser/test_pom_parser").getPath();
        String projectPath = new File(path).getAbsolutePath();
        utilsMock.when(() -> Utils.downloadConnector(any(), any(), any(), any(), any(), any())).thenAnswer(invocationOnMock -> { return null; });
        OverviewPageDetailsResponse pomDetailsResponse = new OverviewPageDetailsResponse();
        getPomDetails(projectPath, pomDetailsResponse);
        List<DependencyDetails>
                connectorDependencies = pomDetailsResponse.getDependenciesDetails().getConnectorDependencies();
        ConnectorDependencyDownloadResult result = ConnectorDownloadManager.downloadDependencies(projectPath, connectorDependencies);

        assertEquals(0, result.getFailedDependencies().size());
        assertEquals(0, result.getFromIntegrationProjectDependencies().size());
    }

    @Test
    void downloadConnectorsFromIntegrationProjectDependency() {
        String path = ConnectorDownloadManagerTest.class.getResource("/synapse/pom.parser/test_pom_parser").getPath();
        String projectPath = new File(path).getAbsolutePath();

        // Simulate a connector already loaded from an integration project dependency (fromProject = false)
        Connector dependencyConnector = new Connector();
        dependencyConnector.setArtifactId("mi-connector-http");
        dependencyConnector.setFromProject(false);
        ConnectorHolder.getInstance().addConnector(dependencyConnector);

        OverviewPageDetailsResponse pomDetailsResponse = new OverviewPageDetailsResponse();
        getPomDetails(projectPath, pomDetailsResponse);
        List<DependencyDetails> connectorDependencies =
                pomDetailsResponse.getDependenciesDetails().getConnectorDependencies();

        ConnectorDependencyDownloadResult result = ConnectorDownloadManager.downloadDependencies(projectPath, connectorDependencies);

        assertEquals(0, result.getFailedDependencies().size());
        assertTrue(result.getFromIntegrationProjectDependencies().stream().anyMatch(dep -> dep.contains("mi-connector-http")),
                "Connector from integration project dependency should be in fromIntegrationProjectDependencies list");
    }

    @Test
    void downloadConnectorsWithInvalidDependencies() {
        String path = ConnectorDownloadManagerTest.class.getResource("/synapse/pom.parser/test_pom_parser").getPath();
        String projectPath = new File(path).getAbsolutePath();
        utilsMock.when(() -> Utils.downloadConnector(any(), any(), any(), any(), any(), any())).thenThrow(new IOException());
        OverviewPageDetailsResponse pomDetailsResponse = new OverviewPageDetailsResponse();
        getPomDetails(projectPath, pomDetailsResponse);
        List<DependencyDetails>
                connectorDependencies = pomDetailsResponse.getDependenciesDetails().getConnectorDependencies();
        ConnectorDependencyDownloadResult result = ConnectorDownloadManager.downloadDependencies(projectPath, connectorDependencies);

        assertFalse(result.getFailedDependencies().isEmpty());
    }

    @Test
    void downloadConnectorFromFileRepositoryInPom(@TempDir Path tempDir) throws IOException {

        Path remoteRepo = Files.createDirectories(tempDir.resolve("remote-repo"));
        Path versionDir = Files.createDirectories(remoteRepo.resolve("com/example/mi-connector-custom/1.0.0"));
        Files.writeString(versionDir.resolve("mi-connector-custom-1.0.0.zip"), "connector");
        Path project = Files.createDirectories(tempDir.resolve("file-repo-project-" + System.nanoTime()));
        Files.writeString(project.resolve("pom.xml"),
                "<project><groupId>com.example</groupId><artifactId>p</artifactId><version>1.0.0</version>"
                        + "<repositories>"
                        + "<repository><id>file-repo</id><url>" + remoteRepo.toUri() + "</url></repository>"
                        + "</repositories></project>");
        DependencyDetails dependency = new DependencyDetails();
        dependency.setGroupId("com.example");
        dependency.setArtifact("mi-connector-custom");
        dependency.setVersion("1.0.0");
        dependency.setType("zip");

        Path connectorsDir = Path.of(System.getProperty(Constant.USER_HOME), Constant.WSO2_MI, Constant.CONNECTORS,
                project.getFileName() + "_null");
        try {
            ConnectorDependencyDownloadResult result =
                    ConnectorDownloadManager.downloadDependencies(project.toString(), List.of(dependency));

            assertTrue(result.getFailedDependencies().isEmpty());
            assertTrue(Files.isRegularFile(
                    connectorsDir.resolve(Constant.DOWNLOADED).resolve("mi-connector-custom-1.0.0.zip")));
            utilsMock.verify(() -> Utils.downloadConnector(any(), any(), any(), any(), any(), any()), never());
        } finally {
            TestUtils.deleteRecursively(connectorsDir);
        }
    }

    @Test
    void downloadConnectorFromHttpRepositoryInPom(@TempDir Path tempDir) throws IOException {

        HttpServer server = startRepositoryServer();
        Path project = writeProjectWithRepository(tempDir, "http://localhost:" + server.getAddress().getPort() + "/repo/");
        utilsMock.when(() -> Utils.useLocalMaven(project.toString())).thenReturn(false);
        Path connectorsDir = connectorsDirectory(project);
        try {
            ConnectorDependencyDownloadResult result =
                    ConnectorDownloadManager.downloadDependencies(project.toString(), List.of(customConnector()));

            assertTrue(result.getFailedDependencies().isEmpty());
            assertTrue(Files.isRegularFile(
                    connectorsDir.resolve(Constant.DOWNLOADED).resolve("mi-connector-custom-1.0.0.zip")));
            utilsMock.verify(() -> Utils.downloadConnector(any(), any(), any(), any(), any(), any()), never());
        } finally {
            server.stop(0);
            TestUtils.deleteRecursively(connectorsDir);
        }
    }

    @Test
    void httpRepositoryInPomIsLeftToMavenWhenLocalMavenIsEnabled(@TempDir Path tempDir) throws IOException {

        HttpServer server = startRepositoryServer();
        Path project = writeProjectWithRepository(tempDir, "http://localhost:" + server.getAddress().getPort() + "/repo/");
        Path connectorsDir = connectorsDirectory(project);
        try {
            ConnectorDownloadManager.downloadDependencies(project.toString(), List.of(customConnector()));

            assertFalse(Files.exists(
                    connectorsDir.resolve(Constant.DOWNLOADED).resolve("mi-connector-custom-1.0.0.zip")));
            utilsMock.verify(() -> Utils.downloadConnector(any(), any(), any(), any(), any(), any()), times(1));
        } finally {
            server.stop(0);
            TestUtils.deleteRecursively(connectorsDir);
        }
    }

    private static HttpServer startRepositoryServer() throws IOException {

        HttpServer server = HttpServer.create(new InetSocketAddress("localhost", 0), 0);
        server.createContext("/repo/", exchange -> {
            String path = exchange.getRequestURI().getPath();
            if (path.equals("/repo/com/example/mi-connector-custom/1.0.0/mi-connector-custom-1.0.0.zip")) {
                byte[] body = "connector".getBytes(StandardCharsets.UTF_8);
                exchange.sendResponseHeaders(200, body.length);
                try (OutputStream out = exchange.getResponseBody()) {
                    out.write(body);
                }
            } else {
                exchange.sendResponseHeaders(404, -1);
            }
            exchange.close();
        });
        server.start();
        return server;
    }

    private static Path writeProjectWithRepository(Path tempDir, String repositoryUrl) throws IOException {

        Path project = Files.createDirectories(tempDir.resolve("http-repo-project-" + System.nanoTime()));
        Files.writeString(project.resolve("pom.xml"),
                "<project><groupId>com.example</groupId><artifactId>p</artifactId><version>1.0.0</version>"
                        + "<repositories><repository><id>remote</id><url>" + repositoryUrl + "</url></repository>"
                        + "</repositories></project>");
        return project;
    }

    private static DependencyDetails customConnector() {

        DependencyDetails dependency = new DependencyDetails();
        dependency.setGroupId("com.example");
        dependency.setArtifact("mi-connector-custom");
        dependency.setVersion("1.0.0");
        dependency.setType("zip");
        return dependency;
    }

    private static Path connectorsDirectory(Path project) {

        // Utils is mocked, so the project hash is null.
        return Path.of(System.getProperty(Constant.USER_HOME), Constant.WSO2_MI, Constant.CONNECTORS,
                project.getFileName() + "_null");
    }
}
