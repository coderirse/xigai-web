#!/usr/bin/env node
// 逻辑自测：node tools/test-logic.mjs
// 覆盖判分/错题本规则/组卷/时间格式、备份导入导出，以及 data/bank.json 完整性。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as Engine from '../js/engine.js'
import * as Store from '../js/store.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let passed = 0
function ok(name, fn) {
  try { fn(); passed++; console.log('  ✓', name) } catch (e) { console.error('  ✗', name); throw e }
}
async function okAsync(name, fn) {
  try { await fn(); passed++; console.log('  ✓', name) } catch (e) { console.error('  ✗', name); throw e }
}

// ---- 判分（与 Grading.kt 一致） ----
ok('parseMultiLetters 归一化', () => {
  assert.deepEqual(Engine.parseMultiLetters('a, c'), ['A', 'C'])
  assert.deepEqual(Engine.parseMultiLetters('A、C；B'), ['A', 'B', 'C'])
  assert.deepEqual(Engine.parseMultiLetters('AC'), ['A', 'C'])
  assert.deepEqual(Engine.parseMultiLetters('D,C,A,C'), ['A', 'C', 'D'])
})
ok('normalizeJudge', () => {
  for (const v of ['true', 'T', '1', 'y', 'yes', '对', '正确', '√']) assert.equal(Engine.normalizeJudge(v), '对')
  for (const v of ['false', 'F', '0', 'n', 'no', '错', '错误', '×']) assert.equal(Engine.normalizeJudge(v), '错')
})
ok('单选 / 多选 / 判断判分', () => {
  const single = { t: 'single', a: 'B', o: ['a', 'b', 'c', 'd'] }
  assert.equal(Engine.isCorrect(single, 'b'), true)
  assert.equal(Engine.isCorrect(single, 'A'), false)
  const multi = { t: 'multi', a: 'A,C', o: ['a', 'b', 'c', 'd'] }
  assert.equal(Engine.isCorrect(multi, 'C,A'), true)
  assert.equal(Engine.isCorrect(multi, 'A'), false)
  const judge = { t: 'judge', a: '对', o: [] }
  assert.equal(Engine.isCorrect(judge, '对'), true)
  assert.equal(Engine.isCorrect(judge, '错'), false)
  assert.equal(Engine.normalizeSelected(multi, 'c, a'), 'A,C')
})

// ---- 错题本规则（WrongBookRules.kt） ----
ok('答错：收录 / 重置连对 / 已掌握退回未掌握', () => {
  const w1 = Engine.wrongBookUpdate(null, false, 100)
  assert.deepEqual(w1, { wrongCount: 1, reviewCorrectCount: 0, lastWrongAt: 100, mastered: false })
  assert.equal(Engine.wrongBookUpdate(null, true, 100), null)
  const mastered = { wrongCount: 3, reviewCorrectCount: 2, lastWrongAt: 1, mastered: true }
  assert.equal(Engine.wrongBookUpdate(mastered, true, 2), null)
  const back = Engine.wrongBookUpdate(mastered, false, 9)
  assert.equal(back.wrongCount, 4)
  assert.equal(back.mastered, false)
  assert.equal(back.reviewCorrectCount, 0)
})
ok('错题重练连对 2 次自动掌握', () => {
  const w = { wrongCount: 1, reviewCorrectCount: 0, lastWrongAt: 1, mastered: false }
  const s1 = Engine.wrongBookUpdate(w, true, 2)
  assert.equal(s1.mastered, false)
  assert.equal(s1.reviewCorrectCount, 1)
  const s2 = Engine.wrongBookUpdate(s1, true, 3)
  assert.equal(s2.mastered, true)
})

// ---- 组卷（PaperBuilder.kt） ----
const pools = {
  single: [1, 2, 3, 4, 5],
  multi: [6, 7, 8, 9],
  judge: [10, 11, 12],
}
ok('顺序组卷：按题型取头部', () => {
  const ids = Engine.pickPaper(pools, { single: 2, multi: 1, judge: 2 }, 'sequential', 42)
  assert.deepEqual(ids, [1, 2, 6, 10, 11])
})
ok('随机组卷：配额正确、无重复、同种子可复现', () => {
  const quota = { single: 3, multi: 2, judge: 2 }
  const a = Engine.pickPaper(pools, quota, 'random', 12345)
  const b = Engine.pickPaper(pools, quota, 'random', 12345)
  assert.deepEqual(a, b)
  assert.equal(a.length, 7)
  assert.equal(new Set(a).size, 7)
  assert.equal(a.filter((x) => pools.single.includes(x)).length, 3)
  assert.equal(a.filter((x) => pools.multi.includes(x)).length, 2)
  assert.equal(a.filter((x) => pools.judge.includes(x)).length, 2)
})
ok('配额越界抛错', () => {
  assert.throws(() => Engine.pickPaper(pools, { single: 6, multi: 0, judge: 0 }, 'sequential', 1))
})

