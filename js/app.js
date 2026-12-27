// 习概1722题 · 网页版刷题（从 Android Reps 刷题模块移植）
import * as Engine from './engine.js'
import * as Store from './store.js?v=cloud-1'
import { icon } from './icons.js'
import { CloudSync, consumeSyncLink, syncEndpoint } from './cloud-sync.js?v=cloud-1'

const { PT, RM, ACTION, STATUS } = Engine

const $ = (sel, root = document) => root.querySelector(sel)
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

let bank = null
let bankById = new Map()
let state = null
let cloudSync = null
let syncPoll = null
let syncStorage
try { syncStorage = window.localStorage } catch (_) { syncStorage = { getItem: () => null, setItem() {}, removeItem() {} } }
const syncToken = consumeSyncLink(syncStorage, location, history)

const ui = {
  boot: { phase: 'loading', error: '' },
  modal: null,
  pendingImport: null,
  restoreDismissed: false,
  config: null,
  study: null,
  result: null,
  wrong: { showMastered: false },
  lastKey: '',
  lastSection: null,
  lastStudyNav: null,
  snackbarTimer: null,
}

// ---------- 路由 ----------

function parseRoute() {
  const raw = location.hash.replace(/^#\/?/, '')
  const [pathPart, queryPart = ''] = raw.split('?')
  const query = Object.fromEntries(new URLSearchParams(queryPart))
  const seg = pathPart.split('/').filter(Boolean)
  if (!seg.length) return { name: 'tabs', tab: 'library', query }
  if (['library', 'wrong', 'favorites', 'history'].includes(seg[0]) && seg.length === 1) {
    return { name: 'tabs', tab: seg[0], query }
  }
  if (seg[0] === 'config' && Object.values(PT).includes(seg[1])) return { name: 'config', mode: seg[1], query }
  if (seg[0] === 'study' && seg[1]) return { name: 'study', id: Number(seg[1]), query }
  if (seg[0] === 'result' && seg[1]) return { name: 'result', id: Number(seg[1]), query }
  return { name: 'tabs', tab: 'library', query }
}

function navigate(to, opts = {}) {
  const hash = '#' + String(to).replace(/^#/, '')
  if (location.hash === hash) { handleRoute(); return }
  if (opts.replace) location.replace(hash)
  else location.hash = hash
}

function parentForFrom(from) {
  if (from === 'wrong') return '/wrong'
  if (from === 'favorites') return '/favorites'
  if (from === 'history') return '/history'
  return '/library'
}

// ---------- 启动 ----------

function isValidBank(data) {
  return !!(data && typeof data === 'object' && Array.isArray(data.questions) && data.questions.length > 0 && data.counts)
}

function renderBoot() {
  const app = $('#app')
  document.documentElement.classList.remove('study-locked')
  const badge = `<div class="brand-badge">${icon('menu_book', 30)}</div>`
  if (ui.boot.phase === 'error') {
    app.innerHTML = `<div class="boot">${badge}<div class="boot-error">${esc(ui.boot.error)}</div><button type="button" class="btn btn-filled" data-action="boot-retry">重试</button></div>`
    return
  }
  app.innerHTML = `<div class="boot">${badge}<div class="spinner" aria-hidden="true"></div><div class="boot-text">正在加载…</div></div>`
}

function applyCloudState(next) {
  const rs = ui.study
  const current = rs?.session
  let needsRoute = false
  if (current) {
    const synced = next.sessions.find(s => Store.sessionSyncId(s) === Store.sessionSyncId(current))
    if (synced && synced.id === rs.sessionId && synced.status === STATUS.ACTIVE) {
      if (synced.currentIndex !== current.currentIndex || synced.reciteMode !== rs.reciteMode) {
        rs.multiTemp.clear()
        if (rs.autoNextTimer) clearTimeout(rs.autoNextTimer)
        rs.autoNextTimer = null
        rs.qShownAt = performance.now()
      }
      Object.assign(current, synced)
      next.sessions = next.sessions.map(s => s === synced ? current : s)
      rs.reciteMode = synced.reciteMode
    } else {
      stopStudyRuntime(rs, { persist: false })
      ui.study = null
      needsRoute = true
    }
  }
  state = next
  Store.saveState(state, { silent: true })
  if (ui.boot.phase !== 'ready') return
  if (needsRoute) {
    const session = Store.findSession(state, parseRoute().id)
    if (!session) navigate('/library', { replace: true })
    else handleRoute()
  } else if (!ui.modal) render({ scroll: 'keep' })
}

async function finishBoot() {
  bankById = new Map(bank.questions.map((q) => [q.i, q]))
  const localStateAvailable = Store.hasStoredState()
  state = Store.loadState()
  if (syncToken) {
    cloudSync?.dispose()
    cloudSync = new CloudSync({ token: syncToken, endpoint: syncEndpoint(location), storage: syncStorage, localStateAvailable,
      getState: () => state, applyState: applyCloudState })
    Store.setSaveListener(() => cloudSync.schedule())
    // On a new device a fast cloud read restores progress before rendering. Slow networks never block the page indefinitely.
    await Promise.race([cloudSync.syncNow(), new Promise(resolve => setTimeout(resolve, 1600))])
    if (syncPoll) clearInterval(syncPoll)
    syncPoll = setInterval(() => { if (!document.hidden) void cloudSync?.syncNow() }, 20000)
  }
  ui.boot = { phase: 'ready', error: '' }
  ui.restoreDismissed = false
  if (!location.hash || location.hash === '#') {
    history.replaceState(null, '', location.pathname + location.search + '#/library')
  }
  handleRoute()
}

async function boot() {
  ui.boot = { phase: 'loading', error: '' }
  renderBoot()
  try {
    const res = await fetch('data/bank.json', { cache: 'no-cache' })
    if (!res.ok) throw new Error('HTTP ' + res.status)
    const data = await res.json()
    if (!isValidBank(data)) throw new Error('bad bank')
    bank = data
  } catch (_) {
    ui.boot = { phase: 'error', error: '题库数据加载失败，请检查网络后重试' }
    renderBoot()
    return
  }
  await finishBoot()
}

// ---------- 路由切换与渲染 ----------

function handleRoute() {
  if (!bank) { renderBoot(); return }
  closeModal({ silent: true })
  const route = parseRoute()
  if (ui.study && (route.name !== 'study' || route.id !== ui.study.sessionId)) {
    stopStudyRuntime(ui.study)
    ui.study = null
  }
  if (route.name !== 'config') ui.config = null
  if (route.name === 'study') {
    const s = Store.findSession(state, route.id)
    if (s && s.status !== STATUS.ACTIVE) {
      navigate(`/result/${s.id}?from=${encodeURIComponent(route.query.from || 'library')}`, { replace: true })
      return
    }
    if (s && s.deadlineAt > 0 && Date.now() >= s.deadlineAt) {
      ensureStudyState(route)
      finishStudyAndGoResult(ui.study)
      return
    }
  }
  render({ scroll: 'top' })
  if (route.name === 'tabs' && route.tab === 'library') checkRestore()
}

function computeViewKey(route) {
  if (route.name === 'tabs') return `tabs|${route.tab}`
  if (route.name === 'config') return `config|${route.mode}`
  if (route.name === 'study') {
    const s = ui.study?.session
    return `study|${route.id}|${s?.currentIndex ?? -1}|${ui.study?.reciteMode ?? ''}`
  }
  if (route.name === 'result') return `result|${route.id}`
  return route.name
}

function render(opts = {}) {
  if (ui.boot.phase !== 'ready') { renderBoot(); return }
  const route = parseRoute()
  ensureRouteState(route)
  if (route.name === 'study' && ui.study?.session) {
    const s = ui.study.session
    const qk = `${s.id}:${s.currentIndex}`
    if (ui.study.lastQuestionKey !== qk) {
      ui.study.lastQuestionKey = qk
      ui.study.qShownAt = performance.now()
    }
  }
  // 相邻切题时先留下旧题目的快照，稍后做左右滑动过渡（对应 App 的 Pager 动画）
  let slide = null
  let sameQuestion = false
  if (route.name === 'study' && ui.study?.session) {
    const s = ui.study.session
    const prev = ui.lastStudyNav
    if (prev && prev.sessionId === s.id) {
      if (prev.index === s.currentIndex) sameQuestion = true
      else if (Math.abs(s.currentIndex - prev.index) === 1) {
        const oldArea = document.querySelector('.question-area')
        if (oldArea) {
          slide = { forward: s.currentIndex > prev.index, clone: oldArea.cloneNode(true), rect: oldArea.getBoundingClientRect() }
        }
      }
    }
    ui.lastStudyNav = { sessionId: s.id, index: s.currentIndex }
  } else {
    ui.lastStudyNav = null
  }
  const prevAreaEl = route.name === 'study' ? document.querySelector('.question-area') : null
  const prevAreaScroll = prevAreaEl ? prevAreaEl.scrollTop : 0
  const section = route.name === 'tabs' ? `tabs:${route.tab}` : route.name
  const sectionChanged = ui.lastSection != null && ui.lastSection !== section
  ui.lastSection = section
  const topbar = renderTopbar(route)
  const main = renderMain(route)
  const key = computeViewKey(route)
  const prevY = window.scrollY
  document.documentElement.classList.toggle('study-locked', route.name === 'study')
  $('#app').innerHTML = `<header class="topbar">${topbar}</header><main id="main"${sectionChanged ? ' class="view-enter"' : ''}>${main}</main>`
  const scrollMode = opts.scroll || 'auto'
  let targetY = prevY
  if (scrollMode === 'top') targetY = 0
  else if (scrollMode === 'auto' && key !== ui.lastKey) targetY = 0
  window.scrollTo(0, targetY)
  ui.lastKey = key
  if (route.name === 'study') {
    updateCountdownDom()
    const area = document.querySelector('.question-area')
    if (area) area.scrollTop = sameQuestion && opts.scroll !== 'top' ? prevAreaScroll : 0
  }
  if (slide) playQuestionSlide(slide)
  if (route.name === 'study') animateReveal()
}

function prefersReducedMotion() {
  return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
}

function playQuestionSlide({ forward, clone, rect }) {
  if (prefersReducedMotion()) return
  const newArea = document.querySelector('.question-area')
  if (!newArea || typeof newArea.animate !== 'function') return
  const ease = 'cubic-bezier(.22,.75,.25,1)'
  const duration = 280
  clone.classList.add('question-ghost')
  clone.setAttribute('aria-hidden', 'true')
  clone.style.cssText += `;position:fixed;top:${rect.top}px;left:${rect.left}px;width:${rect.width}px;height:${rect.height}px;margin:0;overflow:hidden;pointer-events:none;z-index:24;background:var(--background);`
  document.body.appendChild(clone)
  const outAnim = clone.animate(
    [
      { transform: 'translateX(0)', opacity: 1 },
      { transform: `translateX(${forward ? '-24%' : '24%'})`, opacity: 0 },
    ],
    { duration, easing: ease, fill: 'forwards' },
  )
  const removeClone = () => clone.remove()
  outAnim.onfinish = removeClone
  outAnim.oncancel = removeClone
  newArea.animate(
    [
      { transform: `translateX(${forward ? '24%' : '-24%'})`, opacity: 0 },
      { transform: 'translateX(0)', opacity: 1 },
    ],
    { duration, easing: ease },
  )
}

function animateReveal() {
  const rs = ui.study
  const s = rs?.session
  if (!rs || !s) return
  const q = bankById.get(s.questionIds[s.currentIndex])
  if (!q) return
  const st = questionUi(s, rs.reciteMode, q)
  const stateKey = st.revealed ? (st.graded ? (st.isCorrect ? 'ok' : 'bad') : 'browse') : 'none'
  const key = `${s.id}:${s.currentIndex}:${stateKey}`
  const prev = rs.lastRevealKey
  rs.lastRevealKey = key
  if (prefersReducedMotion()) return
  if (!st.revealed || prev !== `${s.id}:${s.currentIndex}:none`) return
  const card = document.querySelector('.question-area .reveal-card')
  if (!card || typeof card.animate !== 'function') return
  const height = card.offsetHeight
  card.style.overflow = 'hidden'
  const anim = card.animate(
    [
      { height: '0px', opacity: 0, transform: 'translateY(-4px)' },
      { height: `${height}px`, opacity: 1, transform: 'translateY(0)' },
    ],
    { duration: 300, easing: 'cubic-bezier(.2,.8,.2,1)' },
  )
  const clear = () => { card.style.overflow = '' }
  anim.onfinish = clear
  anim.oncancel = clear
}

function ensureRouteState(route) {
  if (route.name === 'config') ensureConfigState(route)
  else ui.config = null
  if (route.name === 'study') ensureStudyState(route)
  if (route.name === 'result') ensureResultState(route)
}

function renderTopbar(route) {
  if (route.name === 'tabs') {
    const tabs = [['library', '题库'], ['wrong', '错题'], ['favorites', '收藏'], ['history', '历史']]
    const inner = `<div class="topbar-inner">
      <div class="topbar-left"><span class="brand-mark">${icon('menu_book', 22)}</span><div class="topbar-titles"><div class="topbar-title">${esc(bank.name)}</div></div></div>
      <div class="topbar-actions"><button type="button" class="icon-btn" data-action="open-menu" aria-label="更多">${icon('more_vert', 24)}</button></div>
    </div>`
    const tabRow = `<nav class="tab-row" role="tablist" aria-label="刷题分区">${tabs.map(([id, label]) => `<button type="button" role="tab" class="tab${route.tab === id ? ' active' : ''}" aria-selected="${route.tab === id}" data-action="switch-tab" data-tab="${id}">${label}</button>`).join('')}</nav>`
    return inner + tabRow
  }
  if (route.name === 'config') {
    return `<div class="topbar-inner">
      <div class="topbar-left"><button type="button" class="icon-btn" data-action="config-back" aria-label="返回">${icon('arrow_back', 24)}</button>
      <div class="topbar-titles"><div class="topbar-title">${esc(Engine.modeLabel(route.mode))}</div><div class="topbar-sub">${esc(bank.name)}</div></div></div>
    </div>`
  }
  if (route.name === 'study') {
    const s = ui.study?.session
    const sub = s ? `${s.currentIndex + 1}/${s.questionIds.length}` : ''
    const timed = s && s.deadlineAt > 0
    return `<div class="topbar-inner">
      <div class="topbar-left"><button type="button" class="icon-btn" data-action="study-back" aria-label="返回">${icon('arrow_back', 24)}</button>
      <div class="topbar-titles"><div class="topbar-title">${esc(bank.name)}</div><div class="topbar-sub">${sub}</div></div></div>
      ${timed ? `<div class="topbar-actions"><span class="countdown" id="study-countdown">--:--</span></div>` : ''}
    </div>`
  }
  if (route.name === 'result') {
    return `<div class="topbar-inner">
      <div class="topbar-left"><button type="button" class="icon-btn" data-action="result-back" aria-label="返回">${icon('arrow_back', 24)}</button>
      <div class="topbar-titles"><div class="topbar-title">练习结果</div></div></div>
    </div>`
  }
  return ''
}

function renderMain(route) {
  if (route.name === 'tabs') return renderTab(route.tab)
  if (route.name === 'config') return renderConfig()
  if (route.name === 'study') return renderStudy()
  if (route.name === 'result') return renderResult(route)
  return renderTab('library')
}

function renderTab(tab) {
  if (tab === 'wrong') return renderWrongTab()
  if (tab === 'favorites') return renderFavoritesTab()
  if (tab === 'history') return renderHistoryTab()
  return renderLibraryTab()
}

function checkRestore() {
  if (ui.boot.phase !== 'ready' || ui.modal) return
  const route = parseRoute()
  if (!(route.name === 'tabs' && route.tab === 'library')) return
  if (ui.restoreDismissed) return
  if (!state.settings.askRestoreSession) return
  const s = Store.activeSession(state)
  if (!s) return
  ui.restoreDismissed = true
  openModal({ type: 'restore', sessionId: s.id })
}

function showSnackbar(text) {
  const el = $('#snackbar')
  if (!el) return
  el.textContent = text
  el.classList.add('show')
  if (ui.snackbarTimer) clearTimeout(ui.snackbarTimer)
  ui.snackbarTimer = setTimeout(() => el.classList.remove('show'), 2400)
}

// ---------- 题库 / 错题 / 收藏 / 历史 ----------

function emptyState(iconName, title, desc, actionHtml = '') {
  return `<div class="empty-state"><div class="empty-icon">${icon(iconName, 64)}</div><div class="empty-title">${esc(title)}</div><div class="empty-desc">${esc(desc)}</div>${actionHtml ? `<div class="empty-action">${actionHtml}</div>` : ''}</div>`
}

function renderLibraryTab() {
  const total = bank.questionCount || bank.questions.length
  const c = bank.counts
  const practiced = [...Store.practicedIds(state)].filter((id) => bankById.has(id)).length
  const pct = total > 0 ? Math.min(100, (practiced / total) * 100) : 0
  return `<div class="tab-panel">
    <button type="button" class="subject-card" data-action="open-practice-sheet">
      <div class="subject-title">${esc(bank.name)}</div>
      <div class="subject-meta">${total} 题 · 单选 ${c.single} · 多选 ${c.multi} · 判断 ${c.judge}</div>
      <div class="subject-progress-label">已练 ${practiced}/${total}</div>
      <div class="progress"><div class="progress-fill" style="width:${pct.toFixed(2)}%"></div></div>
    </button>
    <div class="home-footer">
      <div class="slogan">For LYQ</div>
      <div class="copyright">Copyright © 2026 caeamer. All rights reserved.</div>
      <div class="disclaimer">题库内容仅供复习参考</div>
    </div>
  </div>`
}

function renderWrongItem(w) {
  const mastered = !!w.mastered
  return `<div class="item-card" role="button" tabindex="0" data-action="open-wrong-detail" data-qid="${w.qid}">
    <div class="item-content">${esc(w.q.c)}</div>
    <div class="item-meta"><span class="bad">累计做错 ${w.wrongCount} 次</span><span>最后做错 ${Engine.formatDateTime(w.lastWrongAt)}</span></div>
    <div class="divider"></div>
    <div class="item-actions"><button type="button" class="btn btn-text btn-small toggle-master${mastered ? ' mastered' : ''}" data-action="toggle-mastered" data-qid="${w.qid}">${icon(mastered ? 'check_circle' : 'check_circle_outline', 18)}<span>${mastered ? '已掌握' : '标掌握'}</span></button></div>
  </div>`
}

function renderWrongTab() {
  const all = Object.entries(state.wrongAnswers)
    .map(([k, w]) => {
      const qid = Number(k)
      const q = bankById.get(qid)
      return q ? { ...w, qid, q } : null
    })
    .filter(Boolean)
  const unmastered = all.filter((x) => !x.mastered).sort((a, b) => b.lastWrongAt - a.lastWrongAt)
  const mastered = all.filter((x) => x.mastered).sort((a, b) => b.lastWrongAt - a.lastWrongAt)
  const showMastered = ui.wrong.showMastered
  const list = showMastered ? mastered : unmastered
  const chips = `<div class="chips-row">
    <button type="button" class="chip${!showMastered ? ' selected' : ''}" data-action="wrong-tab" data-show="0">未掌握</button>
    <button type="button" class="chip${showMastered ? ' selected' : ''}" data-action="wrong-tab" data-show="1">已掌握（${mastered.length}）</button>
  </div>`
  let content
  if (!all.length) {
    content = emptyState('check_circle_outline', '错题本还是空的', '答错的题会自动收进这里，连对 2 次自动掌握', `<button type="button" class="btn btn-filled" data-action="go-library">去刷题</button>`)
  } else if (!list.length) {
    content = `<div class="list-note">${showMastered ? '还没有已掌握的错题' : '暂无未掌握的错题'}</div>`
  } else {
    content = `<div class="item-list">${list.map(renderWrongItem).join('')}</div>`
  }
  const bottom = showMastered
    ? ''
    : `<div class="bottom-bar"><div class="bottom-bar-inner"><button type="button" class="btn btn-filled btn-block btn-large" data-action="open-wrong-config" ${unmastered.length === 0 ? 'disabled' : ''}>开始错题重练</button></div></div>`
  return `<div class="tab-panel${showMastered ? '' : ' has-bottom-bar'}">${chips}${content}${bottom}</div>`
}

function renderFavItem(f) {
  const metaParts = [f.q.chapter, bank.category].filter(Boolean)
  return `<div class="item-card" role="button" tabindex="0" data-action="open-fav-detail" data-qid="${f.qid}">
    <div class="item-content">${esc(f.q.c)}</div>
    ${metaParts.length ? `<div class="item-meta"><span>${esc(metaParts.join(' · '))}</span></div>` : ''}
  </div>`
}

function renderFavoritesTab() {
  const favs = Object.entries(state.favorites)
    .map(([k, ts]) => {
      const qid = Number(k)
      const q = bankById.get(qid)
      return q ? { qid, createdAt: Number(ts) || 0, q } : null
    })
    .filter(Boolean)
    .sort((a, b) => b.createdAt - a.createdAt)
  if (!favs.length) {
    return `<div class="tab-panel">${emptyState('favorite_border', '还没有收藏', '刷题时点亮收藏，重点题集中练习', `<button type="button" class="btn btn-filled" data-action="go-library">去刷题</button>`)}</div>`
  }
  return `<div class="tab-panel has-bottom-bar">
    <div class="item-list">${favs.map(renderFavItem).join('')}</div>
    <div class="bottom-bar"><div class="bottom-bar-inner"><button type="button" class="btn btn-filled btn-block btn-large" data-action="open-fav-config">开始收藏练习</button></div></div>
  </div>`
}

function renderHistoryTab() {
  const rows = Store.completedSessions(state)
  if (!rows.length) {
    return `<div class="tab-panel">${emptyState('history', '还没有刷题记录', '交卷后的每场练习都会记在这里', `<button type="button" class="btn btn-filled" data-action="go-library">去刷题</button>`)}</div>`
  }
  const items = rows.map(({ session, answered, correct }) => `<div class="item-card history-card" role="button" tabindex="0" data-action="open-result" data-id="${session.id}">
    <div class="history-top"><span class="history-name">${esc(bank.name)}</span><span class="history-mode">${esc(Engine.modeLabel(session.practiceType))}</span></div>
    <div class="history-meta"><span>答对 ${correct}/${answered} · 用时 ${Engine.formatDuration(session.accumulatedMs)}</span><span>${Engine.formatDateTime(session.lastActiveAt)}</span></div>
  </div>`).join('')
  return `<div class="tab-panel"><div class="item-list">${items}</div></div>`
}

// ---------- 练习设置（自定义组卷） ----------

function poolIdsFor(mode, pool) {
  let ids
  if (mode === PT.WRONG_BOOK || pool === 'wrong') ids = Store.unmasteredWrongIds(state)
  else if (mode === PT.FAVORITE || pool === 'favorite') ids = Store.favoriteIds(state)
  else if (pool === 'unpracticed') {
    const done = Store.practicedIds(state)
    ids = bank.questions.filter((q) => !done.has(q.i)).map((q) => q.i)
  } else ids = bank.questions.map((q) => q.i)
  return ids.filter((id) => bankById.has(id))
}

function poolCounts(mode, pool) {
  const counts = { single: 0, multi: 0, judge: 0 }
  for (const id of poolIdsFor(mode, pool)) {
    const q = bankById.get(id)
    if (q && q.t in counts) counts[q.t] += 1
  }
  return counts
}

function defaultQuota(mode, counts) {
  const exam = mode === PT.EXAM
  return {
    single: exam ? Math.min(40, counts.single) : counts.single,
    multi: exam ? Math.min(10, counts.multi) : counts.multi,
    judge: exam ? Math.min(10, counts.judge) : counts.judge,
    timed: exam,
    minutes: 60,
    order: exam ? 'random' : 'sequential',
  }
}

function buildConfigState(mode, from) {
  const saved = state.settings.configs[mode] || null
  let pool
  if (mode === PT.WRONG_BOOK) pool = 'wrong'
  else if (mode === PT.FAVORITE) pool = 'favorite'
  else pool = saved && ['all', 'unpracticed', 'wrong', 'favorite'].includes(saved.pool) ? saved.pool : 'all'
  const counts = poolCounts(mode, pool)
  const def = defaultQuota(mode, counts)
  const cfg = { mode, from, pool, counts, ...def, starting: false }
  if (saved) {
    const clampInt = (v, fallback, min, max) => Math.max(min, Math.min(max, Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : fallback))
    cfg.single = clampInt(saved.single, def.single, 0, counts.single)
    cfg.multi = clampInt(saved.multi, def.multi, 0, counts.multi)
    cfg.judge = clampInt(saved.judge, def.judge, 0, counts.judge)
    cfg.timed = !!saved.timed
    cfg.minutes = clampInt(saved.minutes, 60, 5, 240)
    cfg.order = saved.order === 'random' ? 'random' : 'sequential'
  }
  return cfg
}

function ensureConfigState(route) {
  const from = route.query.from || 'library'
  if (ui.config && ui.config.mode === route.mode && ui.config.from === from) return
  ui.config = buildConfigState(route.mode, from)
}

function changeConfigPool(pool) {
  const cfg = ui.config
  if (!cfg || cfg.pool === pool) return
  cfg.pool = pool
  cfg.counts = poolCounts(cfg.mode, pool)
  Object.assign(cfg, defaultQuota(cfg.mode, cfg.counts))
  render({ scroll: 'keep' })
}

function configStepper(kind, label, sub, value, min, max) {
  return `<div class="stepper-row">
    <div class="stepper-label-wrap"><div class="stepper-label">${esc(label)}</div>${sub ? `<div class="stepper-sub">${esc(sub)}</div>` : ''}</div>
    <div class="stepper">
      <button type="button" class="icon-btn stepper-btn" data-action="cfg-dec" data-kind="${kind}" aria-label="减少" ${value <= min ? 'disabled' : ''}>−</button>
      <button type="button" class="stepper-value" data-action="cfg-input" data-kind="${kind}" aria-label="输入${kind === 'minutes' ? '时长' : '题数'}">${value}</button>
      <button type="button" class="icon-btn stepper-btn" data-action="cfg-inc" data-kind="${kind}" aria-label="增加" ${value >= max ? 'disabled' : ''}>+</button>
    </div>
  </div>`
}

function renderConfig() {
  const cfg = ui.config
  if (!cfg) return ''
  const total = cfg.single + cfg.multi + cfg.judge
  const poolSelectable = cfg.mode === PT.RECITE || cfg.mode === PT.EXAM
  const pools = [['all', '全部题库'], ['unpracticed', '没刷过的'], ['wrong', '错题本'], ['favorite', '收藏']]
  const poolSection = poolSelectable
    ? `<div class="section-label">题池</div><div class="chips-row config-chips">${pools.map(([p, label]) => `<button type="button" class="chip${cfg.pool === p ? ' selected' : ''}" data-action="cfg-pool" data-pool="${p}">${label}</button>`).join('')}</div>`
    : ''
  const quotaCard = `<div class="card config-card">
    ${configStepper('single', '单选题', `可选 ${cfg.counts.single}`, cfg.single, 0, cfg.counts.single)}
    ${configStepper('multi', '多选题', `可选 ${cfg.counts.multi}`, cfg.multi, 0, cfg.counts.multi)}
    ${configStepper('judge', '判断题', `可选 ${cfg.counts.judge}`, cfg.judge, 0, cfg.counts.judge)}
    <div class="quota-total">共 ${total} 题</div>
  </div>`
  const timerCard = `<div class="card config-card">
    <div class="switch-row"><span class="stepper-label">开启倒计时</span><button type="button" role="switch" aria-checked="${cfg.timed}" aria-label="开启倒计时" class="switch${cfg.timed ? ' on' : ''}" data-action="cfg-toggle-timed"><span class="switch-thumb"></span></button></div>
    ${cfg.timed ? configStepper('minutes', `时长 ${cfg.minutes} 分钟`, '', cfg.minutes, 5, 240) : ''}
  </div>`
  const orderCard = `<div class="card config-card"><div class="segmented order-segmented" role="group" aria-label="抽题顺序">
    <button type="button" class="${cfg.order === 'sequential' ? 'selected' : ''}" data-action="cfg-order" data-order="sequential" aria-pressed="${cfg.order === 'sequential'}">顺序</button>
    <button type="button" class="${cfg.order === 'random' ? 'selected' : ''}" data-action="cfg-order" data-order="random" aria-pressed="${cfg.order === 'random'}">随机</button>
  </div></div>`
  return `<div class="page config-page">
    ${poolSection}
    <div class="section-label">题量</div>
    ${quotaCard}
    <div class="section-label">计时</div>
    ${timerCard}
    <div class="section-label">抽题顺序</div>
    ${orderCard}
    <button type="button" class="btn btn-filled btn-block btn-large config-start" data-action="cfg-start" ${total > 0 && !cfg.starting ? '' : 'disabled'}>${total > 0 ? '开始练习' : '没有可练的题目'}</button>
  </div>`
}

function adjustConfig(kind, dir) {
  const cfg = ui.config
  if (!cfg) return
  if (kind === 'minutes') cfg.minutes = Math.min(240, Math.max(5, cfg.minutes + dir * 5))
  else cfg[kind] = Math.max(0, Math.min(cfg.counts[kind], cfg[kind] + dir))
  render({ scroll: 'keep' })
}

function confirmQuotaInput(kind) {
  const input = $('#quota-input')
  const cfg = ui.config
  if (!input || !cfg) { closeModal(); return }
  const raw = input.value.trim()
  if (raw === '') { closeModal(); return }
  const v = Math.trunc(Number(raw))
  if (!Number.isFinite(v)) { closeModal(); return }
  if (kind === 'minutes') cfg.minutes = Math.min(240, Math.max(5, v))
  else cfg[kind] = Math.max(0, Math.min(cfg.counts[kind], v))
  closeModal()
  render({ scroll: 'keep' })
}

function abandonActiveSessions() {
  for (const s of state.sessions) {
    if (s.status === STATUS.ACTIVE) s.status = STATUS.ABANDONED
  }
}

function startConfiguredSession() {
  const cfg = ui.config
  if (!cfg || cfg.starting) return
  if (cfg.single + cfg.multi + cfg.judge <= 0) return
  const pools = { single: [], multi: [], judge: [] }
  for (const id of poolIdsFor(cfg.mode, cfg.pool)) {
    const q = bankById.get(id)
    if (q && q.t in pools) pools[q.t].push(id)
  }
  let picked
  try {
    picked = Engine.pickPaper(pools, { single: cfg.single, multi: cfg.multi, judge: cfg.judge }, cfg.order, Engine.randomSeed())
  } catch (_) {
    showSnackbar('开始失败，请重试')
    return
  }
  if (!picked.length) return
  cfg.starting = true
  abandonActiveSessions()
  const now = Date.now()
  const session = {
    id: state.nextSessionId++,
    syncId: globalThis.crypto?.randomUUID?.(),
    practiceType: cfg.mode,
    reciteMode: RM.TEST,
    questionIds: picked,
    currentIndex: 0,
    deadlineAt: cfg.timed ? now + cfg.minutes * 60000 : 0,
    startedAt: now,
    lastActiveAt: now,
    accumulatedMs: 0,
    status: STATUS.ACTIVE,
    answers: {},
  }
  state.sessions.push(session)
  const saved = { single: cfg.single, multi: cfg.multi, judge: cfg.judge, timed: cfg.timed, minutes: cfg.minutes, order: cfg.order }
  if (cfg.mode === PT.RECITE || cfg.mode === PT.EXAM) saved.pool = cfg.pool
  state.settings.configs[cfg.mode] = saved
  Store.saveState(state)
  navigate(`/study/${session.id}?from=${encodeURIComponent(cfg.from)}`)
}

// ---------- 刷题页（Study） ----------

function isExamMode(session, reciteMode) {
  return session.practiceType !== PT.RECITE && reciteMode === RM.TEST
}

function questionUi(session, reciteMode, q) {
  const ans = session.answers[q.i]
  const actionType = ans ? ans.actionType : null
  const examMode = isExamMode(session, reciteMode)
  const graded = actionType === ACTION.SELECTED
  const answered = actionType === ACTION.SELECTED || actionType === ACTION.EXAM_SELECTED
  return {
    actionType,
    selectedAnswer: ans ? (ans.selectedAnswer ?? null) : null,
    isCorrect: examMode ? null : (ans ? (ans.isCorrect ?? null) : null),
    graded,
    answered,
    revealed: !examMode && (reciteMode === RM.BROWSE || graded),
  }
}

function currentStudyQuestion() {
  const rs = ui.study
  const s = rs?.session
  if (!s) return null
  return bankById.get(s.questionIds[s.currentIndex]) || null
}

function ensureStudyState(route) {
  if (ui.study && ui.study.sessionId === route.id) return
  if (ui.study) stopStudyRuntime(ui.study)
  const s = Store.findSession(state, route.id)
  const rs = {
    sessionId: route.id,
    session: s,
    reciteMode: s?.reciteMode === RM.BROWSE ? RM.BROWSE : RM.TEST,
    from: route.query.from || 'library',
    flagged: new Set(),
    multiTemp: new Map(),
    lastTick: performance.now(),
    timerId: null,
    saveId: null,
    submitting: false,
    autoNextTimer: null,
    qShownAt: performance.now(),
    lastQuestionKey: null,
    pulse: null,
    lastPct: null,
    lastRevealKey: null,
  }
  ui.study = rs
  if (s && s.status === STATUS.ACTIVE) {
    if (s.reciteMode === RM.BROWSE) markBrowsed(s, bankById.get(s.questionIds[s.currentIndex]))
    startStudyRuntime(rs)
  }
}

function startStudyRuntime(rs) {
  if (rs.timerId) return
  rs.lastTick = performance.now()
  rs.timerId = setInterval(() => {
    if (ui.study !== rs) return
    const s = rs.session
    if (!s || s.status !== STATUS.ACTIVE) return
    if (s.deadlineAt > 0) {
      const left = s.deadlineAt - Date.now()
      updateCountdownDom(left)
      if (left <= 0) finishStudyAndGoResult(rs)
    }
  }, 1000)
  rs.saveId = setInterval(() => {
    if (ui.study !== rs) return
    accrueStudy(rs)
    Store.saveState(state)
  }, 5000)
}

function stopStudyRuntime(rs, { persist = true } = {}) {
  if (!rs) return
  if (persist) {
    accrueStudy(rs)
    if (rs.session) Store.saveState(state)
  }
  if (rs.timerId) clearInterval(rs.timerId)
  if (rs.saveId) clearInterval(rs.saveId)
  if (rs.autoNextTimer) clearTimeout(rs.autoNextTimer)
  rs.timerId = null
  rs.saveId = null
  rs.autoNextTimer = null
}

function accrueStudy(rs) {
  if (!rs || !rs.session) return
  if (rs.session.status !== STATUS.ACTIVE) { rs.lastTick = performance.now(); return }
  if (rs.lastTick == null) return
  const now = performance.now()
  const delta = now - rs.lastTick
  rs.lastTick = now
  if (delta > 0 && delta < 12 * 3600 * 1000) {
    rs.session.accumulatedMs += Math.round(delta)
    rs.session.lastActiveAt = Date.now()
  }
}

function updateCountdownDom(rem) {
  const el = document.getElementById('study-countdown')
  if (!el) return
  const s = ui.study?.session
  if (!s || s.deadlineAt <= 0) return
  const left = rem == null ? Math.max(0, s.deadlineAt - Date.now()) : Math.max(0, rem)
  el.textContent = Engine.formatDuration(left)
  el.classList.toggle('error', left < 60000)
}

function renderStudy() {
  const rs = ui.study
  if (!rs) return `<div class="page">${emptyState('error_outline', '会话不存在', '', `<button type="button" class="btn btn-filled" data-action="study-back">返回</button>`)}</div>`
  const s = rs.session
  if (!s) return `<div class="page">${emptyState('error_outline', '会话不存在', '', `<button type="button" class="btn btn-filled" data-action="study-back">返回</button>`)}</div>`
  const questions = s.questionIds.map((id) => bankById.get(id)).filter(Boolean)
  if (!questions.length) return `<div class="page">${emptyState('error_outline', '这份试卷没有可练的题目', '', `<button type="button" class="btn btn-filled" data-action="study-back">返回</button>`)}</div>`
  if (s.currentIndex < 0) s.currentIndex = 0
  if (s.currentIndex > questions.length - 1) s.currentIndex = questions.length - 1
  const index = s.currentIndex
  const q = questions[index]
  const total = questions.length
  const examMode = isExamMode(s, rs.reciteMode)
  const st = questionUi(s, rs.reciteMode, q)
  const multiTemp = rs.multiTemp.has(q.i) ? rs.multiTemp.get(q.i) : null
  const favorite = q.i in state.favorites
  const flagged = rs.flagged.has(q.i)
  const noteExists = !!state.notes[q.i]
  const pulse = rs.pulse && rs.pulse.qid === q.i ? rs.pulse : null
  rs.pulse = null

  const modeSwitch = !examMode
    ? `<div class="segmented" role="group" aria-label="背题方式">
        <button type="button" class="${rs.reciteMode === RM.BROWSE ? 'selected' : ''}" data-action="study-mode" data-mode="browse" aria-pressed="${rs.reciteMode === RM.BROWSE}">看答案</button>
        <button type="button" class="${rs.reciteMode === RM.TEST ? 'selected' : ''}" data-action="study-mode" data-mode="test" aria-pressed="${rs.reciteMode === RM.TEST}">答题</button>
      </div>`
    : ''
  const actions = `<div class="study-actions">
    <button type="button" class="icon-btn${favorite ? ' active-primary' : ''}" data-action="study-fav" aria-label="收藏" aria-pressed="${favorite}">${icon(favorite ? 'favorite' : 'favorite_border', 22)}</button>
    ${examMode ? `<button type="button" class="icon-btn${flagged ? ' active-tertiary' : ''}" data-action="study-flag" aria-label="${flagged ? '取消标记' : '标记本题'}" aria-pressed="${flagged}">${icon(flagged ? 'flag' : 'flag_border', 22)}</button>` : ''}
    <button type="button" class="icon-btn${noteExists ? ' active-primary' : ''}" data-action="study-note" aria-label="笔记">${icon('edit', 22)}</button>
  </div>`

  const correctSet = Engine.correctLetters(q)
  let selected = new Set()
  if (q.t === 'multi' && multiTemp !== null) selected = new Set(multiTemp)
  else if (st.answered && q.t === 'multi') selected = Engine.selectedLettersOf(q, st.selectedAnswer)
  else if (st.answered) selected = new Set([st.selectedAnswer])
  else if (multiTemp !== null) selected = new Set(multiTemp)

  const clickable = rs.reciteMode === RM.TEST && (examMode || !st.graded)
  const showCheckbox = q.t === 'multi' && !st.graded
  const optionHtml = Engine.questionOptions(q).map(([letter, text]) => {
    const value = letter ?? text
    const isCorrectOption = correctSet.has(value) || (letter != null && correctSet.has(letter))
    const isSelected = selected.has(value) || (letter != null && selected.has(letter))
    let cls
    if (examMode && isSelected) cls = 'sel'
    else if (examMode) cls = 'normal'
    else if (st.graded && isCorrectOption) cls = 'success'
    else if (st.graded && isSelected) cls = 'wrong'
    else if (st.graded) cls = 'dim'
    else if (!examMode && st.revealed && !st.graded && isCorrectOption) cls = 'success'
    else if (!examMode && st.revealed && !st.graded) cls = 'dim'
    else if (isSelected) cls = 'sel'
    else cls = 'normal'
    return `<button type="button" class="option ${cls}${pulse && pulse.value === value ? ' tap-pop' : ''}" ${clickable ? `data-action="study-option" data-value="${esc(value)}"` : 'disabled'}>
      ${letter != null ? `<span class="option-letter">${letter}</span>` : ''}
      <span class="option-text">${esc(text)}</span>
      ${showCheckbox ? `<span class="checkbox${isSelected ? ' checked' : ''}" aria-hidden="true">${isSelected ? icon('check', 16) : ''}</span>` : ''}
    </button>`
  }).join('')

  let reveal = ''
  if (st.revealed) {
    const parts = []
    if (st.graded && st.isCorrect != null) {
      parts.push(`<div class="reveal-status ${st.isCorrect ? 'ok' : 'bad'}">${st.isCorrect ? '回答正确' : '回答错误'}</div>`)
      if (!st.isCorrect && st.selectedAnswer != null) {
        parts.push(`<div class="reveal-your">你的答案：${esc(st.selectedAnswer)}</div>`)
      }
    }
    parts.push(`<div class="reveal-answer">正确答案：${esc(q.a)}</div>`)
    if (q.e) parts.push(`<div class="divider"></div><div class="reveal-explanation">${esc(q.e)}</div>`)
    reveal = `<div class="reveal-card">${parts.join('')}</div>`
  }

  const multiPending = q.t === 'multi' && rs.reciteMode === RM.TEST && !st.graded && multiTemp !== null
  const multiConfirmNoop = multiPending && !examMode && multiTemp.size === 0
  const atLast = index === total - 1
  const primaryLabel = multiPending ? '确认答案' : atLast ? '交卷' : '下一题'
  const pct = ((index + 1) / total) * 100
  const prevPct = rs.lastPct
  rs.lastPct = pct
  const grow = prevPct != null && prevPct !== pct
  const growFrom = grow && pct > 0 ? Math.max(0, prevPct / pct) : 1

  return `<div class="study-page">
    <div class="study-controls">
      <span class="study-mode-label">${esc(Engine.modeLabel(s.practiceType))}</span>
      ${modeSwitch}
      ${actions}
    </div>
    <div class="progress study-progress"><div class="progress-fill${grow ? ' grow' : ''}" style="width:${pct.toFixed(2)}%;${grow ? `--grow-from:${growFrom.toFixed(4)};` : ''}"></div></div>
    <div class="question-area">
      <div class="question-meta">
        <span class="type-label">${Engine.QTYPE_LABEL[q.t] || ''}</span>
        ${bank.category ? `<span class="meta-label">${esc(bank.category)}</span>` : ''}
      </div>
      <div class="question-content">${esc(q.c)}</div>
      <div class="options">${optionHtml}</div>
      ${reveal}
    </div>
    <div class="study-bottom">
      <button type="button" class="btn btn-text" data-action="study-prev" ${index === 0 ? 'disabled' : ''}>上一题</button>
      <button type="button" class="btn btn-text" data-action="study-card">答题卡</button>
      <span class="spacer"></span>
      <button type="button" class="btn btn-text" data-action="study-submit-open">交卷</button>
      <button type="button" class="btn btn-filled btn-primary-action" data-action="study-primary" ${multiConfirmNoop ? 'disabled' : ''}>${primaryLabel}</button>
    </div>
  </div>`
}

function markBrowsed(session, q) {
  if (!session || !q) return
  const existing = session.answers[q.i]
  if (existing && existing.actionType === ACTION.SELECTED) return
  if (!existing) {
    session.answers[q.i] = { actionType: ACTION.BROWSED, selectedAnswer: null, isCorrect: null, answeredAt: Date.now(), dwellMs: null }
  } else if (existing.actionType === ACTION.BROWSED) {
    existing.answeredAt = Date.now()
  }
  Store.saveState(state)
}

function goToIndex(newIndex) {
  const rs = ui.study
  const s = rs?.session
  if (!rs || !s || s.status !== STATUS.ACTIVE) return
  if (!Number.isInteger(newIndex) || newIndex < 0 || newIndex >= s.questionIds.length || newIndex === s.currentIndex) return
  accrueStudy(rs)
  s.currentIndex = newIndex
  s.lastActiveAt = Date.now()
  if (rs.reciteMode === RM.BROWSE) markBrowsed(s, bankById.get(s.questionIds[newIndex]))
  Store.saveState(state)
  render({ scroll: 'top' })
}

function applyWrongBookRule(qid, correct, practiceType, now) {
  if (correct && practiceType !== PT.WRONG_BOOK) return
  const updated = Engine.wrongBookUpdate(state.wrongAnswers[qid] ?? null, correct, now)
  if (updated) state.wrongAnswers[qid] = updated
}

function gradeOrPick(q, raw) {
  const rs = ui.study
  const s = rs?.session
  if (!rs || !s || s.status !== STATUS.ACTIVE) return
  const examMode = isExamMode(s, rs.reciteMode)
  const now = Date.now()
  const dwellMs = Math.max(0, Math.round(performance.now() - rs.qShownAt))
  if (examMode) {
    const normalized = Engine.normalizeSelected(q, raw)
    const correct = Engine.isCorrect(q, raw)
    s.answers[q.i] = { actionType: ACTION.EXAM_SELECTED, selectedAnswer: normalized, isCorrect: correct, answeredAt: now, dwellMs }
    rs.multiTemp.delete(q.i)
    s.lastActiveAt = now
    Store.saveState(state)
    render({ scroll: 'keep' })
    return
  }
  const existing = s.answers[q.i]
  if (existing?.actionType === ACTION.SELECTED) return
  const correct = Engine.isCorrect(q, raw)
  if (navigator.vibrate) { try { navigator.vibrate(12) } catch (_) { /* ignore */ } }
  s.answers[q.i] = { actionType: ACTION.SELECTED, selectedAnswer: Engine.normalizeSelected(q, raw), isCorrect: correct, answeredAt: now, dwellMs }
  rs.multiTemp.delete(q.i)
  s.lastActiveAt = now
  if (!correct) applyWrongBookRule(q.i, false, s.practiceType, now)
  Store.saveState(state)
  render({ scroll: 'keep' })
  if (correct && s.currentIndex < s.questionIds.length - 1) {
    const answeredIndex = s.currentIndex
    if (rs.autoNextTimer) clearTimeout(rs.autoNextTimer)
    rs.autoNextTimer = setTimeout(() => {
      if (ui.study !== rs || rs.session !== s) return
      if (s.status !== STATUS.ACTIVE || s.currentIndex !== answeredIndex) return
      goToIndex(answeredIndex + 1)
    }, 600)
  }
}

function onOptionTap(q, value) {
  const rs = ui.study
  const s = rs?.session
  if (!rs || !s || s.status !== STATUS.ACTIVE) return
  if (rs.reciteMode !== RM.TEST) return
  const ans = s.answers[q.i]
  if (ans?.actionType === ACTION.SELECTED) return
  if (q.t === 'multi') {
    const base = rs.multiTemp.has(q.i)
      ? new Set(rs.multiTemp.get(q.i))
      : (ans?.selectedAnswer ? new Set(Engine.parseMultiLetters(ans.selectedAnswer)) : new Set())
    if (base.has(value)) base.delete(value)
    else base.add(value)
    rs.multiTemp.set(q.i, base)
    rs.pulse = { qid: q.i, value }
    render({ scroll: 'keep' })
  } else {
    rs.pulse = { qid: q.i, value }
    gradeOrPick(q, value)
  }
}

function onConfirmMulti(q) {
  const rs = ui.study
  const s = rs?.session
  if (!rs || !s || s.status !== STATUS.ACTIVE) return
  const examMode = isExamMode(s, rs.reciteMode)
  const temp = rs.multiTemp.get(q.i)
  const raw = temp ? [...temp].sort().join(',') : ''
  if (!raw) {
    if (examMode) {
      delete s.answers[q.i]
      rs.multiTemp.delete(q.i)
      Store.saveState(state)
      render({ scroll: 'keep' })
    }
    return
  }
  gradeOrPick(q, raw)
}

function handleStudyPrimary() {
  const rs = ui.study
  const s = rs?.session
  if (!rs || !s || s.status !== STATUS.ACTIVE) return
  const q = currentStudyQuestion()
  if (!q) return
  const st = questionUi(s, rs.reciteMode, q)
  const examMode = isExamMode(s, rs.reciteMode)
  const multiTemp = rs.multiTemp.has(q.i) ? rs.multiTemp.get(q.i) : null
  const multiPending = q.t === 'multi' && rs.reciteMode === RM.TEST && !st.graded && multiTemp !== null
  if (multiPending) {
    if (!examMode && multiTemp.size === 0) return
    onConfirmMulti(q)
    return
  }
  if (s.currentIndex === s.questionIds.length - 1) {
    openModal({ type: 'submitConfirm' })
    return
  }
  goToIndex(s.currentIndex + 1)
}

function onReciteModeChange(newMode) {
  const rs = ui.study
  const s = rs?.session
  if (!rs || !s || s.practiceType !== PT.RECITE || s.status !== STATUS.ACTIVE) return
  if (newMode !== RM.BROWSE && newMode !== RM.TEST) return
  if (rs.reciteMode === newMode) return
  rs.reciteMode = newMode
  s.reciteMode = newMode
  if (newMode === RM.BROWSE) {
    markBrowsed(s, currentStudyQuestion())
  } else {
    for (const key of Object.keys(s.answers)) {
      if (s.answers[key].actionType === ACTION.BROWSED) delete s.answers[key]
    }
    rs.multiTemp.clear()
  }
  Store.saveState(state)
  render({ scroll: 'keep' })
}

function toggleFavorite(qid) {
  if (qid in state.favorites) delete state.favorites[qid]
  else state.favorites[qid] = Date.now()
  Store.saveState(state)
  render({ scroll: 'keep' })
}

function saveNote(qid, content) {
  if (!content || content.trim() === '') delete state.notes[qid]
  else state.notes[qid] = { content, updatedAt: Date.now() }
  Store.saveState(state)
}

function submitSession(session) {
  if (!session || session.status !== STATUS.ACTIVE) return
  const now = Date.now()
  for (const [key, ans] of Object.entries(session.answers)) {
    if (ans.actionType === ACTION.EXAM_SELECTED) {
      const correct = ans.isCorrect === true
      applyWrongBookRule(Number(key), correct, session.practiceType, now)
      ans.actionType = ACTION.SELECTED
    }
  }
  session.status = STATUS.COMPLETED
  session.lastActiveAt = now
  Store.saveState(state)
}

function finishStudyAndGoResult(rs) {
  if (!rs || !rs.session) return
  const s = rs.session
  if (rs.submitting || s.status !== STATUS.ACTIVE) return
  rs.submitting = true
  accrueStudy(rs)
  submitSession(s)
  navigate(`/result/${s.id}?from=${encodeURIComponent(rs.from || 'library')}`, { replace: true })
}

function closeStudyToParent() {
  const rs = ui.study
  const from = rs?.from || 'library'
  if (rs) stopStudyRuntime(rs)
  navigate(parentForFrom(from), { replace: true })
}

function attemptCloseStudy() {
  const rs = ui.study
  if (!rs) { navigate('/library', { replace: true }); return }
  const s = rs.session
  if (!s) { navigate(parentForFrom(rs.from), { replace: true }); return }
  if (rs.submitting) return
  if (s.status !== STATUS.ACTIVE) {
    navigate(`/result/${s.id}?from=${encodeURIComponent(rs.from)}`, { replace: true })
    return
  }
  const worked = s.currentIndex > 0 || Object.keys(s.answers).length > 0
  if (worked) openModal({ type: 'exitConfirm' })
  else closeStudyToParent()
}

function restartSession(id) {
  const s = Store.findSession(state, id)
  if (!s) return
  const now = Date.now()
  const duration = s.deadlineAt > 0 ? Math.max(0, s.deadlineAt - s.startedAt) : 0
  s.answers = {}
  s.currentIndex = 0
  s.status = STATUS.ACTIVE
  s.startedAt = now
  s.lastActiveAt = now
  s.accumulatedMs = 0
  s.deadlineAt = duration > 0 ? now + duration : 0
  Store.saveState(state)
}

function startSingleQuestionPractice(qid, practiceType) {
  const q = bankById.get(qid)
  if (!q) return
  abandonActiveSessions()
  const now = Date.now()
  const session = {
    id: state.nextSessionId++,
    syncId: globalThis.crypto?.randomUUID?.(),
    practiceType,
    reciteMode: RM.TEST,
    questionIds: [qid],
    currentIndex: 0,
    deadlineAt: 0,
    startedAt: now,
    lastActiveAt: now,
    accumulatedMs: 0,
    status: STATUS.ACTIVE,
    answers: {},
  }
  state.sessions.push(session)
  Store.saveState(state)
  const from = practiceType === PT.WRONG_BOOK ? 'wrong' : 'favorites'
  navigate(`/study/${session.id}?from=${from}`)
}

// ---------- 结果页 ----------

function ensureResultState(route) {
  if (!ui.result || ui.result.sessionId !== route.id) {
    ui.result = { sessionId: route.id, expanded: new Set() }
  }
  const s = Store.findSession(state, route.id)
  if (s && s.status === STATUS.ACTIVE) submitSession(s)
}

function renderReviewOptions(q, selected) {
  const correct = Engine.correctLetters(q)
  const picked = Engine.selectedLettersOf(q, selected)
  const opts = Engine.questionOptions(q).map(([letter, text]) => {
    const value = letter ?? text
    const ok = correct.has(value) || (letter != null && correct.has(letter))
    const isPicked = picked.has(value) || (letter != null && picked.has(letter))
    return `<div class="review-option${ok ? ' success' : ''}">${letter != null ? `<span class="option-letter">${letter}</span>` : ''}<span class="review-option-text">${esc(text)}</span>${isPicked ? '<span class="picked">✓</span>' : ''}</div>`
  }).join('')
  const explain = q.e ? `<div class="review-explanation">${esc(q.e)}</div>` : ''
  return `<div class="review-options">${opts}</div>${explain}`
}

function renderReviewCard({ key, index, q, yourAnswer, correctAnswer, isCorrect, wrongStyle, expanded }) {
  let summary
  if (wrongStyle) {
    summary = `<div class="review-line bad">你的答案：${esc(yourAnswer)}</div><div class="review-line primary">正确答案：${esc(correctAnswer)}</div>`
  } else {
    let statusText
    let statusCls
    if (isCorrect === true) { statusText = '回答正确'; statusCls = 'ok' }
    else if (isCorrect === false) { statusText = `回答错误${yourAnswer != null ? '：' + esc(yourAnswer) : ''}`; statusCls = 'bad' }
    else { statusText = '未作答'; statusCls = 'muted' }
    summary = `<div class="review-line ${statusCls}">${statusText}</div><div class="review-line primary">正确答案：${esc(correctAnswer)}</div>`
  }
  const body = expanded ? renderReviewOptions(q, yourAnswer) : ''
  const expandCls = wrongStyle || isCorrect === false ? ' bad' : isCorrect === true ? ' ok' : ''
  return `<div class="review-item">
    <button type="button" class="review-head" data-action="toggle-review" data-key="${key}" aria-expanded="${expanded}">
      <span class="review-title">${index}. ${esc(q.c)}</span>
      <span class="review-expand${expandCls}">${icon(expanded ? 'expand_less' : 'expand_more', 22)}</span>
    </button>
    <div class="review-body">${summary}${body}</div>
  </div>`
}

function renderResult(route) {
  const session = Store.findSession(state, route.id)
  if (!session) {
    return `<div class="page result-page">${emptyState('error_outline', '成绩加载失败', '没有找到这次练习记录', `<button type="button" class="btn btn-filled" data-action="result-back">返回</button>`)}</div>`
  }
  const questions = session.questionIds.map((id) => bankById.get(id)).filter(Boolean)
  let answered = 0
  let correct = 0
  const wrongItems = []
  const reviewItems = []
  for (const q of questions) {
    const ans = session.answers[q.i]
    const graded = ans && ans.actionType === ACTION.SELECTED ? ans : null
    if (graded && graded.isCorrect != null) {
      answered++
      if (graded.isCorrect === true) correct++
    }
    if (graded && graded.isCorrect === false) {
      wrongItems.push({ q, yourAnswer: graded.selectedAnswer ?? '—' })
    }
    reviewItems.push({
      q,
      yourAnswer: graded ? graded.selectedAnswer : null,
      isCorrect: graded ? (graded.isCorrect ?? null) : null,
    })
  }
  const accuracy = answered === 0 ? '—' : `${Math.floor((correct * 100) / answered)}%`
  const expanded = ui.result && ui.result.sessionId === route.id ? ui.result.expanded : new Set()
  const wrongHtml = wrongItems.length === 0
    ? `<div class="result-none">本次没有错题，干得漂亮！</div>`
    : `<div class="result-section-title">本次错题（${wrongItems.length}）</div>${wrongItems.map((item, i) => renderReviewCard({
        key: 'w' + item.q.i, index: i + 1, q: item.q, yourAnswer: item.yourAnswer, correctAnswer: item.q.a,
        isCorrect: false, wrongStyle: true, expanded: expanded.has('w' + item.q.i),
      })).join('')}`
  const reviewHtml = reviewItems.length
    ? `<div class="result-section-title review-all">全部题目与答案</div>${reviewItems.map((item, i) => renderReviewCard({
        key: 'r' + item.q.i, index: i + 1, q: item.q, yourAnswer: item.yourAnswer, correctAnswer: item.q.a,
        isCorrect: item.isCorrect, wrongStyle: false, expanded: expanded.has('r' + item.q.i),
      })).join('')}`
    : ''
  return `<div class="page result-page">
    <div class="stat-row">
      <div class="stat-card"><div class="stat-value">${answered}</div><div class="stat-label">已答</div></div>
      <div class="stat-card"><div class="stat-value">${correct}</div><div class="stat-label">正确</div></div>
      <div class="stat-card"><div class="stat-value">${accuracy}</div><div class="stat-label">正确率</div></div>
    </div>
    <div class="result-duration">用时 ${Engine.formatDuration(session.accumulatedMs)}</div>
    ${wrongHtml}
    ${reviewHtml}
    <button type="button" class="btn btn-filled btn-block btn-large result-done" data-action="result-done">完成</button>
  </div>`
}

function toggleReview(key) {
  const r = ui.result
  if (!r) return
  if (r.expanded.has(key)) r.expanded.delete(key)
  else r.expanded.add(key)
  render({ scroll: 'keep' })
}

// ---------- 弹层（底部弹层 / 对话框） ----------

function sheetWrap(inner, label) {
  return `<div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(label)}"><div class="sheet-handle"></div><div class="sheet-content">${inner}</div></div>`
}

function dialogWrap(title, bodyHtml, actionsHtml) {
  return `<div class="dialog" role="dialog" aria-modal="true" aria-labelledby="dlg-title"><h2 class="dialog-title" id="dlg-title">${esc(title)}</h2><div class="dialog-body">${bodyHtml}</div><div class="dialog-actions">${actionsHtml}</div></div>`
}

function buildPracticeSheet() {
  const s = Store.activeSession(state)
  const resume = s
    ? `<button type="button" class="list-item" data-action="sheet-resume" data-id="${s.id}"><span class="list-icon">${icon('play_arrow', 22)}</span><span class="list-text"><span class="list-headline">继续上次练习</span><span class="list-desc">第 ${s.currentIndex + 1} 题 / 共 ${s.questionIds.length} 题</span></span></button><div class="divider"></div>`
    : ''
  const modes = [
    [PT.RECITE, 'menu_book', '背题模式', '看答案背题或先自测，答对自动下一题'],
    [PT.EXAM, 'timer', '模拟考试', '计时模考，交卷后统一出分看答案'],
    [PT.WRONG_BOOK, 'refresh', '错题重练', '未掌握的错题集中重练'],
    [PT.FAVORITE, 'favorite_border', '收藏练习', '收藏的重点题强化练习'],
  ]
  const items = modes.map(([mode, ic, label, desc]) => `<button type="button" class="list-item" data-action="sheet-mode" data-mode="${mode}"><span class="list-icon">${icon(ic, 22)}</span><span class="list-text"><span class="list-headline">${label}</span><span class="list-desc">${desc}</span></span></button>`).join('')
  return sheetWrap(`<h2 class="sheet-title">${esc(bank.name)}</h2>${resume}${items}`, bank.name)
}

function buildRestoreDialog(m) {
  const s = Store.findSession(state, m.sessionId)
  if (!s) return ''
  const total = s.questionIds.length
  const body = `「${esc(bank.name)}」上次刷到第 ${s.currentIndex + 1}/${total} 题<br>已用时长 ${Engine.formatDuration(s.accumulatedMs)} · 上次活跃 ${Engine.formatDateTime(s.lastActiveAt)}`
  const actions = `<button type="button" class="btn btn-text" data-action="restore-never">下次不再询问</button>
    <button type="button" class="btn btn-text" data-action="restore-restart" data-id="${s.id}">重新开始</button>
    <button type="button" class="btn btn-text" data-action="restore-continue" data-id="${s.id}">继续刷题</button>`
  return dialogWrap('继续刷题？', body, actions)
}

function buildRestartConfirm(m) {
  const actions = `<button type="button" class="btn btn-text" data-action="close-modal">取消</button><button type="button" class="btn btn-text" data-action="restart-confirm" data-id="${m.sessionId}">重新开始</button>`
  return dialogWrap('重新开始', '将清空本轮已答记录，从第 1 题重新开始。', actions)
}

function buildAnswerCard() {
  const rs = ui.study
  if (!rs?.session) return ''
  const s = rs.session
  const examMode = isExamMode(s, rs.reciteMode)
  const questions = s.questionIds.map((id) => bankById.get(id)).filter(Boolean)
  const legendItems = examMode
    ? [['answered', '已作答'], ['untouched', '未做'], ...(rs.flagged.size ? [['flagged', '已标记']] : [])]
    : [['correct', '对'], ['wrong', '错'], ['browsed', '浏览'], ['untouched', '未做']]
  const legend = `<div class="legend">${legendItems.map(([cls, label]) => `<span class="legend-item"><span class="legend-dot ${cls}"></span>${label}</span>`).join('')}</div>`
  const labels = { correct: '对', wrong: '错', browsed: '浏览', current: '当前题', answered: '已作答', untouched: '未做' }
  const cells = questions.map((q, i) => {
    const st = questionUi(s, rs.reciteMode, q)
    let status
    if (examMode) status = i === s.currentIndex ? 'current' : st.answered ? 'answered' : 'untouched'
    else status = st.graded && st.isCorrect === true ? 'correct' : st.graded ? 'wrong' : st.actionType === ACTION.BROWSED ? 'browsed' : i === s.currentIndex ? 'current' : 'untouched'
    const flagged = rs.flagged.has(q.i)
    const label = `第 ${i + 1} 题，${labels[status]}${flagged ? ' · 已标记' : ''}`
    return `<button type="button" class="card-cell ${status}" data-action="jump-question" data-index="${i}" aria-label="${label}">${i + 1}${flagged ? '<span class="flag-dot"></span>' : ''}</button>`
  }).join('')
  return sheetWrap(`<div class="answer-card">${legend}<div class="card-grid">${cells}</div></div>`, '答题卡')
}

function buildSubmitConfirm() {
  const rs = ui.study
  if (!rs?.session) return ''
  const s = rs.session
  let unanswered = 0
  for (const id of s.questionIds) {
    const q = bankById.get(id)
    if (!q) continue
    const st = questionUi(s, rs.reciteMode, q)
    if (!st.answered && st.actionType !== ACTION.BROWSED) unanswered++
  }
  const body = unanswered > 0 ? `还有 ${unanswered} 题未作答，确认提交并查看结果？` : '确认提交并查看结果？'
  const actions = `<button type="button" class="btn btn-text" data-action="close-modal">取消</button><button type="button" class="btn btn-text" data-action="submit-confirm">交卷</button>`
  return dialogWrap('确认交卷？', body, actions)
}

function buildExitConfirm() {
  const actions = `<button type="button" class="btn btn-text" data-action="exit-save">保存进度退出</button><button type="button" class="btn btn-text" data-action="exit-submit">交卷存入历史</button>`
  return dialogWrap('还没交卷', '交卷后本次成绩会记入刷题历史；也可以保存进度，下次继续刷。', actions)
}

function buildNoteModal(m) {
  const existing = state.notes[m.qid]?.content ?? ''
  const body = `<textarea id="note-input" class="note-input" rows="4" placeholder="记录这道题的笔记…" data-autofocus>${esc(existing)}</textarea>`
  const actions = `<button type="button" class="btn btn-text" data-action="close-modal">取消</button><button type="button" class="btn btn-text" data-action="note-save">保存</button>`
  return dialogWrap('题目笔记', body, actions)
}

function buildQuotaInput(m) {
  const cfg = ui.config
  if (!cfg) return ''
  const isMinutes = m.kind === 'minutes'
  const min = isMinutes ? 5 : 0
  const max = isMinutes ? 240 : cfg.counts[m.kind]
  const cur = isMinutes ? cfg.minutes : cfg[m.kind]
  const body = `<input id="quota-input" class="text-input" type="number" inputmode="numeric" min="${min}" max="${max}" value="${cur}" data-autofocus><div class="input-support">${min} – ${max}</div>`
  const actions = `<button type="button" class="btn btn-text" data-action="close-modal">取消</button><button type="button" class="btn btn-text" data-action="quota-confirm" data-kind="${m.kind}">确认</button>`
  return dialogWrap('输入题数', body, actions)
}

function buildQuestionDetail(m) {
  const q = bankById.get(m.qid)
  if (!q) return ''
  const isWrong = m.kind === 'wrong'
  const w = state.wrongAnswers[m.qid]
  const note = state.notes[m.qid]?.content ?? ''
  const meta = isWrong && w
    ? `<div class="detail-meta"><span class="bad">累计做错 ${w.wrongCount} 次</span><span class="muted">最后做错 ${Engine.formatDateTime(w.lastWrongAt)}</span></div>`
    : ''
  const correct = Engine.correctLetters(q)
  const opts = Engine.questionOptions(q).map(([letter, text]) => {
    const value = letter ?? text
    const ok = correct.has(value)
    return `<div class="detail-option${ok ? ' success' : ''}">${letter != null ? `<span class="option-letter">${letter}</span>` : ''}<span class="detail-option-text">${esc(text)}</span></div>`
  }).join('')
  const actions = isWrong
    ? `<button type="button" class="btn btn-text detail-action" data-action="detail-master-toggle" data-qid="${q.i}">${icon(w?.mastered ? 'check_circle_outline' : 'check_circle', 18)}<span>${w?.mastered ? '取消掌握' : '标记已掌握'}</span></button>
       <button type="button" class="btn btn-filled detail-action" data-action="detail-practice-one" data-qid="${q.i}" data-kind="wrong">重练本题</button>`
    : `<button type="button" class="btn btn-text detail-action" data-action="detail-remove-fav" data-qid="${q.i}">${icon('favorite_border', 18)}<span>取消收藏</span></button>
       <button type="button" class="btn btn-filled detail-action" data-action="detail-practice-one" data-qid="${q.i}" data-kind="favorite">${icon('favorite', 18)}<span>重练本题</span></button>`
  const inner = `<h2 class="sheet-title">${isWrong ? '错题详情' : '收藏详情'}</h2>
    ${meta}
    <div class="question-meta"><span class="type-label">${Engine.QTYPE_LABEL[q.t] || ''}</span>${bank.category ? `<span class="meta-label">${esc(bank.category)}</span>` : ''}</div>
    <div class="question-content">${esc(q.c)}</div>
    <div class="detail-options">${opts}</div>
    <div class="reveal-card static"><div class="reveal-answer">正确答案：${esc(q.a)}</div><div class="divider"></div><div class="reveal-explanation">${esc(q.e || '暂无解析')}</div></div>
    <label class="field-label" for="detail-note">笔记</label>
    <textarea id="detail-note" class="note-input" rows="3" placeholder="记录这道题的笔记…">${esc(note)}</textarea>
    <button type="button" class="btn btn-filled btn-block" data-action="detail-save-note" data-qid="${q.i}">保存</button>
    <div class="detail-actions">${actions}</div>`
  return sheetWrap(inner, isWrong ? '错题详情' : '收藏详情')
}

function buildMenu() {
  const items = [
    ['menu-export', 'download', '导出学习备份', '错题、收藏、笔记、刷题进度与历史存为 JSON 文件（不含题库内容）'],
    ['menu-import', 'upload', '导入学习备份', '选择备份文件，覆盖当前学习记录'],
    ['menu-clear', 'delete', '清除学习数据', '删除全部错题、收藏、笔记、刷题进度与历史，不可恢复'],
  ]
  const html = items.map(([action, ic, label, desc]) => `<button type="button" class="list-item" data-action="${action}"><span class="list-icon">${icon(ic, 22)}</span><span class="list-text"><span class="list-headline">${label}</span><span class="list-desc">${desc}</span></span></button>`).join('')
  const storageLabel = !cloudSync ? '学习记录保存在本机浏览器'
    : cloudSync.status === 'connected' ? '私人云备份已连接，学习记录自动同步'
      : cloudSync.status === 'auth' ? '私人云备份暂未连接，请使用专属链接'
        : '学习记录已在本机保存，等待云同步'
  return sheetWrap(`<h2 class="sheet-title">更多</h2><div class="sheet-sub">${esc(bank.name)} · ${storageLabel}</div>${html}`, '更多')
}

function buildConfirmClear() {
  const actions = `<button type="button" class="btn btn-text" data-action="close-modal">取消</button><button type="button" class="btn btn-text danger" data-action="confirm-clear">清除</button>`
  return dialogWrap('确认清除学习数据？', `将删除${cloudSync ? '本机及云端的' : ''}全部错题、收藏、笔记、刷题进度与历史，且无法恢复。`, actions)
}

function buildConfirmImport() {
  const st = ui.pendingImport
  if (!st) return ''
  const wrong = Object.keys(st.wrongAnswers || {}).length
  const fav = Object.keys(st.favorites || {}).length
  const notes = Object.keys(st.notes || {}).length
  const hist = (st.sessions || []).filter((s) => s.status === STATUS.COMPLETED).length
  const actions = `<button type="button" class="btn btn-text" data-action="close-modal">取消</button><button type="button" class="btn btn-text" data-action="confirm-import">导入</button>`
  return dialogWrap('导入备份？', `将用备份覆盖当前${cloudSync ? '本机及云端' : ''}学习记录：错题 ${wrong}、收藏 ${fav}、笔记 ${notes}、历史 ${hist} 场。是否继续？`, actions)
}

function modalContent(m) {
  if (m.type === 'practiceSheet') return { cls: 'sheet-overlay', html: buildPracticeSheet() }
  if (m.type === 'menu') return { cls: 'sheet-overlay', html: buildMenu() }
  if (m.type === 'answerCard') return { cls: 'sheet-overlay', html: buildAnswerCard() }
  if (m.type === 'questionDetail') return { cls: 'sheet-overlay', html: buildQuestionDetail(m) }
  if (m.type === 'restore') return { cls: 'dialog-overlay', html: buildRestoreDialog(m) }
  if (m.type === 'restartConfirm') return { cls: 'dialog-overlay', html: buildRestartConfirm(m) }
  if (m.type === 'submitConfirm') return { cls: 'dialog-overlay', html: buildSubmitConfirm() }
  if (m.type === 'exitConfirm') return { cls: 'dialog-overlay', html: buildExitConfirm() }
  if (m.type === 'note') return { cls: 'dialog-overlay', html: buildNoteModal(m) }
  if (m.type === 'quotaInput') return { cls: 'dialog-overlay', html: buildQuotaInput(m) }
  if (m.type === 'confirmClear') return { cls: 'dialog-overlay', html: buildConfirmClear() }
  if (m.type === 'confirmImport') return { cls: 'dialog-overlay', html: buildConfirmImport() }
  return { cls: 'dialog-overlay', html: '' }
}

function renderModal() {
  const root = $('#modal-root')
  if (!root) return
  const m = ui.modal
  if (!m) {
    root.innerHTML = ''
    document.documentElement.classList.remove('modal-open')
    return
  }
  const { cls, html } = modalContent(m)
  root.innerHTML = html ? `<div class="overlay ${cls}" data-overlay="1">${html}</div>` : ''
  document.documentElement.classList.add('modal-open')
  const focusEl = root.querySelector('[data-autofocus]') || root.querySelector('textarea, input')
  if (focusEl) setTimeout(() => { try { focusEl.focus() } catch (_) { /* ignore */ } }, 30)
}

function openModal(modal) {
  ui.modal = modal
  renderModal()
}

function closeModal(opts = {}) {
  ui.modal = null
  if (opts.silent) {
    const root = $('#modal-root')
    if (root) root.innerHTML = ''
    document.documentElement.classList.remove('modal-open')
    return
  }
  renderModal()
}

// ---------- 备份 / 清除 / 锁定 ----------

function exportBackupFile() {
  const backup = Store.exportBackup(state)
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' })
  const d = new Date()
  const p2 = (n) => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${bank.name}-学习备份-${stamp}.json`
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  closeModal()
  showSnackbar('已导出学习备份')
}

async function onImportFile(e) {
  const input = e.target
  const file = input?.files?.[0]
  if (input) input.value = ''
  if (!file) return
  if (file.size > 20 * 1024 * 1024) { showSnackbar('备份文件过大'); return }
  let text
  try { text = await file.text() } catch (_) { showSnackbar('无法读取备份文件'); return }
  const ids = new Set(bank.questions.map((q) => q.i))
  const res = Store.importBackup(text, ids)
  if (!res.ok) { showSnackbar(res.error || '备份文件格式不正确'); return }
  ui.pendingImport = res.state
  openModal({ type: 'confirmImport' })
}

function applyPendingImport() {
  if (!ui.pendingImport) { closeModal(); return }
  state = ui.pendingImport
  ui.pendingImport = null
  Store.saveState(state)
  cloudSync?.replace()
  ui.restoreDismissed = true
  closeModal()
  showSnackbar('已恢复学习记录')
  render({ scroll: 'top' })
}

function resetLearningData() {
  state = Store.createInitialState()
  ui.pendingImport = null
  Store.saveState(state)
  cloudSync?.replace()
  ui.restoreDismissed = true
  closeModal()
  showSnackbar('已清除全部学习数据')
  render({ scroll: 'keep' })
}

function toggleMastered(qid) {
  const w = state.wrongAnswers[qid]
  if (!w) return
  w.mastered = !w.mastered
  Store.saveState(state)
}

function saveStudyNote() {
  const m = ui.modal
  if (!m || m.type !== 'note') return
  const ta = $('#note-input')
  if (!ta) return
  saveNote(m.qid, ta.value)
  closeModal()
  render({ scroll: 'keep' })
  showSnackbar('笔记已保存')
}

// ---------- 交互事件 ----------

function handleAction(action, el) {
  switch (action) {
    case 'boot-retry': location.reload(); break
    case 'open-menu': openModal({ type: 'menu' }); break
    case 'switch-tab': navigate('/' + el.dataset.tab); break
    case 'go-library': navigate('/library'); break
    case 'open-practice-sheet': openModal({ type: 'practiceSheet' }); break
    case 'sheet-resume': closeModal(); navigate('/study/' + el.dataset.id); break
    case 'sheet-mode': closeModal(); navigate('/config/' + el.dataset.mode); break
    case 'config-back': navigate(parentForFrom(ui.config?.from || 'library'), { replace: true }); break
    case 'cfg-pool': changeConfigPool(el.dataset.pool); break
    case 'cfg-dec': adjustConfig(el.dataset.kind, -1); break
    case 'cfg-inc': adjustConfig(el.dataset.kind, 1); break
    case 'cfg-input': openModal({ type: 'quotaInput', kind: el.dataset.kind }); break
    case 'cfg-toggle-timed': if (ui.config) { ui.config.timed = !ui.config.timed; render({ scroll: 'keep' }) } break
    case 'cfg-order': if (ui.config) { ui.config.order = el.dataset.order === 'random' ? 'random' : 'sequential'; render({ scroll: 'keep' }) } break
    case 'cfg-start': startConfiguredSession(); break
    case 'quota-confirm': confirmQuotaInput(el.dataset.kind); break
    case 'study-back': attemptCloseStudy(); break
    case 'study-mode': onReciteModeChange(el.dataset.mode); break
    case 'study-fav': { const q = currentStudyQuestion(); if (q) toggleFavorite(q.i); break }
    case 'study-flag': {
      const q = currentStudyQuestion()
      if (q && ui.study) {
        if (ui.study.flagged.has(q.i)) ui.study.flagged.delete(q.i)
        else ui.study.flagged.add(q.i)
        render({ scroll: 'keep' })
      }
      break
    }
    case 'study-note': { const q = currentStudyQuestion(); if (q) openModal({ type: 'note', qid: q.i }); break }
    case 'note-save': saveStudyNote(); break
    case 'study-option': { const q = currentStudyQuestion(); if (q) onOptionTap(q, el.dataset.value); break }
    case 'study-prev': goToIndex((ui.study?.session?.currentIndex ?? 0) - 1); break
    case 'study-primary': handleStudyPrimary(); break
    case 'study-card': openModal({ type: 'answerCard' }); break
    case 'study-submit-open': openModal({ type: 'submitConfirm' }); break
    case 'submit-confirm': closeModal(); if (ui.study) finishStudyAndGoResult(ui.study); break
    case 'exit-save': closeModal(); closeStudyToParent(); break
    case 'exit-submit': closeModal(); if (ui.study) finishStudyAndGoResult(ui.study); break
    case 'jump-question': { const idx = Number(el.dataset.index); closeModal(); goToIndex(idx); break }
    case 'restore-continue': closeModal(); navigate('/study/' + el.dataset.id); break
    case 'restore-restart': openModal({ type: 'restartConfirm', sessionId: Number(el.dataset.id) }); break
    case 'restore-never': state.settings.askRestoreSession = false; Store.saveState(state); closeModal(); break
    case 'restart-confirm': { const id = Number(el.dataset.id); closeModal(); restartSession(id); navigate('/study/' + id); break }
    case 'wrong-tab': ui.wrong.showMastered = el.dataset.show === '1'; render({ scroll: 'keep' }); break
    case 'toggle-mastered': { toggleMastered(Number(el.dataset.qid)); render({ scroll: 'keep' }); break }
    case 'open-wrong-detail': openModal({ type: 'questionDetail', kind: 'wrong', qid: Number(el.dataset.qid) }); break
    case 'open-fav-detail': openModal({ type: 'questionDetail', kind: 'favorite', qid: Number(el.dataset.qid) }); break
    case 'open-wrong-config': navigate('/config/wrong_book?from=wrong'); break
    case 'open-fav-config': navigate('/config/favorite?from=favorites'); break
    case 'detail-save-note': {
      const ta = $('#detail-note')
      if (ta) { saveNote(Number(el.dataset.qid), ta.value); showSnackbar('笔记已保存') }
      break
    }
    case 'detail-master-toggle': {
      toggleMastered(Number(el.dataset.qid))
      closeModal()
      render({ scroll: 'keep' })
      break
    }
    case 'detail-remove-fav': {
      delete state.favorites[Number(el.dataset.qid)]
      Store.saveState(state)
      closeModal()
      render({ scroll: 'keep' })
      break
    }
    case 'detail-practice-one': {
      const qid = Number(el.dataset.qid)
      const kind = el.dataset.kind
      closeModal()
      startSingleQuestionPractice(qid, kind === 'wrong' ? PT.WRONG_BOOK : PT.FAVORITE)
      break
    }
    case 'open-result': navigate('/result/' + el.dataset.id + '?from=history'); break
    case 'toggle-review': toggleReview(el.dataset.key); break
    case 'result-back':
    case 'result-done': navigate(parentForFrom(parseRoute().query.from || 'library'), { replace: true }); break
    case 'menu-export': exportBackupFile(); break
    case 'menu-import': closeModal(); { const f = $('#import-file'); if (f) f.click() } break
    case 'menu-clear': openModal({ type: 'confirmClear' }); break
    case 'confirm-clear': resetLearningData(); break
    case 'confirm-import': applyPendingImport(); break
    case 'close-modal': closeModal(); break
    default: break
  }
}

function onClick(e) {
  const target = e.target
  if (target && target.dataset && target.dataset.overlay === '1') { closeModal(); return }
  const el = target && target.closest ? target.closest('[data-action]') : null
  if (!el) return
  if (el.disabled) return
  handleAction(el.dataset.action, el)
}

function onKeydown(e) {
  if (e.key === 'Escape' && ui.modal) {
    e.preventDefault()
    closeModal()
  }
}

function onVisibilityChange() {
  const rs = ui.study
  if (document.visibilityState === 'hidden') {
    if (rs?.session) {
      accrueStudy(rs)
      Store.saveState(state)
      rs.lastTick = null
    }
    void cloudSync?.syncNow()
  } else {
    if (rs?.session) {
      if (rs.lastTick == null) rs.lastTick = performance.now()
      const s = rs.session
      if (s.status === STATUS.ACTIVE && s.deadlineAt > 0 && Date.now() >= s.deadlineAt) finishStudyAndGoResult(rs)
      else updateCountdownDom()
    }
    void cloudSync?.syncNow()
  }
}

// 可视视口高度：手机浏览器的地址栏/底部工具栏会占掉高度，用 innerHeight 实时同步
function updateAppHeight() {
  const h = window.innerHeight || document.documentElement.clientHeight || 0
  if (h > 0) document.documentElement.style.setProperty('--app-h', `${Math.round(h)}px`)
}

// 只有「添加到主屏幕」的独立窗口才需要自己处理系统手势区安全边距；浏览器标签页里系统栏由浏览器负责
function syncStandaloneClass() {
  const mq = window.matchMedia ? window.matchMedia('(display-mode: standalone)') : null
  const standalone = (mq && mq.matches) || window.navigator.standalone === true
  document.documentElement.classList.toggle('standalone', !!standalone)
}

syncStandaloneClass()
updateAppHeight()
try {
  const standaloneMq = window.matchMedia ? window.matchMedia('(display-mode: standalone)') : null
  if (standaloneMq && standaloneMq.addEventListener) standaloneMq.addEventListener('change', syncStandaloneClass)
} catch (_) { /* ignore */ }
window.addEventListener('resize', updateAppHeight)
window.addEventListener('orientationchange', () => setTimeout(updateAppHeight, 180))
if (window.visualViewport) window.visualViewport.addEventListener('resize', updateAppHeight)

document.addEventListener('click', onClick)
document.addEventListener('change', (e) => {
  if (e.target && e.target.id === 'import-file') onImportFile(e)
})
document.addEventListener('keydown', onKeydown)
window.addEventListener('hashchange', () => {
  // A private link may be opened in a tab that already has the site running.
  if (/^#sync=[A-Za-z0-9_-]{43}$/.test(location.hash)) location.reload()
  else handleRoute()
})
window.addEventListener('pagehide', () => {
  const rs = ui.study
  if (rs) { accrueStudy(rs); Store.saveState(state) }
  void cloudSync?.syncNow()
})
window.addEventListener('online', () => { void cloudSync?.syncNow() })
document.addEventListener('visibilitychange', onVisibilityChange)

boot()

