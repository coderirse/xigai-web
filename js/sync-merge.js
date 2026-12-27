import { ACTION, STATUS } from './engine.js'
import { createInitialState, sessionSyncId } from './store.js?v=cloud-1'

export function equal(a, b) {
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && equal(a[key], b[key]))
}

function threeWay(base, local, remote, resolve) {
  if (equal(local, remote)) return local
  if (equal(local, base)) return remote
  if (equal(remote, base)) return local
  if (local == null || remote == null) return local ?? remote
  return resolve(local, remote)
}

function mergeRecords(base = {}, local = {}, remote = {}, resolve) {
  const result = {}
  for (const key of new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)])) {
    const value = threeWay(base[key], local[key], remote[key], resolve)
    if (value !== undefined) result[key] = value
  }
  return result
}

const newer = (field) => (a, b) => a[field] >= b[field] ? a : b

function mergeWrong(a, b) {
  const latest = a.lastWrongAt === b.lastWrongAt
    ? (a.reviewCorrectCount >= b.reviewCorrectCount ? a : b)
    : newer('lastWrongAt')(a, b)
  return { ...latest, wrongCount: Math.max(a.wrongCount, b.wrongCount) }
}

function mergeAnswer(a, b) {
  if (a.answeredAt !== b.answeredAt) return newer('answeredAt')(a, b)
  if (a.actionType === ACTION.SELECTED) return a
  if (b.actionType === ACTION.SELECTED) return b
  return a
}

function sessionContent(session) {
  if (!session) return undefined
  const { id, ...content } = session
  return { ...content, syncId: sessionSyncId(session) }
}

function sessionsById(state) {
  return Object.fromEntries((state?.sessions || []).map(s => [sessionSyncId(s), sessionContent(s)]))
}

function mergeSession(base, local, remote) {
  // Restart explicitly clears this paper and gives it a new start time.
  if (local.startedAt !== remote.startedAt) return newer('startedAt')(local, remote)
  const latest = newer('lastActiveAt')(local, remote)
  const completed = local.status === STATUS.COMPLETED || remote.status === STATUS.COMPLETED
  return {
    ...latest,
    status: completed ? STATUS.COMPLETED : latest.status,
    accumulatedMs: Math.max(local.accumulatedMs, remote.accumulatedMs),
    answers: mergeRecords(base?.answers, local.answers, remote.answers, mergeAnswer),
  }
}

/** Local numeric IDs are navigation IDs. They may differ across devices, but do not define a paper's identity. */
export function sameProgress(a, b) {
  if (!a || !b) return a === b
  return equal(a.settings, b.settings) && equal(a.favorites, b.favorites) &&
    equal(a.notes, b.notes) && equal(a.wrongAnswers, b.wrongAnswers) && equal(sessionsById(a), sessionsById(b))
}

/** Three-way merge: unchanged records take the remote change; intentional removals survive a sync. */
export function mergeProgress(base, local, remote) {
  if (!remote) return JSON.parse(JSON.stringify(local))
  const result = createInitialState()
  result.settings.askRestoreSession = threeWay(base?.settings?.askRestoreSession, local.settings.askRestoreSession,
    remote.settings.askRestoreSession, (a, b) => a && b)
  result.settings.configs = mergeRecords(base?.settings?.configs, local.settings.configs, remote.settings.configs, (a) => a)
  result.favorites = mergeRecords(base?.favorites, local.favorites, remote.favorites, Math.max)
  result.notes = mergeRecords(base?.notes, local.notes, remote.notes, newer('updatedAt'))
  result.wrongAnswers = mergeRecords(base?.wrongAnswers, local.wrongAnswers, remote.wrongAnswers, mergeWrong)

  const old = sessionsById(base)
  const left = sessionsById(local)
  const right = sessionsById(remote)
  const localIds = new Map(local.sessions.map(s => [sessionSyncId(s), s.id]))
  const remoteIds = new Map(remote.sessions.map(s => [sessionSyncId(s), s.id]))
  const used = new Set(localIds.values())
  let nextId = Math.max(local.nextSessionId - 1, remote.nextSessionId - 1, 0)
  for (const id of [...used, ...remoteIds.values()]) nextId = Math.max(nextId, id)
  for (const key of new Set([...Object.keys(left), ...Object.keys(right), ...Object.keys(old)])) {
    const merged = threeWay(old[key], left[key], right[key], (a, b) => mergeSession(old[key], a, b))
    if (!merged) continue
    let id = localIds.get(key)
    if (!id) {
      id = remoteIds.get(key)
      if (!id || used.has(id)) id = ++nextId
      used.add(id)
    }
    result.sessions.push({ id, ...merged })
  }
  result.nextSessionId = nextId + 1
  return JSON.parse(JSON.stringify(result))
}
