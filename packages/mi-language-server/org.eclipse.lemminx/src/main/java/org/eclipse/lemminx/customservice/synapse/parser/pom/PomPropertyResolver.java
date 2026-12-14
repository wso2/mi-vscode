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

import org.apache.commons.lang3.StringUtils;
import org.eclipse.lemminx.customservice.synapse.parser.Constants;
import org.eclipse.lemminx.customservice.synapse.parser.DependencyDetails;
import org.eclipse.lemminx.customservice.synapse.utils.Utils;
import org.w3c.dom.Element;
import org.w3c.dom.Node;
import org.w3c.dom.NodeList;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.logging.Level;
import java.util.logging.Logger;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Resolves Maven property references (e.g. {@code ${project.version}}) using the POM, its local parents
 * and {@code .mvn/maven.config}.
 */
public class PomPropertyResolver {

    private static final Logger LOGGER = Logger.getLogger(PomPropertyResolver.class.getName());
    private static final Pattern PLACEHOLDER = Pattern.compile("\\$\\{([^}]+)}");
    // Matches -Dname=value. The value is optional: Maven treats -Dname as -Dname=true.
    private static final Pattern MAVEN_CONFIG_PROPERTY = Pattern.compile("^-D([^=\\s]+)(?:=(.*))?$");
    // Splits a maven.config line before each option, so values may contain spaces (Maven 3.9+)
    // and older configs with several options on one line still work.
    private static final Pattern MAVEN_CONFIG_OPTION_SEPARATOR = Pattern.compile("\\s+(?=-)");
    private static final String PARENT = "parent";
    private static final String RELATIVE_PATH = "relativePath";
    private static final String DEFAULT_RELATIVE_PATH = ".." + File.separator + Constants.POM_FILE;
    private static final String MVN_DIR = ".mvn";
    private static final String MAVEN_CONFIG = "maven.config";
    private static final int MAX_PARENT_DEPTH = 20;
    private static final int MAX_RESOLVE_ITERATIONS = 10;

    private static final String REPOSITORIES = "repositories";
    private static final String RELEASES = "releases";
    private static final String SNAPSHOTS = "snapshots";
    private static final String ENABLED = "enabled";
    private static final String REPOSITORY = "repository";
    private static final String URL = "url";
    private static final String ID = "id";
    private static final String ENV_PREFIX = "env.";
    private static final String PROJECT_VERSION = "project.version";
    private static final String VERSION_ALIAS = "version";

    private final Map<String, String> properties;
    private final List<Repository> repositories;

    private PomPropertyResolver(Map<String, String> properties, List<Repository> repositories) {

        this.properties = properties;
        this.repositories = repositories;
    }

    /**
     * Creates a resolver from the project's pom.xml, its local parent POMs and {@code .mvn/maven.config}.
     *
     * @param projectPath the project directory containing the pom.xml
     * @return the resolver; never {@code null}
     */
    public static PomPropertyResolver loadFromProjectPom(String projectPath) {

        // System properties and ${env.X} have the lowest precedence.
        Map<String, String> properties = new HashMap<>();
        System.getProperties().forEach((key, value) -> properties.put(String.valueOf(key), String.valueOf(value)));
        System.getenv().forEach((key, value) -> properties.put(ENV_PREFIX + key, value));
        List<Repository> repositories = new ArrayList<>();
        File pomFile = new File(projectPath, Constants.POM_FILE);
        if (pomFile.isFile()) {
            try {
                collectProperties(pomFile, properties, repositories, new HashSet<>(), 0);
            } catch (Exception e) {
                LOGGER.log(Level.WARNING, "Error collecting properties from POM " + pomFile + ": " + e.getMessage());
            }
            // Deprecated ${version} alias; a <version> property declared in a POM takes precedence.
            if (properties.containsKey(PROJECT_VERSION)) {
                properties.putIfAbsent(VERSION_ALIAS, properties.get(PROJECT_VERSION));
            }
            // -D properties in .mvn/maven.config have the highest precedence.
            properties.putAll(readMavenConfigProperties(pomFile.getParentFile()));
        }
        return new PomPropertyResolver(properties, repositories);
    }

