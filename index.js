/**
 * Permanent Session deletion for the local DSH profile.
 *
 * DSH 0.4's `workspaceRegistry.deleteSession()` owns stored-history removal,
 * write locks, subagent/side-conversation cascading, and workspace/archive/pin
 * references. This plugin stops live Agents first (including idle open ones),
 * then additionally clears projection caches, schedules that still target the
 * removed Sessions, and content-addressed attachments that no remaining
 * Session references.
 */

import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

/** Human-readable plugin name used by Loader diagnostics. */
export const name = 'dsh-session-permadelete'

/** Services the Host half needs before it can expose a Remote. */
export const inject = ['sessionPersistence', 'agents', 'sessions']

const CORDIS_EFFECT = Symbol.for('cordis.effect')
const REMOTE_METHODS = '@deepseek-ai/dsh-typert-protocol/remote-methods'
const ATTACHMENT_ID = /^sha256:([a-f0-9]{64})$/
const SAFE_ID = /^[A-Za-z0-9._-]+$/
const PAGE_SIZE = 200

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

/** Turn DSH's coded deletion failures into actionable user-facing text. */
function deletionErrorMessage(error) {
  switch (error?.name) {
    case 'WorkspaceUnknownSessionError':
      return '会话不存在，可能已经被删除。'
    case 'WorkspaceSessionDeleteOriginError':
      return '子代理或侧聊会话只能随创建它的会话一起删除。'
    case 'WorkspaceSessionDeleteUnsupportedError':
      return '当前 DSH 会话存储不支持永久删除。'
    case 'WorkspaceSessionReleaseTimeoutError':
      return '等待内存中的会话停止超时；停止操作仍在继续，请稍后重试，或重启 DSH 后重试。'
    case 'SessionAlreadyOwnedError':
      return '会话仍被另一个 DSH 进程占用；请先关闭占用它的 DSH 窗口后重试。'
    default:
      return errorMessage(error)
  }
}

function resolveDshHome() {
  const configured = process.env.DSH_HOME
  return configured && path.isAbsolute(configured)
    ? path.resolve(configured)
    : path.join(homedir(), '.dsh')
}

/** The same injective Session-id path encoding used by the JSONL backend. */
function encodeSegment(raw) {
  if (raw.length === 0) throw new Error('cannot encode an empty path segment')
  if (raw === '.') return '~002E'
  if (raw === '..') return '~002E~002E'
  let out = ''
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) out += ch
    else out += '~' + code.toString(16).toUpperCase().padStart(4, '0')
  }
  return out
}

/** The readable project directory key used by the JSONL backend. */
function projectKey(cwd) {
  if (cwd.length === 0) throw new Error('cannot encode an empty project path')
  let readable = ''
  let separatorRun = false
  for (let i = 0; i < cwd.length; i++) {
    const code = cwd.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-'
      separatorRun = true
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch
      separatorRun = false
    } else {
      readable += '~' + code.toString(16).toUpperCase().padStart(4, '0')
      separatorRun = false
    }
  }
  const slug = readable.replace(/^-+/, '') || 'root'
  return `--${slug.slice(0, 251)}--`
}

function isSafeId(sessionId) {
  return typeof sessionId === 'string' && sessionId.length > 0
    && SAFE_ID.test(sessionId) && sessionId !== '.' && sessionId !== '..'
}

/**
 * Validate a JSONL artifact and return its per-Session directory. The path is
 * derived from the persistence backend's own location and checked against the
 * documented project/session layout before anything is removed.
 */
function sessionDirOf(snapshot, sessionId) {
  const location = snapshot?.location
  if (location === undefined) return undefined
  if (location.kind !== 'jsonl' || typeof location.path !== 'string') {
    throw Object.assign(new Error('这个会话不由 JSONL 后端保存，无法安全删除。'), { code: 'UNSUPPORTED_BACKEND' })
  }
  const file = path.resolve(location.path)
  const dir = path.dirname(file)
  const header = snapshot.header
  const project = header.cwd === undefined ? '_no-cwd' : projectKey(header.cwd)
  if (path.basename(dir) !== encodeSegment(sessionId)
    || path.basename(path.dirname(dir)) !== project) {
    throw Object.assign(new Error('会话目录与 DSH 的 JSONL 存储布局不一致，已拒绝删除。'), { code: 'LAYOUT_MISMATCH' })
  }
  return dir
}

