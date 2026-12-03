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

package org.eclipse.lemminx.synapse.parser;

import org.eclipse.lemminx.customservice.synapse.parser.DependencyDetails;
import org.eclipse.lemminx.customservice.synapse.parser.pom.MavenRepository;
import org.eclipse.lemminx.customservice.synapse.parser.pom.PomPropertyResolver;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.stream.Collectors;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * Tests for {@link PomPropertyResolver} covering consolidated projects whose modules refer to versions through
 * Maven property references.
 */
public class PomPropertyResolverTest {

    @TempDir
    Path root;

    private static final String ROOT_POM = "<project xmlns=\"http://maven.apache.org/POM/4.0.0\">\n" +
            "  <modelVersion>4.0.0</modelVersion>\n" +
            "  <groupId>com.example</groupId>\n" +
            "  <artifactId>consolidated-root</artifactId>\n" +
            "  <version>1.0.0</version>\n" +
            "  <packaging>pom</packaging>\n" +
            "  <properties>\n" +
            "    <lib.version>1.5.0</lib.version>\n" +
            "    <is.consolidated.project>true</is.consolidated.project>\n" +
            "  </properties>\n" +
            "  <modules><module>hello-lib</module><module>hello-world</module></modules>\n" +
            "</project>\n";

    private static String modulePom(String artifactId, String dependencies) {

        return "<project xmlns=\"http://maven.apache.org/POM/4.0.0\">\n" +
                "  <modelVersion>4.0.0</modelVersion>\n" +
                "  <parent>\n" +
                "    <groupId>com.example</groupId>\n" +
                "    <artifactId>consolidated-root</artifactId>\n" +
                "    <version>1.0.0</version>\n" +
                "  </parent>\n" +
                "  <artifactId>" + artifactId + "</artifactId>\n" +
                "  <dependencies>" + dependencies + "</dependencies>\n" +
                "</project>\n";
    }

    private Path createConsolidatedProject() throws IOException {

        Files.writeString(root.resolve("pom.xml"), ROOT_POM);
        Path lib = Files.createDirectories(root.resolve("hello-lib"));
        Files.writeString(lib.resolve("pom.xml"), modulePom("hello-lib", ""));
        Path world = Files.createDirectories(root.resolve("hello-world"));
        Files.writeString(world.resolve("pom.xml"), modulePom("hello-world", ""));
        return world;
    }

    private static DependencyDetails dependency(String groupId, String artifactId, String version) {

        DependencyDetails dependency = new DependencyDetails();
        dependency.setGroupId(groupId);
        dependency.setArtifact(artifactId);
        dependency.setVersion(version);
        dependency.setType("car");
        return dependency;
    }

    @Test
    public void testProjectVersionInheritedFromParentPom() throws IOException {

        Path world = createConsolidatedProject();
        DependencyDetails dep = dependency("com.example", "hello-lib", "${project.version}");

        PomPropertyResolver.resolveDependencies(world.toString(), List.of(dep));

        assertEquals("1.0.0", dep.getVersion());
    }

    @Test
    public void testProjectGroupIdAndParentVersionResolvedThroughParent() throws IOException {

        Path world = createConsolidatedProject();
        DependencyDetails dep = dependency("${project.groupId}", "hello-lib", "${project.parent.version}");

        PomPropertyResolver.resolveDependencies(world.toString(), List.of(dep));

        assertEquals("com.example", dep.getGroupId());
        assertEquals("1.0.0", dep.getVersion());
    }

    @Test
    public void testPropertyDefinedInParentPomResolved() throws IOException {

        Path world = createConsolidatedProject();
        DependencyDetails dep = dependency("com.example", "hello-lib", "${lib.version}");

        PomPropertyResolver.resolveDependencies(world.toString(), List.of(dep));

        assertEquals("1.5.0", dep.getVersion());
    }

    @Test
    public void testChildPropertyOverridesParent() throws IOException {

        Path world = createConsolidatedProject();
        Files.writeString(world.resolve("pom.xml"), modulePom("hello-world", "").replace("<dependencies>",
                "<properties><lib.version>2.0.0</lib.version>"
                        + "<lib.snapshot.version>${lib.version}-SNAPSHOT</lib.snapshot.version></properties>"
                        + "<dependencies>"));
        DependencyDetails dep = dependency("com.example", "hello-lib", "${lib.snapshot.version}");

        PomPropertyResolver.resolveDependencies(world.toString(), List.of(dep));

        assertEquals("2.0.0-SNAPSHOT", dep.getVersion());
    }

