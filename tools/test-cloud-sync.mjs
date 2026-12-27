import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { createSyncServer } from '../server/sync-server.mjs'
import { CloudSync, consumeSyncLink } from '../js/cloud-sync.js'
import { createInitialState, sanitizeState } from '../js/store.js'
import { sameProgress } from '../js/sync-merge.js'
import { PT, RM, STATUS, ACTION } from '../js/engine.js'

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'xigai-cloud-test-'))
const token = randomBytes(32).toString('base64url')
const stateFile = path.join(temp, 'state.json')
const server = createSyncServer({ tokenHash: createHash('sha256').update(token).digest('hex'), stateFile, maxBodyBytes: 1024 * 1024 })
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const endpoint = `http://127.0.0.1:${server.address().port}/api/xigai-sync/state`
const clone = value => JSON.parse(JSON.stringify(value))
const clients = []

function storage() {
  const values = new Map()
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) }
}

function client(initial, store = storage(), fetcher = fetch, localStateAvailable = true) {
  const device = { state: initial }
  device.sync = new CloudSync({ token, endpoint, storage: store, getState: () => device.state,
    applyState: state => { device.state = state }, fetcher, localStateAvailable, debounceMs: 10000, timeoutMs: 3000 })
  clients.push(device.sync)
  return device
}

function paper(id, syncId, startedAt) {
  return { id, syncId, practiceType: PT.RECITE, reciteMode: RM.TEST, questionIds: [1, 2],
    currentIndex: 0, deadlineAt: 0, startedAt, lastActiveAt: startedAt, accumulatedMs: 0, status: STATUS.ACTIVE,
    answers: { 1: { actionType: ACTION.SELECTED, selectedAnswer: 'A', isCorrect: true, answeredAt: startedAt, dwellMs: 10 } } }
}

async function readRemote() {
  const response = await fetch(endpoint, { headers: { Authorization: `Bearer ${token}` } })
  assert.equal(response.status, 200)
  assert.match(response.headers.get('cache-control'), /no-store/)
  return response.json()
}

try {
  assert.equal((await fetch(endpoint)).status, 401)
  assert.equal((await fetch(endpoint, { headers: { Authorization: `Bearer ${token}`, Origin: 'https://unrelated.invalid' } })).status, 403)
  const preflight = await fetch(endpoint, { method: 'OPTIONS', headers: { Origin: 'https://test.caeamer.com' } })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://test.caeamer.com')
  const linkStorage = storage()
  let replaced = ''
  assert.equal(consumeSyncLink(linkStorage, { hash: `#sync=${token}`, pathname: '/', search: '' }, { replaceState: (_, __, url) => { replaced = url } }), token)
  assert.equal(replaced, '/#/library')
  assert.equal(consumeSyncLink(linkStorage, { hash: '#/library' }, {}), token)
  console.log('✓ 私人链接只需首次使用，未授权和跨站请求被拒绝')

  const old = createInitialState()
  old.favorites[1] = 100
  old.notes[1] = { content: '浏览器旧笔记', updatedAt: 100 }
  old.sessions.push(paper(1, undefined, 100))
  old.nextSessionId = 2
  const a = client(sanitizeState(old))
  assert.equal(await a.sync.syncNow(), true)
  const b = client(createInitialState())
  assert.equal(await b.sync.syncNow(), true)
  assert.ok(sameProgress(a.state, b.state))
  assert.equal(b.state.notes[1].content, '浏览器旧笔记')
  assert.equal(b.state.sessions[0].answers[1].selectedAnswer, 'A')
  console.log('✓ 首次上云迁移旧记录，另一台设备自动恢复收藏、笔记和练习')

  a.state.sessions.push(paper(2, 'paper-a', 200)); a.state.nextSessionId = 3
  b.state.sessions.push(paper(2, 'paper-b', 300)); b.state.nextSessionId = 3
  a.state.notes[2] = { content: '手机笔记', updatedAt: 200 }
  b.state.favorites[2] = 300
  assert.deepEqual(await Promise.all([a.sync.syncNow(), b.sync.syncNow()]), [true, true])
  await a.sync.syncNow(); await b.sync.syncNow()
  assert.ok(sameProgress(a.state, b.state))
  for (const device of [a,b]) {
    assert.equal(device.state.sessions.length, 3)
    assert.equal(new Set(device.state.sessions.map(s => s.id)).size, 3)
  }
  assert.equal(b.state.notes[2].content, '手机笔记')
  assert.equal(a.state.favorites[2], 300)
  console.log('✓ 两台设备并发修改不覆盖数据，编号冲突的练习独立保留')

  delete a.state.favorites[1]
  a.state.notes[1] = { content: '较新的笔记', updatedAt: 400 }
  b.state.wrongAnswers[2] = { wrongCount: 1, reviewCorrectCount: 0, lastWrongAt: 500, mastered: false }
  await a.sync.syncNow(); await b.sync.syncNow(); await a.sync.syncNow()
  assert.equal(b.state.favorites[1], undefined)
  assert.equal(b.state.notes[1].content, '较新的笔记')
  assert.equal(a.state.wrongAnswers[2].wrongCount, 1)
  console.log('✓ 删除收藏、备注更新和错题变更跨设备保留')

  const current = await readRemote()
  const stale = await fetch(endpoint, { method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ baseRevision: current.revision - 1, state: createInitialState() }) })
  assert.equal(stale.status, 409)
  assert.equal((await readRemote()).revision, current.revision)

  let offline = false
  const c = client(createInitialState(), storage(), (...args) => offline ? Promise.reject(new Error('offline')) : fetch(...args))
  await c.sync.syncNow()
  offline = true
  c.state.notes[2] = { content: '离线编辑', updatedAt: 600 }
  assert.equal(await c.sync.syncNow(), false)
  assert.equal(c.state.notes[2].content, '离线编辑')
  offline = false
  assert.equal(await c.sync.syncNow(), true)
  await a.sync.syncNow()
  assert.equal(a.state.notes[2].content, '离线编辑')
  console.log('✓ 旧版本号不能覆盖云端，离线进度恢复联网后补传')

  const recovered = client(createInitialState(), c.sync.storage, fetch, false)
  await recovered.sync.syncNow()
  assert.equal(recovered.state.notes[2].content, '离线编辑')
  assert.ok(sameProgress(recovered.state, c.state))
  console.log('✓ 浏览器本地学习记录丢失时，旧同步标记不会误删云端备份')

  a.state = createInitialState()
  a.sync.replace()
  await a.sync.syncNow()
  const cleared = await readRemote()
  assert.equal(cleared.generation, 1)
  b.state.notes[2] = { content: '另一个设备的旧编辑', updatedAt: 700 }
  await b.sync.syncNow()
  assert.ok(sameProgress(b.state, createInitialState()))
  assert.ok(sameProgress((await readRemote()).state, createInitialState()))
  console.log('✓ 主动清除同步到所有设备，旧设备不会重新上传已清除的记录')

  const persisted = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
  assert.ok(sameProgress(persisted.state, createInitialState()))
  assert.equal(persisted.revision, cleared.revision)
  console.log('✓ 云端文件实际落盘，重启可读取已确认的版本')
} finally {
  clients.forEach(c => c.dispose())
  await new Promise(resolve => server.close(resolve))
  fs.rmSync(stateFile, { force: true })
  fs.rmdirSync(temp)
}
