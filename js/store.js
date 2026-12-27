// 本地学习记录（localStorage）：错题、收藏、笔记、会话/历史、练习配置。
// 结构与 Android Reps 刷题库对应，只是单题库（题库 id 用 CSV 题号）。

import { PT, RM, ACTION, STATUS } from './engine.js'

const STATE_KEY = 'xigai.state.v1'
const BACKUP_APP = 'xigai-web'
let saveListener = null

/** Legacy papers already have a local ID, start time and a fixed question order. */
export function sessionSyncId(session) {
  if (typeof session.syncId === 'string' && /^[a-zA-Z0-9_-]{1,120}$/.test(session.syncId)) return session.syncId
  let hash = 2166136261
  for (const ch of `${session.practiceType}|${session.questionIds.join(',')}`) {
    hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619)
  }
  return `legacy-${session.id}-${Math.trunc(session.startedAt)}-${(hash >>> 0).toString(16)}`
}

export function assignSyncIds(state) {
  for (const session of state.sessions) session.syncId = sessionSyncId(session)
  return state
}

export function setSaveListener(listener) { saveListener = listener }

export function createInitialState() {
  return {
    version: 1,
    settings: {
      askRestoreSession: true,
      configs: {},
    },
    favorites: {},
    notes: {},
    wrongAnswers: {},
    sessions: [],
    nextSessionId: 1,
  }
}

export function activeSession(state) {
  const active = state.sessions.filter((s) => s.status === STATUS.ACTIVE)
  if (!active.length) return null
  return active.reduce((a, b) => (b.lastActiveAt > a.lastActiveAt ? b : a))
}

export function findSession(state, id) {
  return state.sessions.find((s) => s.id === id) || null
}

export function practicedIds(state) {
  const ids = new Set()
  for (const s of state.sessions) {
    for (const key of Object.keys(s.answers || {})) ids.add(Number(key))
  }
  return ids
}

export function completedSessions(state) {
  const rows = state.sessions
    .filter((s) => s.status === STATUS.COMPLETED)
    .sort((a, b) => b.lastActiveAt - a.lastActiveAt)
  return rows.map((session) => {
    let answered = 0
    let correct = 0
    for (const ans of Object.values(session.answers || {})) {
      if (ans.actionType === ACTION.SELECTED) {
        answered += 1
        if (ans.isCorrect === true) correct += 1
      }
    }
    return { session, answered, correct }
  })
}

export function unmasteredWrongIds(state) {
  return Object.entries(state.wrongAnswers)
    .filter(([, w]) => w && !w.mastered)
    .sort((a, b) => (b[1].lastWrongAt || 0) - (a[1].lastWrongAt || 0))
    .map(([qid]) => Number(qid))
}

export function favoriteIds(state) {
  return Object.entries(state.favorites)
    .sort((a, b) => (Number(b[1]) || 0) - (Number(a[1]) || 0))
    .map(([qid]) => Number(qid))
}

export function loadState() {
  try {
    const raw = localStorage.getItem(STATE_KEY)
    if (!raw) return createInitialState()
    const parsed = JSON.parse(raw)
    const normalized = sanitizeState(parsed, null)
    return normalized || createInitialState()
  } catch (_) {
    return createInitialState()
  }
}

/** Missing/corrupt local data is a recovery case, never an instruction to delete the cloud snapshot. */
export function hasStoredState() {
  try {
    const raw = JSON.parse(localStorage.getItem(STATE_KEY) || 'null')
    return raw?.version === 1 && Array.isArray(raw.sessions) && isObj(raw.settings) &&
      isObj(raw.favorites) && isObj(raw.notes) && isObj(raw.wrongAnswers)
  } catch (_) { return false }
}

export function saveState(state, { silent = false } = {}) {
  assignSyncIds(state)
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify(state))
  } catch (err) {
    console.warn('保存学习记录失败：', err)
  }
  if (!silent) saveListener?.()
}

export function clearStateStorage() {
  try { localStorage.removeItem(STATE_KEY) } catch (_) { /* ignore */ }
}

export function exportBackup(state) {
  return {
    app: BACKUP_APP,
    version: 1,
    exportedAt: new Date().toISOString(),
    data: {
      settings: state.settings,
      favorites: state.favorites,
      notes: state.notes,
      wrongAnswers: state.wrongAnswers,
      sessions: state.sessions,
      nextSessionId: state.nextSessionId,
    },
  }
}

export function importBackup(text, questionIds) {
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (_) {
    return { ok: false, error: '备份文件不是有效的 JSON' }
  }
  if (!parsed || typeof parsed !== 'object' || parsed.app !== BACKUP_APP || !parsed.data || typeof parsed.data !== 'object') {
    return { ok: false, error: '备份文件格式不正确' }
  }
  if (Number(parsed.version) !== 1) {
    return { ok: false, error: '备份文件版本不受支持' }
  }
  const state = sanitizeState(parsed.data, questionIds)
  if (!state) return { ok: false, error: '备份内容无法识别' }
  return { ok: true, state }
}

