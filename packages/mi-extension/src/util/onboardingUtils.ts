/**
 * Copyright (c) 2025, WSO2 LLC. (https://www.wso2.com) All Rights Reserved.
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
import * as vscode from 'vscode';
import * as path from 'path';
import * as os from 'os';
import * as fs from 'fs';
import child_process, { spawnSync } from 'child_process';
import axios from 'axios';
import { downloadWithProgress, extractWithProgress, selectFolderDialog } from './fileOperations';
import { extension } from '../MIExtensionContext';
import { copyMavenWrapper } from '.';
import { SELECTED_JAVA_HOME, SELECTED_SERVER_PATH } from '../debugger/constants';
import { COMMANDS, BALLERINA_VERSION } from '../constants';
import { SetPathRequest, PathDetailsResponse, SetupDetails, DependencyDetails } from '@wso2/mi-core';
import { MiVisualizerRpcManager } from '../rpc-managers/mi-visualizer/rpc-manager';
import { parseStringPromise } from 'xml2js';
import { LATEST_CAR_PLUGIN_VERSION } from './templates';
import { LATEST_MI_VERSION, compareVersions, getSynapseCoreVersionForRuntime, SYNAPSE_CORE_VERSION_460_AND_ABOVE, SYNAPSE_CORE_VERSION_BELOW_460, applyClassMediatorPomChanges } from '@wso2/mi-migration-core';
export { LATEST_MI_VERSION, compareVersions, getSynapseCoreVersionForRuntime, SYNAPSE_CORE_VERSION_460_AND_ABOVE, SYNAPSE_CORE_VERSION_BELOW_460 };
import { runCommand, runBasicCommand } from '../test-explorer/runner';
import { escapeShellArg } from './shellEscapeUtils';
import { addMissingMavenRepositories, DOCKER_BUILD_MODULE, getPomModules, PomKind, PomUpdate } from './mavenRepositoryUtils';
import { XMLParser, XMLBuilder } from "fast-xml-parser";

const AdmZip = require('adm-zip');
// Put MI versions in descending order.
// Put Java versions in ascending order for each MI version
export const javaVersionCompatibilityMap: { [key: string]: { supportedRange: { min: string; max: string }, recommended: string[] } } = {
    '4.7.0': { supportedRange: { min: '21', max: '25' }, recommended: ['21', '25'] },
    '4.6.0': { supportedRange: { min: '21', max: '25' }, recommended: ['21', '25'] },
    '4.5.0': { supportedRange: { min: '11', max: '21' }, recommended: ['21'] },
    '4.4.0': { supportedRange: { min: '11', max: '21' }, recommended: ['21'] },
    '4.3.0': { supportedRange: { min: '11', max: '17' }, recommended: ['17'] },
    '4.2.0': { supportedRange: { min: '11', max: '17' }, recommended: ['17'] },
    '4.1.0': { supportedRange: { min: '11', max: '11' }, recommended: ['11'] },
};
export async function isMiProject(projectPath: string): Promise<boolean> {
    try {
        const pomFilePath = path.join(projectPath, 'pom.xml');
        const pomContent = await fs.promises.readFile(pomFilePath, 'utf-8');
        return /<projectType>\s*integration-project\s*<\/projectType>/i.test(pomContent);
    } catch {
        return false;
    }
}
const COMPATIBLE_JDK_VERSION = "11";
export const synapseCoreVersionMap: { [key: string]: string } = {
    '4.7.0': SYNAPSE_CORE_VERSION_460_AND_ABOVE,
    '4.6.0': SYNAPSE_CORE_VERSION_460_AND_ABOVE
};

const miDownloadUrls: { [key: string]: string } = {
    '4.7.0': 'https://mi-distribution.wso2.com/4.7.0/wso2mi-4.7.0.zip',
    '4.7.0-EULA': 'https://mi-distribution.wso2.com/4.7.0/updated/wso2mi-4.7.0.zip',
    '4.6.0': 'https://mi-distribution.wso2.com/4.6.0/wso2mi-4.6.0.zip',
    '4.6.0-EULA': 'https://mi-distribution.wso2.com/4.6.0/updated/wso2mi-4.6.0.zip',
    '4.5.0': 'https://mi-distribution.wso2.com/4.5.0/wso2mi-4.5.0.zip',
    '4.4.0-UPDATED': 'https://mi-distribution.wso2.com/4.4.0/wso2mi-4.4.0-UPDATED.zip',
    '4.4.0': 'https://mi-distribution.wso2.com/4.4.0/wso2mi-4.4.0.zip',
    '4.3.0': 'https://mi-distribution.wso2.com/4.3.0/wso2mi-4.3.0.zip'
};

export const miUpdateVersionCheckUrl: string = process.env.MI_UPDATE_VERSION_CHECK_URL as string;
export const ADOPTIUM_API_BASE_URL: string = process.env.ADOPTIUM_API_BASE_URL as string;
export const BALLERINA_DIST_BASE_URL: string = process.env.BALLERINA_DIST_BASE_URL as string;

export const CACHED_FOLDER = path.join(os.homedir(), '.wso2-mi');
export const INTEGRATION_PROJECT_DEPENDENCIES_DIR = 'integration-project-dependencies';

export function isWso2IntegratorRuntime(): boolean {
    return process.env.WSO2_INTEGRATOR_RUNTIME === 'true';
}

let ballerinaOutputChannel: vscode.OutputChannel | undefined;

// Tracks ongoing wrapper setups so concurrent callers for the same project share one copy
// instead of racing (e.g. workspace-wide setup and a project's own state machine init).
const mavenWrapperSetupPromises = new Map<string, Promise<void>>();

export async function ensureMavenWrapper(projectUri: string): Promise<void> {
    const currentProcess = mavenWrapperSetupPromises.get(projectUri);
    if (currentProcess) {
        return currentProcess;
    }

    const setupPromise = (async () => {
        const hasWrapper = fs.existsSync(path.join(projectUri, 'mvnw'))
            && fs.existsSync(path.join(projectUri, 'mvnw.cmd'))
            && fs.existsSync(path.join(projectUri, '.mvn', 'wrapper', 'maven-wrapper.properties'));
        if (!hasWrapper) {
            await copyMavenWrapper(
                extension.context.asAbsolutePath(path.join('resources', 'maven-wrapper')),
                projectUri
            );
        }
    })();

    mavenWrapperSetupPromises.set(projectUri, setupPromise);
    try {
        await setupPromise;
    } finally {
        mavenWrapperSetupPromises.delete(projectUri);
    }
}

const mavenRepositoryPrompts = new Map<string, Promise<boolean>>();

/**
 * Checks that the project POM has the required Maven repositories. When some are missing, the user must either
 * add them or close the project.
 * For a project in a consolidated project, the root POM, every module POM and the docker-build POM are checked
 * together, and the user is asked once for all of them.
 *
 * @returns {@code true} if the POMs have the repositories, or they were added
 */
export async function ensureRequiredMavenRepositories(projectUri: string): Promise<boolean> {
    const consolidatedRoot = findConsolidatedRoot(projectUri);
    const key = consolidatedRoot ?? projectUri;
    const currentPrompt = mavenRepositoryPrompts.get(key);
    if (currentPrompt) {
        return currentPrompt;
    }
    const prompt = promptForMissingMavenRepositories(projectUri, consolidatedRoot);
    mavenRepositoryPrompts.set(key, prompt);
    try {
        return await prompt;
    } finally {
        mavenRepositoryPrompts.delete(key);
    }
}

/**
 * Returns the consolidated root of the project opened.
 */
function findConsolidatedRoot(projectUri: string): string | undefined {
    if (isConsolidatedProject(projectUri)) {
        return projectUri;
    }
    const parent = path.dirname(projectUri);
    return isConsolidatedProject(parent) && getModuleDirs(parent).includes(path.resolve(projectUri))
        ? parent : undefined;
}

function getModuleDirs(consolidatedRoot: string): string[] {
    return getPomModules(fs.readFileSync(path.join(consolidatedRoot, 'pom.xml'), 'utf-8'))
        .map(module => path.resolve(consolidatedRoot, module));
}

async function promptForMissingMavenRepositories(projectUri: string, consolidatedRoot?: string): Promise<boolean> {
    const updates = await findPomUpdates(projectUri, consolidatedRoot);
    if (updates.length === 0) {
        return true;
    }
    if (await showMavenRepositoryPrompt(updates, projectUri, consolidatedRoot) === 'update') {
        if (await applyPomUpdates(updates)) {
            return true;
        }
        vscode.window.showErrorMessage(
            `Failed to update the pom.xml files of ${path.basename(consolidatedRoot ?? projectUri)}.`);
    }
    await closeProject(projectUri, consolidatedRoot);
    return false;
}

async function showMavenRepositoryPrompt(updates: PomUpdate[], projectUri: string, consolidatedRoot?: string):
    Promise<'update' | 'close'> {
    const name = path.basename(consolidatedRoot ?? projectUri);
    let message: string;
    let detail: string;
    if (consolidatedRoot) {
        const files = updates.map(update => path.relative(consolidatedRoot, update.document.uri.fsPath).split(path.sep)
            .join('/'));
        message = `The pom.xml files of project ${name} need to be updated`;
        detail = 'WSO2 Maven artifacts are now also served from maven.choreolabs.com. The maven.choreolabs.com '
            + `repositories will be added to:\n\n${files.join('\n')}\n\n`;
    } else {
        // Entries are "<element> <id>". The same repository can be added as both kinds, so list each ID once.
        const entries = updates[0].added.map(entry => entry.split(' '));
        const ids = [...new Set(entries.map(([, id]) => id))];
        const hasRepositories = entries.some(([element]) => element === 'repository');
        const hasPluginRepositories = entries.some(([element]) => element === 'pluginRepository');
        const kinds = hasRepositories && hasPluginRepositories ? 'repositories and plugin repositories'
            : hasRepositories ? 'repositories' : 'plugin repositories';
        message = `The pom.xml of project ${name} needs to be updated`;
        detail = `WSO2 Maven artifacts are now also served from maven.choreolabs.com. The following ${kinds} `
            + `will be added to pom.xml:\n\n${ids.join('\n')}\n\n`;
    }
    const updateOption: vscode.MessageItem = { title: 'Update pom.xml' };
    const closeOption: vscode.MessageItem = { title: 'Close Project', isCloseAffordance: true };
    const selection = await vscode.window.showWarningMessage(
        message,
        { modal: true, detail: detail + 'The project cannot be opened without them.' },
        updateOption,
        closeOption
    );

    return selection === updateOption ? 'update' : 'close';
}

