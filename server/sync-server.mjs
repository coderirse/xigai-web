import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { pathToFileURL } from 'node:url'

const DEFAULT_LIMIT = 20 * 1024 * 1024
const STATE_PATH = '/api/xigai-sync/state'
const HEALTH_PATH = '/api/xigai-sync/health'
const EMPTY = { revision: 0, generation: 0, updatedAt: 0, state: null }

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isState = (state) => isObject(state) && state.version === 1 && isObject(state.settings) &&
  isObject(state.favorites) && isObject(state.notes) && isObject(state.wrongAnswers) &&
  Array.isArray(state.sessions) && Number.isSafeInteger(state.nextSessionId) && state.nextSessionId > 0

function readRecord(file) {
  if (!fs.existsSync(file)) return EMPTY
  const record = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!Number.isSafeInteger(record.revision) || record.revision < 1 ||
      !Number.isSafeInteger(record.generation) || record.generation < 0 || !isState(record.state)) {
    throw new Error('invalid stored snapshot')
  }
  return record
}

function writeRecord(file, record) {
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    const fd = fs.openSync(temporary, 'wx', 0o600)
    try {
      fs.writeFileSync(fd, JSON.stringify(record))
      fs.fsyncSync(fd)
    } finally { fs.closeSync(fd) }
    fs.renameSync(temporary, file)
  } finally { fs.rmSync(temporary, { force: true }) }
}

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

async function readBody(req, limit) {
  const length = Number(req.headers['content-length'])
  if (Number.isFinite(length) && length > limit) throw Object.assign(new Error('payload too large'), { status: 413 })
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw Object.assign(new Error('payload too large'), { status: 413 })
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) }
  catch (_) { throw Object.assign(new Error('invalid JSON'), { status: 400 }) }
}

export function createSyncServer({ tokenHash, stateFile, allowedOrigins = ['https://test.caeamer.com'], maxBodyBytes = DEFAULT_LIMIT }) {
  if (!/^[a-f0-9]{64}$/.test(tokenHash)) throw new Error('missing or invalid token hash')
  const expected = Buffer.from(tokenHash, 'hex')
  const origins = new Set(allowedOrigins)
  fs.mkdirSync(path.dirname(stateFile), { recursive: true, mode: 0o700 })
  // Fail during startup if an existing snapshot is unreadable instead of overwriting it.
  readRecord(stateFile)

  return http.createServer({ requestTimeout: 30_000, headersTimeout: 10_000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    const origin = req.headers.origin
    if (origin && !origins.has(origin)) return json(res, 403, { error: 'origin denied' })
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin)
      res.setHeader('Vary', 'Origin')
      res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, OPTIONS')
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type')
      res.setHeader('Access-Control-Max-Age', '600')
    }
    const pathname = (req.url || '').split('?')[0]
    if (req.method === 'GET' && pathname === HEALTH_PATH) return json(res, 200, { status: 'ok' })
    if (pathname !== STATE_PATH) return json(res, 404, { error: 'not found' })
    if (req.method === 'OPTIONS') return res.writeHead(204).end()
    const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization || '')
    if (!match || !timingSafeEqual(createHash('sha256').update(match[1]).digest(), expected)) {
      return json(res, 401, { error: 'unauthorized' })
    }
    try {
      if (req.method === 'GET') return json(res, 200, readRecord(stateFile))
      if (req.method !== 'PUT') return json(res, 405, { error: 'method not allowed' })
      if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return json(res, 415, { error: 'JSON required' })
      const body = await readBody(req, maxBodyBytes)
      if (!isObject(body) || !Number.isSafeInteger(body.baseRevision) || body.baseRevision < 0 || !isState(body.state)) {
        return json(res, 400, { error: 'invalid snapshot' })
      }
      // No awaits between checking the revision and atomically replacing the file. The dedicated process serializes writers.
      const previous = readRecord(stateFile)
      if (previous.revision !== body.baseRevision) return json(res, 409, { revision: previous.revision })
      const record = {
        revision: previous.revision + 1,
        generation: previous.generation + (body.replace === true ? 1 : 0),
        updatedAt: Date.now(),
        state: body.state,
      }
      writeRecord(stateFile, record)
      return json(res, 200, { revision: record.revision, generation: record.generation, updatedAt: record.updatedAt })
    } catch (error) {
      const status = error.status === 413 ? 413 : error.status === 400 ? 400 : 500
      // The snapshot, bearer token and user notes never enter process logs.
      if (status === 500) console.error('[xigai-sync] snapshot operation failed')
      if (!res.headersSent && !res.destroyed) return json(res, status, { error: status === 413 ? 'snapshot too large' : status === 400 ? 'invalid JSON' : 'storage unavailable' })
    }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const tokenHash = fs.readFileSync(process.env.XIGAI_SYNC_TOKEN_FILE || '/var/lib/xigai-sync/token.sha256', 'utf8').trim()
  const stateFile = process.env.XIGAI_SYNC_STATE_FILE || '/var/lib/xigai-sync/state.json'
  const origins = (process.env.XIGAI_SYNC_ORIGINS || 'https://test.caeamer.com').split(',').map(s => s.trim())
  const port = Number(process.env.XIGAI_SYNC_PORT || 3010)
  createSyncServer({ tokenHash, stateFile, allowedOrigins: origins }).listen(port, '127.0.0.1', () => {
    console.log(`[xigai-sync] listening on 127.0.0.1:${port}`)
  })
}