    @Test
    public void testMavenConfigOverridesPomProperty() throws IOException {

        Path world = createConsolidatedProject();
        Path mvn = Files.createDirectories(root.resolve(".mvn"));
        Files.writeString(mvn.resolve("maven.config"), "-Dlib.version=3.1.0 -T 1C\n");
        DependencyDetails dep = dependency("com.example", "hello-lib", "${lib.version}");

        PomPropertyResolver.resolveDependencies(world.toString(), List.of(dep));

        assertEquals("3.1.0", dep.getVersion());
    }

    @Test
    public void testMavenConfigCommentLinesIgnored() throws IOException {

        Path world = createConsolidatedProject();
        Path mvn = Files.createDirectories(root.resolve(".mvn"));
        Files.writeString(mvn.resolve("maven.config"), "-Dlib.version=2.0.0\n# -Dlib.version=1.0.0\n");
        DependencyDetails dep = dependency("com.example", "hello-lib", "${lib.version}");

        PomPropertyResolver.resolveDependencies(world.toString(), List.of(dep));

        assertEquals("2.0.0", dep.getVersion());
    }

    @Test
    public void testUnknownPlaceholderAndLiteralVersionLeftUnchanged() throws IOException {

        Path world = createConsolidatedProject();
        DependencyDetails unknown = dependency("com.example", "hello-lib", "${unknown.version}");
        DependencyDetails literal = dependency("com.example", "hello-lib", "1.2.3");

        PomPropertyResolver.resolveDependencies(world.toString(), List.of(unknown, literal));

        assertEquals("${unknown.version}", unknown.getVersion());
        assertEquals("1.2.3", literal.getVersion());
    }

    @Test
    public void testPopulateResolvedVersionsKeepsDeclaredVersion() throws IOException {

        Path world = createConsolidatedProject();
        DependencyDetails placeholder = dependency("com.example", "hello-lib", "${project.version}");
        DependencyDetails literal = dependency("com.example", "other-lib", "2.0.0");

        PomPropertyResolver.populateResolvedVersions(world.toString(), List.of(placeholder), List.of(literal), null);

        assertEquals("${project.version}", placeholder.getVersion());
        assertEquals("1.0.0", placeholder.getResolvedVersion());
        assertEquals("2.0.0", literal.getVersion());
        assertEquals("2.0.0", literal.getResolvedVersion());
    }

    @Test
    public void testRepositoryUrlsResolvedAndOrderedChildFirst() throws IOException {

        Path world = createConsolidatedProject();
        Files.writeString(root.resolve("pom.xml"), ROOT_POM.replace("<modules>",
                "<repositories><repository><id>root-repo</id><url>https://repo.example.com/maven</url>"
                        + "</repository></repositories><modules>"));
        Files.writeString(world.resolve("pom.xml"), modulePom("hello-world", "").replace("<dependencies>",
                "<repositories><repository><id>file-repo</id>"
                        + "<url>file://${user.home}/mi-repro/remote-repo</url></repository></repositories>"
                        + "<dependencies>"));

        List<String> urls = PomPropertyResolver.loadFromProjectPom(world.toString()).getRepositories().stream()
                .map(MavenRepository::getUrl).collect(Collectors.toList());

        assertEquals(List.of("file://" + System.getProperty("user.home") + "/mi-repro/remote-repo",
                "https://repo.example.com/maven"), urls);
    }

    @Test
    public void testEmptyRelativePathSkipsLocalParent() throws IOException {

        Path world = createConsolidatedProject();
        Files.writeString(world.resolve("pom.xml"), modulePom("hello-world", "")
                .replace("</parent>", "<relativePath/></parent>"));
        // lib.version is only defined in the root POM, which must not be read when <relativePath/> is empty.
        DependencyDetails dep = dependency("com.example", "hello-lib", "${lib.version}");

        PomPropertyResolver.resolveDependencies(world.toString(), List.of(dep));

        assertEquals("${lib.version}", dep.getVersion());
    }

    @Test
    public void testLocalParentWithDifferentVersionIsIgnored() throws IOException {

        Path world = createConsolidatedProject();
        Files.writeString(world.resolve("pom.xml"), modulePom("hello-world", "")
                .replace("<version>1.0.0</version>", "<version>2.0.0</version>"));
        DependencyDetails dep = dependency("com.example", "hello-lib", "${lib.version}");

        PomPropertyResolver.resolveDependencies(world.toString(), List.of(dep));

        assertEquals("${lib.version}", dep.getVersion());
    }