/**
 * Returns the POMs that are missing repositories. For a consolidated project, these can be the root POM, the module
 * POMs and the docker-build POM.
 */
async function findPomUpdates(projectUri: string, consolidatedRoot?: string): Promise<PomUpdate[]> {
    const poms: { pomPath: string; kind: PomKind }[] = [];
    if (consolidatedRoot) {
        poms.push({ pomPath: path.join(consolidatedRoot, 'pom.xml'), kind: 'consolidatedRoot' });
        const dockerBuildDir = path.resolve(consolidatedRoot, DOCKER_BUILD_MODULE);
        for (const moduleDir of new Set(getModuleDirs(consolidatedRoot))) {
            poms.push({
                pomPath: path.join(moduleDir, 'pom.xml'),
                kind: moduleDir === dockerBuildDir ? 'dockerBuild' : 'integrationProject'
            });
        }
    } else {
        poms.push({ pomPath: path.join(projectUri, 'pom.xml'), kind: 'integrationProject' });
    }

    const updates: PomUpdate[] = [];
    for (const { pomPath, kind } of poms) {
        if (!fs.existsSync(pomPath)) {
            continue;
        }
        const document = await vscode.workspace.openTextDocument(vscode.Uri.file(pomPath));
        const { added, valid } = addMissingMavenRepositories(document.getText(), kind);
        if (!valid) {
            vscode.window.showWarningMessage(`${pomPath} is not valid XML, so the maven.choreolabs.com repositories `
                + 'could not be added. Fix the file and reopen the project.');
        } else if (added.length > 0) {
            updates.push({ document, kind, added });
        }
    }
    return updates;
}

/**
 * The additions are computed again from the current text of each POM which may have
 * changed while the dialog was open.
 */
async function applyPomUpdates(updates: PomUpdate[]): Promise<boolean> {
    const documents = await Promise.all(updates.map(update => vscode.workspace.openTextDocument(update.document.uri)));
    const edit = new vscode.WorkspaceEdit();
    const edited: vscode.TextDocument[] = [];
    updates.forEach((update, index) => {
        const document = documents[index];
        const current = document.getText();
        const { content, added, valid } = addMissingMavenRepositories(current, update.kind);
        if (!valid) {
            vscode.window.showWarningMessage(`${document.uri.fsPath} is not valid XML, so the maven.choreolabs.com `
                + 'repositories could not be added. Fix the file and reopen the project.');
        } else if (added.length > 0) {
            edit.replace(document.uri, new vscode.Range(document.positionAt(0), document.positionAt(current.length)),
                content);
            edited.push(document);
        }
    });
    if (!(await vscode.workspace.applyEdit(edit))) {
        return false;
    }
    const saved = await Promise.all(edited.map(document => document.save()));
    return saved.every(Boolean);
}

/**
 * Removes the project from the workspace. For a consolidated project, all of its projects are removed. The folder
 * is closed when no other folders remain.
 */
async function closeProject(projectUri: string, consolidatedRoot?: string): Promise<void> {
    const folders = vscode.workspace.workspaceFolders ?? [];
    const belongsToProject = (folder: vscode.WorkspaceFolder) => {
        const folderPath = path.resolve(folder.uri.fsPath);
        return consolidatedRoot
            ? folderPath === path.resolve(consolidatedRoot) || path.dirname(folderPath) === path.resolve(consolidatedRoot)
            : folderPath === path.resolve(projectUri);
    };
    const remaining = folders.filter(folder => !belongsToProject(folder));
    if (remaining.length === folders.length) {
        return;
    }
    if (remaining.length === 0) {
        await vscode.commands.executeCommand('workbench.action.closeFolder');
    } else {
        vscode.workspace.updateWorkspaceFolders(0, folders.length,
            ...remaining.map(folder => ({ uri: folder.uri, name: folder.name })));
    }
}

export async function setupEnvironment(projectUri: string, isOldProject: boolean): Promise<boolean> {
    try {
        if (!isOldProject) {
            await ensureMavenWrapper(projectUri);
            setupConfigFiles(projectUri);
            if (!(await ensureRequiredMavenRepositories(projectUri))) {
                return false;
            }
        }
        const { miVersionFromPom } = await getProjectSetupDetails(projectUri);
        if (!miVersionFromPom) {
            return false;
        }
        const versions: string[] = ["4.0.0", "4.1.0", "4.2.0", "4.3.0"];
        const config = vscode.workspace.getConfiguration('MI', vscode.Uri.file(projectUri));
        await config.update("LEGACY_EXPRESSION_ENABLED", miVersionFromPom && versions.includes(miVersionFromPom),
            vscode.ConfigurationTarget.WorkspaceFolder);
        const isMISet = await isMISetup(projectUri, miVersionFromPom);
        const isJavaSet = await isJavaSetup(projectUri, miVersionFromPom);

        if (isMISet && isJavaSet) {
            const isUpdateRequested = await isServerUpdateRequested(projectUri);
            await updateCarPluginVersion(projectUri);
            const config = vscode.workspace.getConfiguration('MI', vscode.Uri.file(projectUri));
            const currentState = config.inspect<string>("useLocalMaven");
            if (currentState?.workspaceFolderValue === undefined) {
                config.update("useLocalMaven", currentState?.globalValue ?? false, vscode.ConfigurationTarget.WorkspaceFolder);
            }
            return !isUpdateRequested;
        }
        return isMISet && isJavaSet;
    } catch (error) {
        console.error('Error setting up environment:', error);
        vscode.window.showErrorMessage(`Error setting up environment: ${error instanceof Error ? error.message : error}`);
        return false;
    }
}

export async function isMIUpToDate(): Promise<boolean> {
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (workspaceFolder) {
        const config = vscode.workspace.getConfiguration('MI', workspaceFolder.uri);
        const currentServerPath = config.get<string>(SELECTED_SERVER_PATH);
        if (currentServerPath) {
            const currentMIVersion = getMIVersion(currentServerPath);
            if (currentMIVersion) {
                const latestUpdateVersion = await fetchLatestMIVersion(currentMIVersion);
                const currentUpdateVersion = getCurrentUpdateVersion(currentServerPath);
                return compareVersions(latestUpdateVersion, currentUpdateVersion) <= 0;
            }
        }
    }
    return false;
}

export async function getProjectSetupDetails(projectUri: string): Promise<SetupDetails> {
    const miVersion = await getMIVersionFromPom(projectUri);
    if (!miVersion) {
        vscode.window.showWarningMessage('Failed to get WSO2 Integrator: MI version from pom.xml.');
        return { miVersionStatus: 'missing', javaDetails: { status: 'not-valid' }, miDetails: { status: 'not-valid' } };
    }
    if (isSupportedMIVersion(miVersion)) {
        const highestSupportedJavaVersion = javaVersionCompatibilityMap[miVersion].supportedRange.max;
        const recommendedVersions = { miVersion, javaVersion: highestSupportedJavaVersion };
        const setupDetails = await getJavaAndMIPathsFromWorkspace(projectUri, miVersion);
        return { ...setupDetails, miVersionStatus: 'valid', showDownloadButtons: isDownloadableMIVersion(miVersion), recommendedVersions, miVersionFromPom: miVersion };
    }

    return { miVersionStatus: 'not-valid', javaDetails: { status: 'not-valid' }, miDetails: { status: 'not-valid' } };
}
export async function getMIVersionFromPom(projectUri: string): Promise<string | null> {
    const pattern = new vscode.RelativePattern(projectUri, 'pom.xml');
    const pomFiles = await vscode.workspace.findFiles(pattern, '**/node_modules/**', 1);
    if (pomFiles.length === 0) {
        vscode.window.showErrorMessage('pom.xml not found.');
        return null;
    }

    const pomContent = await vscode.workspace.openTextDocument(pomFiles[0]);
    const result = await parseStringPromise(pomContent.getText(), { explicitArray: false, ignoreAttrs: true });
    const runtimeVersion = result?.project?.properties?.["project.runtime.version"];
    return runtimeVersion;
}

export async function getCAppDependenciesFromPom(): Promise<string[]> {
    const pomFiles = await vscode.workspace.findFiles('pom.xml', '**/node_modules/**', 1);
    if (pomFiles.length === 0) {
        vscode.window.showErrorMessage('pom.xml not found.');
        return [];
    }

    const pomContent = await vscode.workspace.openTextDocument(pomFiles[0]);
    const result = await parseStringPromise(pomContent.getText(), { explicitArray: false, ignoreAttrs: true });
    const dependencies = result?.project?.dependencies?.dependency;
    if (Array.isArray(dependencies)) {
        return dependencies
            .filter((dep: any) => dep.type === 'car')
            .map((dep: any) => `${dep.artifactId}-${dep.version}`);
    }
    return [];
}

export function filterConnectorVersion(connectorName: string, connectors: any[] | undefined): string {
    if (!connectors) {
        return '';
    }
    for (const connector of connectors) {
        if (connector.connectorName === connectorName) {
            return connector.version.tagName;
        }
    }
    return '';
}

export function generateInitialDependencies(): string {
    return `<dependencies>
        <dependency>
            <groupId>org.wso2.integration.connector</groupId>
            <artifactId>mi-connector-http</artifactId>
            <version>1.0.0</version>
            <type>zip</type>
            <exclusions>
                <exclusion>
                    <groupId>*</groupId>
                    <artifactId>*</artifactId>
                </exclusion>
            </exclusions>
        </dependency>
    </dependencies>`
}