    /**
     * Returns the {@code <repositories>} of the POM, followed by those of its parents, with properties resolved.
     * Repositories with an unresolved URL are skipped.
     */
    public List<MavenRepository> getRepositories() {

        List<MavenRepository> result = new ArrayList<>();
        Set<String> declarations = new HashSet<>();
        for (Repository repository : repositories) {
            String url = resolve(repository.url);
            if (StringUtils.isBlank(url) || hasPlaceholder(url)) {
                LOGGER.log(Level.WARNING, "Skipping repository with unresolved URL: " + repository.url);
            } else if (declarations.add(resolve(repository.id) + " " + url.trim())) {
                // The id is resolved so it matches servers and mirrors in settings.xml.
                result.add(new MavenRepository(resolve(repository.id), url.trim(),
                        isEnabled(repository.releasesEnabled), isEnabled(repository.snapshotsEnabled)));
            }
        }
        return result;
    }

    // Like Maven, a policy is enabled unless <enabled> is set to something other than true.
    private boolean isEnabled(String enabled) {

        return enabled == null || Boolean.parseBoolean(resolve(enabled).trim());
    }

    /**
     * Resolves the groupId, artifactId and version of the given dependencies in place.
     *
     * @param projectPath  the project directory containing the pom.xml
     * @param dependencies the dependencies to resolve
     */
    public static void resolveDependencies(String projectPath, List<DependencyDetails> dependencies) {

        if (dependencies == null || dependencies.isEmpty()) {
            return;
        }
        PomPropertyResolver resolver = null;
        for (DependencyDetails dependency : dependencies) {
            if (!hasPlaceholder(dependency.getGroupId()) && !hasPlaceholder(dependency.getArtifact())
                    && !hasPlaceholder(dependency.getVersion())) {
                continue;
            }
            if (resolver == null) {
                resolver = loadFromProjectPom(projectPath);
            }
            dependency.setGroupId(resolver.resolve(dependency.getGroupId()));
            dependency.setArtifact(resolver.resolve(dependency.getArtifact()));
            dependency.setVersion(resolver.resolve(dependency.getVersion()));
        }
    }

    /**
     * Sets the resolved version on the given dependencies, keeping the declared version unchanged.
     *
     * @param projectPath     the project directory containing the pom.xml
     * @param dependencyLists the dependency lists to populate
     */
    @SafeVarargs
    public static void populateResolvedVersions(String projectPath, List<DependencyDetails>... dependencyLists) {

        PomPropertyResolver resolver = null;
        for (List<DependencyDetails> dependencies : dependencyLists) {
            if (dependencies == null) {
                continue;
            }
            for (DependencyDetails dependency : dependencies) {
                String version = dependency.getVersion();
                if (hasPlaceholder(version)) {
                    if (resolver == null) {
                        resolver = loadFromProjectPom(projectPath);
                    }
                    version = resolver.resolve(version);
                }
                dependency.setResolvedVersion(version);
            }
        }
    }

    /**
     * Replaces known {@code ${...}} placeholders in the given value.
     *
     * @param value the value to resolve
     * @return the resolved value
     */
    public String resolve(String value) {

        if (!hasPlaceholder(value)) {
            return value;
        }
        String current = value;
        for (int i = 0; i < MAX_RESOLVE_ITERATIONS && hasPlaceholder(current); i++) {
            Matcher matcher = PLACEHOLDER.matcher(current);
            StringBuilder result = new StringBuilder();
            boolean changed = false;
            while (matcher.find()) {
                String replacement = properties.get(matcher.group(1).trim());
                if (replacement != null) {
                    changed = true;
                    matcher.appendReplacement(result, Matcher.quoteReplacement(replacement));
                } else {
                    matcher.appendReplacement(result, Matcher.quoteReplacement(matcher.group()));
                }
            }
            matcher.appendTail(result);
            current = result.toString();
            if (!changed) {
                break;
            }
        }
        return current;
    }

    private static boolean hasPlaceholder(String value) {

        return value != null && value.contains("${");
    }

