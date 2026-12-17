'use strict';

/* ------------------------------------------------------------------ */
/* state + refs                                                        */
/* ------------------------------------------------------------------ */
const $ = (s) => document.querySelector(s);
const audio = $('#audio');
const tracks = new Map();          // token -> payload
let queue = [];                    // ordered tokens (play order)
let currentToken = null;
let searchES = null;
let searchSid = null;
let sources = [];

/* ------------------------------------------------------------------ */
/* sources / chips                                                     */
/* ------------------------------------------------------------------ */
async function loadSources() {
  sources = await fetch('/api/sources').then(r => r.json());
  const wrap = $('#chips');
  wrap.innerHTML = '';
  sources.forEach(src => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip' + (src.default ? ' on' : '');
    chip.dataset.id = src.id;
    chip.innerHTML = `<span class="dot"></span>${src.label}`;
    chip.onclick = () => {
      chip.classList.toggle('on');
      if (!document.querySelectorAll('.chip.on').length) chip.classList.add('on');
    };
    wrap.appendChild(chip);
  });
}
function activeSources() {
  return [...document.querySelectorAll('.chip.on')].map(c => c.dataset.id);
}

/* ------------------------------------------------------------------ */
/* search (real-time SSE stream)                                       */
/* ------------------------------------------------------------------ */
$('#searchForm').addEventListener('submit', (e) => { e.preventDefault(); runSearch(); });
$('#searchBtn').addEventListener('click', () => {
  if (searching) stopSearch(true);
  else runSearch();
});

const PAGE_SIZE = 20;              // results per page
let searchList = [];               // everything found by the current search
let page = 1;
let following = true;              // keep jumping to the newest page while searching
let searching = false;

function totalPages() { return Math.max(1, Math.ceil(searchList.length / PAGE_SIZE)); }

function runSearch() {
  const q = $('#searchInput').value.trim();
  if (!q) return;
  stopSearch(false);

  tracks.clear(); queue = [];
  searchList = []; page = 1; following = true;
  $('#results').innerHTML = '';
  $('#pager').hidden = true;
  $('#pager').innerHTML = '';
  $('#placeholder').hidden = true;
  $('#resultsHead').hidden = false;
  $('#searchBtn').classList.add('searching');
  $('#searchBtn').title = '停止';
  searching = true;

  const srcs = activeSources();
  let count = 0;
  let finished = false;
  setStatus(true, '搜索中…');

  const sid = Math.random().toString(36).slice(2) + Date.now().toString(36);
  const url = `/api/search?q=${encodeURIComponent(q)}&sources=${srcs.join(',')}&sid=${sid}`;
  const es = new EventSource(url);
  searchES = es;
  searchSid = sid;

  es.addEventListener('result', (ev) => {
    const t = JSON.parse(ev.data);
    tracks.set(t.token, t);
    queue.push(t.token);
    searchList.push(t);
    count++;
    if (following) { page = totalPages(); renderPage(); }
    updatePager();
    setStatus(true, `已找到 ${count} 首…`);
  });
  es.addEventListener('source_start', () => {});
  es.addEventListener('source_done', () => {});
  es.addEventListener('source_error', () => {});
  es.addEventListener('done', () => {
    finished = true;
    es.close(); searchES = null; searchSid = null;
    endSearchUI();
    following = false;
    if (count === 0) {
      $('#resultsHead').hidden = true;
      $('#placeholder').hidden = false;
      $('#placeholder').querySelector('h2').textContent = '没有找到结果';
      $('#placeholder').querySelector('p').textContent = '换个关键词，或在上方启用更多音乐源。';
      setStatus(false, '');
    } else {
      page = Math.min(page, totalPages());
      renderPage(); updatePager();
      setStatus(false, `共 ${count} 首`);
    }
  });
  es.onerror = () => {
    if (finished || searchES !== es) return;
    es.close(); searchES = null; searchSid = null;
    endSearchUI();
    setStatus(false, count ? `共 ${count} 首` : '');
    if (count === 0) toast('搜索连接中断，请重试');
  };
}