export async function isMISetup(projectUri: string, miVersion: string): Promise<boolean> {
    const config = vscode.workspace.getConfiguration('MI', vscode.Uri.file(projectUri));
    const currentMIPath = config.get<string>(SELECTED_SERVER_PATH);
    if (currentMIPath) {
        const availableMIVersion = getMIVersion(currentMIPath);
        // the configured runtime must match the project runtime version exactly
        if (availableMIVersion === miVersion) {
            return true;
        }
        if (availableMIVersion) {
            vscode.window.showErrorMessage(`The configured WSO2 Integrator: MI runtime version (${availableMIVersion}) does not match the project runtime version (${miVersion}). Please set up WSO2 Integrator: MI ${miVersion}.`);
        } else {
            vscode.window.showErrorMessage('Invalid WSO2 Integrator: MI path or Unsupported version found in the workspace. Please set a valid WSO2 Integrator: MI path.');
        }
        return false;
    }

    const oldServerPath: string | undefined = extension.context.globalState.get(SELECTED_SERVER_PATH);
    if (oldServerPath) {
        if (getMIVersion(oldServerPath) === miVersion) {
            await config.update(SELECTED_SERVER_PATH, oldServerPath, vscode.ConfigurationTarget.WorkspaceFolder);
            return true;
        }

        const miCachedPathInfo = getLatestMIPathFromCache(miVersion);
        if (miCachedPathInfo && miCachedPathInfo.path) {
            await config.update(SELECTED_SERVER_PATH, miCachedPathInfo.path, vscode.ConfigurationTarget.WorkspaceFolder);
            return true;
        }
    }

    return false;
}
export async function isJavaSetup(projectUri: string, miVersion: string): Promise<boolean> {
    const config = vscode.workspace.getConfiguration('MI', vscode.Uri.file(projectUri));
    const currentJavaHome = config.get<string>(SELECTED_JAVA_HOME);
    if (currentJavaHome) {
        const currentJavaVersion = getJavaVersion(path.join(currentJavaHome, 'bin')) ?? '';
        if (isCompatibleJavaVersionForMI(currentJavaVersion, miVersion)) {
            if (!isRecommendedJavaVersionForMI(currentJavaVersion, miVersion)) {
                showJavaHomeChangePrompt();
            }
            return true;
        } else {
            vscode.window.showErrorMessage('Invalid Java Home path or Unsupported version found in the workspace. Please set a valid Java Home path.');
            return false;
        }
    }

    const globalJavaHome: string | undefined = extension.context.globalState.get(SELECTED_JAVA_HOME);
    if (globalJavaHome) {
        const javaVersion = getJavaVersion(path.join(globalJavaHome, 'bin')) ?? '';
        if (isCompatibleJavaVersionForMI(javaVersion, miVersion)) {
            if (!isRecommendedJavaVersionForMI(javaVersion, miVersion)) {
                showJavaHomeChangePrompt();
            }
            await config.update(SELECTED_JAVA_HOME, globalJavaHome, vscode.ConfigurationTarget.WorkspaceFolder);
            return true;
        }
    }

    const javaHome = getJavaHomeForMIVersionFromCache(miVersion);

    if (javaHome) {
        await config.update(SELECTED_JAVA_HOME, path.normalize(javaHome), vscode.ConfigurationTarget.WorkspaceFolder);
        return true;
    }
    if (process.env.JAVA_HOME) {
        const javaVersion = getJavaVersion(path.join(process.env.JAVA_HOME, 'bin')) ?? '';
        if (isCompatibleJavaVersionForMI(javaVersion, miVersion)) {
            if (!isRecommendedJavaVersionForMI(javaVersion, miVersion)) {
                showJavaHomeChangePrompt();
            }
            await config.update(SELECTED_JAVA_HOME, process.env.JAVA_HOME, vscode.ConfigurationTarget.WorkspaceFolder);
            return true;
        }
    }
    return false;

    function showJavaHomeChangePrompt() {
        const DONT_SHOW_AGAIN_KEY = 'dontShowJavaHomeChangePrompt';
        const dontShowAgain = extension.context.globalState.get<boolean>(DONT_SHOW_AGAIN_KEY);

        if (dontShowAgain) {
            return;
        }

        const downloadOption = 'Download Java';
        const changePathOption = 'Change Java Home';
        const dontShowAgainOption = 'Don\'t Show Again';

        vscode.window
            .showWarningMessage(
                'The selected Java version is not recommended with the WSO2 Integrator: MI version. Do you want to change the Java Home path?',
                downloadOption,
                changePathOption,
                dontShowAgainOption
            )
            .then((selection) => {
                if (selection) {
                    if (selection === downloadOption) {
                        downloadJavaFromMI(projectUri, miVersion).then((javaPath) => {
                            if (javaPath) {
                                setPathsInWorkSpace({ projectUri, type: 'JAVA', path: javaPath });
                            }
                        });
                    } else if (selection === changePathOption) {
                        selectFolderDialog('Select Java Home').then((javaHome) => {
                            if (javaHome) {
                                const validJavaHome = verifyJavaHomePath(javaHome.fsPath);
                                if (validJavaHome) {
                                    setPathsInWorkSpace({ projectUri, type: 'JAVA', path: validJavaHome });
                                } else {
                                    vscode.window.showErrorMessage('Invalid Java Home path. Please set a valid Java Home path and run the command again.');
                                }
                            }
                        });
                    } else if (selection === dontShowAgainOption) {
                        extension.context.globalState.update(DONT_SHOW_AGAIN_KEY, true);
                    }
                }
            });
    }
}

export function verifyJavaHomePath(folderPath: string): string | null {
    const javaExecutableName = process.platform === 'win32' ? 'java.exe' : 'java';
    let javaPath = path.join(folderPath, 'bin', javaExecutableName);
    let javaHomePath: string | null = null;

    if (fs.existsSync(javaPath)) {
        javaHomePath = path.normalize(folderPath);
    }

    javaPath = path.join(folderPath, javaExecutableName);
    if (fs.existsSync(javaPath)) {
        javaHomePath = path.normalize(path.join(folderPath, '..'));
    }

    if (javaHomePath) {
        const javaVersion = getJavaVersion(path.join(javaHomePath, 'bin'));
        if (javaVersion && isSupportedJavaVersionForLS(javaVersion)) {
            return javaHomePath;
        }
    }
    return null;
}
export function verifyMIPath(folderPath: string): string | null {
    const miExecutable = process.platform === 'win32' ? 'micro-integrator.bat' : 'micro-integrator.sh';
    let miPath = path.join(folderPath, 'bin', miExecutable);
    let miHomePath: string | null = null;

    if (fs.existsSync(miPath)) {
        miHomePath = path.normalize(folderPath);
    }

    miPath = path.join(folderPath, miExecutable);
    if (fs.existsSync(miPath)) {
        miHomePath = path.normalize(path.join(folderPath, '..'));
    }

    if (miHomePath) {
        const miVersion = getMIVersion(miHomePath);
        if (miVersion && isSupportedMIVersion(miVersion)) {
            return miHomePath;
        }
    }

    return null;
}

export function getSupportedMIVersionsHigherThan(version: string): string[] {
    if (version) {
        return Object.keys(javaVersionCompatibilityMap).filter((v) => compareVersions(v, version) >= 0);
    }
    return Object.keys(javaVersionCompatibilityMap);
}

export async function downloadJavaFromMI(projectUri: string, miVersion: string): Promise<string> {
    interface AdoptiumApiResponse {
        binaries: {
            package: {
                link: string;
            };
        }[];
        release_name: string;
        version_data: {
            openjdk_version: string;
        };
    }

    const javaVersions = javaVersionCompatibilityMap[miVersion];
    const javaPath = path.join(CACHED_FOLDER, 'java');
    const osType = os.type();

    const osMap: { [key: string]: string } = {
        Darwin: 'mac',
        Linux: 'linux',
        Windows_NT: 'windows',
    };

    const archMap: { [key: string]: string } = {
        x64: 'x64',
        x32: 'x86',
        arm64: 'aarch64',
    };

    try {
        const osName = osMap[osType];
        if (!osName) {
            throw new Error(`Unsupported OS type: ${osType}`);
        }

        const archName = archMap[os.arch()];
        if (!archName) {
            throw new Error(`Unsupported architecture: ${os.arch()}`);
        }

        if (!javaVersions) {
            throw new Error('Unsupported MI version.');
        }
        const javaVersion = javaVersions.supportedRange.max; // Get the highest supported Java version for the MI version

        if (!fs.existsSync(javaPath)) {
            fs.mkdirSync(javaPath, { recursive: true });
        }

        const apiUrl = `${ADOPTIUM_API_BASE_URL}/${javaVersion}/ga?architecture=${archName}&heap_size=normal&image_type=jdk&jvm_impl=hotspot&os=${osName}&project=jdk&vendor=eclipse`;

        const response = await axios.get<AdoptiumApiResponse[]>(apiUrl);
        if (response.data.length === 0) {
            throw new Error(`Failed to find Java binaries for version ${javaVersion}.`);
        }

        const targetRelease = response.data[0];

        if (!targetRelease) {
            throw new Error(
                `Java version ${javaVersion} not found for the specified OS and architecture.`
            );
        }

        const downloadUrl = targetRelease.binaries[0].package.link;
        const releaseName = targetRelease.release_name;

        const javaDownloadPath = path.join(
            javaPath,
            osType === 'Windows_NT' ? `${releaseName}.zip` : `${releaseName}.tar.gz`
        );

        await downloadWithProgress(projectUri, downloadUrl, javaDownloadPath, 'Downloading Java');
        await extractWithProgress(javaDownloadPath, javaPath, 'Extracting Java');

        if (osType === 'Darwin') {
            return path.join(javaPath, releaseName, 'Contents', 'Home');
        } else {
            return path.join(javaPath, releaseName);
        }
    } catch (error) {
        throw new Error(
            `Failed to download Java. ${error instanceof Error ? error.message : error
            }.
            If issue persists, please download and install Java ${javaVersions ? javaVersions.supportedRange.max : 'the required version'} manually.`
        );
    }
}