    @Test
    public void testLocalParentWithDifferentGroupIdIsIgnored() throws IOException {

        Path world = createConsolidatedProject();
        Files.writeString(world.resolve("pom.xml"), modulePom("hello-world", "")
                .replace("<groupId>com.example</groupId>", "<groupId>org.other</groupId>"));
        DependencyDetails dep = dependency("com.example", "hello-lib", "${lib.version}");

        PomPropertyResolver.resolveDependencies(world.toString(), List.of(dep));

        assertEquals("${lib.version}", dep.getVersion());
    }

    @Test
    public void testChildRepositoryReplacesParentRepositoryWithSameId() throws IOException {

        Path world = createConsolidatedProject();
        Files.writeString(root.resolve("pom.xml"), ROOT_POM.replace("<modules>",
                "<repositories><repository><id>shared</id><url>https://parent.example.com/maven</url></repository>"
                        + "<repository><id>root-only</id><url>https://root.example.com/maven</url></repository>"
                        + "</repositories><modules>"));
        Files.writeString(world.resolve("pom.xml"), modulePom("hello-world", "").replace("<dependencies>",
                "<repositories><repository><id>shared</id><url>https://child.example.com/maven</url>"
                        + "</repository></repositories><dependencies>"));

        List<String> urls = PomPropertyResolver.loadFromProjectPom(world.toString()).getRepositories().stream()
                .map(MavenRepository::getUrl).collect(Collectors.toList());

        assertEquals(List.of("https://child.example.com/maven", "https://root.example.com/maven"), urls);
    }

    @Test
    public void testRepositoryPoliciesInheritedFromParentPom() throws IOException {

        Path world = createConsolidatedProject();
        Files.writeString(root.resolve("pom.xml"), ROOT_POM.replace("<modules>",
                "<repositories><repository><id>snapshots-only</id><url>https://repo.example.com/snapshots</url>"
                        + "<releases><enabled>${releases.enabled}</enabled></releases></repository>"
                        + "</repositories><modules>").replace("<properties>",
                "<properties><releases.enabled>false</releases.enabled>"));

        List<MavenRepository> repositories = PomPropertyResolver.loadFromProjectPom(world.toString())
                .getRepositories();

        assertEquals(1, repositories.size());
        assertFalse(repositories.get(0).isReleasesEnabled());
        assertTrue(repositories.get(0).isSnapshotsEnabled());
    }

    @Test
    public void testSameUrlWithDifferentIdsKeepsBothPolicies() throws IOException {

        Path world = createConsolidatedProject();
        Files.writeString(world.resolve("pom.xml"), modulePom("hello-world", "").replace("<dependencies>",
                "<repositories>"
                        + "<repository><id>shared-snapshots</id><url>https://repo.example.com/maven</url>"
                        + "<releases><enabled>false</enabled></releases></repository>"
                        + "<repository><id>shared-releases</id><url>https://repo.example.com/maven</url>"
                        + "<snapshots><enabled>false</enabled></snapshots></repository>"
                        + "<repository><id>shared-releases</id><url>https://repo.example.com/maven</url></repository>"
                        + "</repositories><dependencies>"));

        List<MavenRepository> repositories = PomPropertyResolver.loadFromProjectPom(world.toString())
                .getRepositories();

        assertEquals(2, repositories.size());
        assertTrue(repositories.stream().anyMatch(repository -> repository.allows("1.0.0")));
        assertTrue(repositories.stream().anyMatch(repository -> repository.allows("1.0.0-SNAPSHOT")));
    }

    @Test
    public void testVersionPropertyTakesPrecedenceOverVersionAlias() throws IOException {

        Path world = createConsolidatedProject();
        Files.writeString(world.resolve("pom.xml"), modulePom("hello-world", "").replace("<dependencies>",
                "<properties><version>9.9.9</version></properties><dependencies>"));
        DependencyDetails custom = dependency("com.example", "hello-lib", "${version}");
        DependencyDetails project = dependency("com.example", "hello-lib", "${project.version}");

        PomPropertyResolver.resolveDependencies(world.toString(), List.of(custom, project));

        assertEquals("9.9.9", custom.getVersion());
        assertEquals("1.0.0", project.getVersion());
    }

    @Test
    public void testVersionAliasResolvesToProjectVersion() throws IOException {

        Path world = createConsolidatedProject();
        DependencyDetails dep = dependency("com.example", "hello-lib", "${version}");

        PomPropertyResolver.resolveDependencies(world.toString(), List.of(dep));

        assertEquals("1.0.0", dep.getVersion());
    }
}