// ---- 时间格式（TimeFormat.kt） ----
ok('formatDuration', () => {
  assert.equal(Engine.formatDuration(0), '00:00')
  assert.equal(Engine.formatDuration(23_000), '00:23')
  assert.equal(Engine.formatDuration(3_600_000), '1:00:00')
  assert.equal(Engine.formatDuration(5_400_000), '1:30:00')
  assert.equal(Engine.formatDuration(59_999), '00:59')
})

// ---- 备份导入导出 ----
const knownIds = new Set([1, 2, 3, 6, 7, 10])
ok('导出/导入往返一致', () => {
  const st = Store.createInitialState()
  st.settings.askRestoreSession = false
  st.settings.configs.exam = { single: 1, multi: 2, judge: 1, timed: true, minutes: 45, order: 'random', pool: 'all' }
  st.favorites[1] = 1000
  st.notes[2] = { content: '注意区分', updatedAt: 2000 }
  st.wrongAnswers[3] = { wrongCount: 2, reviewCorrectCount: 1, lastWrongAt: 3000, mastered: false }
  st.sessions.push({
    id: 1, practiceType: 'recite', reciteMode: 'test', questionIds: [1, 2], currentIndex: 1,
    deadlineAt: 0, startedAt: 10, lastActiveAt: 20, accumulatedMs: 5000, status: 1,
    answers: { 1: { actionType: 'selected', selectedAnswer: 'A', isCorrect: true, answeredAt: 11, dwellMs: 100 } },
  })
  st.nextSessionId = 2
  const backup = Store.exportBackup(st)
  assert.equal(backup.app, 'xigai-web')
  const res = Store.importBackup(JSON.stringify(backup), knownIds)
  assert.equal(res.ok, true)
  assert.equal(res.state.settings.askRestoreSession, false)
  assert.equal(res.state.favorites[1], 1000)
  assert.equal(res.state.notes[2].content, '注意区分')
  assert.equal(res.state.wrongAnswers[3].wrongCount, 2)
  assert.equal(res.state.sessions[0].answers[1].selectedAnswer, 'A')
  assert.equal(res.state.nextSessionId, 2)
})
ok('未知题号被过滤、空备注被丢弃', () => {
  const raw = Store.exportBackup(Store.createInitialState())
  raw.data.favorites = { 999: 1, 2: 2 }
  raw.data.notes = { 1: { content: '   ', updatedAt: 1 }, 2: { content: 'ok', updatedAt: 1 } }
  const res = Store.importBackup(JSON.stringify(raw), knownIds)
  assert.equal(res.ok, true)
  assert.equal(res.state.favorites[999], undefined)
  assert.equal(res.state.favorites[2], 2)
  assert.deepEqual(Object.keys(res.state.notes), ['2'])
})
ok('非法备份被拒绝', () => {
  assert.equal(Store.importBackup('not json', knownIds).ok, false)
  assert.equal(Store.importBackup('{"app":"other","data":{}}', knownIds).ok, false)
  assert.equal(Store.importBackup('{"app":"xigai-web","version":99,"data":{}}', knownIds).ok, false)
})

// ---- data/bank.json 完整性 ----
const bankPath = path.join(root, 'data', 'bank.json')
if (fs.existsSync(bankPath)) {
  const bank = JSON.parse(fs.readFileSync(bankPath, 'utf8'))
  ok('data/bank.json 题库完整性', () => {
    assert.equal(bank.name, '习概1722题')
    assert.equal(bank.questions.length, 1722)
    assert.equal(bank.questionCount, 1722)
    assert.deepEqual(bank.counts, { single: 641, multi: 610, judge: 471 })
    const ids = new Set(bank.questions.map((q) => q.i))
    assert.equal(ids.size, 1722)
    let single = 0
    let multi = 0
    let judge = 0
    for (const q of bank.questions) {
      assert.ok(q.c && q.e, `题 ${q.i} 题干/解析完整`)
      if (q.t === 'single') {
        single++
        assert.ok(/^[A-F]$/.test(q.a), `题 ${q.i} 单选答案`)
        assert.ok(q.o[q.a.charCodeAt(0) - 65], `题 ${q.i} 答案选项存在`)
      } else if (q.t === 'multi') {
        multi++
        const letters = q.a.split(',')
        assert.ok(letters.length >= 2, `题 ${q.i} 多选答案`)
        letters.forEach((l) => assert.ok(q.o[l.charCodeAt(0) - 65], `题 ${q.i} 答案选项存在`))
      } else {
        judge++
        assert.ok(q.a === '对' || q.a === '错', `题 ${q.i} 判断答案`)
      }
    }
    assert.deepEqual({ single, multi, judge }, bank.counts)
  })
} else {
  console.log('  (跳过题库完整性测试：未找到 data/bank.json)')
}

console.log(`\n全部通过：${passed} 项`)
