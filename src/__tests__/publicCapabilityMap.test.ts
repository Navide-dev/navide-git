// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GIT_REQUEST_TYPES } from '#git-feature'
import { toPublicCall, workspaceRelative } from '../publicCapabilityMap'
import { useBackend } from '../capabilityBackend'
import { contributionCall } from '../pluginSurfacePorts'

const originalUrl = window.location.href
const ROOT = '/work/repo'

afterEach(() => {
  window.history.replaceState({}, '', originalUrl)
  delete (window as unknown as { nav?: unknown }).nav
})

describe('workspaceRelative', () => {
  it('maps the root, nested paths and outside paths', () => {
    expect(workspaceRelative(ROOT, ROOT)).toBe('.')
    expect(workspaceRelative(ROOT, `${ROOT}/`)).toBe('.')
    expect(workspaceRelative(ROOT, `${ROOT}/packages/sub`)).toBe('packages/sub')
    expect(workspaceRelative(ROOT, '/work/repository')).toBeNull()
    expect(workspaceRelative(ROOT, '/elsewhere')).toBeNull()
    expect(workspaceRelative(ROOT, 'already/relative')).toBe('already/relative')
  })

  it('compares Windows paths in one separator form and without case', () => {
    expect(workspaceRelative('C:\\Work\\Repo', 'c:\\work\\repo\\Sub')).toBe('Sub')
    expect(workspaceRelative('C:\\Work\\Repo', 'C:/Work/Repo')).toBe('.')
    expect(workspaceRelative('C:\\Work\\Repo', 'D:\\Work\\Repo')).toBeNull()
  })
})

describe('toPublicCall', () => {
  it('maps every Git request type to a public address', () => {
    for (const type of GIT_REQUEST_TYPES) {
      const call = toPublicCall(type, { workspace_path: ROOT }, ROOT)
      expect(call && 'ns' in call ? `${call.ns}.${call.method}` : call).toMatch(/^(shell\.git[A-Z]|aiCli\.generateCommitMessage$)/)
    }
  })

  it('moves the repository into repositoryPath and keeps the operation fields', () => {
    expect(toPublicCall('git.push_force', { workspace_path: `${ROOT}/sub`, remote: 'origin', branch: 'main' }, ROOT)).toEqual({
      ns: 'shell', method: 'gitPushForce', args: { remote: 'origin', branch: 'main', repositoryPath: 'sub' },
    })
    expect(toPublicCall('git.status', { workspace_path: ROOT, include_ignored: false }, ROOT)).toEqual({
      ns: 'shell', method: 'gitStatus', args: { include_ignored: false, repositoryPath: '.' },
    })
    expect(toPublicCall('git.generate_message', { workspace_path: ROOT, model: 'm', attempt_count: 2 }, ROOT)).toEqual({
      ns: 'aiCli', method: 'generateCommitMessage', args: { model: 'm', attempt_count: 2, repositoryPath: '.' },
    })
  })

  it('drops absent values and turns the clone picker grant into selectionGrant', () => {
    expect(toPublicCall('git.create_branch', { workspace_path: ROOT, name: 'x', start_point: null, switch_to: undefined }, ROOT))
      .toEqual({ ns: 'shell', method: 'gitCreateBranch', args: { name: 'x', repositoryPath: '.' } })
    expect(toPublicCall('git.clone', { workspace_path: ROOT, url: 'https://example.test/r.git', target_dir: '/picked', target_grant: 'g' }, ROOT))
      .toEqual({ ns: 'shell', method: 'gitClone', args: { url: 'https://example.test/r.git', target_dir: '/picked', selectionGrant: 'g', repositoryPath: '.' } })
  })

  it('refuses a repository outside the workspace before it reaches the Host', () => {
    expect(toPublicCall('git.status', { workspace_path: '/other' }, ROOT)).toEqual({
      error: { code: 'WORKSPACE_SCOPE_VIOLATION', message: 'repository is outside the workspace' },
    })
  })

  it('maps issues and the file reads the Git UI makes', () => {
    expect(toPublicCall('issues.set_state', { workspace_path: ROOT, number: 3, state: 'closed' }, ROOT)).toEqual({
      ns: 'shell', method: 'setIssueState', args: { number: 3, state: 'closed', repositoryPath: '.' },
    })
    expect(toPublicCall('fs.read_file', { workspace_path: `${ROOT}/sub`, rel_path: '.git/MERGE_MSG' }, ROOT)).toEqual({
      ns: 'fs', method: 'readFile', args: { path: 'sub/.git/MERGE_MSG' },
    })
    expect(toPublicCall('fs.write_file', { workspace_path: ROOT, rel_path: 'a.txt', content: 'x' }, ROOT)).toEqual({
      ns: 'fs', method: 'writeFile', args: { path: 'a.txt', content: 'x' },
    })
  })

  it('maps the folder reveal and picker', () => {
    expect(toPublicCall('ui.reveal_path', { path: `${ROOT}/a` }, ROOT)).toEqual({ ns: 'ui', method: 'revealPath', args: { path: 'a' } })
    expect(toPublicCall('ui.reveal_path', { path: '/wt/topic' }, ROOT)).toEqual({ ns: 'ui', method: 'revealPath', args: { path: '/wt/topic' } })
    expect(toPublicCall('ui.pick_folder', { default_path: '/d' }, ROOT)).toEqual({ ns: 'ui', method: 'pickWorkspace', args: { defaultPath: '/d' } })
  })
})