export async function downloadMI(projectUri: string, miVersion: string, isUpdatedPack?: boolean): Promise<string> {
    const miPath = path.join(CACHED_FOLDER, 'micro-integrator');

    if(isUpdatedPack) {
        if (fs.existsSync(path.join(miPath, "wso2mi-4.4.0"))) {
            const latestUpdateVersion = await fetchLatestMIVersion("4.4.0");
            const currentUpdateVersion = getCurrentUpdateVersion(path.join(miPath, "wso2mi-4.4.0"));
            if (latestUpdateVersion && compareVersions(latestUpdateVersion, currentUpdateVersion) > 0) {
                fs.rmSync(path.join(miPath, "wso2mi-4.4.0-UPDATED.zip"), { force: true });
            }
        } else {
            fs.rmSync(path.join(miPath, "wso2mi-4.4.0-UPDATED.zip"), { force: true });
        }
    }

    try {
        if (!fs.existsSync(miPath)) {
            fs.mkdirSync(miPath, { recursive: true });
        }
        let miDownloadUrl: string;
        if (isUpdatedPack) {
            miDownloadUrl = miDownloadUrls[miVersion + '-UPDATED'];
        } else if (miVersion === '4.6.0' && isWso2IntegratorRuntime() && isEulaPack()) {
            miDownloadUrl = miDownloadUrls['4.6.0-EULA'];
        } else if (miVersion === '4.7.0' && isWso2IntegratorRuntime() && isEulaPack()) {
            miDownloadUrl = miDownloadUrls['4.7.0-EULA'];
        } else {
            miDownloadUrl = miDownloadUrls[miVersion];
        }
        const zipName = miDownloadUrl.split('/').pop();
        const miDownloadPath = path.join(miPath, zipName!);

        if (!fs.existsSync(miDownloadPath)) {
            await downloadWithProgress(projectUri, miDownloadUrl, miDownloadPath, 'Downloading WSO2 Integrator: MI');
        } else {
            vscode.window.showInformationMessage('WSO2 Integrator: MI already downloaded.');
        }
        await extractWithProgress(miDownloadPath, miPath, 'Extracting WSO2 Integrator: MI');

        return getLatestMIPathFromCache(miVersion)?.path!;

    } catch (error) {
        if ((error as Error).message?.includes('Error while extracting the archive')) {
            vscode.window.showWarningMessage('The WSO2 Integrator: MI archive is invalid. Attempting to re-download the WSO2 Integrator: MI.');
            return downloadMI(projectUri, miVersion, isUpdatedPack);
        }
        throw new Error('Failed to download WSO2 Integrator: MI.');
    }
}

function isSupportedJavaVersionForLS(version: string): boolean {
    if (!version) {
        return false;
    }
    return compareVersions(version, COMPATIBLE_JDK_VERSION) >= 0;
}
function isSupportedMIVersion(version: string): boolean {
    return Object.keys(javaVersionCompatibilityMap).includes(version);
}
function isDownloadableMIVersion(version: string): boolean {
    return miDownloadUrls[version] !== undefined;
}

function getJavaVersion(javaBinPath: string): string | null {
    const javaExecutableName = process.platform === 'win32' ? 'java.exe' : 'java';
    const javaExecutable = path.join(javaBinPath, javaExecutableName);
    const result = spawnSync(javaExecutable, ['-version'], { encoding: 'utf8' });

    if (result.error || result.status !== 0) {
        return null;
    }
    const versionMatch = result.stderr.match(/(\d+\.\d+\.\d+)/);
    return versionMatch ? versionMatch[0].split('.')[0] : null;
}
function getMIVersion(miPath: string): string | null {
    const miVersionFile = path.join(miPath, 'bin', 'version.txt');
    if (!isMIInstalledAtPath(miPath) || !fs.existsSync(miVersionFile)) {
        return null;
    }
    const miVersionContent = fs.readFileSync(miVersionFile, 'utf8');
    const versionMatch = miVersionContent.match(/v(\d+\.\d+\.\d+)/);
    return versionMatch ? versionMatch[1] : null;
}
function isRecommendedJavaVersionForMI(javaVersion: string, miVersion: string): boolean {
    if (!javaVersion || !miVersion) {
        return false;
    }
    const compatibleJavaVersion = javaVersionCompatibilityMap[miVersion];
    return compatibleJavaVersion ? compatibleJavaVersion.recommended.includes(javaVersion) : false;
}
function isCompatibleJavaVersionForMI(javaVersion: string, miVersion: string): boolean {
    if (!javaVersion || !miVersion) {
        return false;
    }
    const compatibleJavaVersion = javaVersionCompatibilityMap[miVersion];
    if (!compatibleJavaVersion) {
        return false;
    }
    const lowestSupportedVersion = compatibleJavaVersion.supportedRange.min;
    const highestSupportedVersion = compatibleJavaVersion.supportedRange.max;
    return isSupportedJavaVersionForLS(javaVersion)
        && compareVersions(javaVersion, lowestSupportedVersion) >= 0
        && compareVersions(javaVersion, highestSupportedVersion) <= 0;
}

function isCompatibleMIVersion(runtimeVersion: string, projectVersion: string): boolean {
    if (!projectVersion || !runtimeVersion) {
        return false;
    }
    return compareVersions(runtimeVersion, projectVersion) >= 0; // lower mi version not compatible
}

function isMIInstalledAtPath(miPath: string): boolean {
    const miExecutable = process.platform === 'win32' ? 'micro-integrator.bat' : 'micro-integrator.sh';
    return fs.existsSync(path.join(miPath, 'bin', miExecutable));
}
export async function setPathsInWorkSpace(request: SetPathRequest): Promise<PathDetailsResponse> {
    const projectMIVersion = await getMIVersionFromPom(request.projectUri);

    let response: PathDetailsResponse = { status: 'not-valid' };
    if (projectMIVersion) {
        const config = vscode.workspace.getConfiguration('MI', vscode.Uri.file(request.projectUri));
        if (request.type === 'JAVA') {
            const validJavaHome = verifyJavaHomePath(request.path);
            if (validJavaHome) {
                const javaVersion = getJavaVersion(path.join(validJavaHome, 'bin'));
                const compatibleJavaVersion = javaVersionCompatibilityMap[projectMIVersion];
                if (compatibleJavaVersion && javaVersion && compatibleJavaVersion.recommended.includes(javaVersion)) { 
                    response = { status: "valid", path: validJavaHome, version: javaVersion };
                } else if (javaVersion && isCompatibleJavaVersionForMI(javaVersion, projectMIVersion)) {
                    response = { status: "mismatch", path: validJavaHome, version: javaVersion! };
                }
            }
            if (response.status !== 'not-valid') {
                await config.update(SELECTED_JAVA_HOME, validJavaHome, vscode.ConfigurationTarget.WorkspaceFolder);
                await extension.context.globalState.update(SELECTED_JAVA_HOME, validJavaHome);

            } else {
                vscode.window.showErrorMessage('Invalid Java Home path or Unsupported version. Please set a valid Java Home path. ');
            }
        }
        else if (request.type === 'MI') {
            const validServerPath = verifyMIPath(request.path);
            if (validServerPath) {
                const runtimeVersion = getMIVersion(validServerPath);
                if (projectMIVersion === runtimeVersion) {
                    response = { status: "valid", path: validServerPath, version: runtimeVersion };
                } else if (runtimeVersion && compareVersions(runtimeVersion, projectMIVersion) >= 0) {
                    response = { status: "mismatch", path: validServerPath, version: runtimeVersion! };
                }
            }
            if (response.status !== 'not-valid') {
                await config.update(SELECTED_SERVER_PATH, validServerPath, vscode.ConfigurationTarget.WorkspaceFolder);
                await extension.context.globalState.update(SELECTED_SERVER_PATH, validServerPath);
                await config.update('suppressServerUpdateNotification', true, vscode.ConfigurationTarget.WorkspaceFolder);
            } else {
                vscode.window.showErrorMessage('Invalid WSO2 Integrator: MI path or Unsupported version. Please set a valid WSO2 Integrator: MI path');
            }

        }
    }
    return response;
}

async function getJavaAndMIPathsFromWorkspace(projectUri: string, projectMiVersion: string): Promise<SetupDetails> {
    const compatibleJavaVersion = javaVersionCompatibilityMap[projectMiVersion];
    const highestSupportedJavaVersion = compatibleJavaVersion && compatibleJavaVersion.supportedRange.max;
    const response: SetupDetails = {
        javaDetails: { status: 'not-valid', version: highestSupportedJavaVersion },
        miDetails: { status: 'not-valid', version: projectMiVersion }
    };
    if (projectMiVersion) {
        const config = vscode.workspace.getConfiguration('MI', vscode.Uri.file(projectUri));

        const javaHome = config.get<string>(SELECTED_JAVA_HOME);
        const validJavaHome = javaHome && verifyJavaHomePath(javaHome) ||
            getJavaFromGlobalOrEnv(projectMiVersion) ||
            getJavaHomeForMIVersionFromCache(projectMiVersion);
        if (validJavaHome) {
            const javaVersion = getJavaVersion(path.join(validJavaHome, 'bin'));
            if (compatibleJavaVersion && javaVersion && compatibleJavaVersion.recommended.includes(javaVersion)) {
                response.javaDetails = { status: "valid", path: validJavaHome, version: javaVersion };
            } else if (javaVersion && isCompatibleJavaVersionForMI(javaVersion, projectMiVersion)) {
                response.javaDetails = { status: "mismatch", path: validJavaHome, version: javaVersion! };
            }
        }
        const serverPath = config.get<string>(SELECTED_SERVER_PATH);
        const validServerPath = serverPath && verifyMIPath(serverPath) ||
            getMIFromGlobal(projectMiVersion) ||
            getLatestMIPathFromCache(projectMiVersion)?.path;

        if (validServerPath) {
            const miVersion = getMIVersion(validServerPath);
            if (projectMiVersion === miVersion) {
                let status: "valid" | "valid-not-updated" | "mismatch" | "not-valid" = "valid";
                if (miVersion === "4.4.0") {
                    const isUpdatedPack = await isMIUpToDate();
                    status = isUpdatedPack ? "valid" : "valid-not-updated";
                }
                response.miDetails = { status: status, path: validServerPath, version: miVersion };
            } else if (miVersion && isCompatibleMIVersion(miVersion, projectMiVersion)) {
                response.miDetails = { status: "mismatch", path: validServerPath, version: miVersion! };
            }
        }
    }

    return response;
}