    /**
     * Collects properties and repositories from the POM and its parents; child values override parent ones.
     */
    private static void collectProperties(File pomFile, Map<String, String> properties, List<Repository> repositories,
                                          Set<String> visited, int depth) throws Exception {

        String canonicalPath = pomFile.getCanonicalPath();
        if (depth > MAX_PARENT_DEPTH || !visited.add(canonicalPath)) {
            return;
        }
        Element project = Utils.newSecureDocumentBuilder().parse(pomFile).getDocumentElement();
        Element parent = getChild(project, PARENT);

        String parentGroupId = null;
        String parentArtifactId = null;
        String parentVersion = null;
        if (parent != null) {
            parentGroupId = getChildText(parent, Constants.GROUP_ID);
            parentArtifactId = getChildText(parent, Constants.ARTIFACT_ID);
            parentVersion = getChildText(parent, Constants.VERSION);
            File parentPom = getLocalParentPom(pomFile, parent, parentGroupId, parentArtifactId, parentVersion);
            if (parentPom != null) {
                collectProperties(parentPom, properties, repositories, visited, depth + 1);
            }
        }

        // This POM's repositories go before its parents' and replace parent repositories with the same id.
        List<Repository> ownRepositories = getRepositories(project);
        Set<String> ownIds = new HashSet<>();
        ownRepositories.forEach(repository -> {
            if (repository.id != null) {
                ownIds.add(repository.id);
            }
        });
        repositories.removeIf(repository -> repository.id != null && ownIds.contains(repository.id));
        repositories.addAll(0, ownRepositories);

        Element propertiesElement = getChild(project, Constants.PROPERTIES);
        if (propertiesElement != null) {
            NodeList children = propertiesElement.getChildNodes();
            for (int i = 0; i < children.getLength(); i++) {
                Node child = children.item(i);
                if (child.getNodeType() == Node.ELEMENT_NODE) {
                    properties.put(getName(child), child.getTextContent().trim());
                }
            }
        }

        String groupId = StringUtils.defaultIfBlank(getChildText(project, Constants.GROUP_ID), parentGroupId);
        String artifactId = getChildText(project, Constants.ARTIFACT_ID);
        String version = StringUtils.defaultIfBlank(getChildText(project, Constants.VERSION), parentVersion);
        putIfNotBlank(properties, "project.groupId", groupId);
        putIfNotBlank(properties, "pom.groupId", groupId);
        putIfNotBlank(properties, "project.artifactId", artifactId);
        putIfNotBlank(properties, "pom.artifactId", artifactId);
        putIfNotBlank(properties, PROJECT_VERSION, version);
        putIfNotBlank(properties, "pom.version", version);
        putIfNotBlank(properties, "project.parent.groupId", parentGroupId);
        putIfNotBlank(properties, "project.parent.artifactId", parentArtifactId);
        putIfNotBlank(properties, "project.parent.version", parentVersion);
        putIfNotBlank(properties, "project.basedir", pomFile.getParentFile().getAbsolutePath());
        putIfNotBlank(properties, "basedir", pomFile.getParentFile().getAbsolutePath());
    }

    private static List<Repository> getRepositories(Element project) {

        List<Repository> result = new ArrayList<>();
        Element repositories = getChild(project, REPOSITORIES);
        if (repositories == null) {
            return result;
        }
        NodeList children = repositories.getChildNodes();
        for (int i = 0; i < children.getLength(); i++) {
            Node child = children.item(i);
            if (child.getNodeType() == Node.ELEMENT_NODE && REPOSITORY.equals(getName(child))) {
                Element repository = (Element) child;
                String url = getChildText(repository, URL);
                if (StringUtils.isNotBlank(url)) {
                    result.add(new Repository(StringUtils.trimToNull(getChildText(repository, ID)), url,
                            getPolicyEnabled(repository, RELEASES), getPolicyEnabled(repository, SNAPSHOTS)));
                }
            }
        }
        return result;
    }

    // Returns the <enabled> value of the <releases> or <snapshots> policy, or null if not set.
    private static String getPolicyEnabled(Element repository, String policy) {

        Element policyElement = getChild(repository, policy);
        return policyElement == null ? null : StringUtils.trimToNull(getChildText(policyElement, ENABLED));
    }

