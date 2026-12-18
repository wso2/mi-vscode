/**
 * Copyright (c) 2026, WSO2 LLC. (https://www.wso2.com) All Rights Reserved.
 *
 * WSO2 LLC. licenses this file to you under the Apache License,
 * Version 2.0 (the "License"); you may not use this file except
 * in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing,
 * software distributed under the License is distributed on an
 * "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
 * KIND, either express or implied. See the License for the
 * specific language governing permissions and limitations
 * under the License.
 */

import { XMLValidator } from 'fast-xml-parser';
import type { TextDocument } from 'vscode';

interface MavenRepositoryDefinition {
    id: string;
    name: string;
    url: string;
    isSnapshot: boolean;
}

const CHOREOLABS_RELEASES: MavenRepositoryDefinition = {
    id: 'choreolabs-releases',
    name: 'Choreo Labs Releases Repository',
    url: 'https://maven.choreolabs.com/nexus/repository/releases/',
    isSnapshot: false
};

const CHOREOLABS_SNAPSHOTS: MavenRepositoryDefinition = {
    id: 'choreolabs-snapshots',
    name: 'Choreo Labs Snapshot Repository',
    url: 'https://maven.choreolabs.com/nexus/repository/snapshots/',
    isSnapshot: true
};

const CHOREOLABS_PUBLIC: MavenRepositoryDefinition = {
    id: 'choreolabs-public',
    name: 'Choreo Labs Public Repository',
    url: 'https://maven.choreolabs.com/nexus/repository/wso2-public/',
    isSnapshot: false
};

type RequiredSection = { section: string; element: string; repositories: MavenRepositoryDefinition[] };

export type PomKind = 'integrationProject' | 'consolidatedRoot' | 'dockerBuild';

const REQUIRED_SECTIONS: Record<PomKind, RequiredSection[]> = {
    integrationProject: [
        { section: 'repositories', element: 'repository', repositories: [CHOREOLABS_RELEASES, CHOREOLABS_SNAPSHOTS, CHOREOLABS_PUBLIC] },
        { section: 'pluginRepositories', element: 'pluginRepository', repositories: [CHOREOLABS_SNAPSHOTS, CHOREOLABS_PUBLIC] }
    ],
    consolidatedRoot: [
        { section: 'pluginRepositories', element: 'pluginRepository', repositories: [CHOREOLABS_PUBLIC] }
    ],
    dockerBuild: [
        { section: 'pluginRepositories', element: 'pluginRepository', repositories: [CHOREOLABS_SNAPSHOTS, CHOREOLABS_PUBLIC] }
    ]
};

export const DOCKER_BUILD_MODULE = 'docker-build';

export interface RepositoryUpdateResult {
    content: string;
    added: string[];
    valid: boolean;
}

export interface PomUpdate {
    document: TextDocument;
    kind: PomKind;
    added: string[];
}

interface SectionLocation {
    closeStart: number;
    closeEnd: number;
    selfClosing: boolean;
    contentStart: number;
}

/**
 * Returns the modules listed in the project-level {@code <modules>} of the POM.
 */
export function getPomModules(pomContent: string): string[] {
    if (XMLValidator.validate(pomContent) !== true) {
        return [];
    }
    const masked = maskNonElementContent(pomContent);
    const location = locateProjectSections(masked, ['modules']).sections.get('modules');
    if (!location || location.selfClosing) {
        return [];
    }
    const content = masked.substring(location.contentStart, location.closeStart);
    return [...content.matchAll(/<module>([\s\S]*?)<\/module>/g)].map(match => match[1].trim()).filter(Boolean);
}

/**
 * Adds the required Maven repositories that are missing from the project-level {@code <repositories>} and
 * {@code <pluginRepositories>} of the POM. A repository counts as present when the section has an entry with the same
 * URL or the same ID.
 */
