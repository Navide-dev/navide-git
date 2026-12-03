// publicCapabilityMap — Git plugin.
//
// navide.git 1.1.0 reaches the Host only through the public capability
// catalog. The Git UI still speaks its established backend message types
// (`git.status`, `issues.list`, `fs.read_file` …); this module translates one
// such request into the public address and arguments that serve it, relative
// to the workspace the Host bound the view to. Pure data in, data out, so the
// translation is unit-testable without a Host.

/** A public capability call: `window.nav.callCapability(ns, method, args)`. */
export interface PublicCall {
  ns: string
  method: string
  args: Record<string, unknown>
}

/** A request this module refuses before it reaches the Host. */
export interface PublicCallRefusal {
  error: { code: string; message: string }
}

export const ISSUE_METHODS: Readonly<Record<string, string>> = {
  provider: 'issueProvider',
  list: 'listIssues',
  get: 'getIssue',
  create: 'createIssue',
  comment: 'commentIssue',
  set_state: 'setIssueState',
}

const FS_METHODS: Readonly<Record<string, string>> = {
  read_file: 'readFile',
  write_file: 'writeFile',
  read_image: 'readImage',
}

function camel(operation: string): string {
  return operation.split('_').map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join('')
}

/** The public address of one Git operation (gitCapabilities.ts in the Host). */
export function gitCapabilityAddress(operation: string): { ns: string; method: string } {
  return operation === 'generate_message'
    ? { ns: 'aiCli', method: 'generateCommitMessage' }
    : { ns: 'shell', method: `git${camel(operation)}` }
}

function isWindowsPath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path)
}

function normalize(path: string): string {
  const slashed = path.replace(/\\/g, '/')
  return slashed.length > 1 ? slashed.replace(/\/+$/, '') : slashed
}

/** `target` relative to `root` ('.' for the root itself), or null when it lies
 *  outside. A path that is already relative is returned as it is. Windows
 *  paths compare without case, as the file system does. */
export function workspaceRelative(root: string, target: string): string | null {
  if (!target) return '.'
  const isAbsolute = target.startsWith('/') || target.startsWith('\\') || isWindowsPath(target)
  if (!isAbsolute) return normalize(target)
  if (!root) return null
  const base = normalize(root)
  const path = normalize(target)
  const fold = isWindowsPath(base) ? (value: string) => value.toLowerCase() : (value: string) => value
  if (fold(path) === fold(base)) return '.'
  const prefix = base.endsWith('/') ? base : `${base}/`
  return fold(path).startsWith(fold(prefix)) ? path.slice(prefix.length) : null
}

function joinRelative(repository: string, relPath: string): string {
  const rel = normalize(relPath)
  return repository === '.' ? rel : `${repository}/${rel}`
}

function outside(message: string): PublicCallRefusal {
  return { error: { code: 'WORKSPACE_SCOPE_VIOLATION', message } }
}

/** Drop absent values: the Host validators type-check every key present, and
 *  the backend treats a missing key and a null one alike. */
function present(payload: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(payload).filter(([, value]) => value !== null && value !== undefined))
}

function repositoryOf(payload: Record<string, unknown>, root: string): string | null {
  const repository = typeof payload.workspace_path === 'string' && payload.workspace_path ? payload.workspace_path : root
  return workspaceRelative(root, repository)
}

/**
 * Translate a backend message type and payload into the public call that
 * serves it, for a view bound to `root`. Returns null for a type this module
 * does not cover (the caller handles the remaining types itself).
 */
export function toPublicCall(
  type: string,
  payload: Record<string, unknown>,
  root: string,
): PublicCall | PublicCallRefusal | null {
  const dot = type.indexOf('.')
  const ns = dot > 0 ? type.slice(0, dot) : ''
  const operation = dot > 0 ? type.slice(dot + 1) : ''

  if (ns === 'git' && /^[a-z_]+$/.test(operation)) {
    const repositoryPath = repositoryOf(payload, root)
    if (repositoryPath === null) return outside('repository is outside the workspace')
    const { workspace_path: _workspace, target_grant: targetGrant, ...rest } = payload
    const args = present(rest)
    if (typeof targetGrant === 'string' && targetGrant) args.selectionGrant = targetGrant
    args.repositoryPath = repositoryPath
    return { ...gitCapabilityAddress(operation), args }
  }

  if (ns === 'issues' && Object.hasOwn(ISSUE_METHODS, operation)) {
    const repositoryPath = repositoryOf(payload, root)
    if (repositoryPath === null) return outside('repository is outside the workspace')
    const { workspace_path: _workspace, ...rest } = payload
    return { ns: 'shell', method: ISSUE_METHODS[operation], args: { ...present(rest), repositoryPath } }
  }

  if (ns === 'fs' && Object.hasOwn(FS_METHODS, operation)) {
    const repositoryPath = repositoryOf(payload, root)
    if (repositoryPath === null) return outside('repository is outside the workspace')
    const relPath = typeof payload.rel_path === 'string' ? payload.rel_path : ''
    if (!relPath) return { error: { code: 'INVALID_ARGUMENT', message: 'a file path is required' } }
    const path = joinRelative(repositoryPath, relPath)
    return {
      ns: 'fs',
      method: FS_METHODS[operation],
      args: operation === 'write_file' ? { path, content: payload.content } : { path },
    }
  }

  if (type === 'ui.reveal_path') {
    const target = typeof payload.path === 'string' ? payload.path : ''
    // A worktree beside the repository is legitimate here; the Host decides.
    return { ns: 'ui', method: 'revealPath', args: { path: workspaceRelative(root, target) ?? target } }
  }

  if (type === 'ui.pick_folder') {
    return {
      ns: 'ui',
      method: 'pickWorkspace',
      args: typeof payload.default_path === 'string' && payload.default_path ? { defaultPath: payload.default_path } : {},
    }
  }

  return null
}

/** Re-shape a public result into the payload the Git UI already reads. */
export function adaptPublicResult(type: string, result: unknown): unknown {
  if (type === 'ui.pick_folder') {
    const picked = result as { path?: unknown } | null
    return { ok: true, path: picked && typeof picked.path === 'string' ? picked.path : null }
  }
  return result
}

/** The public credential events, in the shape useGit subscribes to. */
export const CREDENTIAL_EVENTS: Readonly<Record<string, { address: string; adapt: (payload: unknown) => unknown }>> = {
  'git.credential_request': {
    address: 'shell.gitCredentialRequested',
    adapt: (payload) => {
      const event = (payload ?? {}) as { requestId?: unknown; host?: unknown; prompt?: unknown }
      return { request_id: event.requestId, host: event.host ?? '', prompt: event.prompt ?? '' }
    },
  },
  'git.credential_cancelled': {
    address: 'shell.gitCredentialCancelled',
    adapt: (payload) => ({ request_id: ((payload ?? {}) as { requestId?: unknown }).requestId }),
  },
}
