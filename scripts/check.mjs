#!/usr/bin/env node
/**
 * Dependency-free release checks for dsh-session-permadelete.
 *
 * Run with: node scripts/check.mjs
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import vm from 'node:vm'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = relative => readFileSync(path.join(root, relative), 'utf8')
const mustExist = relative => {
  const file = path.join(root, relative)
  assert.ok(existsSync(file), `missing file: ${relative}`)
  assert.ok(statSync(file).size > 0, `empty file: ${relative}`)
}
const checks = []
const check = async (name, run) => {
  await run()
  checks.push(name)
  console.log(`ok - ${name}`)
}

const pkg = JSON.parse(read('package.json'))
const screenshotList = JSON.parse(read('screenshots.json'))

await check('manifest and public files', () => {
  assert.equal(pkg.name, 'dsh-session-permadelete')
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/)
  assert.equal(pkg.license, 'MIT')
  assert.equal(pkg.engines?.dsh, '^0.4.0-rc.2')
  assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml')
  assert.equal(pkg.dsh?.client?.platform, 'web')
  assert.equal(pkg.exports?.['.'], './index.js')
  assert.equal(pkg.exports?.['./client'], './client.js')
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('CHANGELOG.md'))
  assert.ok(pkg.files.includes('README.en.md'))
  assert.match(read('README.md'), /[\u4e00-\u9fff]/)
  assert.doesNotMatch(read('README.en.md'), /[\u4e00-\u9fff]/,
    'README.en.md must stay English so the marketplace detects the English locale')
  // Release checks stay in the repository only. Shipping them made the
  // marketplace's static scanner report child_process/vm as plugin capabilities.
  assert.ok(!pkg.files.includes('scripts'), 'development checks must not be published')
  for (const file of [
    'index.js', 'client.js', 'cordis.patch.yml', 'icon.svg', 'README.md', 'README.en.md', 'CHANGELOG.md',
    'LICENSE', 'locale/en.json', 'locale/zh.json', 'screenshots.json',
  ]) mustExist(file)
})

await check('catalog metadata and screenshots', () => {
  for (const locale of ['en', 'zh']) {
    const dict = JSON.parse(read(`locale/${locale}.json`))
    assert.ok(dict.meta?.title && dict.meta?.description, `missing ${locale} metadata`)
  }
  assert.ok(Array.isArray(screenshotList) && screenshotList.length > 0)
  for (const file of screenshotList) mustExist(file)
})

await check('JavaScript syntax', () => {
  for (const file of ['index.js', 'client.js', 'scripts/check.mjs']) {
    execFileSync(process.execPath, ['--check', path.join(root, file)], { stdio: 'pipe' })
  }
})

await check('host helper invariants', async () => {
  const tempDir = mkdtempSync(path.join(tmpdir(), 'dsh-session-permadelete-check-'))
  try {
    const hostCopy = path.join(tempDir, 'host.mjs')
    const source = `${read('index.js')}\nexport { collectAttachmentDetails, mergeAttachmentDetails, isSafeStoredName, deletionSet, deletionErrorMessage, createHost }\n`
    writeFileSync(hostCopy, source, 'utf8')
    const host = await import(pathToFileURL(hostCopy).href)

    const imageHash = 'a'.repeat(64)
    const fileHash = 'b'.repeat(64)
    const refs = new Map()
    host.collectAttachmentDetails({
      type: 'image',
      attachment: {
        attachmentId: `sha256:${imageHash}`,
        mediaType: 'image/png',
        bytes: 120,
        width: 20,
        height: 10,
      },
    }, refs)
    host.collectAttachmentDetails({
      type: 'file',
      attachment: { attachmentId: `sha256:${fileHash}`, name: 'report.txt', bytes: 42 },
    }, refs)
    assert.ok(refs.get(`sha256:${imageHash}`).has('image'))
    assert.ok(refs.get(`sha256:${fileHash}`).has('file:report.txt'))

    const merged = new Map()
    host.mergeAttachmentDetails(merged, refs)
    host.mergeAttachmentDetails(merged, refs)
    assert.equal(merged.size, 2)
    assert.equal(merged.get(`sha256:${imageHash}`).size, 1)

    assert.equal(host.isSafeStoredName('report.txt'), true)
    for (const unsafe of ['', '.', '..', '../secret', 'dir/file.txt', 'dir\\file.txt', 'a\u0000b']) {
      assert.equal(host.isSafeStoredName(unsafe), false, `unsafe name accepted: ${JSON.stringify(unsafe)}`)
    }

    const headers = [
      { id: 'root', isSeeded: false },
      { id: 'sub', parentSession: 'root', origin: 'subagent', isSeeded: false },
      { id: 'side', parentSession: 'root', origin: 'side', isSeeded: false },
      { id: 'nested', parentSession: 'sub', origin: 'subagent', isSeeded: false },
      { id: 'fork', parentSession: 'root', isSeeded: false },
      { id: 'rewind', parentSession: 'root', origin: 'rewind', isSeeded: false },
      { id: 'fork-child', parentSession: 'fork', origin: 'subagent', isSeeded: false },
    ]
    assert.deepEqual(host.deletionSet('root', headers), ['root', 'sub', 'side', 'nested'])

    assert.equal(
      host.deletionErrorMessage({ name: 'SessionAlreadyOwnedError', message: 'raw' }),
      '会话仍被另一个 DSH 进程占用；请先关闭占用它的 DSH 窗口后重试。',
    )
    assert.match(
      host.deletionErrorMessage({ name: 'WorkspaceSessionReleaseTimeoutError', message: 'raw' }),
      /等待内存中的会话停止超时/,
    )
    assert.equal(host.deletionErrorMessage(new Error('raw failure')), 'raw failure')
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})

await check('host erase orchestration', async () => {
  const tempRoot = mkdtempSync(path.join(tmpdir(), 'dsh-session-permadelete-host-'))
  const previousHome = process.env.DSH_HOME
  try {
    process.env.DSH_HOME = tempRoot
    const hostCopy = path.join(tempRoot, 'host.mjs')
    writeFileSync(hostCopy, `${read('index.js')}\nexport { createHost }\n`, 'utf8')
    const host = await import(pathToFileURL(hostCopy).href)

    const rootId = 'session-root'
    const subagentId = 'session-subagent'
    const sideId = 'session-side'
    const otherId = 'session-other'
    const liveId = 'session-live'
    const imageOnly = 'a'.repeat(64)
    const fileOnly = 'b'.repeat(64)
    const sharedImage = 'c'.repeat(64)
    const lateImage = 'd'.repeat(64)
    const headers = {
      [rootId]: { id: rootId, isSeeded: false, createdAt: 1 },
      [subagentId]: { id: subagentId, isSeeded: false, createdAt: 2, parentSession: rootId, origin: 'subagent' },
      [sideId]: { id: sideId, isSeeded: false, createdAt: 3, parentSession: rootId, origin: 'side' },
      [otherId]: { id: otherId, isSeeded: false, createdAt: 4 },
      [liveId]: { id: liveId, isSeeded: false, createdAt: 5 },
    }
    const snapshots = new Map(Object.entries(headers).map(([id, header]) => [id, {
      header, eventCount: 1, sizeBytes: 100,
    }]))
    const imageRef = hash => ({ type: 'image', attachment: {
      attachmentId: `sha256:${hash}`, mediaType: 'image/png', bytes: 10, width: 2, height: 2,
    } })
    const fileRef = { type: 'file', attachment: {
      attachmentId: `sha256:${fileOnly}`, bytes: 20, name: 'report.txt',
    } }
    const events = new Map([
      [rootId, [{ type: 'user/message', data: { content: [imageRef(imageOnly), imageRef(sharedImage), imageRef(lateImage)] } }]],
      [subagentId, []],
      [sideId, [{ type: 'user/message', data: { content: [fileRef] } }]],
      [otherId, [{ type: 'user/message', data: { content: [imageRef(sharedImage)] } }]],
      [liveId, []],
    ])
    const persistence = {
      capabilities: () => ({ delete: true }),
      list: async () => [...snapshots.values()],
      stat: async id => snapshots.get(id),
      open: async id => {
        if (!snapshots.has(id)) throw new Error(`missing session ${id}`)
        return {
          read: async (offset = 0, length = 1000) => {
            const all = events.get(id) ?? []
            const slice = all.slice(offset, offset + length)
            return { events: slice }
          },
          close: async () => {},
        }
      },
    }
    const agents = { get: () => undefined }
    const liveEvents = []
    const liveSessions = new Map([[liveId, { id: liveId, snapshotEvents: () => liveEvents }]])
    const sessions = { get: id => liveSessions.get(id), list: () => [...liveSessions.values()] }
    const archived = new Set()
    const pinned = new Set([rootId])
    const workspaceCalls = { archive: [], delete: [] }
    const workspaceEntity = {
      get sessionIds() { return workspaceEntityState.members },
    }
    const workspaceEntityState = { members: [rootId, otherId] }
    const workspaceRegistry = {
      get archivedSessionIds() { return [...archived] },
      get pinnedSessionIds() { return [...pinned] },
      list: () => [workspaceEntity],
      archiveSession: async (id, options) => {
        workspaceCalls.archive.push({ id, options })
        archived.add(id)
        pinned.delete(id)
      },
      unarchiveSession: async id => { archived.delete(id) },
      pinSession: async id => { pinned.add(id) },
      deleteSession: async id => {
        workspaceCalls.delete.push(id)
        const gone = [rootId, subagentId, sideId]
        // Simulate another open Session committing a new reference while the
        // official deletion is still running.
        liveEvents.push({ type: 'user/message', data: { content: [imageRef(lateImage)] } })
        for (const member of gone) {
          snapshots.delete(member)
          archived.delete(member)
          pinned.delete(member)
        }
        workspaceEntityState.members = workspaceEntityState.members.filter(member => !gone.includes(member))
        return gone
      },
    }
    let scheduleTasks = [
      { id: 'task-root', title: 'Root task', target: { kind: 'session', sessionId: rootId }, status: 'active' },
      { id: 'task-side', title: 'Side task', target: { kind: 'session', sessionId: sideId }, status: 'paused' },
      { id: 'task-other', title: 'Other task', target: { kind: 'session', sessionId: otherId }, status: 'active' },
      { id: 'task-new', title: 'New target', target: { kind: 'new' }, status: 'active' },
    ]
    const schedule = {
      catalog: async () => scheduleTasks.map(task => ({ ...task })),
      edit: async request => {
        if (request.action === 'delete') {
          scheduleTasks = scheduleTasks.filter(task => task.id !== request.id)
          return { id: request.id, deleted: true }
        }
        return { id: request.id }
      },
    }
    const emitted = []
    const ctx = {
      agents,
      sessions,
      sessionPersistence: persistence,
      workspaceRegistry,
      schedule,
      get: name => ({ sessionPersistence: persistence, agents, sessions, workspaceRegistry, schedule })[name],
      emit: (name, value) => { emitted.push([name, value]) },
    }

    const attachments = path.join(tempRoot, 'attachments', 'v1')
    const writeFixture = (relative, value = 'fixture') => {
      const file = path.join(attachments, relative)
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, value)
      return file
    }
    const imageOnlyPath = writeFixture(path.join('objects', imageOnly.slice(0, 2), imageOnly))
    const sharedImagePath = writeFixture(path.join('objects', sharedImage.slice(0, 2), sharedImage))
    const lateImagePath = writeFixture(path.join('objects', lateImage.slice(0, 2), lateImage))
    const fileAliasPath = writeFixture(path.join('files', fileOnly.slice(0, 2), fileOnly, 'report.txt'))
    const fileObjectPath = writeFixture(path.join('file-objects', fileOnly.slice(0, 2), fileOnly))
    const cacheDir = path.join(tempRoot, 'storages', 'session_projcache', 'sessions')
    mkdirSync(cacheDir, { recursive: true })
    const cachePath = path.join(cacheDir, `${rootId}.json`)
    writeFileSync(cachePath, '{}')

    const pluginHost = host.createHost(ctx)
    const plan = await pluginHost.buildPlan(rootId)
    assert.equal(plan.canDelete, true)
    assert.equal(plan.hiddenDescendants, 2)
    assert.equal(plan.scheduleCount, 2)
    assert.equal(plan.attachmentCount, 4)

    const result = await pluginHost.erase(rootId)
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.deepEqual(Array.from(result.removedSessionIds), [rootId, subagentId, sideId])
    assert.equal(result.summary.sessions, 3)
    assert.equal(result.summary.hiddenDescendants, 2)
    assert.equal(result.summary.schedules, 2)
    assert.equal(result.summary.attachments, 2)
    assert.equal(result.summary.cacheFiles, 1)
    assert.equal(workspaceCalls.archive.length, 1)
    assert.equal(workspaceCalls.archive[0].id, rootId)
    assert.equal(workspaceCalls.archive[0].options.stopActivity, true)
    assert.deepEqual(workspaceCalls.delete, [rootId])
    assert.deepEqual(workspaceEntityState.members, [otherId])
    assert.equal(archived.size, 0)
    assert.equal(pinned.size, 0)
    assert.deepEqual([...snapshots.keys()], [otherId, liveId])
    assert.deepEqual(scheduleTasks.map(task => task.id), ['task-other', 'task-new'])
    assert.equal(existsSync(imageOnlyPath), false)
    assert.equal(existsSync(sharedImagePath), true)
    assert.equal(existsSync(lateImagePath), true)
    assert.equal(existsSync(fileAliasPath), false)
    assert.equal(existsSync(fileObjectPath), false)
    assert.equal(existsSync(cachePath), false)
    assert.deepEqual(emitted.map(([name, value]) => `${name}:${value}`).sort(), [
      `api-session/removed:${rootId}`,
      `api-session/removed:${subagentId}`,
      `api-session/removed:${sideId}`,
    ].sort())
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    rmSync(tempRoot, { recursive: true, force: true })
  }
})

await check('host failure handling', async () => {
  const tempRoot = mkdtempSync(path.join(tmpdir(), 'dsh-session-permadelete-fail-'))
  const previousHome = process.env.DSH_HOME
  try {
    process.env.DSH_HOME = tempRoot
    const hostCopy = path.join(tempRoot, 'host.mjs')
    writeFileSync(hostCopy, `${read('index.js')}\nexport { createHost }\n`, 'utf8')
    const host = await import(pathToFileURL(hostCopy).href)

    const rootId = 'session-locked'
    const header = { id: rootId, isSeeded: false, createdAt: 1 }
    const snapshots = new Map([[rootId, { header, eventCount: 0, sizeBytes: 0 }]])
    let deleteSupported = true
    const persistence = {
      capabilities: () => ({ delete: deleteSupported }),
      list: async () => [...snapshots.values()],
      stat: async id => snapshots.get(id),
      open: async id => {
        if (!snapshots.has(id)) throw new Error(`missing session ${id}`)
        return { read: async () => ({ events: [] }), close: async () => {} }
      },
    }
    const agents = { get: () => undefined }
    const sessions = { get: () => undefined, list: () => [] }
    const archived = new Set()
    const pinned = new Set([rootId])
    const calls = { archive: 0, unarchive: 0, pin: 0, delete: 0 }
    const workspaceRegistry = {
      get archivedSessionIds() { return [...archived] },
      get pinnedSessionIds() { return [...pinned] },
      list: () => [{ sessionIds: [rootId] }],
      archiveSession: async id => {
        calls.archive++
        archived.add(id)
        pinned.delete(id)
      },
      unarchiveSession: async id => { calls.unarchive++; archived.delete(id) },
      pinSession: async id => { calls.pin++; pinned.add(id) },
      deleteSession: async () => {
        calls.delete++
        throw Object.assign(new Error('session is already owned'), { name: 'SessionAlreadyOwnedError' })
      },
    }
    const schedule = {
      catalog: async () => [],
      edit: async () => { throw new Error('unexpected schedule edit') },
    }
    const ctx = {
      agents,
      sessions,
      sessionPersistence: persistence,
      workspaceRegistry,
      schedule,
      get: name => ({ sessionPersistence: persistence, agents, sessions, workspaceRegistry, schedule })[name],
      emit: () => {},
    }
    const pluginHost = host.createHost(ctx)

    const plan = await pluginHost.buildPlan(rootId)
    assert.equal(plan.canDelete, true)
    const failed = await pluginHost.erase(rootId)
    assert.equal(failed.ok, false)
    assert.equal(failed.code, 'delete-failed')
    assert.match(failed.message, /另一个 DSH 进程/)
    assert.equal(calls.archive, 1)
    assert.equal(calls.delete, 1)
    assert.equal(calls.unarchive, 1)
    assert.deepEqual([...archived], [])
    assert.deepEqual([...pinned], [rootId])
    assert.equal(snapshots.has(rootId), true)

    deleteSupported = false
    const blockedPlan = await pluginHost.buildPlan(rootId)
    assert.equal(blockedPlan.exists, true)
    assert.equal(blockedPlan.canDelete, false)
    assert.equal(blockedPlan.blockCode, 'unsupported-backend')
    const blocked = await pluginHost.erase(rootId)
    assert.equal(blocked.ok, false)
    assert.equal(blocked.code, 'unsupported-backend')
    assert.equal(calls.archive, 1)
    assert.equal(calls.delete, 1)

    const invalidPlan = await pluginHost.buildPlan('../outside')
    assert.equal(invalidPlan.exists, false)
    assert.equal(invalidPlan.blockCode, 'invalid-id')
    const invalidErase = await pluginHost.erase('../outside')
    assert.equal(invalidErase.ok, false)
    assert.equal(invalidErase.code, 'invalid-id')
    const missingPlan = await pluginHost.buildPlan('session-missing')
    assert.equal(missingPlan.exists, false)
    assert.equal(missingPlan.blockCode, 'not-found')
    const missingErase = await pluginHost.erase('session-missing')
    assert.equal(missingErase.ok, false)
    assert.equal(missingErase.code, 'not-found')
    assert.equal(calls.delete, 1)
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    rmSync(tempRoot, { recursive: true, force: true })
  }
})

await check('client registration surface', async () => {
  const registrations = []
  const sandbox = {
    window: { __ModuleLoader__: { load(registration) { registrations.push(registration) } } },
    console,
  }
  vm.runInNewContext(read('client.js'), sandbox, { filename: 'client.js' })
  assert.equal(registrations.length, 1)
  assert.equal(registrations[0].id, 'dsh-session-permadelete')

  const fakeReact = {
    createElement: (...args) => args,
    useSyncExternalStore: () => null,
    useRef: () => ({ current: null }),
    useEffect: () => {},
  }
  const fakeZod = { string: () => ({}), unknown: () => ({}) }
  const mod = registrations[0].factory(id => {
    if (id === 'react') return fakeReact
    if (id === 'zod') return fakeZod
    throw new Error(`unexpected client require: ${id}`)
  })
  assert.ok(mod.inject.includes('remote'))
  assert.ok(mod.inject.includes('slots'))

  const slots = []
  const menus = []
  let contribution
  let remoteAccessKey
  const ctx = {
    locale: {
      register: () => {},
      bind: () => key => key,
    },
    remote: {
      $mount: async value => { contribution = value },
    },
    slots: {
      inject: (name, callback) => callback(),
      register: registration => { slots.push(registration); return () => {} },
    },
    contextMenus: {
      register: registration => { menus.push(registration); return () => {} },
      notify: () => {},
    },
    effect: execute => execute(),
    get: key => {
      remoteAccessKey = key
      if (key !== 'remote:sessionPermadelete') return undefined
      return {
        plan: async () => ({
          ok: true,
          value: {
            exists: true, canDelete: true, hiddenDescendants: 0, eventCount: 0,
            sizeBytes: 0, live: false, scheduleCount: 0, attachmentCount: 0,
          },
        }),
        erase: async () => ({ ok: true, value: { ok: true, warnings: [] } }),
      }
    },
    logger: { info: () => {} },
  }
  await mod.apply(ctx)

  assert.equal(contribution.package, 'dsh-session-permadelete')
  assert.deepEqual(Array.from(contribution.descriptors, descriptor => descriptor.method), ['plan', 'erase'])
  for (const descriptor of contribution.descriptors) {
    assert.equal(descriptor.namespace, 'sessionPermadelete')
    assert.equal(descriptor.service, 'sessionPermadelete')
    assert.equal(descriptor.invocation.kind, 'direct')
    assert.equal(descriptor.parameters[0].codec.mode, 'strict')
    assert.equal(descriptor.parameters[0].codec.typeSymbol, 'dsh-session-permadelete#SessionId')
    assert.equal(descriptor.result.mode, 'strict')
    assert.ok(descriptor.result.typeSymbol)
  }
  assert.ok(slots.some(slot => slot.name === 'shell.overlay' && slot.id === 'session-permadelete.dialog'))
  assert.ok(slots.some(slot => slot.name === 'contextMenu.icon' && slot.key === 'sessionPermadelete.trash'))
  assert.equal(menus.length, 1)
  assert.equal(menus[0].id, 'sessionPermadelete.delete')
  const action = menus[0].resolve({ sessionId: 'session-check', displayTitle: 'Check' })[0]
  assert.equal(action.id, 'sessionPermadelete.delete')
  assert.equal(action.icon.key, 'sessionPermadelete.trash')
  action.run()
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(remoteAccessKey, 'remote:sessionPermadelete')
})

await check('no personal data in tracked files', () => {
  const denied = [
    /qq\.com/i,
    /C:\\Users\\/i,
    /D:\\开发/i,
    new RegExp('gh' + 'p_[A-Za-z0-9]'),
    new RegExp('github' + '_pat_[A-Za-z0-9_]'),
  ]
  const files = [
    'package.json', 'README.md', 'README.en.md', 'index.js', 'client.js', 'cordis.patch.yml', 'CHANGELOG.md',
    'LICENSE', 'screenshots.json', 'locale/en.json', 'locale/zh.json', 'scripts/check.mjs',
  ]
  for (const file of files) {
    const text = read(file)
    for (const pattern of denied) assert.doesNotMatch(text, pattern, `sensitive pattern in ${file}`)
  }
})

console.log(`\n${checks.length} checks passed.`)