async function pathSize(target) {
  let info
  try {
    info = await fs.lstat(target)
  } catch {
    return 0
  }
  if (info.isSymbolicLink()) return 0
  if (!info.isDirectory()) return info.size
  let total = 0
  for (const entry of await fs.readdir(target)) total += await pathSize(path.join(target, entry))
  return total
}

async function collectAttachmentIds(value, ids) {
  const stack = [value]
  while (stack.length > 0) {
    const current = stack.pop()
    if (current === null || typeof current !== 'object') continue
    if (Array.isArray(current)) {
      for (const item of current) stack.push(item)
      continue
    }
    for (const [key, item] of Object.entries(current)) {
      if (key === 'attachmentId' && typeof item === 'string' && ATTACHMENT_ID.test(item)) {
        ids.add(item)
      } else if (item !== null && typeof item === 'object') {
        stack.push(item)
      }
    }
  }
}

/**
 * Collect complete durable references from the attachment blocks of a Session.
 * Keeping the reference shape lets us address file attachments (which live in
 * `file-objects/` plus a named hard link) as well as image objects.
 * @returns Map attachment id -> Map reference variant key -> durable ref.
 */
function collectAttachmentDetails(value, refs) {
  const stack = [value]
  while (stack.length > 0) {
    const current = stack.pop()
    if (current === null || typeof current !== 'object') continue
    if (Array.isArray(current)) {
      for (const item of current) stack.push(item)
      continue
    }
    const id = current.attachmentId
    if (typeof id === 'string' && ATTACHMENT_ID.test(id)) {
      const isImage = typeof current.mediaType === 'string'
      if (isImage) {
        const ref = {
          attachmentId: id,
          mediaType: current.mediaType,
          ...(typeof current.width === 'number' ? { width: current.width } : {}),
          ...(typeof current.height === 'number' ? { height: current.height } : {}),
          ...(typeof current.bytes === 'number' ? { bytes: current.bytes } : {}),
          ...(typeof current.name === 'string' ? { name: current.name } : {}),
        }
        let variants = refs.get(id)
        if (variants === undefined) refs.set(id, variants = new Map())
        if (!variants.has('image')) variants.set('image', ref)
      } else if (typeof current.name === 'string' && typeof current.bytes === 'number') {
        const ref = { attachmentId: id, name: current.name, bytes: current.bytes }
        let variants = refs.get(id)
        if (variants === undefined) refs.set(id, variants = new Map())
        const key = `file:${current.name}`
        if (!variants.has(key)) variants.set(key, ref)
      } else {
        // Older attachment records carried only the id. Image lookup needs no
        // other field, so retain the conservative image-object fallback.
        let variants = refs.get(id)
        if (variants === undefined) refs.set(id, variants = new Map())
        if (!variants.has('image')) variants.set('image', { attachmentId: id })
      }
    }
    for (const item of Object.values(current)) {
      if (item !== null && typeof item === 'object') stack.push(item)
    }
  }
}

/** Stream one persisted Session and collect its attachment references. */
async function attachmentsInSession(persistence, sessionId) {
  const ids = new Set()
  const handle = await persistence.open(sessionId, 'read')
  try {
    let offset = 0
    for (;;) {
      const { events } = await handle.read(offset, PAGE_SIZE)
      for (const event of events) await collectAttachmentIds(event, ids)
      offset += events.length
      if (events.length < PAGE_SIZE) break
    }
  } finally {
    await handle.close()
  }
  return ids
}

/** Stream one persisted Session and collect complete attachment references. */
async function attachmentDetailsInSession(persistence, sessionId) {
  const refs = new Map()
  const handle = await persistence.open(sessionId, 'read')
  try {
    let offset = 0
    for (;;) {
      const { events } = await handle.read(offset, PAGE_SIZE)
      for (const event of events) collectAttachmentDetails(event, refs)
      offset += events.length
      if (events.length < PAGE_SIZE) break
    }
  } finally {
    await handle.close()
  }
  return refs
}

