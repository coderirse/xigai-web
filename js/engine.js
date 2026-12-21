// 纯逻辑层：判分、错题本规则、组卷、时间格式。与 Android App（Grading.kt /
// WrongBookRules.kt / PaperBuilder.kt / TimeFormat.kt）保持一致，可在 Node 下直接测试。

export const QTYPE_LABEL = { single: '单选', multi: '多选', judge: '判断' }

export const PT = { RECITE: 'recite', EXAM: 'exam', WRONG_BOOK: 'wrong_book', FAVORITE: 'favorite' }
export const RM = { BROWSE: 'browse', TEST: 'test' }
export const ACTION = { SELECTED: 'selected', EXAM_SELECTED: 'exam_selected', BROWSED: 'browsed' }
export const STATUS = { ACTIVE: 0, COMPLETED: 1, EXPIRED: 2, ABANDONED: 3 }
export const MASTERY_THRESHOLD = 2

export const MODE_LABEL = {
  recite: '背题模式',
  exam: '模拟考试',
  wrong_book: '错题重练',
  favorite: '收藏练习',
}

export function modeLabel(practiceType) {
  return MODE_LABEL[practiceType] || '顺序练习'
}

export function normalizeJudge(raw) {
  switch (String(raw ?? '').trim().toLowerCase()) {
    case 'true': case 't': case '1': case 'y': case 'yes': case '对': case '正确': case '√':
      return '对'
    case 'false': case 'f': case '0': case 'n': case 'no': case '错': case '错误': case '×':
      return '错'
    default:
      return String(raw ?? '').trim()
  }
}

/** "a, c" / "A、C" / "AC" → ["A","C"]（去重、升序）。 */
export function parseMultiLetters(raw) {
  const seen = new Set()
  for (const token of String(raw ?? '').split(/[,，、;；\s]+/)) {
    if (!token.trim()) continue
    for (const ch of token.toUpperCase()) {
      if (ch >= 'A' && ch <= 'F') seen.add(ch)
    }
  }
  return [...seen].sort()
}

export function normalizeSelected(question, raw) {
  if (question.t === 'multi') return parseMultiLetters(raw).join(',')
  if (question.t === 'judge') return normalizeJudge(raw)
  return String(raw ?? '').trim().toUpperCase()
}

export function isCorrect(question, raw) {
  const selected = normalizeSelected(question, raw)
  if (question.t === 'multi') {
    return parseMultiLetters(selected).join(',') === parseMultiLetters(question.a).join(',')
  }
  return selected === question.a
}

/**
 * 错题本状态机（WrongBookRules.kt）：
 * - 答错：进入/留在错题本，连对计数清零（即使已掌握也重新变回未掌握）
 * - 在错题重练里答对：连对 +1，累计 2 次自动掌握
 * - 其余情况答对：null（不处理）
 * 调用方负责：只有「答错」或「错题重练模式答对」时才调用本函数。
 */
export function wrongBookUpdate(current, correct, now) {
  if (!correct) {
    return {
      wrongCount: (current?.wrongCount ?? 0) + 1,
      reviewCorrectCount: 0,
      lastWrongAt: now,
      mastered: false,
    }
  }
  if (!current || current.mastered) return null
  const streak = (current.reviewCorrectCount ?? 0) + 1
  return { ...current, reviewCorrectCount: streak, mastered: streak >= MASTERY_THRESHOLD }
}

function mulberry32(seed) {
  let a = seed >>> 0
  return function () {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function shuffled(items, seed) {
  const result = [...items]
  const rnd = mulberry32(seed)
  for (let i = result.length - 1; i >= 1; i--) {
    const j = Math.floor(rnd() * (i + 1))
    ;[result[i], result[j]] = [result[j], result[i]]
  }
  return result
}

/** PaperBuilder.pickIds：按题型配额抽题；顺序取头部，随机按题型采样后整体洗牌。 */
export function pickPaper(pools, quota, order, seed) {
  const total = quota.single + quota.multi + quota.judge
  if (total <= 0) throw new Error('试卷没有题目')
  const pool = (t) => pools[t] || []
  if (quota.single > pool('single').length) throw new Error('单选题数量不足')
  if (quota.multi > pool('multi').length) throw new Error('多选题数量不足')
  if (quota.judge > pool('judge').length) throw new Error('判断题数量不足')
  let picked
  if (order === 'random') {
    const rnd = mulberry32(seed)
    const takeRandom = (type, count) => {
      const source = [...pool(type)]
      const out = []
      for (let i = 0; i < count; i++) {
        const idx = Math.floor(rnd() * source.length)
        out.push(source.splice(idx, 1)[0])
      }
      return out
    }
    picked = [
      ...takeRandom('single', quota.single),
      ...takeRandom('multi', quota.multi),
      ...takeRandom('judge', quota.judge),
    ]
    return shuffled(picked, seed)
  }
  picked = [
    ...pool('single').slice(0, quota.single),
    ...pool('multi').slice(0, quota.multi),
    ...pool('judge').slice(0, quota.judge),
  ]
  return picked
}

/** 与 TimeFormat.duration 一致：不足 1 小时 MM:SS，否则 H:MM:SS。 */
export function formatDuration(ms) {
  const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000))
  const h = Math.floor(totalSec / 3600)
  const m = Math.floor((totalSec % 3600) / 60)
  const s = totalSec % 60
  const pad = (n) => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`
}

const pad2 = (n) => String(n).padStart(2, '0')

/** MM-dd HH:mm */
export function formatDateTime(ts) {
  const d = new Date(Number(ts) || 0)
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

/** yyyy-MM-dd */
export function formatDate(ts) {
  const d = new Date(Number(ts) || 0)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

/** 选项列表：判断题为「对 / 错」无字母，其余按 A.. 顺序带字母。 */
export function questionOptions(question) {
  if (question.t === 'judge') return [[null, '对'], [null, '错']]
  return (question.o || []).map((text, i) => [String.fromCharCode(65 + i), text])
}

export function correctLetters(question) {
  if (question.t === 'multi') return new Set(question.a.split(','))
  return new Set([question.a])
}

export function selectedLettersOf(question, selectedAnswer) {
  if (!selectedAnswer) return new Set()
  if (question.t === 'multi') return new Set(parseMultiLetters(selectedAnswer))
  return new Set([selectedAnswer])
}

export function randomSeed() {
  try {
    const buf = new Uint32Array(1)
    crypto.getRandomValues(buf)
    return buf[0] || 1
  } catch (_) {
    return (Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0 || 1
  }
}