export async function checkSynapseCoreDependencyVersion(projectUri: string): Promise<void> {
    try {
        const visualizerRpcManager = new MiVisualizerRpcManager(projectUri);
        const projectDetails = await visualizerRpcManager.getProjectDetails();
        const runtimeVersion = projectDetails?.primaryDetails?.runtimeVersion?.value;
        const requiredVersion = runtimeVersion ? synapseCoreVersionMap[runtimeVersion] : undefined;
        if (!requiredVersion) {
            return;
        }
        const synapseCoreDependency = (projectDetails?.dependencies?.otherDependencies ?? []).find(
            (dependency: DependencyDetails) =>
                dependency.groupId === 'org.apache.synapse' && dependency.artifact === 'synapse-core');
        if (!synapseCoreDependency?.version || synapseCoreDependency.version === requiredVersion) {
            return;
        }
        const updateOption = 'Update Version';
        const selection = await vscode.window.showWarningMessage(
            `Runtime ${runtimeVersion} requires synapse-core version ${requiredVersion}.\n\n` +
            `Do you want to update the synapse-core dependency version to ${requiredVersion}?`,
            { modal: true },
            updateOption
        );
        if (selection !== updateOption) {
            vscode.window.showWarningMessage(
                `The project may not build or work as expected with synapse-core ${synapseCoreDependency.version} on runtime ${runtimeVersion}.`);
            return;
        }
        await visualizerRpcManager.updateDependenciesFromOverview({
            dependencies: [{ ...synapseCoreDependency, version: requiredVersion }]
        });
        vscode.window.showInformationMessage(`synapse-core dependency version updated to ${requiredVersion}.`);
    } catch (error) {
        console.error('Error while verifying the synapse-core dependency version:', error);
    }
}

export async function updatePomForClassMediator(projectUri: string): Promise<void> {
    const pomFiles = await vscode.workspace.findFiles(
        new vscode.RelativePattern(projectUri, 'pom.xml'),
        '**/node_modules/**',
        1
    );
    if (pomFiles.length === 0) {
        throw new Error('pom.xml not found in the specified project.');
    }
    const pomContent = await vscode.workspace.openTextDocument(pomFiles[0]);
    const originalXml = pomContent.getText();

    const parser = new XMLParser({
        ignoreAttributes: false,
        preserveOrder: true
    });
    const parsedXml = parser.parse(originalXml);

    const runtimeVersion = await getMIVersionFromPom(projectUri);
    applyClassMediatorPomChanges(parsedXml, runtimeVersion ?? undefined);

    const builder = new XMLBuilder({
        ignoreAttributes: false,
        format: true,
        preserveOrder: true,
        commentPropName: "#comment",
        indentBy: "    "
    });

    const updatedXml = builder.build(parsedXml);

    await fs.promises.writeFile(pomFiles[0].fsPath, updatedXml);
}

export async function updateRuntimeVersionsInPom(version: string): Promise<void> {
    const pomFiles = await vscode.workspace.findFiles('pom.xml', '**/node_modules/**', 1);
    if (pomFiles.length === 0) {
        throw new Error('pom.xml not found.');
    }
    const pomContent = await vscode.workspace.openTextDocument(pomFiles[0]);
    const originalXml = pomContent.getText();

    const parser = new XMLParser({
        ignoreAttributes: false,
        preserveOrder: true,
        commentPropName: "#comment"
    });
    const parsedXml = parser.parse(originalXml);

    createTagIfNotFound(parsedXml, "project.properties");
    updatePomXml(parsedXml, "project.properties.{project.runtime.version}", version);
    updatePomXml(parsedXml, "project.properties.{car.plugin.version}", LATEST_CAR_PLUGIN_VERSION);
    updatePomXml(parsedXml, "project.properties.{dockerfile.base.image}", "wso2/wso2mi:${project.runtime.version}");
    updatePomXml(parsedXml, "project.profiles.profile.build.plugins.plugin[artifactId=vscode-car-plugin].version", "${car.plugin.version}");
    updatePomXml(parsedXml, "project.profiles.profile.build.plugins.plugin[artifactId=mi-container-config-mapper].executions.execution[id=config-mapper-parser].configuration.miVersion", "${project.runtime.version}");

    const builder = new XMLBuilder({
        ignoreAttributes: false,
        format: true,
        preserveOrder: true,
        commentPropName: "#comment",
        indentBy: "    "
    });

    const updatedXml = builder.build(parsedXml);

    await fs.promises.writeFile(pomFiles[0].fsPath, updatedXml);
}

function createTagIfNotFound(parsedXml: any[], path: string) {
    const pathParts = path.split('.');
    let currentNode = parsedXml;
    let parentNode = null as any;

    for (const part of pathParts) {
        if (Array.isArray(currentNode)) {
            // If currentNode is an array, find the first object with the property
            const foundNode = currentNode.find((node: any) => node[part]);
            if (foundNode) {
                parentNode = currentNode;
                currentNode = foundNode[part];
            } else {
                // Create a new object and push it to the array
                const newNode = { [part]: [] };
                currentNode.push(newNode);
                parentNode = currentNode;
                currentNode = newNode[part];
            }
        }
    }
}

/**
 * Updates values in a parsed XML object using path notation
 * 
 * @param parsedXml - The parsed XML object (array-based structure from XMLParser with preserveOrder:true)
 * @param path - Path with special notation:
 *   - Regular nested elements: "project.properties"
 *   - Properties with dots in name: "project.properties.{project.runtime.version}"
 *   - Conditional selection: "plugin[artifactId=vscode-car-plugin]"
 * @param value - The new value to set
 * @param createIfNotFound - Whether to create the last node if not found (default: true)
 */
function updatePomXml(parsedXml: any[], path: string, value: string, createIfNotFound = true): void {
    // Parse the path parts, handling the special curly brace syntax for properties with dots
    const pathParts = extractPathParts();

    traverseWithPath(parsedXml, 0);

    function extractPathParts() {
        const pathParts = [] as any[];
        let currentPart = '';
        let inCurlyBraces = false;

        // Parse the path, handling the curly brace notation
        for (let i = 0; i < path.length; i++) {
            const char = path[i];

            if (char === '{' && !inCurlyBraces) {
                // Start of curly brace section
                inCurlyBraces = true;
                if (currentPart) {
                    pathParts.push(currentPart);
                    currentPart = '';
                }
            } else if (char === '}' && inCurlyBraces) {
                // End of curly brace section
                inCurlyBraces = false;
                pathParts.push(currentPart);
                currentPart = '';
            } else if (char === '.' && !inCurlyBraces) {
                // Path separator (only outside curly braces)
                if (currentPart) {
                    pathParts.push(currentPart);
                    currentPart = '';
                }
            } else {
                // Regular character
                currentPart += char;
            }
        }

        // Add the last part if there is one
        if (currentPart) {
            pathParts.push(currentPart);
        }
        return pathParts;
    }

    function traverseWithPath(currentNodes: any[], currentPathIndex: number): void {
        if (currentPathIndex >= pathParts.length) {
            return;
        }
        const currentPathPart = pathParts[currentPathIndex];

        // For the last path part, update the value
        if (currentPathIndex === pathParts.length - 1 && currentPathPart) {
            let updated = false;
            for (const node of currentNodes) {
                if (Array.isArray(node[currentPathPart])) {
                    if (node[currentPathPart].length > 0) {
                        node[currentPathPart][0]["#text"] = value;
                    } else {
                        node[currentPathPart].push({ "#text": value });
                    }
                    updated = true;
                }
            }
            // If node not found, add it
            if (createIfNotFound && !updated) {
                const newNode = { [currentPathPart]: [{ "#text": value }] };
                currentNodes.push(newNode);
            }
        } else {
            const conditionMatch = currentPathPart.match(/^(.+)\[(.+)=(.+)\]$/);
            if (conditionMatch) {
                const [_, elementName, conditionProp, conditionValue] = conditionMatch;
                // Find all nodes with this element name that match the condition
                for (const node of currentNodes) {
                    if (Array.isArray(node[elementName])) {
                        for (const element of node[elementName]) {
                            if (typeof element[conditionProp] === 'object' &&
                                element[conditionProp][0]?.["#text"] === conditionValue) {
                                traverseWithPath(node[elementName], currentPathIndex + 1);
                            }
                        }
                    }
                }
            } else {
                for (const node of currentNodes) {
                    if (Array.isArray(node[currentPathPart])) {
                        traverseWithPath(node[currentPathPart], currentPathIndex + 1);
                    }
                }
            }
        }
    }
}

function getJavaFromGlobalOrEnv(miVersion: string): string | undefined {
    const defaultJavaHome = extension.context.globalState.get<string>(SELECTED_JAVA_HOME);
    if (defaultJavaHome) {
        const defaultJavaVersion = getJavaVersion(path.join(defaultJavaHome, 'bin')) ?? '';
        if (isCompatibleJavaVersionForMI(defaultJavaVersion, miVersion)) {
            return defaultJavaHome;
        }
    }
    const environmentJavaHome = process.env.JAVA_HOME;
    if (environmentJavaHome) {
        const environmentJavaVersion = getJavaVersion(path.join(environmentJavaHome, 'bin')) ?? '';
        if (isCompatibleJavaVersionForMI(environmentJavaVersion, miVersion)) {
            return environmentJavaHome;
        }
    }
}

function getJavaHomeForMIVersionFromCache(miVersion: string): string | null {

    const javaCachedPath = path.join(CACHED_FOLDER, 'java');
    if (fs.existsSync(javaCachedPath)) {
        const javaFolders = fs.readdirSync(javaCachedPath, { withFileTypes: true });
        for (const folder of javaFolders) {
            if (folder.isDirectory()) {
                const javaHomePath = process.platform === 'darwin'
                    ? path.join(javaCachedPath, folder.name, 'Contents', 'Home')
                    : path.join(javaCachedPath, folder.name);
                const javaVersion = getJavaVersion(path.join(javaHomePath, 'bin'));
                if (javaVersion && isRecommendedJavaVersionForMI(javaVersion, miVersion)) {
                    return javaHomePath;
                }
            }
        }
    }
    return null;
}

