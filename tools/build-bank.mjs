#!/usr/bin/env node
// 把源 CSV 编译成站点直接加载的题库 data/bank.json（无口令门禁，内容与网页公开访问一致）。
//
// 用法：
//   node tools/build-bank.mjs --csv "D:/.../习概1722题.csv"
// 可选：--out data/bank.json --name "习概1722题" --subtitle "..." --category "习概"
//
// 明文 CSV 不进仓库；改题/换题库只需重跑本脚本并提交新的 data/bank.json。

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

function parseArgs(argv) {
  const args = {}
  for (let i = 2; i < argv.length; i++) {
    const key = argv[i]
    if (key.startsWith('--')) {
      args[key.slice(2)] = argv[i + 1]
      i++
    }
  }
  return args
}

export function parseCsvRows(text) {
  const rows = []
  let row = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else {
          quoted = false
        }
      } else {
        field += ch
      }
    } else if (ch === '"') {
      quoted = true
    } else if (ch === ',') {
      row.push(field)
      field = ''
    } else if (ch === '\n') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else if (ch !== '\r') {
      field += ch
    }
  }
  if (quoted) return { rows, unclosed: true }
  if (field !== '' || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return { rows, unclosed: false }
}

function normalizeJudge(raw) {
  switch (String(raw ?? '').trim().toLowerCase()) {
    case 'true': case 't': case '1': case 'y': case 'yes': case '对': case '正确': case '√':
      return '对'
    case 'false': case 'f': case '0': case 'n': case 'no': case '错': case '错误': case '×':
      return '错'
    default:
      return String(raw ?? '').trim()
  }
}

function parseMultiLetters(raw) {
  return String(raw ?? '')
    .split(/[,，、;；\s]+/)
    .flatMap((token) => {
      if (!token.trim()) return []
      return token.toUpperCase().split('').filter((c) => c >= 'A' && c <= 'F')
    })
    .filter((v, i, arr) => arr.indexOf(v) === i)
    .sort()
}

