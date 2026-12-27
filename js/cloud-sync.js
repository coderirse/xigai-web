import { createInitialState, sanitizeState } from './store.js?v=cloud-1'
import { mergeProgress, sameProgress } from './sync-merge.js?v=cloud-1'

const TOKEN_KEY = 'xigai.sync.token.v1'
const BASE_KEY = 'xigai.sync.base.v1'
const REPLACE_KEY = 'xigai.sync.replace.v1'
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/
const clone = (value) => JSON.parse(JSON.stringify(value))

/** The token is in the fragment, never in an HTTP URL or referrer; remove it before rendering the site. */
export function consumeSyncLink(storage, location, history) {
  let token = null
  try { token = storage.getItem(TOKEN_KEY) } catch (_) {}
  const link = /^#sync=([A-Za-z0-9_-]{43})$/.exec(location.hash)
  if (link) {
    const previous = token
    token = link[1]
    try {
      if (previous !== token) { storage.removeItem(BASE_KEY); storage.removeItem(REPLACE_KEY) }
      storage.setItem(TOKEN_KEY, token)
    } catch (_) {}
    history.replaceState(null, '', location.pathname + location.search + '#/library')
  }
  return TOKEN_PATTERN.test(token || '') ? token : null
}

export function syncEndpoint(location) {
  return ['localhost', '127.0.0.1'].includes(location.hostname)
    ? 'http://127.0.0.1:4174/api/xigai-sync/state'
    : 'https://api.caeamer.com/api/xigai-sync/state'
}

export class CloudSync {
  constructor({ token, endpoint, storage, getState, applyState, localStateAvailable = true,
    fetcher = (...args) => globalThis.fetch(...args), debounceMs = 900, timeoutMs = 6000 }) {
    this.token = token
    this.endpoint = endpoint
    this.storage = storage
    this.getState = getState
    this.applyState = applyState
    this.fetcher = fetcher
    this.debounceMs = debounceMs
    this.timeoutMs = timeoutMs
    this.base = null
    this.replacePending = false
    this.replaceSeq = 0
    this.status = token ? 'pending' : 'local'
    this.timer = null
    this.running = null
    this.closed = false
    try {
      const saved = JSON.parse(storage.getItem(BASE_KEY) || 'null')
      if (localStateAvailable && saved && Number.isSafeInteger(saved.revision) && Number.isSafeInteger(saved.generation)) {
        this.base = { ...saved, state: saved.state ? sanitizeState(saved.state) : null }
      }
      this.replacePending = storage.getItem(REPLACE_KEY) === '1'
    } catch (_) {}
  }

  persistBase() {
    try { this.storage.setItem(BASE_KEY, JSON.stringify(this.base)) } catch (_) { /* local progress still works */ }
  }

  schedule(delay = this.debounceMs) {
    if (!this.token || this.closed || this.timer) return
    this.timer = setTimeout(() => { this.timer = null; void this.syncNow() }, delay)
  }

  /** Import and clear are already explicitly confirmed actions. They replace the shared cloud snapshot. */
  replace() {
    if (!this.token) return
    this.replacePending = true
    this.replaceSeq++
    try { this.storage.setItem(REPLACE_KEY, '1') } catch (_) {}
    void this.syncNow()
  }

  async request(method, body) {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const serialized = body === undefined ? undefined : JSON.stringify(body)
      const response = await this.fetcher(this.endpoint, {
        method, signal: controller.signal, cache: 'no-store',
        headers: { Authorization: `Bearer ${this.token}`, ...(serialized === undefined ? {} : { 'Content-Type': 'application/json' }) },
        body: serialized,
        ...(serialized !== undefined && serialized.length < 15000 ? { keepalive: true } : {}),
      })
      if (response.status === 409) return { conflict: true }
      if (response.status === 401) throw Object.assign(new Error('sync authorization failed'), { auth: true })
      if (!response.ok) throw new Error(`sync HTTP ${response.status}`)
      return await response.json()
    } finally { clearTimeout(timeout) }
  }

  syncNow() {
    if (!this.token || this.closed) return Promise.resolve(false)
    if (this.running) return this.running
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
    this.running = this.reconcile().then(() => {
      this.status = 'connected'
      return true
    }).catch(error => {
      this.status = error.auth ? 'auth' : 'pending'
      if (!error.auth) this.schedule(8000)
      return false
    }).finally(() => { this.running = null })
    return this.running
  }

  async reconcile() {
    for (let attempt = 0; attempt < 4; attempt++) {
      const remote = await this.request('GET')
      if (!Number.isSafeInteger(remote.revision) || remote.revision < 0 || !Number.isSafeInteger(remote.generation)) {
        throw new Error('invalid cloud metadata')
      }
      const remoteState = remote.state === null ? null : sanitizeState(remote.state)
      if (remote.state !== null && !remoteState) throw new Error('invalid cloud state')
      const local = clone(this.getState())
      const replacing = this.replacePending
      const replacementSeq = this.replaceSeq
      let merged
      if (replacing) merged = local
      else if (this.base && remoteState && remote.revision >= this.base.revision && this.base.generation !== remote.generation) {
        // An explicit reset/import on another device supersedes this device's previous shared snapshot.
        merged = remoteState
      } else merged = mergeProgress(this.base && remote.revision >= this.base.revision ? this.base.state : null, local, remoteState)

      if (!sameProgress(local, merged)) this.applyState(merged)
      this.base = { revision: remote.revision, generation: remote.generation, state: remoteState }
      this.persistBase()

      const candidate = clone(this.getState())
      if (!replacing && (sameProgress(candidate, remoteState) || (!remoteState && sameProgress(candidate, createInitialState())))) return
      const result = await this.request('PUT', { baseRevision: remote.revision, state: candidate, replace: replacing })
      if (result.conflict) continue
      if (!Number.isSafeInteger(result.revision) || !Number.isSafeInteger(result.generation)) throw new Error('invalid upload response')
      this.base = { revision: result.revision, generation: result.generation, state: candidate }
      this.persistBase()
      if (replacing && replacementSeq === this.replaceSeq) {
        this.replacePending = false
        try { this.storage.removeItem(REPLACE_KEY) } catch (_) {}
      }
      if (this.replacePending || !sameProgress(candidate, this.getState())) this.schedule()
      return
    }
    throw new Error('cloud revision changed repeatedly')
  }

  dispose() {
    this.closed = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
}