function getMIFromGlobal(miVersion: string): string | undefined {
    const defaultServerPath: string | undefined = extension.context.globalState.get(SELECTED_SERVER_PATH);
    if (defaultServerPath && isMIInstalledAtPath(defaultServerPath)) {
        const defaultServerMIVersion = getMIVersion(defaultServerPath);
        if (defaultServerMIVersion && compareVersions(defaultServerMIVersion, miVersion) == 0) {
            return defaultServerPath;
        }
    }
}


function setupConfigFiles(projectUri: string): void {
    const envFilePath = path.join(projectUri, '.env');
    const targetFolder = path.join(projectUri, 'src', 'main', 'wso2mi', 'resources', 'conf');
    const configFilePath = path.join(targetFolder, 'config.properties');
    if (!fs.existsSync(targetFolder)) {
        fs.mkdirSync(targetFolder, { recursive: true });
    }
    if (!fs.existsSync(configFilePath)) {
        fs.writeFileSync(configFilePath, '', 'utf8');
    }
    if (!fs.existsSync(envFilePath)) {
        fs.writeFileSync(envFilePath, '', 'utf8');
    }
}

export function getProjectJavaVersion(projectUri: string): string | null {
    const config = vscode.workspace.getConfiguration('MI', vscode.Uri.file(projectUri));
    const javaHome = config.get<string>(SELECTED_JAVA_HOME);
    if (!javaHome) {
        return null;
    }
    return getJavaVersion(path.join(javaHome, 'bin'));
}

export function getJavaHomeFromConfig(projectUri: string): string | undefined {
    const config = vscode.workspace.getConfiguration('MI', vscode.Uri.file(projectUri));
    const currentJavaHome = config.get<string>(SELECTED_JAVA_HOME);

    const projectName = path.basename(projectUri);

    if (currentJavaHome) {
        if (!isJavaHomePathValid(currentJavaHome)) {
            vscode.window
                .showErrorMessage(
                    'Invalid Java Home path. Please set a valid Java Home path and run the command again.',
                    'Change Java Home'
                )
                .then((selection) => {
                    if (selection) {
                        vscode.commands.executeCommand(COMMANDS.CHANGE_JAVA_HOME);
                    }
                });
        }
    } else {
        vscode.window
            .showErrorMessage(
                `Java Home path is not set for the project: ${projectName}. Please set a valid Java Home path and run the command again.`,
                'Set Java Home'
            )
            .then((selection) => {
                if (selection) {
                    vscode.commands.executeCommand(COMMANDS.CHANGE_JAVA_HOME);
                }
            });
    }
    return currentJavaHome;

    function isJavaHomePathValid(javaHome: string): boolean {
        const javaExecutable = path.join(javaHome, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
        return fs.existsSync(javaExecutable);
    }
}

export function getServerPathFromConfig(projectUri: string): string | undefined {
    const config = vscode.workspace.getConfiguration('MI', vscode.Uri.file(projectUri));
    const currentServerPath = config.get<string>(SELECTED_SERVER_PATH);
    return currentServerPath;
}

export function getDefaultProjectPath(): string {
    return path.join(os.homedir(), 'wso2mi', 'Projects');
}

export async function buildBallerinaModule(projectPath: string) {
    const MIN_REQUIRED_UPDATE = 13;

    // Try the bundled Ballerina distribution first when running inside the WSO2 Integrator IDE.
    if (isWso2IntegratorRuntime()) {
        const wiBalHome = process.env.WSO2_INTEGRATOR_BALLERINA_HOME;
        if (wiBalHome) {
            const balExecutable = process.platform === 'win32' ? 'bal.bat' : 'bal';
            const balBin = path.join(wiBalHome, 'bin', balExecutable);
            if (fs.existsSync(balBin)) {
                console.log('Attempting to use bundled Ballerina distribution at:', balBin);
                try {
                    await runBallerinaBuildsWithProgress(projectPath, false, wiBalHome);
                    return;
                } catch {
                    // Fall through to the standard resolution below.
                }
            }
        }
    }

    const isBallerinaInstalled = await isBallerinaAvailableGlobally();
    const isLocalBallerina = fs.existsSync(path.join(os.homedir(), '.ballerina', 'ballerina-home', 'bin', process.platform === 'win32' ? 'bal.bat' : 'bal'));

    if (isBallerinaInstalled || isLocalBallerina) {
        const updateNumber = await getBallerinaVersion(isBallerinaInstalled);

        if (updateNumber !== null && updateNumber < MIN_REQUIRED_UPDATE) {
            const selection = await vscode.window.showWarningMessage(
                `Ballerina Swan Lake Update ${updateNumber} is installed, but Update ${MIN_REQUIRED_UPDATE} or higher is required. Would you like to update Ballerina now?`,
                { modal: true },
                'Update'
            );

            if (selection !== 'Update') {
                vscode.window.showErrorMessage(`Ballerina Update ${MIN_REQUIRED_UPDATE} or higher is required. Build process stopped.`);
                return;
            }

            let updateSucceeded = false;
            await vscode.window.withProgress(
                { location: vscode.ProgressLocation.Notification, title: 'Updating Ballerina...', cancellable: false },
                async () => {
                    updateSucceeded = await updateBallerinaDistribution(isBallerinaInstalled);
                }
            );

            if (!updateSucceeded) {
                vscode.window.showErrorMessage('Failed to update Ballerina. Please update manually and try again.');
                return;
            }
        }

        await runBallerinaBuildsWithProgress(projectPath, isBallerinaInstalled);
    } else {
        await downloadAndInstallBallerina();
    }
}

async function runBallerinaBuildsWithProgress(projectPath: string, isBallerinaInstalled: boolean = false, inbuiltBalHome?: string) {
    await vscode.window.withProgress(
        {
            location: vscode.ProgressLocation.Notification,
            title: "Running Ballerina Build",
            cancellable: false,
        },
        async (progress, token) => await new Promise<void>((resolve, reject) => {
            progress.report({ increment: 10, message: "Pull dependencies..." });
            
            // Handle paths for different OS
            const isWindows = process.platform === 'win32';
            console.debug('[Ballerina Build] OS Platform:', process.platform);

            // Use inbuilt ballerina home if provided (WI runtime), otherwise fall back to the local installation.
            const balHome = path.normalize(path.join(inbuiltBalHome ?? path.join(os.homedir(), '.ballerina', 'ballerina-home'), 'bin'));
            console.debug('[Ballerina Build] Ballerina Home:', balHome);
            
            // Use appropriate executable for the platform
            const balExecutable = isWindows ? 'bal.bat' : 'bal';
            const balCommand = path.join(balHome, balExecutable);
            console.debug('[Ballerina Build] Ballerina Command Path:', balCommand);

            // Check if Ballerina executable exists
            if (!(isBallerinaInstalled || fs.existsSync(balCommand))) {
                console.debug('[Ballerina Build] Error: Ballerina executable not found at:', balCommand);
                vscode.window.showErrorMessage(`Ballerina executable not found at: ${balCommand}`);
                reject(new Error('Ballerina executable not found'));
                return;
            }

            // Escape the bal path so the shell treats it as a literal (handles spaces and metacharacters).
            // The project path is passed raw; runCommand escapes it when building the cd prefix.
            const quotedBalCommand = escapeShellArg(balCommand);
            console.debug('[Ballerina Build] Quoted Bal Command:', quotedBalCommand);

            // Use global bal if installed, otherwise use local installation
            const pullCommand = isBallerinaInstalled
                ? (isWindows ? 'bal.bat tool pull migen' : 'bal tool pull migen')
                : `${quotedBalCommand} tool pull migen`;

            console.debug('[Ballerina Build] Command to execute:', pullCommand);
            console.debug('[Ballerina Build] Working directory:', projectPath);
            console.debug('[Ballerina Build] Using global installation:', isBallerinaInstalled);

            // Verify project path exists before running command
            if (!fs.existsSync(projectPath)) {
                console.debug('[Ballerina Build] Error: Project path does not exist:', projectPath);
                vscode.window.showErrorMessage(`Project path does not exist: ${projectPath}`);
                reject(new Error('Invalid project path'));
                return;
            }

            runCommand(pullCommand, projectPath, onData, onError, buildModule);
            let isModuleAlreadyInstalled = false, commandFailed = false;

            function onData(data: string) {
                console.debug('[Ballerina Build] Command output:', data.trim());
                if (data.includes("is already available locally")) {
                    console.debug('[Ballerina Build] Module is already installed');
                    isModuleAlreadyInstalled = true;
                }
            }

            async function onError(data: any) {
                if (data) {
                    // Convert data to string with simplified logic
                    const errorMessage: string = data?.toString?.() ?? String(data);

                    // Ignore Java logging warnings written to stderr (e.g. StAX dialect warnings)
                    if (/^\w{3} \d{1,2}, \d{4}.*\n?WARNING:/m.test(errorMessage) ||
                        /^WARNING:/m.test(errorMessage) ||
                        errorMessage.trim() === '') {
                        console.debug('[Ballerina Build] Ignoring stderr warning:', errorMessage.trim());
                        return;
                    }

                    console.debug('[Ballerina Build] Error encountered:', errorMessage);
                    const commonErrors = [
                        "spawn bal ENOENT",
                        "The system cannot find the path specified",
                        "'bal' is not recognized",
                        "'bal.bat' is not recognized",
                        "bal.bat' is not recognized",
                        "Cannot find module",
                        "command not found",
                        "Error: EPERM: operation not permitted",
                        "Error: EACCES: permission denied",
                        "The process cannot access the file because it is being used by another process"
                    ];

                    if (commonErrors.some(error => errorMessage.toLowerCase().includes(error.toLowerCase()))) {
                        console.debug('[Ballerina Build] Common error detected:', errorMessage);
                        if (errorMessage.includes('EPERM') || errorMessage.includes('EACCES')) {
                            vscode.window.showErrorMessage("Permission error. Please run VS Code with administrator privileges.");
                        } else {
                            await downloadAndInstallBallerina();
                        }
                    } else {
                        console.error('[Ballerina Build] Unexpected error:', errorMessage);
                        vscode.window.showErrorMessage(`Error: ${errorMessage}`);
                    }
                    commandFailed = true;
                }
            }

            function buildModule() {
                if (!isModuleAlreadyInstalled && commandFailed) {
                    reject();
                    return;
                }
                commandFailed = false;
                progress.report({ increment: 40, message: "Generating module..." });

                if (!ballerinaOutputChannel) {
                    ballerinaOutputChannel = vscode.window.createOutputChannel('Ballerina Module Builder');
                }
                ballerinaOutputChannel.clear();
                try {
                    const isWindows = process.platform === 'win32';
                    const moduleGenCommand = isBallerinaInstalled
                        ? (isWindows ? 'bal.bat migen module' : 'bal migen module')
                        : `${escapeShellArg(path.join(balHome, isWindows ? 'bal.bat' : 'bal'))} migen module`;

                    console.debug('Running module gen command:', moduleGenCommand, 'in directory:', projectPath);
                    runBasicCommand(moduleGenCommand, projectPath,
                        onData, onError, onComplete, ballerinaOutputChannel
                    );
                } catch (error) {
                    console.error('[Ballerina Build] Failed to run module generation command:', error);
                    vscode.window.showErrorMessage(`Failed to run Ballerina module generation: ${error instanceof Error ? error.message : error}`);
                    reject(error);
                    return;
                }

                async function onComplete() {
                    try {
                        if (commandFailed) {
                            reject();
                            return;
                        }
                        progress.report({ increment: 40, message: "Copying Ballerina module..." });
                        
                        // Check if build generated the module files
                        const buildOutput = path.join(projectPath, 'target');
                        if (!fs.existsSync(buildOutput)) {
                            console.debug('[Ballerina Build] Build output directory not found:', buildOutput);
                            reject();
                            return vscode.window.showErrorMessage("Ballerina module build process failed - no output generated.");
                        }

                        console.debug('[Ballerina Build] Reading module configuration');
                        const tomlPath = path.join(projectPath, "Ballerina.toml");
                        if (!fs.existsSync(tomlPath)) {
                            console.debug('[Ballerina Build] Error: Ballerina.toml not found at:', tomlPath);
                            reject();
                            return vscode.window.showErrorMessage("Ballerina.toml not found in project directory");
                        }

                        const tomlContent = fs.readFileSync(tomlPath, 'utf8');
                        const nameMatch = tomlContent.match(/name\s*=\s*"([^"]+)"/);
                        const versionMatch = tomlContent.match(/version\s*=\s*"([^"]+)"/);
                        
                        if (!nameMatch || !versionMatch) {
                            console.debug('[Ballerina Build] Error: Invalid Ballerina.toml content. Name or version not found');
                            reject();
                            return vscode.window.showErrorMessage("Invalid Ballerina.toml content");
                        }

                        const name = nameMatch[1];
                        const version = versionMatch[1];
                        console.debug('[Ballerina Build] Module name:', name, 'version:', version);

                        const zipName = name + "-connector-" + version + ".zip";
                        const zipPath = path.join(projectPath, "target", "mi", zipName);
                        console.debug('[Ballerina Build] Generated zip path:', zipPath);

                        const projectUri = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(projectPath))?.uri?.fsPath;
                        if (!projectUri) {
                            reject();
                            return vscode.window.showErrorMessage("Could not find the workspace folder");
                        }
                        const copyTo = path.join(projectUri, 'src', 'main', 'wso2mi', 'resources', 'connectors', zipName);
                        if (fs.existsSync(copyTo)) {
                            await fs.promises.rm(copyTo, { force: true });

                            // TODO: Remove this after fixing the issue from LS side
                            // https://github.com/wso2/mi-vscode/issues/952
                            await new Promise((resolve) => setTimeout(resolve, 1000));
                        }
                        if (!fs.existsSync(zipPath)) {
                            reject();
                            return vscode.window.showErrorMessage(`Ballerina module build failed - output zip not found at ${zipPath}.`);
                        }
                        await fs.promises.copyFile(zipPath, copyTo);
                        fs.rmSync(path.join(projectPath, 'target'), { recursive: true, force: true });

                        progress.report({ increment: 10, message: "Completed Ballerina module build." });
                        vscode.window.showInformationMessage("Ballerina module build successful");
                        resolve();
                    } catch (error) {
                        if (error instanceof Error) {
                            onError(error.message);
                        } else {
                            onError(String(error));
                        }
                        reject();
                    }
                }
            }
        })
    );
}