function endSearchUI() {
  searching = false;
  $('#searchBtn').classList.remove('searching');
  $('#searchBtn').title = '搜索';
}

/* 手动停止：关闭事件流并通知服务端提前结束 */
function stopSearch(byUser) {
  if (byUser && searchSid) {
    fetch('/api/search/cancel?sid=' + searchSid).catch(() => {});
  }
  searchSid = null;
  if (searchES) { try { searchES.close(); } catch (e) {} searchES = null; }
  if (!searching) return;
  endSearchUI();
  following = false;
  if (!byUser) return;
  if (!searchList.length) {
    $('#resultsHead').hidden = true;
    $('#placeholder').hidden = false;
    $('#placeholder').querySelector('h2').textContent = '已停止搜索';
    $('#placeholder').querySelector('p').textContent = '输入关键词可重新开始。';
    setStatus(false, '');
  } else {
    page = Math.min(page, totalPages());
    renderPage(); updatePager();
    setStatus(false, `已停止 · 共 ${searchList.length} 首`);
  }
}

function renderPage() {
  const list = $('#results');
  list.innerHTML = '';
  const start = (page - 1) * PAGE_SIZE;
  searchList.slice(start, start + PAGE_SIZE).forEach(addRow);
  $('#resultsHead').hidden = searchList.length === 0;
}

function updatePager() {
  const tp = totalPages();
  const pager = $('#pager');
  pager.hidden = searchList.length <= PAGE_SIZE;
  if (pager.hidden) { pager.innerHTML = ''; return; }
  let html = `<button class="pg" data-go="${page - 1}" ${page <= 1 ? 'disabled' : ''}>‹</button>`;
  for (let i = 1; i <= tp; i++) {
    html += `<button class="pg${i === page ? ' on' : ''}" data-go="${i}">${i}</button>`;
  }
  html += `<button class="pg" data-go="${page + 1}" ${page >= tp ? 'disabled' : ''}>›</button>`;
  html += `<span class="pg-info">第 ${page}/${tp} 页 · 共 ${searchList.length} 首</span>`;
  pager.innerHTML = html;
  pager.querySelectorAll('.pg[data-go]').forEach(b => {
    b.onclick = () => goPage(+b.dataset.go);
  });
}

function goPage(n) {
  const tp = totalPages();
  page = Math.min(Math.max(1, n), tp);
  following = searching && page === tp;
  renderPage();
  updatePager();
  const wrap = document.querySelector('.results-wrap');
  if (wrap) wrap.scrollTop = 0;
}

function setStatus(busy, text) {
  const el = $('#searchStatus');
  el.innerHTML = (busy ? '<span class="spin"></span>' : '') + (text || '');
}

/* ------------------------------------------------------------------ */
/* result rows                                                         */
/* ------------------------------------------------------------------ */
function addRow(t) {
  const li = document.createElement('li');
  li.className = 'row';
  li.dataset.token = t.token;
  const cover = t.cover_url
    ? `<img src="/api/cover/${t.token}" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='grid'"><span class="ph" style="display:none">♪</span>`
    : `<span class="ph">♪</span>`;
  li.innerHTML = `
    <div class="r-cover">
      ${cover}
      <span class="eq"><i></i><i></i><i></i></span>
    </div>
    <div class="r-title">
      <div class="name">${esc(t.song_name)}</div>
      <div class="artist">${esc(t.singers)}</div>
    </div>
    <div class="r-album">${esc(t.album) || '—'}</div>
    <div class="r-dur">${esc(t.duration) || '—'}</div>
    <div class="r-size ${t.lossless ? 'lossless' : ''}">${esc(t.file_size) || '—'}</div>
    <div class="r-src"><span class="tag">${esc(t.source)}</span></div>
    <div class="r-act">
      <button class="a-play" title="播放">${ICON_PLAY}</button>
      <button class="a-fav" title="收藏">${ICON_HEART}</button>
      <button class="a-dl" title="下载">${ICON_DL}</button>
    </div>`;
  li.querySelector('.a-play').onclick = (e) => { e.stopPropagation(); play(t.token); };
  li.querySelector('.a-fav').onclick = (e) => { e.stopPropagation(); toggleFav(t); };
  li.querySelector('.a-dl').onclick = (e) => { e.stopPropagation(); startDownload(t.token, e.currentTarget); };
  li.ondblclick = () => play(t.token);
  const fav = favorites.find(f => favKey(f) === favKey(t));
  if (fav) {
    li.querySelector('.a-fav').classList.add('on');
    if (fav.token !== t.token) { fav.token = t.token; saveFavs(); }
  }
  $('#results').appendChild(li);
}