function mergeAttachmentDetails(target, source) {
  for (const [id, variants] of source) {
    let existing = target.get(id)
    if (existing === undefined) target.set(id, existing = new Map())
    for (const [key, ref] of variants) if (!existing.has(key)) existing.set(key, ref)
  }
}

function isSafeStoredName(name) {
  return typeof name === 'string' && name.length > 0 && name !== '.' && name !== '..'
    && !/[\\/\u0000<>:"|?*]/.test(name) && path.basename(name) === name
}

/** Delete one immutable object, coping with the read-only mode DSH gives them. */
async function removeFileIfPresent(file) {
  try {
    await fs.lstat(file)
  } catch {
    return false
  }
  try {
    await fs.chmod(file, 0o600)
  } catch {
    // Windows and permission-preserving filesystems may reject chmod; unlinking may still work.
  }
  await fs.rm(file, { force: true })
  return true
}

async function eventCountOf(persistence, snapshot) {
  if (typeof snapshot.eventCount === 'number') return snapshot.eventCount
  const handle = await persistence.open(snapshot.header.id, 'read')
  try {
    return (await handle.read()).events.length
  } finally {
    await handle.close()
  }
}

/** Best-effort display size for a persisted Session. */
async function snapshotBytes(snapshot, sessionId) {
  if (typeof snapshot.sizeBytes === 'number') return snapshot.sizeBytes
  try {
    const dir = sessionDirOf(snapshot, sessionId)
    return dir === undefined ? 0 : await pathSize(dir)
  } catch {
    return 0
  }
}

/**
 * Hidden conversations belong to the conversation that owns them. Visible
 * forks/rewinds are independent rows and are deliberately not cascaded.
 */
function deletionSet(rootId, headers) {
  const children = new Map()
  for (const header of headers) {
    if (header.origin !== 'subagent' && header.origin !== 'side') continue
    if (typeof header.parentSession !== 'string') continue
    const list = children.get(header.parentSession) ?? []
    list.push(header.id)
    children.set(header.parentSession, list)
  }
  const ordered = [rootId]
  const seen = new Set(ordered)
  for (let index = 0; index < ordered.length; index++) {
    for (const child of children.get(ordered[index]) ?? []) {
      if (seen.has(child)) continue
      seen.add(child)
      ordered.push(child)
    }
  }
  return ordered
}

/** Find the lifecycle effect the AgentLoop registered for one exact Agent. */
function findAgentLifecycle(ctx, sessionId) {
  const label = `agentLoop.lifecycle(${sessionId})`
  for (const runtime of ctx.registry.values()) {
    for (const fiber of runtime.fibers) {
      const disposables = fiber._disposables
      if (disposables === undefined || disposables === null) continue
      for (const dispose of disposables) {
        const meta = dispose?.[CORDIS_EFFECT]
        if (meta?.label === label) return dispose
      }
    }
  }
  return undefined
}

/**
 * Ask AgentLoop's own lifecycle owner to stop and drain the Agent. This uses
 * the same effect cleanup that runs when its owning plugin unloads, so it
 * releases the Session writer and removes the Session from the live registry.
 * No public dispose-Agent API exists in DSH 0.4.0-rc.2; official session
 * deletion still expects the writer to be released before its lock step.
 */
async function disposeLiveAgent(ctx, sessionId) {
  const agent = ctx.agents.get(sessionId)
  if (agent === undefined) return false
  const lifecycle = findAgentLifecycle(ctx, sessionId)
  if (lifecycle === undefined) {
    throw new Error('当前 DSH 的 Agent 生命周期接口已变化，无法安全停止仍在内存中的会话。请重启 DSH 后重试。')
  }
  await lifecycle()
  if (ctx.agents.get(sessionId) !== undefined || ctx.sessions.get(sessionId) !== undefined) {
    throw new Error('仍在内存中的会话未能正常停止，未删除任何文件。')
  }
  return true
}

function createHost(ctx) {
  const persistence = ctx.get('sessionPersistence')
  const agents = ctx.get('agents')
  const sessionStore = ctx.get('sessions')
  if (persistence === undefined || agents === undefined || sessionStore === undefined) {
    throw new Error('会话删除插件缺少必要的 DSH 服务。')
  }
  const dshHome = resolveDshHome()
  let queue = Promise.resolve()

  const serialized = (operation) => {
    const run = queue.then(operation, operation)
    queue = run.then(() => undefined, () => undefined)
    return run
  }

  async function scheduleTasksFor(ids) {
    const schedule = ctx.get('schedule')
    if (schedule === undefined) return []
    const catalog = await schedule.catalog()
    const wanted = new Set(ids)
    return catalog.filter(task => task.target?.kind === 'session' && wanted.has(task.target.sessionId))
  }

  /** Remove schedules still naming the ids after the framework's stop dispatch. */
  async function deleteSchedulesFor(ids, warnings) {
    if (ids.length === 0) return 0
    const schedule = ctx.get('schedule')
    if (schedule === undefined) return 0
    let tasks
    try {
      tasks = await scheduleTasksFor(ids)
    } catch (error) {
      warnings.push(`未能读取定时任务：${errorMessage(error)}`)
      return 0
    }
    let removed = 0
    for (const task of tasks) {
      try {
        await schedule.edit({ id: task.id, action: 'delete' })
        removed++
      } catch (error) {
        warnings.push(`定时任务「${task.title}」未能移除：${errorMessage(error)}`)
      }
    }
    return removed
  }

  async function buildPlan(sessionId) {
    if (!isSafeId(sessionId)) {
      return { exists: false, canDelete: false, sessionId: String(sessionId), blockCode: 'invalid-id' }
    }
    const root = await persistence.stat(sessionId)
    if (root === undefined) {
      return { exists: false, canDelete: false, sessionId, blockCode: 'not-found' }
    }
    const all = await persistence.list()
    const headers = all.map(item => item.header)
    if (!headers.some(header => header.id === sessionId)) headers.push(root.header)
    const ids = deletionSet(sessionId, headers)
    const snapshots = new Map(all.map(item => [item.header.id, item]))
    snapshots.set(sessionId, root)

    let eventCount = 0
    let sizeBytes = 0
    let live = false
    const attachmentIds = new Set()
    const workspace = ctx.get('workspaceRegistry')
    const canBackendDelete = persistence.capabilities?.().delete === true
      && typeof workspace?.deleteSession === 'function'
    let blockCode
    let reason
    if (!canBackendDelete) {
      blockCode = 'unsupported-backend'
      reason = '当前 DSH 会话存储不支持永久删除，或缺少 workspaceRegistry.deleteSession()。'
    }
    for (const id of ids) {
      const snapshot = snapshots.get(id) ?? await persistence.stat(id)
      if (snapshot === undefined) continue
      snapshots.set(id, snapshot)
      live ||= agents.get(id) !== undefined
      try {
        eventCount += await eventCountOf(persistence, snapshot)
      } catch {
        // A count is informative only; deletion will surface unreadable logs.
      }
      sizeBytes += await snapshotBytes(snapshot, id)
      try {
        for (const ref of await attachmentsInSession(persistence, id)) attachmentIds.add(ref)
      } catch {
        // The delete operation reports attachment-scan failures as warnings.
      }
    }

    let scheduleCount = 0
    try {
      scheduleCount = (await scheduleTasksFor(ids)).length
    } catch {
      // A missing schedule service or a transient catalog failure is not a blocker.
    }

    let canDelete = blockCode === undefined
    return {
      exists: true,
      sessionId,
      canDelete,
      ...(blockCode === undefined ? {} : { blockCode, reason }),
      hiddenDescendants: ids.length - 1,
      eventCount,
      sizeBytes,
      live,
      scheduleCount,
      attachmentCount: attachmentIds.size,
    }
  }

  async function matchingCacheFiles(ids) {
    const dir = path.join(dshHome, 'storages', 'session_projcache', 'sessions')
    let names
    try {
      names = await fs.readdir(dir)
    } catch {
      return []
    }
    const matches = []
    for (const sessionId of ids) {
      if (!isSafeId(sessionId)) continue
      const prefix = `${sessionId}.json`
      for (const name of names) {
        if (name !== prefix && !name.startsWith(`${prefix}.bak`)) continue
        matches.push(path.join(dir, name))
      }
    }
    return matches
  }

  async function removeMatchingCacheFiles(ids) {
    let removed = 0
    for (const file of await matchingCacheFiles(ids)) {
      try {
        if (await removeFileIfPresent(file)) removed++
      } catch {
        // A cache file is derived and rebuilt; a failed cleanup never resurrects a Session.
      }
    }
    return removed
  }

  async function erase(sessionId) {
    return serialized(async () => {
      if (!isSafeId(sessionId)) {
        return { ok: false, code: 'invalid-id', message: '无效的会话 ID。' }
      }
      const root = await persistence.stat(sessionId)
      if (root === undefined) {
        return { ok: false, code: 'not-found', message: '会话不存在，可能已经被删除。' }
      }
      const workspace = ctx.get('workspaceRegistry')
      if (persistence.capabilities?.().delete !== true || typeof workspace?.deleteSession !== 'function') {
        return {
          ok: false,
          code: 'unsupported-backend',
          message: '当前 DSH 版本或会话存储不支持永久删除（需要 DSH 0.4.0-rc.2 及以上，并使用支持删除的后端）。',
        }
      }

      const all = await persistence.list()
      const headers = new Map(all.map(item => [item.header.id, item.header]))
      headers.set(sessionId, root.header)
      const ids = deletionSet(sessionId, [...headers.values()])
      const idSet = new Set(ids)
      const initialSnapshots = new Map(all.map(item => [item.header.id, item]))
      initialSnapshots.set(sessionId, root)
      const archivedBefore = new Set(workspace.archivedSessionIds ?? [])
      const pinnedBefore = new Set(workspace.pinnedSessionIds ?? [])
      let archivedRootByUs = false
      const warnings = []
      const summary = {
        sessions: 0,
        hiddenDescendants: 0,
        bytes: 0,
        schedules: 0,
        attachments: 0,
        cacheFiles: 0,
        workspaceLinks: 0,
        liveDisposed: 0,
      }
      for (const id of ids) {
        const snapshot = initialSnapshots.get(id)
        if (snapshot !== undefined) summary.bytes += await snapshotBytes(snapshot, id)
      }
      for (const entity of workspace.list()) {
        if (entity.sessionIds.some(id => idSet.has(id))) summary.workspaceLinks++
      }

      const rollbackArchive = async () => {
        if (!archivedRootByUs) return
        try {
          await workspace.unarchiveSession(sessionId)
          if (pinnedBefore.has(sessionId)) await workspace.pinSession(sessionId)
        } catch {
          // Best effort: the original error remains the actionable one.
        }
      }

      let initialScheduleCount = 0
      try {
        initialScheduleCount = (await scheduleTasksFor(ids)).length
      } catch (error) {
        warnings.push(`未能读取定时任务：${errorMessage(error)}`)
      }
      summary.schedules = initialScheduleCount

      // Archive just the root first: the desktop UI clears its main view when
      // the current Session enters the archive set. The official deletion below
      // removes this archive state again for every Session it deletes.
      if (!archivedBefore.has(sessionId)) {
        try {
          await workspace.archiveSession(sessionId, { stopActivity: true })
          archivedRootByUs = true
        } catch (error) {
          return { ok: false, code: 'archive-failed', message: `无法停止会话相关任务：${errorMessage(error)}` }
        }
      }

      // AgentLoop intentionally exposes no public "dispose this live Agent"
      // capability. Releasing every live writer before asking the official
      // deletion API to take its cross-process write locks is still required.
      try {
        for (const id of ids) {
          if (await disposeLiveAgent(ctx, id)) summary.liveDisposed++
        }
      } catch (error) {
        await rollbackArchive()
        return { ok: false, code: 'stop-failed', message: errorMessage(error) }
      }

      // Attachment objects are content-addressed and can be shared by forks.
      // Delete one only after every surviving Session has been scanned and none refers to it.
      const candidateAttachments = new Map()
      let attachmentScanOk = true
      try {
        for (const id of ids) {
          mergeAttachmentDetails(candidateAttachments, await attachmentDetailsInSession(persistence, id))
        }
      } catch (error) {
        attachmentScanOk = false
        warnings.push(`未能读取待删除会话的附件引用，附件未清理：${errorMessage(error)}`)
      }
      if (attachmentScanOk && candidateAttachments.size > 0) {
        for (const [id] of headers) {
          if (idSet.has(id)) continue
          try {
            // A live Session can hold committed events that have not reached its
            // write handle yet. Read its in-memory log too, or an attachment used
            // by an unsaved message in another open Session could be removed.
            const live = sessionStore.get(id)
            let refs
            if (live !== undefined) {
              refs = new Set()
              for (const event of live.snapshotEvents()) await collectAttachmentIds(event, refs)
            } else {
              refs = await attachmentsInSession(persistence, id)
            }
            for (const ref of refs) candidateAttachments.delete(ref)
            if (candidateAttachments.size === 0) break
          } catch (error) {
            attachmentScanOk = false
            warnings.push(`无法确认其他会话是否引用附件，附件未清理：${errorMessage(error)}`)
            break
          }
        }
      }

      // The framework owns deletion-set collection, write locks, cross-process
      // safety, stop dispatch, backend deletion, workspace/archive/pin cleanup
      // and the workspace/session-deleted announcement.
      let removedIds = []
      let deleteError
      try {
        removedIds = [...await workspace.deleteSession(sessionId)]
      } catch (error) {
        deleteError = error
        try {
          const gone = []
          for (const id of ids) {
            try {
              if (await persistence.stat(id) === undefined) gone.push(id)
            } catch {
              // Unknown state: do not claim the Session is gone.
            }
          }
          removedIds = gone
        } catch {
          // Leave removedIds empty and report the original failure.
        }
      }

      if (deleteError !== undefined) {
        // Restore the pre-call archive/pin state for any Session that survived.
        await rollbackArchive()
        if (removedIds.length === 0) {
          return { ok: false, code: 'delete-failed', message: `会话删除失败：${deletionErrorMessage(deleteError)}` }
        }
        // A partial deletion can remove descendants before the root fails.
        summary.sessions = removedIds.length
        summary.hiddenDescendants = Math.max(0, removedIds.length - (removedIds.includes(sessionId) ? 1 : 0))
        const cacheCandidates = new Set(removedIds)
        summary.cacheFiles = await removeMatchingCacheFiles([...cacheCandidates])
        await deleteSchedulesFor(removedIds, warnings)
        for (const id of removedIds) {
          try {
            if (await persistence.stat(id) === undefined) ctx.emit('api-session/removed', id)
          } catch {
            // Best effort for a partially deleted set.
          }
        }
        return {
          ok: false,
          code: 'partial-failure',
          message: `会话删除只完成了一部分：${deletionErrorMessage(deleteError)}`,
          summary,
          removedSessionIds: removedIds,
          warnings,
        }
      }

      summary.sessions = removedIds.length
      summary.hiddenDescendants = Math.max(0, removedIds.length - (removedIds.includes(sessionId) ? 1 : 0))
      const deletedSet = new Set(removedIds)
      await deleteSchedulesFor(removedIds, warnings)

      // Another open Session can commit a new reference to a candidate while
      // the official deletion is running. Check the Sessions that are still
      // live right before removing attachment objects.
      if (attachmentScanOk && candidateAttachments.size > 0 && typeof sessionStore.list === 'function') {
        let liveSessions
        try {
          liveSessions = sessionStore.list()
        } catch (error) {
          attachmentScanOk = false
          warnings.push(`无法读取仍打开的会话，附件未清理：${errorMessage(error)}`)
        }
        if (attachmentScanOk) {
          for (const session of liveSessions) {
            const id = session?.id ?? session?.header?.id
            if (deletedSet.has(id)) continue
            try {
              const refs = new Set()
              for (const event of session.snapshotEvents()) await collectAttachmentIds(event, refs)
              for (const ref of refs) candidateAttachments.delete(ref)
              if (candidateAttachments.size === 0) break
            } catch (error) {
              attachmentScanOk = false
              warnings.push(`无法确认仍打开的会话是否引用附件，附件未清理：${errorMessage(error)}`)
              break
            }
          }
        }
      }

      // Attachments are deleted only after the entire deletion set is known gone.
      if (attachmentScanOk) {
        for (const [attachment, variants] of candidateAttachments) {
          const match = ATTACHMENT_ID.exec(attachment)
          if (match === null) continue
          const sha256 = match[1]
          const files = [...variants.keys()].filter(key => key.startsWith('file:'))
          if (files.some(key => !isSafeStoredName(key.slice('file:'.length)))) {
            warnings.push(`附件 ${attachment} 的文件名不符合安全格式，已跳过清理。`)
            continue
          }
          let removedAny = false
          try {
            if (variants.has('image')) {
              const image = path.join(dshHome, 'attachments', 'v1', 'objects', sha256.slice(0, 2), sha256)
              if (await removeFileIfPresent(image)) removedAny = true
            }
            for (const key of files) {
              const name = key.slice('file:'.length)
              const alias = path.join(dshHome, 'attachments', 'v1', 'files', sha256.slice(0, 2), sha256, name)
              if (await removeFileIfPresent(alias)) removedAny = true
            }
            if (files.length > 0) {
              const object = path.join(dshHome, 'attachments', 'v1', 'file-objects', sha256.slice(0, 2), sha256)
              if (await removeFileIfPresent(object)) removedAny = true
            }
            if (removedAny) summary.attachments++
          } catch (error) {
            warnings.push(`附件 ${attachment} 未能删除：${errorMessage(error)}`)
          }
        }
      }

      // The projection-cache plugin flushes a closing Session asynchronously.
      // Give that write a moment to settle, remove a late checkpoint, and do
      // not claim success while a cache file for a deleted Session still exists.
      if (summary.liveDisposed > 0) await new Promise(resolve => setTimeout(resolve, 60))
      summary.cacheFiles = await removeMatchingCacheFiles([...deletedSet])
      const cacheLeft = await matchingCacheFiles([...deletedSet])
      if (cacheLeft.length > 0) warnings.push(`投影缓存未完全清理：${cacheLeft.map(file => path.basename(file)).join('、')}`)

      for (const id of removedIds) {
        try {
          if (await persistence.stat(id) === undefined) ctx.emit('api-session/removed', id)
        } catch {
          // The deletion summary below remains authoritative.
        }
      }

      return {
        ok: true,
        sessionId,
        summary,
        removedSessionIds: removedIds,
        warnings,
      }
    })
  }
  return { buildPlan, erase, flush: () => queue }
}

class SessionEraser {
  constructor(ctx, host) {
    this.ctx = ctx
    this.host = host
    this.typertRemote = Object.freeze({
      service: this,
      serviceKey: 'sessionPermadelete',
      namespace: 'sessionPermadelete',
    })
  }

  async plan(sessionId) {
    return this.host.buildPlan(sessionId)
  }

  async erase(sessionId) {
    return this.host.erase(sessionId)
  }
}

// DSH 0.4.0-rc.2 builds ordinary TypeScript packages into generated typert
// artifacts. Local bundles are plain JavaScript, so publish the same version-1
// method markers that the @Remote decorator would install, allowing Gateway
// source-mode dispatch to discover the methods.
Object.defineProperty(SessionEraser.prototype, REMOTE_METHODS, {
  configurable: true,
  value: Object.freeze({
    version: 1,
    methods: Object.freeze([
      Object.freeze({ method: 'plan', invocation: Object.freeze({ kind: 'direct' }) }),
      Object.freeze({ method: 'erase', invocation: Object.freeze({ kind: 'direct' }) }),
    ]),
  }),
})

/**
 * Mount the Host service. No generated Client-side Remote contribution is
 * needed for the Host itself; client.js supplies the matching strict local
 * invocation descriptors.
 * @param ctx - plugin context.
 */
export function apply(ctx) {
  const host = createHost(ctx)
  const service = new SessionEraser(ctx, host)
  ctx.provide('sessionPermadelete', service)
  // A newly installed bundle can join the client graph after the page already
  // has its boot manifest. Re-publish the graph once this Host half is active
  // so connected pages can pick up the Client half without restarting DSH.
  // The method is intentionally optional: the graph still loads on next start.
  setTimeout(() => {
    try { ctx.get('pluginEvents')?.publishGraph?.() } catch {}
  }, 800)
}