function getBallerinaOsSuffix(): string {
    const platform = os.platform();
    const arch = os.arch();
    if (platform === 'darwin') {
        return arch === 'arm64' ? 'macos-arm' : 'macos';
    } else if (platform === 'linux') {
        return arch === 'arm64' ? 'linux-arm' : 'linux';
    } else if (platform === 'win32') {
        return 'windows';
    }
    throw new Error(`Unsupported platform: ${platform} (${arch})`);
}

async function downloadAndInstallBallerina() {
    const osSuffix = getBallerinaOsSuffix();
    const ballerinaZipName = `ballerina-${BALLERINA_VERSION}-swan-lake-${osSuffix}.zip`;
    const ballerinaDownloadUrl = `${BALLERINA_DIST_BASE_URL}/v${BALLERINA_VERSION}/${ballerinaZipName}`;
    const ballerinaDir = path.join(os.homedir(), '.ballerina');
    const ballerinaZipPath = path.join(ballerinaDir, ballerinaZipName);
    const ballerinaHomePath = path.join(ballerinaDir, 'ballerina-home');

    const selection = await vscode.window.showInformationMessage(
        'Ballerina distribution is required to build the Ballerina module. Would you like to download and install Ballerina now?',
        { modal: true },
        'Download Now'
    );

    if (selection !== 'Download Now') {
        return;
    }

    try {
        if (!fs.existsSync(ballerinaDir)) {
            fs.mkdirSync(ballerinaDir, { recursive: true });
        }
        await downloadWithProgress('', ballerinaDownloadUrl, ballerinaZipPath, 'Downloading Ballerina');

        if (!fs.existsSync(ballerinaZipPath)) {
            vscode.window.showErrorMessage('Failed to download Ballerina. Please try again.');
            return;
        }

        const beforeExtraction = new Set(fs.readdirSync(ballerinaDir));
        await extractWithProgress(ballerinaZipPath, ballerinaDir, 'Extracting Ballerina');

        const extractedEntry = fs.readdirSync(ballerinaDir).find(entry => {
            if (beforeExtraction.has(entry)) {
                return false;
            }
            return fs.statSync(path.join(ballerinaDir, entry)).isDirectory();
        });

        if (!extractedEntry) {
            vscode.window.showErrorMessage('Failed to locate extracted Ballerina distribution.');
            return;
        }

        if (fs.existsSync(ballerinaHomePath)) {
            fs.rmSync(ballerinaHomePath, { recursive: true, force: true });
        }
        fs.renameSync(path.join(ballerinaDir, extractedEntry), ballerinaHomePath);

        if (process.platform !== 'win32') {
            child_process.spawnSync('chmod', ['-R', '+x', path.join(ballerinaHomePath, 'bin')]);
            if (process.platform === 'darwin') {
                child_process.spawnSync('xattr', ['-dr', 'com.apple.quarantine', ballerinaHomePath]);
            }
        }

        fs.rmSync(ballerinaZipPath, { force: true });
        vscode.window.showInformationMessage(
            'Ballerina has been installed successfully. Please retrigger the build to continue.'
        );
    } catch (error) {
        vscode.window.showErrorMessage(`Failed to install Ballerina: ${error instanceof Error ? error.message : String(error)}`);
    }
}

async function isBallerinaAvailableGlobally(): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
        const proc = child_process.spawn("bal version", [], { shell: true });
        proc.on("error", () => resolve(false));
        proc.on("exit", (code) => resolve(code === 0));
    });
}

// Returns the Swan Lake update number (e.g. 13 for version 2201.13.x), or null if it cannot be determined.
async function getBallerinaVersion(isBallerinaInstalledGlobally: boolean): Promise<number | null> {
    return new Promise<number | null>((resolve) => {
        const isWindows = process.platform === 'win32';
        let command: string;

        if (isBallerinaInstalledGlobally) {
            command = isWindows ? 'bal.bat version' : 'bal version';
        } else {
            const balHome = path.normalize(path.join(os.homedir(), '.ballerina', 'ballerina-home', 'bin'));
            const balExecutable = isWindows ? 'bal.bat' : 'bal';
            const balCommand = path.join(balHome, balExecutable);
            try {
                command = `${escapeShellArg(balCommand)} version`;
            } catch (error) {
                console.error('[Ballerina] Cannot build version command:', error);
                resolve(null);
                return;
            }
        }

        const proc = child_process.spawn(command, [], { shell: true });
        let output = '';
        proc.stdout?.on('data', (data: Buffer) => { output += data.toString(); });
        proc.on('error', () => resolve(null));
        proc.on('close', () => {
            // Matches version strings like "Ballerina 2201.13.0 (Swan Lake Update 13)"
            const match = output.match(/Ballerina\s+2201\.(\d+)\.\d+/);
            resolve(match ? parseInt(match[1], 10) : null);
        });
    });
}

async function updateBallerinaDistribution(isBallerinaInstalledGlobally: boolean): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
        const isWindows = process.platform === 'win32';
        let command: string;

        if (isBallerinaInstalledGlobally) {
            command = isWindows ? 'bal.bat dist update' : 'bal dist update';
        } else {
            const balHome = path.normalize(path.join(os.homedir(), '.ballerina', 'ballerina-home', 'bin'));
            const balExecutable = isWindows ? 'bal.bat' : 'bal';
            const balCommand = path.join(balHome, balExecutable);
            try {
                command = `${escapeShellArg(balCommand)} dist update`;
            } catch (error) {
                console.error('[Ballerina] Cannot build dist update command:', error);
                resolve(false);
                return;
            }
        }

        const proc = child_process.spawn(command, [], { shell: true });
        proc.on('error', () => resolve(false));
        proc.on('close', (code) => resolve(code === 0));
    });
}

async function fetchLatestMIVersion(miVersion: string): Promise<string> {
    try {
        const response = await axios.get(miUpdateVersionCheckUrl);
        const versions = response.data;
        return versions[miVersion] || '';
    } catch (error) {
        console.error('Error fetching MI update version:', error);
        return '';
    }
}