const ICON_PLAY = `<svg viewBox="0 0 24 24" width="16" height="16"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>`;
const ICON_DL = `<svg viewBox="0 0 24 24" width="16" height="16"><path d="M12 3v10m0 0l-4-4m4 4l4-4M5 19h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ICON_HEART = `<svg viewBox="0 0 24 24" width="16" height="16"><path d="M12 20.2S5 15.6 5 10.6A4.1 4.1 0 0 1 12 7.4a4.1 4.1 0 0 1 7 3.2c0 5-7 9.6-7 9.6z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>`;
const ICON_HEART_ON = `<svg viewBox="0 0 24 24" width="16" height="16"><path d="M12 20.2S5 15.6 5 10.6A4.1 4.1 0 0 1 12 7.4a4.1 4.1 0 0 1 7 3.2c0 5-7 9.6-7 9.6z" fill="currentColor"/></svg>`;
const ICON_TRASH = `<svg viewBox="0 0 24 24" width="15" height="15"><path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const esc = (s) => (s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/* ------------------------------------------------------------------ */
/* playback + Web Audio visualizer                                     */
/* ------------------------------------------------------------------ */
let audioCtx = null, analyser = null, srcNode = null, vizData = null, vizRAF = null;

function ensureAudioGraph() {
  if (audioCtx) return;
  const AC = window.AudioContext || window.webkitAudioContext;
  audioCtx = new AC();
  srcNode = audioCtx.createMediaElementSource(audio);
  analyser = audioCtx.createAnalyser();
  analyser.fftSize = 128;
  analyser.smoothingTimeConstant = 0.8;
  srcNode.connect(analyser);
  analyser.connect(audioCtx.destination);
  vizData = new Uint8Array(analyser.frequencyBinCount);
  drawViz();
}

function play(token) {
  const t = tracks.get(token);
  if (!t) return;
  currentToken = token;
  ensureAudioGraph();
  if (audioCtx.state === 'suspended') audioCtx.resume();

  audio.src = `/api/stream/${token}`;
  audio.play().catch(() => toast('无法播放该曲目'));

  // now-playing meta
  $('#player').dataset.empty = 'false';
  $('#npTitle').textContent = t.song_name;
  $('#npArtist').textContent = t.singers;
  const cv = $('#npCover');
  cv.innerHTML = `<div class="np-cover-fallback">♪</div>`;
  if (t.cover_url) {
    const img = new Image();
    img.onload = () => { cv.innerHTML = ''; cv.appendChild(img); };
    img.src = `/api/cover/${token}`;
  }

  document.querySelectorAll('.row.playing').forEach(r => r.classList.remove('playing'));
  const row = document.querySelector(`.row[data-token="${token}"]`);
  if (row) row.classList.add('playing');

  loadLyrics(token);
}

function step(dir) {
  if (!currentToken) return;
  const i = queue.indexOf(currentToken);
  const next = queue[i + dir];
  if (next) play(next);
}

$('#playBtn').onclick = () => {
  if (!currentToken) { if (queue.length) play(queue[0]); return; }
  if (audio.paused) { if (audioCtx?.state === 'suspended') audioCtx.resume(); audio.play(); }
  else audio.pause();
};
$('#prevBtn').onclick = () => step(-1);
$('#nextBtn').onclick = () => step(1);
audio.addEventListener('ended', () => step(1));
audio.addEventListener('play', () => syncPlayIcon(true));
audio.addEventListener('pause', () => syncPlayIcon(false));

function syncPlayIcon(playing) {
  $('.ic-play').style.display = playing ? 'none' : 'block';
  $('.ic-pause').style.display = playing ? 'block' : 'none';
}

/* time + seek */
audio.addEventListener('loadedmetadata', () => { $('#durTime').textContent = fmt(audio.duration); });
audio.addEventListener('timeupdate', () => {
  const d = audio.duration || 0, c = audio.currentTime || 0;
  $('#curTime').textContent = fmt(c);
  const p = d ? (c / d) * 100 : 0;
  $('#seekFill').style.width = p + '%';
  $('#seekKnob').style.left = p + '%';
  syncLyric(c);
});
function fmt(s) { if (!isFinite(s)) return '0:00'; s = Math.floor(s); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }

dragControl($('#seekTrack'), (ratio) => { if (audio.duration) audio.currentTime = ratio * audio.duration; });
const volFill = $('#volFill');
audio.volume = 0.75;
dragControl($('#volTrack'), (ratio) => { audio.volume = ratio; volFill.style.width = (ratio * 100) + '%'; });

function dragControl(track, onSet) {
  const handle = (e) => {
    const rect = track.getBoundingClientRect();
    const x = (e.touches ? e.touches[0].clientX : e.clientX) - rect.left;
    onSet(Math.min(1, Math.max(0, x / rect.width)));
  };
  let dragging = false;
  const down = (e) => { dragging = true; handle(e); e.preventDefault(); };
  track.addEventListener('mousedown', down);
  track.addEventListener('touchstart', down, { passive: false });
  window.addEventListener('mousemove', (e) => dragging && handle(e));
  window.addEventListener('touchmove', (e) => dragging && handle(e), { passive: false });
  window.addEventListener('mouseup', () => dragging = false);
  window.addEventListener('touchend', () => dragging = false);
}

/* visualizer */
function drawViz() {
  const canvas = $('#viz'), ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const W = canvas.width = 220 * dpr, H = canvas.height = 44 * dpr;
  const render = () => {
    vizRAF = requestAnimationFrame(render);
    ctx.clearRect(0, 0, W, H);
    const bars = 40;
    let data;
    if (analyser && !audio.paused) { analyser.getByteFrequencyData(vizData); data = vizData; }
    const grad = ctx.createLinearGradient(0, 0, W, 0);
    grad.addColorStop(0, '#FFB46B'); grad.addColorStop(1, '#FF6B9D');
    ctx.fillStyle = grad;
    const gap = 2 * dpr, bw = (W - gap * (bars - 1)) / bars;
    for (let i = 0; i < bars; i++) {
      let v;
      if (data) { v = (data[Math.floor(i * data.length / bars)] / 255); }
      else { v = 0.06 + 0.04 * Math.abs(Math.sin(Date.now() / 600 + i)); }
      const bh = Math.max(2 * dpr, v * H);
      const x = i * (bw + gap), y = (H - bh) / 2;
      const r = Math.min(bw / 2, 2 * dpr);
      roundRect(ctx, x, y, bw, bh, r); ctx.fill();
    }
  };
  render();
}
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/* ------------------------------------------------------------------ */
/* lyrics (synced LRC)                                                 */
/* ------------------------------------------------------------------ */
let lyricLines = [];   // {t, text}
let lyricActive = -1;

async function loadLyrics(token) {
  lyricLines = []; lyricActive = -1;
  const scroll = $('#lyricsScroll');
  scroll.innerHTML = '<div class="empty">加载歌词…</div>';
  try {
    const { lyric } = await fetch(`/api/lyric/${token}`).then(r => r.json());
    lyricLines = parseLRC(lyric);
    if (!lyricLines.length) { scroll.innerHTML = '<div class="empty">暂无歌词</div>'; return; }
    scroll.innerHTML = '';
    lyricLines.forEach((l, i) => {
      const d = document.createElement('div');
      d.className = 'lr'; d.dataset.i = i; d.textContent = l.text;
      d.onclick = () => { if (audio.duration) audio.currentTime = l.t; };
      scroll.appendChild(d);
    });
  } catch { scroll.innerHTML = '<div class="empty">暂无歌词</div>'; }
}
function parseLRC(text) {
  if (!text) return [];
  const out = [];
  for (const line of text.split('\n')) {
    const times = [...line.matchAll(/\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g)];
    const content = line.replace(/\[[^\]]*\]/g, '').trim();
    if (!content) continue;
    for (const m of times) {
      const t = (+m[1]) * 60 + (+m[2]) + (m[3] ? (+('0.' + m[3])) : 0);
      out.push({ t, text: content });
    }
  }
  return out.sort((a, b) => a.t - b.t);
}
function syncLyric(c) {
  if (!lyricLines.length) return;
  let idx = -1;
  for (let i = 0; i < lyricLines.length; i++) { if (lyricLines[i].t <= c + 0.2) idx = i; else break; }
  if (idx === lyricActive) return;
  lyricActive = idx;
  const scroll = $('#lyricsScroll');
  scroll.querySelectorAll('.lr.active').forEach(e => e.classList.remove('active'));
  const el = scroll.querySelector(`.lr[data-i="${idx}"]`);
  if (el) {
    el.classList.add('active');
    if ($('#lyricsPanel').classList.contains('open')) {
      const top = el.offsetTop - scroll.clientHeight / 2 + el.clientHeight / 2;
      scroll.scrollTo({ top, behavior: 'smooth' });
    }
  }
}
/* ------------------------------------------------------------------ */
/* bottom sheets: 歌词 / 下载 / 收藏 —— 同一套开关与遮罩               */
/* ------------------------------------------------------------------ */
const SHEETS = ['#lyricsPanel', '#dlDrawer', '#favDrawer'];

function closeSheets() {
  SHEETS.forEach(sel => $(sel).classList.remove('open'));
  $('#lyricsToggle').classList.remove('on');
  $('#scrim').classList.remove('show');
}

function openSheet(sel) {
  closeSheets();
  $(sel).classList.add('open');
  $('#scrim').classList.add('show');
  if (sel === '#lyricsPanel') $('#lyricsToggle').classList.add('on');
}

function toggleSheet(sel) {
  if ($(sel).classList.contains('open')) closeSheets();
  else openSheet(sel);
}

$('#lyricsToggle').onclick = () => toggleSheet('#lyricsPanel');
$('#lyricsClose').onclick = closeSheets;
$('#dlClose').onclick = closeSheets;
$('#favClose').onclick = closeSheets;
$('#scrim').onclick = closeSheets;
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeSheets();
});

/* ------------------------------------------------------------------ */
/* downloads                                                           */
/* ------------------------------------------------------------------ */
let dlCount = 0;
const dlBtn = $('#dlBtn');
dlBtn.onclick = () => toggleSheet('#dlDrawer');

async function startDownload(token, btn) {
  const t = tracks.get(token);
  if (!t) return;
  if (btn) btn.classList.add('busy');
  try {
    const res = await fetch('/api/download', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token })
    }).then(r => r.json());
    if (res.error) { toast(res.error); if (btn) btn.classList.remove('busy'); return; }
    const item = addDlItem(t);
    trackDownload(res.download_id, item, btn);
  } catch {
    toast('下载启动失败'); if (btn) btn.classList.remove('busy');
  }
}

function addDlItem(t) {
  const list = $('#dlList');
  const empty = list.querySelector('.dl-empty'); if (empty) empty.remove();
  const li = document.createElement('li');
  li.className = 'dl-item';
  li.innerHTML = `
    <div class="dl-name">${esc(t.song_name)} · ${esc(t.singers)}</div>
    <div class="dl-bar"><i></i></div>
    <div class="dl-stat"><span class="prog">准备中…</span><span class="s"></span></div>`;
  list.prepend(li);
  dlCount++; dlBtn.classList.add('has'); dlBtn.querySelector('.badge').textContent = dlCount;
  return li;
}

function trackDownload(id, item, btn) {
  const es = new EventSource(`/api/download/${id}/progress`);
  es.addEventListener('progress', (ev) => {
    const d = JSON.parse(ev.data);
    const bar = item.querySelector('.dl-bar i');
    const prog = item.querySelector('.prog');
    const s = item.querySelector('.s');
    if (d.status === 'error') {
      item.classList.add('error'); prog.textContent = '失败';
      s.textContent = (d.message || '').slice(0, 24);
      es.close(); if (btn) btn.classList.remove('busy'); return;
    }
    const total = d.total || 0, done = d.downloaded || 0;
    const pct = total ? Math.min(100, done / total * 100) : 0;
    bar.style.width = (total ? pct : 8) + '%';
    prog.textContent = mb(done) + (total ? ' / ' + mb(total) : '');
    if (d.status === 'downloading' && d.speed) s.textContent = mb(d.speed) + '/s';
    if (d.status === 'done') {
      item.classList.add('done');
      bar.style.width = '100%';
      prog.textContent = mb(d.total || done);
      s.textContent = '完成';
      const a = document.createElement('a');
      a.className = 'dl-save'; a.href = `/api/file/${id}`; a.textContent = '↓ 保存到本地';
      a.setAttribute('download', '');
      item.appendChild(a);
      es.close(); if (btn) btn.classList.remove('busy');
      toast('下载完成：' + (d.name || ''));
    }
  });
  es.onerror = () => { es.close(); if (btn) btn.classList.remove('busy'); };
}
function mb(b) { return (b / 1048576).toFixed(1) + 'MB'; }

/* ------------------------------------------------------------------ */
/* favourites (persisted in localStorage)                              */
/* ------------------------------------------------------------------ */
const FAV_KEY = 'suiting.favorites.v1';
let favorites = loadFavs();

function loadFavs() {
  try { const v = JSON.parse(localStorage.getItem(FAV_KEY) || '[]'); return Array.isArray(v) ? v : []; }
  catch { return []; }
}
function saveFavs() {
  try { localStorage.setItem(FAV_KEY, JSON.stringify(favorites)); } catch {}
}
function favKey(t) {
  return `${t.song_name || ''}||${t.singers || ''}||${t.source || ''}`.toLowerCase();
}
function sourceIdOf(t) {
  const s = sources.find(x => x.short === t.source || x.label === t.source_label);
  return s ? s.id : '';
}
function toggleFav(t) {
  const k = favKey(t);
  const i = favorites.findIndex(f => favKey(f) === k);
  if (i >= 0) {
    const removed = favorites[i];
    favorites.splice(i, 1);
    toast('已取消收藏');
    if (removed.token) fetch('/api/pin/' + removed.token, { method: 'DELETE' }).catch(() => {});
  } else {
    favorites.unshift({ ...t, source_id: sourceIdOf(t) });
    toast('已收藏');
    // pin server-side so the track stays playable after a restart
    fetch('/api/pin', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: t.token })
    }).catch(() => {});
  }
  saveFavs();
  syncFavRows();
  renderFavs();
}
function syncFavRows() {
  document.querySelectorAll('.row').forEach(row => {
    const t = tracks.get(row.dataset.token);
    if (!t) return;
    const btn = row.querySelector('.a-fav');
    if (!btn) return;
    const on = favorites.some(f => favKey(f) === favKey(t));
    btn.classList.toggle('on', on);
    btn.innerHTML = on ? ICON_HEART_ON : ICON_HEART;
  });
}

const favBtn = $('#favBtn');
favBtn.onclick = () => toggleSheet('#favDrawer');

function renderFavs() {
  const list = $('#favList');
  list.innerHTML = '';
  favBtn.classList.toggle('has', favorites.length > 0);
  favBtn.querySelector('.badge').textContent = favorites.length;
  if (!favorites.length) {
    list.innerHTML = '<li class="fav-empty">还没有收藏，点搜索结果里的 ♡ 试试</li>';
    return;
  }
  favorites.forEach(f => {
    const li = document.createElement('li');
    li.className = 'fav-item';
    li.innerHTML = `
      <div class="f-meta">
        <div class="f-name">${esc(f.song_name)}</div>
        <div class="f-artist">${esc(f.singers)} · ${esc(f.source)}</div>
      </div>
      <button class="f-play" title="播放">${ICON_PLAY}</button>
      <button class="f-dl" title="下载">${ICON_DL}</button>
      <button class="f-del" title="取消收藏">${ICON_TRASH}</button>`;
    li.querySelector('.f-play').onclick = (e) => playFavorite(f, e.currentTarget);
    li.querySelector('.f-dl').onclick = async (e) => {
      const t = await ensureToken(f, e.currentTarget);
      if (t) startDownload(t.token, null);
    };
    li.querySelector('.f-del').onclick = () => {
      favorites = favorites.filter(x => favKey(x) !== favKey(f));
      saveFavs(); syncFavRows(); renderFavs();
    };
    list.appendChild(li);
  });
}

async function playFavorite(f, btn) {
  const t = await ensureToken(f, btn);
  if (!t) return;
  if (!queue.includes(t.token)) queue.push(t.token);
  play(t.token);
}

/* favourites keep only their metadata; a token from a previous run may be dead
   (or its upstream link expired), so re-resolve it server-side before playing */
async function ensureToken(f, btn) {
  if (f.token && tracks.has(f.token)) return tracks.get(f.token);
  if (btn) {
    btn.classList.add('busy');
    btn.title = '解析中…';
  }
  try {
    const qs = new URLSearchParams({
      song: f.song_name || '', singer: f.singers || '', source: f.source_id || ''
    });
    const res = await fetch('/api/resolve?' + qs).then(r => r.json());
    if (res.error) { toast(res.error); return null; }
    const t = { ...res, source_id: f.source_id || '' };
    tracks.set(t.token, t);
    const stored = favorites.find(x => favKey(x) === favKey(f));
    if (stored) {
      stored.token = t.token;
      if (!stored.source_id) stored.source_id = f.source_id || '';
      saveFavs();
      fetch('/api/pin', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: t.token })
      }).catch(() => {});
    }
    return t;
  } catch {
    toast('曲目解析失败，请重新搜索');
    return null;
  } finally {
    if (btn) { btn.classList.remove('busy'); btn.title = '播放'; }
  }
}

/* if the resolved link turns out to be dead, retry once through /api/resolve */
const retriedFavs = new Set();
audio.addEventListener('error', async () => {
  if (!currentToken) return;
  const fav = favorites.find(f => f.token === currentToken);
  if (!fav) return;
  const k = favKey(fav);
  if (retriedFavs.has(k)) return;
  retriedFavs.add(k);
  toast('链接已失效，正在重新解析…');
  const t = await ensureToken({ ...fav, token: null }, null);
  if (t) { if (!queue.includes(t.token)) queue.push(t.token); play(t.token); }
});

/* ------------------------------------------------------------------ */
/* misc                                                                */
/* ------------------------------------------------------------------ */
let toastTimer = null;
function toast(msg) {
  const el = $('#toast'); el.textContent = msg; el.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}
document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  if (e.code === 'Space') { e.preventDefault(); $('#playBtn').click(); }
  if (e.code === 'ArrowRight' && e.altKey) step(1);
  if (e.code === 'ArrowLeft' && e.altKey) step(-1);
});

loadSources();
renderFavs();