export function addMissingMavenRepositories(pomContent: string, kind: PomKind = 'integrationProject'):
    RepositoryUpdateResult {
    if (XMLValidator.validate(pomContent) !== true) {
        return { content: pomContent, added: [], valid: false };
    }
    const requiredSections = REQUIRED_SECTIONS[kind];
    const masked = maskNonElementContent(pomContent);
    const locations = locateProjectSections(masked, requiredSections.map(s => s.section));
    if (locations.projectClose === -1) {
        return { content: pomContent, added: [], valid: true };
    }

    const eol = pomContent.includes('\r\n') ? '\r\n' : '\n';
    const unit = detectIndentUnit(pomContent);
    const insertions: { start: number; end: number; text: string }[] = [];
    const added: string[] = [];

    for (const { section, element, repositories } of requiredSections) {
        const location = locations.sections.get(section);
        const sectionContent = location && !location.selfClosing
            ? masked.substring(location.contentStart, location.closeStart) : '';
        const existingUrls = collectValues(sectionContent, 'url', normalizeUrl);
        const existingIds = collectValues(sectionContent, 'id', id => id.trim());
        const missing = repositories.filter(repository =>
            !existingUrls.has(normalizeUrl(repository.url)) && !existingIds.has(repository.id));
        if (missing.length === 0) {
            continue;
        }
        missing.forEach(repository => added.push(`${element} ${repository.id}`));
        const render = (indent: string) =>
            missing.map(repository => renderRepository(element, repository, indent, unit, eol)).join('');

        if (location && !location.selfClosing) {
            const indent = lineIndent(pomContent, location.closeStart);
            insertions.push({
                start: location.closeStart,
                end: location.closeStart,
                text: render(indent + unit).substring(indent.length) + indent
            });
        } else if (location) {
            const indent = lineIndent(pomContent, location.closeStart);
            insertions.push({
                start: location.closeStart,
                end: location.closeEnd,
                text: `<${section}>${eol}${render(indent + unit)}${indent}</${section}>`
            });
        } else {
            const indent = lineIndent(pomContent, locations.projectClose);
            const sectionIndent = indent + unit;
            insertions.push({
                start: locations.projectClose,
                end: locations.projectClose,
                text: `${unit}<${section}>${eol}${render(sectionIndent + unit)}${sectionIndent}</${section}>${eol}${indent}`
            });
        }
    }

    // Apply from the end so earlier offsets stay valid.
    let content = pomContent;
    for (const insertion of insertions.reverse().sort((a, b) => b.start - a.start)) {
        content = content.substring(0, insertion.start) + insertion.text + content.substring(insertion.end);
    }
    return { content, added, valid: true };
}

function renderRepository(element: string, repository: MavenRepositoryDefinition, indent: string, unit: string,
                          eol: string): string {
    const inner = indent + unit;
    const policy = inner + unit;
    const lines = [
        `${indent}<${element}>`,
        `${inner}<id>${repository.id}</id>`,
        `${inner}<name>${repository.name}</name>`,
        `${inner}<url>${repository.url}</url>`
    ];
    if (repository.isSnapshot) {
        lines.push(
            `${inner}<snapshots>`,
            `${policy}<enabled>true</enabled>`,
            `${policy}<updatePolicy>daily</updatePolicy>`,
            `${inner}</snapshots>`,
            `${inner}<releases>`,
            `${policy}<enabled>false</enabled>`,
            `${inner}</releases>`
        );
    } else {
        lines.push(
            `${inner}<releases>`,
            `${policy}<enabled>true</enabled>`,
            `${policy}<updatePolicy>daily</updatePolicy>`,
            `${policy}<checksumPolicy>ignore</checksumPolicy>`,
            `${inner}</releases>`
        );
    }
    lines.push(`${indent}</${element}>`);
    return lines.map(line => line + eol).join('');
}

/**
 * Blanks out comments, CDATA, processing instructions and the DOCTYPE, keeping offsets,
 * so that commented-out repositories are ignored.
 */
function maskNonElementContent(xml: string): string {
    return xml.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>/g,
        match => match.replace(/[^\r\n]/g, ' '));
}

/** Finds the given direct children of {@code <project>} and the closing {@code </project>} tag. */
function locateProjectSections(masked: string, sections: string[]):
    { projectClose: number; sections: Map<string, SectionLocation> } {
    const result = new Map<string, SectionLocation>();
    const openSections = new Map<string, number>();
    const stack: string[] = [];
    let projectClose = -1;
    // Attribute values are matched as quoted strings so that a '>' inside them does not end the tag.
    const tagPattern = /<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
    for (const match of masked.matchAll(tagPattern)) {
        const [tag, closing, rawName, , selfClosingSlash] = match;
        const index = match.index!;
        const name = rawName.substring(rawName.indexOf(':') + 1);
        const isProjectChild = stack.length === 1 && stack[0] === 'project';
        if (closing) {
            if (stack.length === 2 && stack[0] === 'project' && openSections.has(name)) {
                result.set(name, { closeStart: index, closeEnd: index + tag.length, selfClosing: false,
                    contentStart: openSections.get(name)! });
            } else if (stack.length === 1 && name === 'project') {
                projectClose = index;
            }
            stack.pop();
        } else if (selfClosingSlash) {
            if (isProjectChild && sections.includes(name)) {
                result.set(name, { closeStart: index, closeEnd: index + tag.length, selfClosing: true,
                    contentStart: index + tag.length });
            }
        } else {
            if (isProjectChild && sections.includes(name)) {
                openSections.set(name, index + tag.length);
            }
            stack.push(name);
        }
    }
    return { projectClose, sections: result };
}

function collectValues(sectionContent: string, element: string, normalize: (value: string) => string): Set<string> {
    const pattern = new RegExp(`<${element}>([\\s\\S]*?)</${element}>`, 'g');
    return new Set([...sectionContent.matchAll(pattern)].map(match => normalize(match[1])));
}

function normalizeUrl(url: string): string {
    return url.trim().replace(/\/+$/, '').toLowerCase();
}

function detectIndentUnit(content: string): string {
    return content.match(/\n([ \t]+)</)?.[1] ?? '    ';
}

/** Returns the leading whitespace of the line that contains the offset. */
function lineIndent(content: string, index: number): string {
    return content.substring(content.lastIndexOf('\n', index - 1) + 1, index).match(/^[ \t]*/)![0];
}