function getCurrentUpdateVersion(miPath: string): string {
    const updateConfigPath = path.join(miPath, 'updates', 'config.json');
    if (fs.existsSync(updateConfigPath)) {
        const configContent = fs.readFileSync(updateConfigPath, 'utf8');
        const updateConfig = JSON.parse(configContent);
        return updateConfig["update-level"] || '0';
    }
    return '0';
}

export async function isServerUpdateRequested(projectUri: string): Promise<boolean> {
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (workspaceFolder) {
        const config = vscode.workspace.getConfiguration('MI', workspaceFolder.uri);
        const isUpdatedDisabled = config.get<boolean>('suppressServerUpdateNotification');
        if (isUpdatedDisabled) {
            return false;
        }
        const currentServerPath = config.get<string>(SELECTED_SERVER_PATH);
        if (currentServerPath) {
            const currentMIVersion = getMIVersion(currentServerPath);
            if (currentMIVersion) {
                const latestUpdateVersion = await fetchLatestMIVersion(currentMIVersion);
                const currentUpdateVersion = getCurrentUpdateVersion(currentServerPath);
                if (latestUpdateVersion && compareVersions(latestUpdateVersion, currentUpdateVersion) > 0) {
                    const cachedMIPath = getLatestMIPathFromCache(currentMIVersion);
                    if (cachedMIPath && cachedMIPath.version === latestUpdateVersion) {
                        const changeOption = 'Switch to Updated Version';
                        const cancelOption = 'Keep Current Version';
                        const selection = await vscode.window.showInformationMessage(
                            'A newer version of the WSO2 Integrator: MI is available locally. Would you like to switch to it?',
                            { modal: true },
                            "Yes",
                            "No, Don't Ask Again"
                        );
                        if (selection === "Yes") {
                            setPathsInWorkSpace({ projectUri: projectUri, type: 'MI', path: cachedMIPath.path });
                        } else if (selection === "No, Don't Ask Again") {
                            const config = vscode.workspace.getConfiguration('MI', workspaceFolder.uri);
                            config.update('suppressServerUpdateNotification', true, vscode.ConfigurationTarget.WorkspaceFolder);
                        }
                    } else {
                        const selection = await vscode.window.showInformationMessage(
                            'A new version of the WSO2 Integrator: MI is available. Would you like to update now?',
                            { modal: true },
                            "Yes",
                            "No, Don't Ask Again"
                        );
                        if (selection === "Yes") {
                            return true;
                        } else if (selection === "No, Don't Ask Again") {
                            const config = vscode.workspace.getConfiguration('MI', workspaceFolder.uri);
                            config.update('suppressServerUpdateNotification', true, vscode.ConfigurationTarget.WorkspaceFolder);
                        }
                    }
                }
            }
        }
    }
    return false;
}

function getLatestMIPathFromCache(miVersion: string): { path: string, version: string } | null {
    const miCachePath = path.join(CACHED_FOLDER, 'micro-integrator');
    if (fs.existsSync(miCachePath)) {
        const miFolders = fs.readdirSync(miCachePath, { withFileTypes: true });
        let highestUpdateVersion = '0';
        let latestMIPath = '';
        for (const folder of miFolders) {
            if (folder.isDirectory()) {
                const miHomePath = path.join(miCachePath, folder.name);
                const miRuntimeVersion = getMIVersion(miHomePath);
                if (miRuntimeVersion && compareVersions(miVersion, miRuntimeVersion) === 0) {
                    const updateVersion = getCurrentUpdateVersion(miHomePath);
                    if (compareVersions(updateVersion, highestUpdateVersion) >= 0) {
                        highestUpdateVersion = updateVersion;
                        latestMIPath = miHomePath;
                    }
                }
            }
        }
        return latestMIPath ? { path: latestMIPath, version: highestUpdateVersion } : null;
    }
    return null;
}

function extractRootFolderFromZip(zipFilePath: string): string | null {
    try {
        const zipArchive = new AdmZip(zipFilePath);
        const zipEntries = zipArchive.getEntries();

        if (zipEntries.length === 0) {
            return null;
        }

        let rootFolderName: string | null = null;

        for (const entry of zipEntries) {
            const entryPath = entry.entryName;

            if (entryPath.includes('/')) {
                const pathParts = entryPath.split('/');
                const firstPathPart = pathParts[0];

                if (rootFolderName === null && firstPathPart) {
                    rootFolderName = firstPathPart;
                    break;
                }
            }
        }

        return rootFolderName;
    } catch (error) {
        console.error("Error reading zip file:", error);
        return null;
    }
}

async function updateMI(projectUri: string, miVersion: string, latestUpdateVersion: string): Promise<void> {
    try {
        const updateTempFolder = path.join(CACHED_FOLDER, '.mi-temp');
        if (!fs.existsSync(updateTempFolder)) {
            fs.mkdirSync(updateTempFolder, { recursive: true });
        }

        const miZipFileName = miDownloadUrls[miVersion].split('/').pop();
        const miZipPath = path.join(updateTempFolder, miZipFileName!);
        await downloadWithProgress(projectUri, miDownloadUrls[miVersion], miZipPath, 'Downloading WSO2 Integrator: MI Update');

        const miCachePath = path.join(CACHED_FOLDER, 'micro-integrator');
        const existingMIPath = getLatestMIPathFromCache(miVersion)?.path;
        const rootFolderName = extractRootFolderFromZip(miZipPath);
        if (existingMIPath) {
            const replaceOption = 'Replace existing runtime';
            const createNewOption = 'Install as a separate runtime';
            const selection = await vscode.window.showWarningMessage(
                'An existing WSO2 Integrator: MI runtime was found. Would you like to replace it or install as a separate runtime? Note: Replacing will remove all existing configurations and CApps in the server.',
                replaceOption,
                createNewOption
            );

            if (selection === replaceOption) {
                fs.rmSync(existingMIPath, { recursive: true, force: true });
                await extractWithProgress(miZipPath, miCachePath, 'Extracting WSO2 Integrator: MI Update');
                setPathsInWorkSpace({ projectUri, type: 'MI', path: path.join(miCachePath, rootFolderName!) });
            } else if (selection === createNewOption) {
                const newFolderName = `wso2mi-${miVersion}-update-${latestUpdateVersion}`;
                await extractWithProgress(miZipPath, updateTempFolder, 'Extracting WSO2 Integrator: MI Update');
                fs.renameSync(path.join(updateTempFolder, rootFolderName!), path.join(miCachePath, newFolderName));
                setPathsInWorkSpace({ projectUri, type: 'MI', path: path.join(miCachePath, newFolderName) });
            }
        } else {
            await extractWithProgress(miZipPath, miCachePath, 'Extracting WSO2 Integrator: MI Update');
            setPathsInWorkSpace({ projectUri, type: 'MI', path: path.join(miCachePath, rootFolderName!) });
        }
        fs.rmSync(updateTempFolder, { recursive: true, force: true });

        vscode.window.showInformationMessage('WSO2 Integrator: MI has been updated successfully.');
    } catch (error) {
        vscode.window.showErrorMessage(`Failed to update WSO2 Integrator: MI: ${error instanceof Error ? error.message : error}`);
    }
}

export async function updateCarPluginVersion(projectUri: string): Promise<void> {
    const config = vscode.workspace.getConfiguration("MI");
    const isUpdateCarPluginEnabled = config.get<boolean>('autoUpdateCarPlugin');
    if (!isUpdateCarPluginEnabled) {
        return;
    }
    const pomFiles = await vscode.workspace.findFiles(
        new vscode.RelativePattern(projectUri, 'pom.xml'),
        '**/node_modules/**',
        1
    );
    if (pomFiles.length === 0) {
        throw new Error('pom.xml not found in the specified project.');
    }
    const pomContent = await vscode.workspace.openTextDocument(pomFiles[0]);
    const result = await parseStringPromise(pomContent.getText(), { explicitArray: false, ignoreAttrs: true });
    const carPluginVersion = result.project.properties['car.plugin.version'];
    if (!carPluginVersion || carPluginVersion === LATEST_CAR_PLUGIN_VERSION) {
        return;
    }
    if(compareVersions(carPluginVersion, LATEST_CAR_PLUGIN_VERSION) < 0) {
        await updateRuntimeVersionsInPom(result.project.properties['project.runtime.version']);
    }
}

export function isConsolidatedProject(filePath: string): boolean {
    try {
        if (!filePath) {
            return false;
        }

        const pomPath = path.join(filePath, 'pom.xml');
        if (!fs.existsSync(pomPath)) {
            return false;
        }

        const pomContent = fs.readFileSync(pomPath, 'utf-8');
        const match = pomContent.match(
            /<is\.consolidated\.project>\s*(true|false)\s*<\/is\.consolidated\.project>/i
        );

        if (!match) {
            return false;
        }
        return match[1].toLowerCase() === 'true';

    } catch (error) {
        return false;
    }
}

export function isRemoteDeploymentEnabledInConsolidatedProject(consolidatedProjectPath: string): boolean {
    try {
        if (!consolidatedProjectPath) {
            return false;
        }
        const pomPath = path.join(consolidatedProjectPath, 'pom.xml');
        if (!fs.existsSync(pomPath)) {
            return false;
        }
        const pomContent = fs.readFileSync(pomPath, 'utf-8');
        const match = pomContent.match(
            /<is\.remote\.deployment\.enabled>\s*(true|false)\s*<\/is\.remote\.deployment\.enabled>/i
        );
        if (!match) {
            return false;
        }
        return match[1].toLowerCase() === 'true';
    } catch (error) {
        return false;
    }
}


function isEulaPack(): boolean {
    try {
        if (!process.env.WSO2_INTEGRATOR_BALLERINA_HOME) {
            return false;
        }
        const componentsDir = path.join(process.env.WSO2_INTEGRATOR_BALLERINA_HOME, '..');
        if (!componentsDir) {
            return false;
        }
        return fs.existsSync(path.join(componentsDir, 'distribution.txt')) ||
            fs.existsSync(path.join(componentsDir, 'distribution'));
    } catch {
        return false;
    }
}