const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v)
const num = (v, def = 0) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : def
}
const int = (v, def = 0) => Math.trunc(num(v, def))

/** 把备份/历史数据规范化成合法 state；传入 questionIds(Set) 时过滤未知题目。 */
export function sanitizeState(raw, questionIds = null) {
  if (!isObj(raw)) return null
  const known = (id) => Number.isInteger(id) && (!questionIds || questionIds.has(id))
  const state = createInitialState()

  if (isObj(raw.settings)) {
    state.settings.askRestoreSession = raw.settings.askRestoreSession !== false
    if (isObj(raw.settings.configs)) {
      for (const mode of Object.values(PT)) {
        const cfg = raw.settings.configs[mode]
        if (!isObj(cfg)) continue
        state.settings.configs[mode] = {
          single: Math.max(0, int(cfg.single)),
          multi: Math.max(0, int(cfg.multi)),
          judge: Math.max(0, int(cfg.judge)),
          timed: !!cfg.timed,
          minutes: Math.min(240, Math.max(5, int(cfg.minutes, 60))),
          order: cfg.order === 'random' ? 'random' : 'sequential',
          ...(cfg.pool && ['all', 'unpracticed', 'wrong', 'favorite'].includes(cfg.pool) ? { pool: cfg.pool } : {}),
        }
      }
    }
  }

  if (isObj(raw.favorites)) {
    for (const [key, createdAt] of Object.entries(raw.favorites)) {
      const qid = Number(key)
      if (known(qid)) state.favorites[qid] = num(createdAt, Date.now())
    }
  }

  if (isObj(raw.notes)) {
    for (const [key, note] of Object.entries(raw.notes)) {
      const qid = Number(key)
      if (!known(qid) || !isObj(note)) continue
      const content = typeof note.content === 'string' ? note.content : ''
      if (content.trim() === '') continue
      state.notes[qid] = { content, updatedAt: num(note.updatedAt, Date.now()) }
    }
  }

  if (isObj(raw.wrongAnswers)) {
    for (const [key, w] of Object.entries(raw.wrongAnswers)) {
      const qid = Number(key)
      if (!known(qid) || !isObj(w)) continue
      state.wrongAnswers[qid] = {
        wrongCount: Math.max(1, int(w.wrongCount, 1)),
        reviewCorrectCount: Math.max(0, int(w.reviewCorrectCount)),
        lastWrongAt: num(w.lastWrongAt, Date.now()),
        mastered: !!w.mastered,
      }
    }
  }

  if (Array.isArray(raw.sessions)) {
    const validTypes = new Set(Object.values(PT))
    const validActions = new Set(Object.values(ACTION))
    const ids = new Set()
    for (const s of raw.sessions) {
      if (!isObj(s)) continue
      const id = int(s.id)
      if (id < 1 || ids.has(id)) continue
      if (!validTypes.has(s.practiceType)) continue
      const qids = Array.isArray(s.questionIds)
        ? s.questionIds.map((v) => int(v)).filter((v) => known(v))
        : []
      if (!qids.length) continue
      const allowed = new Set(qids)
      const answers = {}
      if (isObj(s.answers)) {
        for (const [key, a] of Object.entries(s.answers)) {
          const qid = Number(key)
          if (!allowed.has(qid) || !isObj(a) || !validActions.has(a.actionType)) continue
          const selected = typeof a.selectedAnswer === 'string' ? a.selectedAnswer : null
          answers[qid] = {
            actionType: a.actionType,
            selectedAnswer: selected,
            isCorrect: typeof a.isCorrect === 'boolean' ? a.isCorrect : null,
            answeredAt: num(a.answeredAt, Date.now()),
            dwellMs: a.dwellMs == null ? null : Math.max(0, num(a.dwellMs)),
          }
        }
      }
      ids.add(id)
      const status = [STATUS.ACTIVE, STATUS.COMPLETED, STATUS.EXPIRED, STATUS.ABANDONED].includes(int(s.status))
        ? int(s.status) : STATUS.COMPLETED
      const normalized = {
        id,
        practiceType: s.practiceType,
        reciteMode: s.reciteMode === RM.BROWSE ? RM.BROWSE : RM.TEST,
        questionIds: qids,
        currentIndex: Math.min(Math.max(0, int(s.currentIndex)), qids.length - 1),
        deadlineAt: Math.max(0, num(s.deadlineAt)),
        startedAt: num(s.startedAt, Date.now()),
        lastActiveAt: num(s.lastActiveAt, Date.now()),
        accumulatedMs: Math.max(0, num(s.accumulatedMs)),
        status,
        answers,
      }
      normalized.syncId = sessionSyncId({ ...normalized, syncId: s.syncId })
      state.sessions.push(normalized)
    }
  }
  const maxId = state.sessions.reduce((m, s) => Math.max(m, s.id), 0)
  state.nextSessionId = Math.max(maxId + 1, int(raw.nextSessionId, 1))
  return state
}