export function buildQuestions(csvText) {
  const text = csvText.replace(/^\uFEFF/, '')
  const { rows, unclosed } = parseCsvRows(text)
  if (unclosed) throw new Error('CSV 格式错误：有双引号未闭合')
  if (rows.length === 0) throw new Error('CSV 为空')
  const header = rows[0].map((h) => h.trim().toLowerCase())
  const idx = Object.fromEntries(header.map((name, i) => [name, i]))
  for (const col of ['content', 'type', 'correct_answer']) {
    if (!(col in idx)) throw new Error(`缺少必需列：${col}`)
  }
  const errors = []
  const questions = []
  const seenIds = new Set()
  let skippedUnsupported = 0
  const dataRows = rows.slice(1).filter((r) => r.some((c) => c.trim() !== ''))
  dataRows.forEach((cells, rowIndex) => {
    const lineNo = rowIndex + 2
    const cell = (name) => {
      if (!(name in idx)) return null
      const v = (cells[idx[name]] ?? '').trim()
      return v === '' ? null : v
    }
    const type = (cell('type') ?? '').toLowerCase()
    if (!['single', 'multi', 'judge'].includes(type)) {
      skippedUnsupported++
      return
    }
    const content = cell('content')
    if (!content) { errors.push(`第 ${lineNo} 行：题干为空`); return }
    const optionNames = ['option_a', 'option_b', 'option_c', 'option_d', 'option_e', 'option_f']
    const optionsRaw = optionNames.map((n) => cell(n))
    const optionOf = (letter) => optionsRaw[letter.charCodeAt(0) - 65]

    let correctAnswer
    const rawAnswer = cell('correct_answer')
    if (type === 'judge') {
      const normalized = normalizeJudge(rawAnswer)
      if (normalized !== '对' && normalized !== '错') {
        errors.push(`第 ${lineNo} 行：判断题答案必须是 对/错（收到「${rawAnswer}」）`)
        return
      }
      correctAnswer = normalized
    } else if (type === 'single') {
      const letter = (rawAnswer ?? '').toUpperCase()
      if (letter.length !== 1 || letter < 'A' || letter > 'F') {
        errors.push(`第 ${lineNo} 行：单选答案必须是 A-F 之一（收到「${rawAnswer}」）`)
        return
      }
      if (!optionOf(letter)) {
        errors.push(`第 ${lineNo} 行：答案 ${letter} 对应的选项为空`)
        return
      }
      correctAnswer = letter
    } else {
      const upper = (rawAnswer ?? '').toUpperCase()
      const invalid = [...new Set(upper.split('').filter((c) => /[A-Z]/.test(c) && (c < 'A' || c > 'F')))]
      if (invalid.length) {
        errors.push(`第 ${lineNo} 行：答案包含无效选项字母 ${invalid.join('、')}（收到「${rawAnswer}」）`)
        return
      }
      const letters = parseMultiLetters(upper)
      if (letters.length < 2) {
        errors.push(`第 ${lineNo} 行：多选答案至少需要两个不同选项（收到「${rawAnswer}」）`)
        return
      }
      const missing = letters.find((l) => !optionOf(l))
      if (missing) {
        errors.push(`第 ${lineNo} 行：答案 ${missing} 对应的选项为空`)
        return
      }
      correctAnswer = letters.join(',')
    }

    const rawId = cell('id')
    let id
    if (rawId != null) {
      id = Number(rawId)
      if (!Number.isInteger(id) || id < 1) {
        errors.push(`第 ${lineNo} 行：题号必须是正整数（收到「${rawId}」）`)
        return
      }
    } else {
      id = rowIndex + 1
    }
    if (seenIds.has(id)) { errors.push(`第 ${lineNo} 行：题号 ${id} 重复`); return }
    seenIds.add(id)

    // 选项数组按字母顺序连续存放（A..最后一项）；判断题不带选项。
    const options = []
    if (type !== 'judge') {
      for (let i = 0; i < optionNames.length; i++) {
        const v = optionsRaw[i]
        if (v) options.push(v)
        else if (i < 4) { errors.push(`第 ${lineNo} 行：选项 ${String.fromCharCode(65 + i)} 为空`); return }
      }
    }
    questions.push({
      i: id,
      t: type,
      c: content,
      o: options,
      a: correctAnswer,
      e: cell('explanation') ?? '',
    })
  })
  if (errors.length) {
    throw new Error(`CSV 校验失败（${errors.length} 处）：\n` + errors.slice(0, 20).join('\n'))
  }
  if (!questions.length) throw new Error('没有可导入的题目')
  questions.sort((a, b) => a.i - b.i)
  return { questions, skippedUnsupported }
}

function main() {
  const args = parseArgs(process.argv)
  if (!args.csv) {
    console.error('用法：node tools/build-bank.mjs --csv <题库CSV路径> [--out data/bank.json]')
    process.exit(1)
  }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const outPath = path.resolve(root, args.out || 'data/bank.json')
  const csvText = fs.readFileSync(args.csv, 'utf8')
  const { questions, skippedUnsupported } = buildQuestions(csvText)
  const counts = { single: 0, multi: 0, judge: 0 }
  for (const q of questions) counts[q.t]++
  const payload = {
    v: 1,
    name: args.name || '习概1722题',
    subtitle: args.subtitle || '习近平新时代中国特色社会主义思想概论',
    category: args.category || '习概',
    questionCount: questions.length,
    counts,
    generatedAt: new Date().toISOString(),
    questions,
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true })
  fs.writeFileSync(outPath, JSON.stringify(payload))
  const size = fs.statSync(outPath).size
  console.log(`已生成 ${path.relative(root, outPath)}：${questions.length} 题（单选 ${counts.single} / 多选 ${counts.multi} / 判断 ${counts.judge}），跳过 ${skippedUnsupported} 题，${(size / 1024).toFixed(0)} KB`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