    /**
     * Finds the parent POM via {@code relativePath}, if its groupId, artifactId and version match.
     */
    private static File getLocalParentPom(File pomFile, Element parent, String parentGroupId,
                                          String parentArtifactId, String parentVersion) {

        Element relativePathElement = getChild(parent, RELATIVE_PATH);
        String relativePath;
        if (relativePathElement == null) {
            relativePath = DEFAULT_RELATIVE_PATH;
        } else {
            relativePath = relativePathElement.getTextContent().trim();
            if (relativePath.isEmpty()) {
                // An empty <relativePath/> disables the local lookup.
                return null;
            }
        }
        File candidate = pomFile.getParentFile().toPath().resolve(relativePath).normalize().toFile();
        if (candidate.isDirectory()) {
            candidate = new File(candidate, Constants.POM_FILE);
        }
        if (!candidate.isFile()) {
            return null;
        }
        try {
            Element candidateProject = Utils.newSecureDocumentBuilder().parse(candidate).getDocumentElement();
            Element candidateParent = getChild(candidateProject, PARENT);
            String candidateGroupId = StringUtils.defaultIfBlank(getChildText(candidateProject, Constants.GROUP_ID),
                    getChildText(candidateParent, Constants.GROUP_ID));
            String candidateArtifactId = getChildText(candidateProject, Constants.ARTIFACT_ID);
            String candidateVersion = StringUtils.defaultIfBlank(getChildText(candidateProject, Constants.VERSION),
                    getChildText(candidateParent, Constants.VERSION));
            if (!matches(parentGroupId, candidateGroupId) || !matches(parentArtifactId, candidateArtifactId)
                    || !matches(parentVersion, candidateVersion)) {
                LOGGER.log(Level.FINE, "POM at " + candidate + " does not match the declared parent "
                        + parentGroupId + ":" + parentArtifactId + ":" + parentVersion);
                return null;
            }
        } catch (Exception e) {
            LOGGER.log(Level.WARNING, "Error reading parent POM " + candidate + ": " + e.getMessage());
            return null;
        }
        return candidate;
    }

    /**
     * Compares a declared parent coordinate with the candidate's. Values with property references
     * (e.g. {@code ${project.version}}) cannot be compared here and are accepted.
     */
    private static boolean matches(String declared, String candidate) {

        if (StringUtils.isBlank(declared) || StringUtils.isBlank(candidate)
                || hasPlaceholder(declared) || hasPlaceholder(candidate)) {
            return true;
        }
        return declared.equals(candidate);
    }

    /**
     * Reads {@code -Dkey=value} entries from the nearest {@code .mvn/maven.config}.
     */
    private static Map<String, String> readMavenConfigProperties(File startDirectory) {

        Map<String, String> result = new HashMap<>();
        File directory = startDirectory;
        while (directory != null) {
            File mvnDir = new File(directory, MVN_DIR);
            if (mvnDir.isDirectory()) {
                Path config = mvnDir.toPath().resolve(MAVEN_CONFIG);
                if (Files.isRegularFile(config)) {
                    try {
                        for (String line : Files.readAllLines(config)) {
                            // Maven ignores lines starting with #.
                            if (line.trim().startsWith("#")) {
                                continue;
                            }
                            for (String option : MAVEN_CONFIG_OPTION_SEPARATOR.split(line.trim())) {
                                Matcher matcher = MAVEN_CONFIG_PROPERTY.matcher(option.trim());
                                if (matcher.matches()) {
                                    String value = matcher.group(2);
                                    result.put(matcher.group(1),
                                            value == null ? Boolean.TRUE.toString() : stripQuotes(value.trim()));
                                }
                            }
                        }
                    } catch (IOException e) {
                        LOGGER.log(Level.WARNING, "Error reading " + config + ": " + e.getMessage());
                    }
                }
                break;
            }
            directory = directory.getParentFile();
        }
        return result;
    }

    private static String stripQuotes(String value) {

        if (value.length() >= 2 && ((value.startsWith("\"") && value.endsWith("\""))
                || (value.startsWith("'") && value.endsWith("'")))) {
            return value.substring(1, value.length() - 1);
        }
        return value;
    }

    private static Element getChild(Element parent, String name) {

        if (parent == null) {
            return null;
        }
        NodeList children = parent.getChildNodes();
        for (int i = 0; i < children.getLength(); i++) {
            Node child = children.item(i);
            if (child.getNodeType() == Node.ELEMENT_NODE && name.equals(getName(child))) {
                return (Element) child;
            }
        }
        return null;
    }

    private static String getChildText(Element parent, String name) {

        Element child = getChild(parent, name);
        return child != null ? child.getTextContent().trim() : null;
    }

    private static String getName(Node node) {

        return node.getLocalName() != null ? node.getLocalName() : node.getNodeName();
    }

    private static void putIfNotBlank(Map<String, String> properties, String key, String value) {

        if (StringUtils.isNotBlank(value)) {
            properties.put(key, value);
        }
    }

    private static final class Repository {

        private final String id;
        private final String url;
        private final String releasesEnabled;
        private final String snapshotsEnabled;

        private Repository(String id, String url, String releasesEnabled, String snapshotsEnabled) {

            this.id = id;
            this.url = url;
            this.releasesEnabled = releasesEnabled;
            this.snapshotsEnabled = snapshotsEnabled;
        }
    }
}
