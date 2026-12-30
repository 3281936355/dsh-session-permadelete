#!/usr/bin/env node
/**
 * Dependency-free release checks for dsh-session-permadelete.
 *
 * Run with: node scripts/check.mjs
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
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
  for (const file of [
    'index.js', 'client.js', 'cordis.patch.yml', 'icon.svg', 'README.md', 'CHANGELOG.md',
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
    const source = `${read('index.js')}\nexport { collectAttachmentDetails, mergeAttachmentDetails, isSafeStoredName, deletionSet }\n`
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
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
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
    'package.json', 'README.md', 'index.js', 'client.js', 'cordis.patch.yml', 'CHANGELOG.md',
    'LICENSE', 'screenshots.json', 'locale/en.json', 'locale/zh.json', 'scripts/check.mjs',
  ]
  for (const file of files) {
    const text = read(file)
    for (const pattern of denied) assert.doesNotMatch(text, pattern, `sensitive pattern in ${file}`)
  }
})

console.log(`\n${checks.length} checks passed.`)