describe('v2 capability backend', () => {
  function install(result: unknown = { ok: true }) {
    const listeners = new Map<string, (data: unknown) => void>()
    const nav = {
      callCapability: vi.fn(async () => ({ reqId: 'r', ok: true, result })),
      callHostAction: vi.fn(),
      on: vi.fn((type: string, cb: (data: unknown) => void) => { listeners.set(type, cb); return () => undefined }),
      ready: vi.fn(),
    }
    ;(window as unknown as { nav: unknown }).nav = nav
    window.history.replaceState({}, '', `/?v2=1&workspace_path=${encodeURIComponent(ROOT)}`)
    return { nav, listeners }
  }

  it('sends Git requests as public capabilities and never as Host actions', async () => {
    const { nav } = install({ ok: true, branch: 'main' })
    const response = await useBackend().send('git.status', { workspace_path: ROOT })
    expect(nav.callCapability).toHaveBeenCalledWith('shell', 'gitStatus', { repositoryPath: '.' })
    expect(nav.callHostAction).not.toHaveBeenCalled()
    expect(response.payload).toEqual({ ok: true, branch: 'main' })
  })

  it('keeps the folder picker result shape', async () => {
    install({ path: '/picked', grant: 'g' })
    await expect(useBackend().send('ui.pick_folder', {})).resolves.toMatchObject({ ok: true, payload: { ok: true, path: '/picked' } })
  })

  it('delivers the public credential events in the shape useGit reads', () => {
    const { listeners } = install()
    const received: unknown[] = []
    useBackend().on('git.credential_request', (payload) => received.push(payload))
    useBackend().on('git.credential_cancelled', (payload) => received.push(payload))
    listeners.get('shell.gitCredentialRequested')?.({ requestId: 'q1', host: 'github.com', prompt: 'Password for x' })
    listeners.get('shell.gitCredentialCancelled')?.({ requestId: 'q1' })
    expect(received).toEqual([
      { request_id: 'q1', host: 'github.com', prompt: 'Password for x' },
      { request_id: 'q1' },
    ])
    expect(listeners.has('git.credential_request')).toBe(false)
  })
})

describe('contributionCall', () => {
  it('maps every sidebar action to a public address', () => {
    window.history.replaceState({}, '', `/?workspace_path=${encodeURIComponent(ROOT)}`)
    const issue = { number: 1 } as never
    const cases: Array<[Parameters<typeof contributionCall>[0], string, Record<string, unknown>]> = [
      [{ operation: 'changes_count', count: 2 }, 'ui.setGitChangesCount', { count: 2 }],
      [{ operation: 'open_workspace', path: '/p', grant: 'g' }, 'ui.openWorkspace', { path: '/p', grant: 'g' }],
      [{ operation: 'focus_pane', paneId: 'p1' }, 'ui.focusPane', { paneId: 'p1' }],
      [{ operation: 'open_path', path: `${ROOT}/a` }, 'ui.openPath', { path: `${ROOT}/a` }],
      [{ operation: 'open_temp_file', name: 'n', content: 'c' }, 'ui.openTempFile', { name: 'n', content: 'c' }],
      [{ operation: 'open_main_window', workspace_path: ROOT }, 'ui.openMainWindow', { path: '.' }],
      [{ operation: 'open_branch_diff_window', workspace_path: `${ROOT}/s`, base: 'main' }, 'ui.openBranchDiffWindow', { repositoryPath: 's', base: 'main' }],
      [{ operation: 'open_git_window', workspace_path: ROOT, filepath: 'f', staged: true }, 'ui.openGitWindow', { repositoryPath: '.', path: 'f', staged: true }],
      [{ operation: 'open_git_history_window', workspace_path: ROOT }, 'ui.openGitHistoryWindow', { repositoryPath: '.' }],
      [{ operation: 'open_git_accounts' }, 'ui.openGitAccounts', {}],
      [{ operation: 'execute_host_command', command: 'workbench.action.focusSourceControl' }, 'ui.executeHostCommand', { command: 'workbench.action.focusSourceControl' }],
      [{ operation: 'open_file', payload: { workspace_path: ROOT, filepath: 'f', name: 'f' } }, 'ui.openGitTarget', { kind: 'file', repositoryPath: '.', path: 'f', name: 'f' }],
      [{ operation: 'open_diff', payload: { workspace_path: ROOT, filepath: 'f', staged: false, name: 'f' } }, 'ui.openGitTarget', { kind: 'diff', repositoryPath: '.', path: 'f', name: 'f', staged: false }],
      [{ operation: 'open_conflict', payload: { workspace_path: ROOT, filepath: 'f', name: 'f' } }, 'ui.openGitTarget', { kind: 'conflict', repositoryPath: '.', path: 'f', name: 'f' }],
      [{ operation: 'open_branch_diff', payload: { workspace_path: ROOT, base: 'a', compare: '' } }, 'ui.openGitTarget', { kind: 'branchDiff', repositoryPath: '.', base: 'a', compare: '' }],
      [{ operation: 'dispatch_issue', payload: { paneId: 'p1', issue } }, 'aiCli.dispatchIssue', { paneId: 'p1', issue }],
      [{ operation: 'spawn_for_issue', payload: { agentKey: 'claude', mode: 'fix' as never, issue, provider: 'github' as never } }, 'aiCli.spawnForIssue', { agentKey: 'claude', mode: 'fix', issue, provider: 'github' }],
    ]
    for (const [action, address, args] of cases) {
      expect(contributionCall(action)).toEqual({ address, args })
    }
  })

  it('refuses a repository outside the workspace', () => {
    window.history.replaceState({}, '', `/?workspace_path=${encodeURIComponent(ROOT)}`)
    expect(() => contributionCall({ operation: 'open_git_history_window', workspace_path: '/other' })).toThrow('outside the workspace')
  })
})
