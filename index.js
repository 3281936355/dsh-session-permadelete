/**
 * Permanent Session deletion for the local DSH profile.
 *
 * The shipped Session persistence seam intentionally has no delete API. This
 * plugin therefore removes the current JSONL generation directory after the
 * owning Agent has been torn down through the same Cordis lifecycle effect
 * that owns it, then clears the Session's cached projections, workspace
 * membership, archive/pin markers, scheduled deliveries, and content-addressed
 * attachments that no remaining Session references.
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
 * No public delete/dispose-Agent API exists in DSH 0.3.0-rc.5.
 */
async function disposeLiveAgent(ctx, sessionId) {
  const agent = ctx.agents.get(sessionId)
  if (agent === undefined) return false
  const lifecycle = findAgentLifecycle(ctx, sessionId)
  if (lifecycle === undefined) {
    throw new Error('当前 DSH 的 Agent 生命周期接口已变化，无法安全停止运行中的会话。请重启 DSH 后重试。')
  }
  await lifecycle()
  if (ctx.agents.get(sessionId) !== undefined || ctx.sessions.get(sessionId) !== undefined) {
    throw new Error('运行中的会话未能正常停止，未删除任何文件。')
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
    let blockCode
    let reason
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
      try {
        const dir = sessionDirOf(snapshot, id)
        if (dir !== undefined) sizeBytes += await pathSize(dir)
      } catch (error) {
        blockCode = error?.code === 'UNSUPPORTED_BACKEND' ? 'unsupported-backend' : 'layout-mismatch'
        reason = errorMessage(error)
      }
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
    if (!canDelete && reason === undefined) reason = '会话存储布局无法识别。'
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

      const all = await persistence.list()
      const headers = new Map(all.map(item => [item.header.id, item.header]))
      headers.set(sessionId, root.header)
      const ids = deletionSet(sessionId, [...headers.values()])
      const idSet = new Set(ids)
      const initialSnapshots = new Map(all.map(item => [item.header.id, item]))
      initialSnapshots.set(sessionId, root)
      const workspace = ctx.get('workspaceRegistry')
      const archivedBefore = new Set(workspace?.archivedSessionIds ?? [])
      const pinnedBefore = new Set(workspace?.pinnedSessionIds ?? [])
      const archivedByUs = []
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

      const rollbackArchives = async () => {
        if (workspace === undefined) return
        for (const id of [...archivedByUs].reverse()) {
          try {
            await workspace.unarchiveSession(id)
            if (pinnedBefore.has(id)) await workspace.pinSession(id)
          } catch {
            // Best effort: the original error remains the actionable one.
          }
        }
      }

      let scheduleTasks = []
      try {
        scheduleTasks = await scheduleTasksFor(ids)
      } catch (error) {
        warnings.push(`未能读取定时任务：${errorMessage(error)}`)
      }
      summary.schedules = scheduleTasks.length

      if (workspace !== undefined) {
        try {
          for (const id of ids) {
            if (archivedBefore.has(id)) continue
            await workspace.archiveSession(id, { stopActivity: true })
            archivedByUs.push(id)
          }
        } catch (error) {
          await rollbackArchives()
          return { ok: false, code: 'archive-failed', message: `无法停止会话相关任务：${errorMessage(error)}` }
        }
      }

      // Stop and drain every live Agent first, releasing its Session writer.
      try {
        for (const id of ids) {
          if (await disposeLiveAgent(ctx, id)) summary.liveDisposed++
        }
      } catch (error) {
        await rollbackArchives()
        return { ok: false, code: 'stop-failed', message: errorMessage(error) }
      }

      // Archive stops active deliveries; remove paused/ended rows that still name a deleted Session.
      const schedule = ctx.get('schedule')
      if (schedule !== undefined) {
        for (const task of scheduleTasks) {
          try {
            await schedule.edit({ id: task.id, action: 'delete' })
          } catch (error) {
            warnings.push(`定时任务「${task.title}」未能移除：${errorMessage(error)}`)
          }
        }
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

      const removedIds = []
      const failures = []
      const projectDirs = new Set()
      const cacheCandidates = new Set(ids)

      for (const id of ids) {
        try {
          let fresh
          let statKnown = true
          try {
            fresh = await persistence.stat(id)
          } catch (error) {
            statKnown = false
            warnings.push(`无法读取 ${id} 的最新状态，继续尝试清理已知文件：${errorMessage(error)}`)
          }
          const snapshot = fresh ?? initialSnapshots.get(id)
          const dir = sessionDirOf(snapshot, id)
          if (dir !== undefined) {
            projectDirs.add(path.dirname(dir))
            summary.bytes += await pathSize(dir)
            await fs.rm(dir, { recursive: true, force: true })
            removedIds.push(id)
          } else if (statKnown && fresh === undefined) {
            // An unmaterialized Session has no log directory; its live state is already gone.
            removedIds.push(id)
          } else if (!statKnown) {
            failures.push(`${id}：无法确认会话状态，文件未删除。`)
          }
        } catch (error) {
          failures.push(`${id}：${errorMessage(error)}`)
        }
      }
      for (const projectDir of projectDirs) {
        try {
          await fs.rmdir(projectDir)
        } catch {
          // Not empty or already removed; both are fine.
        }
      }

      summary.cacheFiles = await removeMatchingCacheFiles([...cacheCandidates])

      if (workspace !== undefined) {
        for (const id of ids) {
          try {
            if (workspace.archivedSessionIds.includes(id)) await workspace.unarchiveSession(id)
            if (workspace.pinnedSessionIds.includes(id)) await workspace.unpinSession(id)
            for (const entity of workspace.list()) {
              if (!entity.sessionIds.includes(id)) continue
              await entity.detachSession(id)
              summary.workspaceLinks++
            }
          } catch (error) {
            warnings.push(`未能清理工作区关联：${errorMessage(error)}`)
          }
        }
      }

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
      summary.cacheFiles += await removeMatchingCacheFiles([...cacheCandidates])
      const cacheLeft = await matchingCacheFiles([...cacheCandidates])
      if (cacheLeft.length > 0) warnings.push(`投影缓存未完全清理：${cacheLeft.map(file => path.basename(file)).join('、')}`)

      for (const id of ids) {
        try {
          if (await persistence.stat(id) === undefined) ctx.emit('api-session/removed', id)
        } catch {
          // The deletion summary below remains authoritative.
        }
      }

      summary.sessions = removedIds.length
      summary.hiddenDescendants = Math.max(0, removedIds.length - (removedIds.includes(sessionId) ? 1 : 0))
      const allRemoved = removedIds.length === ids.length && failures.length === 0
      if (!allRemoved) {
        // Some live state or files may remain; do not report success.
        return {
          ok: false,
          code: 'partial-failure',
          message: failures.length > 0 ? `部分会话文件无法删除：${failures.join('；')}` : '部分会话状态未能删除，请重试。',
          summary,
          removedSessionIds: removedIds,
          warnings,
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

// DSH 0.3.0-rc.5 builds ordinary TypeScript packages into generated typert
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
