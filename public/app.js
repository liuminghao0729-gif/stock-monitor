// ===== 工具 =====
const $ = s => document.querySelector(s);
const UP = '#7ed3a4', DOWN = '#ef8a78';           // 美股习惯:涨绿跌红
const REFRESH = 15;                                // 自动刷新间隔(秒)
const MA_DEF = [[5, '#e2c07a'], [10, '#b49ad8'], [20, '#6fc4c9'], [50, '#e29a62'], [100, '#dc8fa8'], [200, '#e9efec']];
let Data = MockData; // 启动时会检查后台,可用则切换为真实数据(网址加 ?mock 可强制用模拟数据)
const fmt = (n, d = 2) => Number.isFinite(n) ? n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) : '--';
const cls = n => n >= 0 ? 'up' : 'down';
const sgn = (n, d = 2) => Number.isFinite(n) ? (n >= 0 ? '+' : '') + fmt(n, d) : '--';
const big = n => n >= 1e9 ? fmt(n / 1e9) + 'B' : n >= 1e6 ? fmt(n / 1e6) + 'M' : n >= 1e3 ? fmt(n / 1e3) + 'K' : String(n);
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v, quiet) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { } if ((k === 'watch' || k === 'holdings') && !quiet && typeof cloudSave === 'function') cloudSave(); }
};


// ===== 周期与状态 =====
const PERIODS = { D: '日K', W: '周K', M: '月K', Q: '季K', Y: '年K' };
const MINUTES = { '1m': '1分', '5m': '5分', '15m': '15分', '1h': '1小时', '4h': '4小时' };
const DEF_COUNT = { D: 120, W: 104, M: 120, Q: 80, Y: 40, '1m': 240, '5m': 160, '15m': 130, '1h': 120, '4h': 100 };
const isIntra = p => p in MINUTES;
const C = { line: 'rgba(255,255,255,.13)', grid: 'rgba(255,255,255,.07)', text: '#a3a8a6', accent: '#cfa76c', tag: 'rgba(52,54,56,.96)' };

const state = {
  watch: store.get('watch', ['AAPL', 'NVDA', 'VOO', 'QQQ']),
  holdings: store.get('holdings', []),
  sel: null,
  period: store.get('period', 'D'), minute: store.get('minute', '1m'), type: store.get('ctype', 'candle'),
  ind: Object.assign({ ma: [1, 1, 1, 1, 0, 0], boll: 0, chip: 1, vol: 1, macd: 1, rsi: 1, sr: 1, trend: 1, pat: 1, sig: 1 }, store.get('ind2', {})),
  hover: -1, tab: 'watch', day: 0, dt: 'chart'
};
if (!(state.period in PERIODS) && !(state.period in MINUTES)) state.period = 'D';
if (!(state.minute in MINUTES)) state.minute = '1m';
state.sel = state.watch[0] || 'AAPL';
if (store.get('indv', 0) < 3) { Object.assign(state.ind, { sr: 1, trend: 1, pat: 1 }); store.set('ind2', state.ind); store.set('indv', 3); }   // 版本 3:支撑压力、趋势线、形态识别默认开启(一次性重置旧设置;之后你在菜单里的开关会被记住)

// ===== 指标计算(对整段历史计算一次,缩放拖动时只切片显示)=====
function sma(a, n) { const o = new Array(a.length).fill(null); let s = 0; for (let i = 0; i < a.length; i++) { s += a[i]; if (i >= n) s -= a[i - n]; if (i >= n - 1) o[i] = s / n; } return o; }
function ema(a, n) { const k = 2 / (n + 1), o = []; a.forEach((v, i) => o.push(i ? v * k + o[i - 1] * (1 - k) : v)); return o; }
function boll(c, n = 20, k = 2) {
  const mid = sma(c, n), up = [], lo = [];
  for (let i = 0; i < c.length; i++) {
    if (mid[i] == null) { up.push(null); lo.push(null); continue; }
    let v = 0; for (let j = i - n + 1; j <= i; j++) v += (c[j] - mid[i]) ** 2;
    const sd = Math.sqrt(v / n); up.push(mid[i] + k * sd); lo.push(mid[i] - k * sd);
  }
  return { mid, up, lo };
}
function rsi(c, n = 14) {
  const o = c.map(() => null); let g = 0, l = 0;
  for (let i = 1; i < c.length; i++) {
    const d = c[i] - c[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0);
    if (i <= n) { g += up / n; l += dn / n; } else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n; }
    if (i >= n) o[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  }
  return o;
}
function macd(c) {
  const e12 = ema(c, 12), e26 = ema(c, 26), dif = c.map((_, i) => e12[i] - e26[i]), dea = ema(dif, 9);
  return { dif, dea, hist: dif.map((v, i) => (v - dea[i]) * 2) };
}
// 筹码分布(估算):把当前窗口内K线的成交量按价格区间摊开,越久远权重越低
function chips(bars, i0, i1, bins = 48) {
  const a = Math.max(i0, i1 - 500), seg = bars.slice(a, i1 + 1); if (!seg.length) return null;
  const lo = Math.min(...seg.map(b => b.l)), hi = Math.max(...seg.map(b => b.h)), step = (hi - lo) / bins || 1, arr = new Array(bins).fill(0);
  seg.forEach((b, i) => {
    const w = Math.pow(.985, seg.length - 1 - i), x = Math.floor((b.l - lo) / step), z = Math.min(bins - 1, Math.floor((b.h - lo) / step)), cnt = z - x + 1;
    for (let k = x; k <= z; k++) arr[k] += b.v * w / cnt;
  });
  return { arr, lo, step };
}

// ===== 顶部:状态、指数 =====
function marketStatus() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date()).map(x => [x.type, x.value]));
  const m = (+p.hour % 24) * 60 + +p.minute, wk = !['Sat', 'Sun'].includes(p.weekday);
  let s = ['休市', ''];
  if (wk) { if (m >= 240 && m < 570) s = ['盘前', 'pre']; else if (m >= 570 && m < 960) s = ['盘中', 'open']; else if (m >= 960 && m < 1200) s = ['盘后', 'post']; }
  $('#mkt').textContent = '美股' + s[0]; $('#mkt').className = 'pill ' + s[1];
  $('#clock').textContent = `纽约 ${p.hour}:${p.minute}`;
}
const isIdx = s => Data.INDICES.some(i => i[0] === s);
const idxHist = {}, idxPrev = {};
function sparkPath(a, w, h) { const lo = Math.min(...a), hi = Math.max(...a); return a.map((v, i) => (i ? 'L' : 'M') + (i / (a.length - 1) * w).toFixed(1) + ',' + (h - 2 - (v - lo) / ((hi - lo) || 1) * (h - 4)).toFixed(1)).join(''); }
function renderIndices() {
  $('#indices').innerHTML = Data.INDICES.map(([s, n]) => {
    const q = Data.quote(s), pv = idxPrev[s], fl = Number.isFinite(pv) && Number.isFinite(q.price) && pv !== q.price ? (q.price > pv ? ' fu' : ' fd') : '';
    if (Number.isFinite(q.price)) idxPrev[s] = q.price;
    const h = idxHist[s], sp = h && h.length > 2 ? `<svg class="isp" viewBox="0 0 120 22" preserveAspectRatio="none" aria-hidden="true"><path class="${cls(q.pct)}" d="${sparkPath(h, 120, 22)}"/></svg>` : '<span class="isp"></span>';
    return `<div class="idx ${s === state.sel ? 'on' : ''}${fl}" data-go="${s}" title="查看${n}图表"><div class="n">${n}</div><div class="p">${fmt(q.price, q.price < 200 ? 2 : 0)}</div><div class="c ${cls(q.pct)}">${sgn(q.pct)}%</div>${sp}</div>`;
  }).join('');
}
async function loadIdxSpark() {      // 指数的迷你走势:逐个取一次日K,取不到就不显示
  for (const [s] of Data.INDICES) {
    if (idxHist[s]) continue;
    try { await Data.loadBars(s, 'D'); const B = Data.bars(s, 'D'); if (B && B.bars && B.bars.length > 2) idxHist[s] = B.bars.slice(-30).map(b => b.c); } catch { }
    renderIndices();
  }
}
// ===== 自选股 =====
function renderQuick() {      // 搜索框右边:当前这只股票的「加入自选股」按钮(已加入就显示已加入)
  const b = $('#addCur'); if (!b) return;
  const s = state.sel;
  if (!s || isIdx(s)) { b.hidden = true; return; }
  const has = state.watch.includes(s);
  b.hidden = false; b.disabled = has; b.className = 'addcur' + (has ? ' done' : '');
  b.textContent = has ? `✓ ${s} 已在自选股` : `＋ 加入自选股 ${s}`;
}
document.addEventListener('click', e => {
  if (e.target.id !== 'addCur') return;
  const s = state.sel; if (!s || state.watch.includes(s)) return;
  state.watch.push(s); store.set('watch', state.watch); renderWatch();
  const h = $('#dhead'); if (h) h.innerHTML = headHTML(s);
});
function renderWatch() {
  renderHold(); renderQuick();
  $('#watchList').innerHTML = state.watch.map(s => {
    const q = Data.quote(s);
    return `<div class="wrow ${s === state.sel ? 'sel' : ''}" data-s="${s}"><div><div class="s">${s}</div><div class="nm">${q.name}</div></div>
      <div class="px">${fmt(q.price)}</div><div><span class="chg ${cls(q.pct)}">${sgn(q.pct)}%</span><button class="x" data-del="${s}" title="删除">×</button></div></div>`;
  }).join('') || '<div class="muted small" style="padding:10px">还没有自选股,到「看盘」里搜索添加。</div>';
}
// ===== 我的持仓(代码 / 股数 / 成本价;登录 Google 后云端同步)=====
const money = n => !Number.isFinite(n) ? '--' : (n < 0 ? '-' : '') + '$' + Math.abs(n).toLocaleString('en-US', { maximumFractionDigits: Math.abs(n) >= 100 ? 0 : 2 });
function renderHold() {
  const el = $('#holdList'); if (!el) return;
  const note = $('#holdNote'); if (note) note.textContent = (typeof CLOUD !== 'undefined' && CLOUD.user) ? '已登录,持仓会自动同步到你的 Google 账号,只有你自己能看到。' : '目前只保存在这个浏览器里;登录 Google 后可以跨设备同步。';
  if (!state.holdings.length) { el.innerHTML = '<div class="muted small" style="padding:8px 0">还没有持仓。在上面填写代码、股数、成本价,点「添加/更新」。同一只股票再填一次会覆盖(多次买入请填平均成本)。</div>'; return; }
  let val = 0, cost = 0, day = 0;
  const rows = state.holdings.map(h => { const q = Data.quote(h.sym), px = q.price, v = h.qty * px, c = h.qty * h.cost, pl = v - c;
    if (Number.isFinite(v)) { val += v; cost += c; day += h.qty * (q.change || 0); }
    return `<tr class="hrow" data-s="${esc(h.sym)}"><td><b>${esc(h.sym)}</b><div class="muted small">${esc(q.name || '')}</div></td><td class="r">${h.qty}</td><td class="r">${fmt(h.cost)}</td><td class="r">${fmt(px)}</td><td class="r">${money(v)}</td><td class="r ${cls(pl)}">${money(pl)}<div class="small">${Number.isFinite(pl) && c ? sgn(pl / c * 100, 1) + '%' : ''}</div></td><td><button class="x" data-hdel="${esc(h.sym)}" title="删除">×</button></td></tr>`; }).join('');
  el.innerHTML = `<div class="kv hsum"><div><span class="muted small">总市值</span><b>${money(val)}</b></div><div><span class="muted small">总盈亏</span><b class="${cls(val - cost)}">${money(val - cost)}</b><span class="small ${cls(val - cost)}">${cost ? sgn((val - cost) / cost * 100, 1) + '%' : ''}</span></div><div><span class="muted small">今日盈亏</span><b class="${cls(day)}">${money(day)}</b></div></div>
    <table><thead><tr><th>股票</th><th class="r">股数</th><th class="r">成本</th><th class="r">现价</th><th class="r">市值</th><th class="r">盈亏</th><th></th></tr></thead><tbody>${rows}</tbody></table>`;
}
$('#holdList').addEventListener('click', e => {
  const d = e.target.dataset.hdel;
  if (d) { state.holdings = state.holdings.filter(h => h.sym !== d); store.set('holdings', state.holdings); renderHold(); return; }
  const row = e.target.closest('.hrow'); if (row) selectStock(row.dataset.s);
});
$('#holdForm').addEventListener('submit', async e => {
  e.preventDefault();
  const sym = $('#hSym').value.trim().toUpperCase(), qty = parseFloat($('#hQty').value), cost = parseFloat($('#hCost').value), msg = $('#holdMsg');
  if (!/^[A-Z.\-]{1,8}$/.test(sym)) { msg.textContent = '请输入股票代码,如 AAPL'; return; }
  if (!(qty > 0) || !(cost > 0)) { msg.textContent = '股数和成本价要填大于 0 的数字'; return; }
  msg.textContent = '查询中…';
  let ok = false; try { ok = await Data.validate(sym); } catch { }
  if (!ok) { msg.textContent = `找不到代码 ${sym}`; return; }
  const i = state.holdings.findIndex(h => h.sym === sym), item = { sym, qty, cost };
  if (i >= 0) state.holdings[i] = item; else state.holdings.push(item);
  store.set('holdings', state.holdings); msg.textContent = ''; $('#hSym').value = $('#hQty').value = $('#hCost').value = ''; renderHold();
});
$('#watchList').addEventListener('click', e => {
  const del = e.target.dataset.del;
  if (del) { state.watch = state.watch.filter(x => x !== del); store.set('watch', state.watch); if (state.sel === del) state.sel = state.watch[0]; renderWatch(); renderDetail(); return; }
  const row = e.target.closest('.wrow'); if (row) selectStock(row.dataset.s);
});
// ----- 搜索联想:输入代码或公司名(中文也行),下面列出相关股票/ETF,点一下打开查看,点右边 ＋ 才加入自选 -----
const ZH_ALIAS = { 甲骨文: 'ORCL', 特斯拉: 'TSLA', 亚马逊: 'AMZN', 谷歌: 'GOOGL', 脸书: 'META', 奈飞: 'NFLX', 台积电: 'TSM', 美光: 'MU', 英特尔: 'INTC', 高通: 'QCOM', 博通: 'AVGO', 伯克希尔: 'BRK-B', 可口可乐: 'KO', 迪士尼: 'DIS', 波音: 'BA', 摩根大通: 'JPM', 沃尔玛: 'WMT', 好市多: 'COST', 阿里巴巴: 'BABA', 拼多多: 'PDD', 英伟达: 'NVDA', 苹果: 'AAPL', 微软: 'MSFT', 超微: 'AMD', 帕兰提尔: 'PLTR', 奥多比: 'ADBE', 星巴克: 'SBUX', 耐克: 'NKE', 麦当劳: 'MCD', 辉瑞: 'PFE', 礼来: 'LLY', 联合健康: 'UNH', 埃克森美孚: 'XOM', 赛富时: 'CRM', 优步: 'UBER', 戴尔: 'DELL', 美国银行: 'BAC', 高盛: 'GS', 百事: 'PEP', 宝洁: 'PG', 强生: 'JNJ', 英特尔公司: 'INTC', 瑞幸: 'LKNCY', 蔚来: 'NIO', 小鹏: 'XPEV', 理想: 'LI', 百度: 'BIDU', 京东: 'JD', 网易: 'NTES', 哔哩哔哩: 'BILI', 苹果公司: 'AAPL' };
const zhName = s => (COMPANIES[s] && COMPANIES[s].n) || Object.keys(ZH_ALIAS).find(k => ZH_ALIAS[k] === s) || '';
let suggSeq = 0, suggItems = [], suggOn = -1, suggTimer = 0;
const hideSugg = () => { $('#sugg').classList.add('hidden'); suggItems = []; suggOn = -1; };
function paintSugg() {
  const box = $('#sugg');
  if (!suggItems.length) { box.classList.add('hidden'); return; }
  box.innerHTML = suggItems.map((x, i) => `<div class="sg ${i === suggOn ? 'on' : ''}" data-i="${i}"><b>${esc(x.sym)}</b><span class="nm">${esc(zhName(x.sym) ? zhName(x.sym) + ' · ' : '')}${esc(x.name)}</span><span class="sgr"><span class="tg">${x.type === 'ETF' ? 'ETF' : '股票'}</span>${state.watch.includes(x.sym) ? '<span class="in">✓ 已在自选</span>' : `<button type="button" class="sgadd" data-add="${i}" title="加入自选股">＋</button>`}</span></div>`).join('');
  box.classList.remove('hidden');
}
async function runSearch(q) {
  const my = ++suggSeq; q = q.trim(); if (!q) { hideSugg(); return; }
  const zh = /[\u4e00-\u9fa5]/.test(q); let seeds = [];
  if (zh) { const names = { ...ZH_ALIAS }; Object.keys(COMPANIES).forEach(k => { if (COMPANIES[k].n) names[COMPANIES[k].n] = k; });
    seeds = [...new Set(Object.keys(names).filter(n => n.includes(q) || q.includes(n)).map(n => names[n]))].slice(0, 3); if (!seeds.length) { suggItems = []; paintSugg(); $('#addMsg').textContent = '中文名暂只支持常见公司,可以直接输入英文代码或英文名'; return; } }
  let items = [];
  try { for (const k of (zh ? seeds : [q])) { const r = await Data.search(k); (r.items || []).forEach(x => { if (!items.some(y => y.sym === x.sym)) items.push(x); }); } } catch { }
  if (my !== suggSeq) return;
  if (zh) items = [...seeds.map(s => items.find(x => x.sym === s) || { sym: s, name: s, type: 'EQUITY' }), ...items.filter(x => !seeds.includes(x.sym))];
  suggItems = items.slice(0, 8); suggOn = -1; $('#addMsg').textContent = suggItems.length ? '' : '没有找到,试试英文代码或英文公司名'; paintSugg();
}
function viewPick(s) { hideSugg(); $('#addInput').value = ''; $('#addMsg').textContent = ''; selectStock(s); }      // 只打开查看,不加入自选
async function addToWatch(s) {
  if (state.watch.includes(s)) return;
  let ok = false; try { ok = await Data.validate(s); } catch { }
  if (!ok) { $('#addMsg').textContent = `暂时拿不到 ${s} 的行情`; return; }
  state.watch.push(s); store.set('watch', state.watch); renderWatch(); paintSugg();
  const h = $('#dhead'); if (h && state.sel === s) h.innerHTML = headHTML(s);
  $('#addMsg').textContent = `已把 ${s} 加入「自选股」`; setTimeout(() => { if ($('#addMsg').textContent.includes(s)) $('#addMsg').textContent = ''; }, 3000);
}
$('#addInput').addEventListener('input', e => { clearTimeout(suggTimer); suggTimer = setTimeout(() => runSearch(e.target.value), 220); });
$('#addInput').addEventListener('keydown', e => {
  if (!suggItems.length) return;
  if (e.key === 'ArrowDown') { e.preventDefault(); suggOn = (suggOn + 1) % suggItems.length; paintSugg(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); suggOn = (suggOn - 1 + suggItems.length) % suggItems.length; paintSugg(); }
  else if (e.key === 'Escape') hideSugg();
});
$('#sugg').addEventListener('mousedown', e => { e.preventDefault(); const add = e.target.closest('.sgadd'); if (add) { addToWatch(suggItems[+add.dataset.add].sym); return; } const r = e.target.closest('.sg'); if (r) viewPick(suggItems[+r.dataset.i].sym); });
document.addEventListener('click', e => { if (!e.target.closest('#searchBox')) hideSugg(); });
$('#addForm').addEventListener('submit', async e => {
  e.preventDefault();
  const raw = $('#addInput').value.trim(), s = raw.toUpperCase(); if (!raw) return;
  if (suggOn >= 0) return viewPick(suggItems[suggOn].sym);
  const exact = suggItems.find(x => x.sym === s); if (exact) return viewPick(exact.sym);
  if (suggItems.length) return viewPick(suggItems[0].sym);             // 没选就取第一条最相关的
  if (/^[A-Z.\-]{1,8}$/.test(s)) return viewPick(s);                   // 联想没出来时按代码直接试
  $('#addMsg').textContent = '没有找到,试试英文代码或英文公司名';
});
function selectStock(s) {
  state.sel = s; state.hover = -1; if (isIdx(s)) state.dt = 'chart'; hideSugg(); switchTab('watch'); renderWatch(); renderDetail(); renderIndices();
  if (isIdx(s) && window.innerWidth < 860) setTimeout(() => $('#detail').scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
  Data.refreshQuotes([s]).then(() => { if (state.sel === s) { const h = $('#dhead'); if (h) h.innerHTML = headHTML(s); renderWatch(); } }).catch(() => { });   // 竞争对手等不在自选里的代码
}


// ===== 个股详情 =====
const cn = (n, u = '') => !Number.isFinite(n) ? '--' : n >= 1e8 ? fmt(n / 1e8) + '亿' + u : n >= 1e4 ? fmt(n / 1e4) + '万' + u : fmt(n, 0) + u;
function barPos(v, lo, hi) { return Number.isFinite(v) && Number.isFinite(lo) && Number.isFinite(hi) && hi > lo ? Math.max(0, Math.min(100, (v - lo) / (hi - lo) * 100)) : null; }
function hbar(lo, hi, cur, ticks, la, lb) {      // 位置条:圆点是现价,竖线是参考位(如今开、昨收)
  const p = barPos(cur, lo, hi);
  if (p === null) return `<div class="hbar na"><div class="hb-t"></div><div class="hb-l"><span>${la}</span><span>${lb}</span></div></div>`;
  return `<div class="hbar"><div class="hb-t"><i class="fill" style="width:${p.toFixed(1)}%"></i>${(ticks || []).map(([v, t]) => { const k = barPos(v, lo, hi); return k === null ? '' : `<i class="tk" title="${t}" style="left:${k.toFixed(1)}%"></i>`; }).join('')}<i class="mk" style="left:${p.toFixed(1)}%"></i></div><div class="hb-l"><span>${la}</span><span>${lb}</span></div></div>`;
}
const BRIEF_TIP = '这句话由代码按页面上的数字自动生成,不是 AI 写的';
const bChip = (v, d = 2) => `<span class="cp ${cls(v)}">${sgn(v, d)}%</span>`;
function briefHTML(s) {      // 看盘页概括句:今天涨跌 / 近 20 日 / 52 周位置 / 趋势 / 量能。缺哪项就不写哪项,不编数字
  const q = Data.quote(s), d = (Data.detail && Data.detail(s)) || {}, idx = isIdx(s);
  if (!Number.isFinite(q.price)) return '';
  const nm = (idx ? (Data.INDICES.find(i => i[0] === s) || [])[1] : zhName(s)) || q.name || s, dec = decOf(q.price), parts = [];
  const B = Data.bars && Data.bars(s, 'D'), bars = B && B.bars;
  if (bars && bars.length >= 21) {
    const c = bars.map(b => b.c); if (Number.isFinite(q.price)) c[c.length - 1] = q.price;
    parts.push(`近 20 个交易日 ${bChip((c[c.length - 1] / c[c.length - 21] - 1) * 100, 1)}`);
    if (c.length >= 50) {
      const m20 = sma(c, 20)[c.length - 1], m50 = sma(c, 50)[c.length - 1], px = c[c.length - 1];
      parts.push(`趋势<em>${px > m20 && m20 > m50 ? '多头排列' : px < m20 && m20 < m50 ? '空头排列' : '震荡'}</em>`);
    }
  }
  if (Number.isFinite(d.wk52h) && Number.isFinite(d.wk52l) && d.wk52h > d.wk52l) {
    const pos = (q.price - d.wk52l) / (d.wk52h - d.wk52l) * 100;
    parts.splice(1, 0, `在 52 周区间的<em>${pos >= 80 ? '高位' : pos <= 30 ? '低位' : '中段'}</em>(位置 ${pos.toFixed(0)}%)`);
  }
  if (!idx && Number.isFinite(d.volRatio)) parts.push(`成交<em>${d.volRatio >= 1.3 ? '放量' : d.volRatio <= .8 ? '缩量' : '正常'}</em>(量比 ${fmt(d.volRatio)})`);
  return `<b>${esc(nm)}</b>${/[A-Za-z0-9)]$/.test(nm) ? ' ' : ''}今天 ${bChip(q.pct)},现价 <b class="num">${fmt(q.price, dec)}</b>。${parts.length ? parts.join(',') + '。' : ''}`;
}
function sigChips(s) {      // 信号胶囊:全部由代码按数字算出(趋势用日K的 20/50 日均线,量能用量比,位置用 52 周高点)
  const q = Data.quote(s), d = (Data.detail && Data.detail(s)) || {}, idx = isIdx(s), out = [];
  const B = Data.bars && Data.bars(s, 'D'), bars = B && B.bars;
  if (bars && bars.length >= 50) {
    const c = bars.map(b => b.c); if (Number.isFinite(q.price)) c[c.length - 1] = q.price;
    const m20 = sma(c, 20)[c.length - 1], m50 = sma(c, 50)[c.length - 1], px = c[c.length - 1];
    out.push(px > m20 && m20 > m50 ? ['趋势', '多头排列(价 > 20 日 > 50 日)', 'ok'] : px < m20 && m20 < m50 ? ['趋势', '空头排列(价 < 20 日 < 50 日)', 'bad'] : ['趋势', '震荡', '']);
  }
  if (!idx && Number.isFinite(d.volRatio)) { const v = d.volRatio, k = v >= 1.3 ? '放量' : v <= .8 ? '缩量' : '正常'; out.push(['量能', `${k} · 量比 ${fmt(v)}`, v >= 1.3 ? 'ok' : v <= .8 ? 'w' : '']); }
  if (Number.isFinite(d.wk52h) && d.wk52h > 0 && Number.isFinite(q.price)) { const g = Math.max(0, (d.wk52h - q.price) / d.wk52h * 100); out.push(['位置', `离 52 周高点 ${fmt(g, 1)}%`, g <= 5 ? 'ok' : g >= 30 ? 'w' : '']); }
  return out.map(([k, v, c]) => `<span class="hsig ${c}"><i></i>${k} <b>${v}</b></span>`).join('');
}
async function fillSigs(s) {      // 趋势需要日K:没缓存就取一次,取到后只更新胶囊
  if (!$('#sigs')) return;
  if (!(Data.bars && Data.bars(s, 'D') && Data.bars(s, 'D').bars)) { try { await Data.loadBars(s, 'D'); } catch { return; } }
  if (state.sel === s && state.tab === 'watch' && $('#sigs')) { $('#sigs').innerHTML = sigChips(s); if ($('#brief')) $('#brief').innerHTML = briefHTML(s); }
}
// 「这张图在说什么」:基于日K线的大白话解读(规则和测试见 chartread.js、tools/test_chartread.js)
function usOpenNow() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date()).map(x => [x.type, x.value]));
  const m = (+p.hour % 24) * 60 + +p.minute; return !['Sat', 'Sun'].includes(p.weekday) && m >= 570 && m < 960;
}
async function fillChartRead(s) {
  if (!$('#chartread')) return;
  if (!(Data.bars && Data.bars(s, 'D') && Data.bars(s, 'D').bars)) { try { await Data.loadBars(s, 'D'); } catch { if ($('#chartread') && state.sel === s) $('#chartread').innerHTML = ''; return; } }
  const el = $('#chartread'); if (!el || state.sel !== s || state.tab !== 'watch') return;
  const B = Data.bars(s, 'D'), bars = B && B.bars; if (!bars) return;
  const q = Data.quote(s), d = (Data.detail && Data.detail(s)) || {}, wasOpen = !!(el.querySelector('.crmore') || {}).open;
  let sr = null; try { sr = srCalc(bars, bars.length - 1); } catch { }
  el.innerHTML = chartReadHTML(chartRead({ bars, price: q.price, pct: q.pct, volRatio: d.volRatio, sr, marketOpen: usOpenNow(), isIdx: isIdx(s) }));
  if (wasOpen && el.querySelector('.crmore')) el.querySelector('.crmore').open = true;
}
function headHTML(s) {
  const q = Data.quote(s), d = (Data.detail && Data.detail(s)) || {}, dec = Number.isFinite(q.price) ? decOf(q.price) : 2, P = v => Number.isFinite(v) ? fmt(v, dec) : '--';
  const pct = v => Number.isFinite(v) ? fmt(v) + '%' : '--', num = v => Number.isFinite(v) ? fmt(v) : '--';
  const vs = v => !Number.isFinite(v) || !Number.isFinite(q.prev) ? '' : v >= q.prev ? 'up' : 'down';
  const idx = isIdx(s), arrow = q.change >= 0 ? '↑' : '↓', open = store.get('statsOpen', true);
  const row = (l, v, c) => `<div class="hl"><span class="l">${l}</span><span class="v ${c || ''}">${v}</span></div>`;
  const grp = (t, inner) => `<div class="hg"><h5>${t}</h5>${inner}</div>`;
  const day = grp('今日区间', hbar(q.low, q.high, q.price, [[q.open, '今开'], [q.prev, '昨收']], '最低', '最高') + `<div class="hrows">${row('最高', P(q.high), vs(q.high))}${row('最低', P(q.low), vs(q.low))}${row('今开', P(q.open), vs(q.open))}${row('昨收', P(q.prev))}${idx ? '' : row('平均价', P(d.avg))}${row('振幅', pct(d.amp))}</div>`);
  const pos = grp('位置', hbar(d.wk52l, d.wk52h, q.price, null, '52周低', '52周高') + `<div class="hrows">${row('52周最高', P(d.wk52h))}${row('52周最低', P(d.wk52l))}</div>` + hbar(d.atl, d.ath, q.price, null, '历史低', '历史高') + `<div class="hrows">${row('历史最高', P(d.ath))}${row('历史最低', P(d.atl))}</div>`);
  const vol = grp('成交', hbar(0, 2, d.volRatio, [[1, '平均']], '缩量', '放量') + `<div class="hrows">${row('量比', num(d.volRatio))}${row('成交额', cn(d.turnover))}${row('成交量', cn(q.volume, '股'))}${row('换手率', pct(d.turnoverRate))}</div>`);
  const val = grp('估值', `<div class="hrows">${row('市值', cn(d.mcap))}${row('总股本', cn(d.shares))}${row('市盈率(TTM)', num(d.pe))}${row('股息率', pct(d.divYield))}</div>`);
  return `<div class="dh"><div><h2>${s} <span class="muted" style="font-size:14px;font-weight:400">${esc(q.name)}</span></h2></div>${state.watch.includes(s) || idx ? '' : '<button class="tb on" data-act="addwatch">＋ 加入自选</button>'}</div>
  <div class="px-big ${cls(q.change)}"><span class="big">${P(q.price)}</span><span class="arr">${Number.isFinite(q.price) ? arrow : ''}</span></div>
  <div class="${cls(q.change)} px-sub">${sgn(q.change, dec)} &nbsp; ${sgn(q.pct)}%</div>
  <p class="brief" id="brief" title="${BRIEF_TIP}">${briefHTML(s)}</p>
  <div class="hsigs" id="sigs">${sigChips(s)}</div>
  <div class="hg4 ${open || idx ? '' : 'compact'}">${idx ? day + pos : day + pos + vol + val}</div>
  ${idx ? '' : `<button class="sfold" data-act="stats" title="${open ? '收起' : '展开'}">${open ? '︿' : '﹀'}</button>`}`;
}
async function renderDetail() {
  const s = state.sel; if (!s) { $('#detail').innerHTML = '<div class="muted">请先添加自选股</div>'; return; }
  V = null;
  $('#detail').innerHTML = `<div id="dhead">${headHTML(s)}</div>
  <div class="dtabs" id="dtabs"><button data-dt="chart">图表</button>${isIdx(s) ? '' : '<button data-dt="company">公司</button>'}</div>
  <div id="dchart">
    <div class="tbar" id="tb"></div>
    <div class="dtools" id="dtools"></div>
    <div class="legend" id="legend"></div>
    <div class="chartwrap" id="cw"><canvas id="cv"></canvas><div id="cload" class="cload">图表加载中…</div></div>
    <div class="crd" id="chartread"></div>
    <h3>${isIdx(s) ? '市场新闻' : s + ' 相关新闻'}</h3>
    <ul class="news" id="stockNews"><li class="muted">加载中…</li></ul>
  </div>
  <div id="dcompany" class="hidden"></div>`;
  bindChart(); renderToolbar(); loadChart(true); loadStats(s); fillSigs(s); fillChartRead(s); showDT(state.dt);
  { const q = Data.quote(s); countUp($('.px-big .big'), q.price, Number.isFinite(q.price) ? decOf(q.price) : 2); }
  const stale = () => state.sel !== s || state.tab !== 'watch';
  Data.loadNews(isIdx(s) ? '' : s).then(l => { if (!stale()) $('#stockNews').innerHTML = newsHTML(l, isIdx(s) ? null : s); })
    .catch(() => { if (!stale()) $('#stockNews').innerHTML = '<li class="muted">新闻加载失败</li>'; });
}
function showDT(dt) {
  state.dt = dt;
  document.querySelectorAll('#dtabs button').forEach(b => b.classList.toggle('on', b.dataset.dt === dt));
  $('#dchart').classList.toggle('hidden', dt !== 'chart'); $('#dcompany').classList.toggle('hidden', dt !== 'company');
  if (dt === 'chart') drawCharts(); else renderCompany();
}
const REC_COLORS = ['#1f9d6b', '#26c281', '#8b949e', '#f08a4b', '#ef4444'], REC_NAMES = ['强烈买入', '买入', '持有', '卖出', '强烈卖出'];
function recHTML(c) {
  const r = c && Array.isArray(c.rec) && c.rec[0]; if (!r) return '<div class="muted small">暂无数据</div>';
  const v = [r.strongBuy, r.buy, r.hold, r.sell, r.strongSell].map(x => x || 0), tot = v.reduce((a, b) => a + b, 0); if (!tot) return '<div class="muted small">暂无数据</div>';
  const score = (5 * v[0] + 4 * v[1] + 3 * v[2] + 2 * v[3] + v[4]) / tot, label = score >= 4.5 ? '强力推荐' : score >= 3.5 ? '买入' : score >= 2.5 ? '持有' : score >= 1.5 ? '卖出' : '强力卖出';
  return `<div class="rec-h"><b>${tot} 位分析师综合评级</b> <span class="${score >= 3.5 ? 'up' : score >= 2.5 ? '' : 'down'}">${label}</span> <span class="muted small">更新:${esc(r.period || '')}</span></div>
    <div class="recbar">${v.map((n, i) => n ? `<span style="flex:${n};background:${REC_COLORS[i]}" title="${REC_NAMES[i]} ${n}">${n}</span>` : '').join('')}</div>
    <div class="reclegend">${REC_NAMES.map((nm, i) => `<span><i style="background:${REC_COLORS[i]}"></i>${nm} ${v[i]}</span>`).join('')}</div>`;
}
function earnHTML(c) {
  const e = c && Array.isArray(c.earn) ? c.earn.filter(x => x && x.actual != null) : []; if (!e.length) return '<div class="muted small">暂无数据</div>';
  return `<table><thead><tr><th>季度</th><th class="r">预期EPS</th><th class="r">实际EPS</th><th class="r">超预期</th></tr></thead><tbody>${e.map(x => { const sp = x.surprisePercent; return `<tr><td>${esc(x.period || '')}</td><td class="r">${x.estimate == null ? '--' : fmt(x.estimate)}</td><td class="r">${fmt(x.actual)}</td><td class="r ${sp >= 0 ? 'up' : 'down'}">${Number.isFinite(sp) ? sgn(sp) + '%' : '--'}</td></tr>`; }).join('')}</tbody></table>`;
}
function targetHTML(c) {
  const t = c && c.target; if (!t || !t.avg) return '<div class="muted small">暂无数据</div>';
  const q = Data.quote(state.sel), px = q && q.price, lo = t.low, hi = t.high, span = hi - lo;
  const pos = v => span > 0 ? Math.max(0, Math.min(100, (v - lo) / span * 100)) : 50;
  const up = Number.isFinite(px) && px ? (t.avg / px - 1) * 100 : NaN;
  return `<div class="tgt-h"><span>平均目标价 <b>${fmt(t.avg)}</b></span>${Number.isFinite(up) ? `<span class="${cls(up)}">较现价 ${sgn(up)}%</span>` : ''}<span class="muted small">${t.n ? '近一季度 ' + t.n + ' 家机构' : ''}</span></div>
    <div class="tgt-bar"><i style="left:${pos(t.avg)}%" class="avg"></i>${Number.isFinite(px) && px >= lo && px <= hi ? `<i style="left:${pos(px)}%" class="now"></i>` : ''}</div>
    <div class="tgt-n"><span>最低 ${fmt(lo)}</span><span>中位 ${fmt(t.median)}</span><span>最高 ${fmt(hi)}</span></div>`;
}
const GRADE_ACT = { upgrade: ['上调', 'up'], downgrade: ['下调', 'down'], initialize: ['首次覆盖', ''], maintain: ['维持', 'muted'], reiterate: ['重申', 'muted'] };
function gradesHTML(c) {
  const g = c && Array.isArray(c.grades) ? c.grades : []; if (!g.length) return '<div class="muted small">暂无数据</div>';
  return `<table><thead><tr><th>日期</th><th>机构</th><th>评级变化</th><th class="r">动作</th></tr></thead><tbody>${g.map(x => { const a = GRADE_ACT[x.action] || [x.action || '', 'muted'];
    return `<tr><td class="muted small">${esc(x.date || '')}</td><td>${esc(x.firm || '')}</td><td>${x.from && x.from !== x.to ? esc(x.from) + ' → ' : ''}${esc(x.to || '')}</td><td class="r ${a[1]}">${a[0]}</td></tr>`; }).join('')}</tbody></table>`;
}
function backlogHTML(c) {
  const b = c && Array.isArray(c.backlog) ? c.backlog : []; if (!b.length) return '';
  const last = b[b.length - 1], prev = b.length > 1 ? b[b.length - 2] : null, g = prev && prev.val ? (last.val / prev.val - 1) * 100 : NaN;
  return `<div class="backlog"><b>${(last.val / 1e9).toFixed(1)}B 美元</b> <span class="muted small">截至 ${esc(last.end)} · 财报披露的剩余履约义务(已签约、尚未确认收入)</span>${Number.isFinite(g) ? ` <span class="${cls(g)}">较上期 ${sgn(g, 1)}%</span>` : ''}
    <div class="muted small">近几期:${b.map(x => esc(x.end.slice(0, 7)) + ' ' + (x.val / 1e9).toFixed(1) + 'B').join(' → ')}</div></div>`;
}
const bigN = n => !Number.isFinite(n) ? '--' : Math.abs(n) >= 1e12 ? (n / 1e12).toFixed(2) + 'T' : Math.abs(n) >= 1e9 ? (n / 1e9).toFixed(2) + 'B' : Math.abs(n) >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : Math.abs(n) >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : String(n);
const pcN = (n, d = 1) => Number.isFinite(n) ? (n * 100).toFixed(d) + '%' : '--';
function extraHTML(c) {
  const x = c && c.extra; if (!x) return '';
  let h = '';
  if (x.stats) { const t = x.stats, cell = (l, v) => `<div><span class="muted small">${l}</span><b>${v}</b></div>`;
    h += `<div class="csec"><h3>关键指标</h3><div class="kv">${cell('空头占流通股', pcN(t.shortPercentOfFloat, 2))}${cell('空头回补天数', Number.isFinite(t.shortRatio) ? fmt(t.shortRatio, 1) : '--')}${cell('预期市盈率', fmt(t.forwardPE, 1))}${cell('PEG', fmt(t.pegRatio, 2))}${cell('净利率', pcN(t.profitMargins))}${cell('Beta', fmt(t.beta, 2))}${cell('流通股', bigN(t.floatShares))}${cell('预期每股收益', fmt(t.forwardEps, 2))}</div></div>`; }
  if (x.events) { const e = x.events; h += `<div class="csec"><h3>近期事件</h3><div class="kv">${e.earn ? `<div><span class="muted small">下次财报${e.earnEst ? '(预估)' : ''}</span><b>${esc(e.earn)}</b></div>` : ''}${e.exDiv ? `<div><span class="muted small">除息日</span><b>${esc(e.exDiv)}</b></div>` : ''}${e.div ? `<div><span class="muted small">派息日</span><b>${esc(e.div)}</b></div>` : ''}</div></div>`; }
  if (x.trend) h += `<div class="csec"><h3>分析师盈利预测</h3><table><thead><tr><th>期间</th><th class="r">EPS 预期</th><th class="r">区间</th><th class="r">EPS 同比</th><th class="r">营收预期</th><th class="r">机构数</th></tr></thead><tbody>${x.trend.map(t => `<tr><td>${esc(t.label)} <span class="muted small">${esc(t.end || '')}</span></td><td class="r">${fmt(t.eps)}</td><td class="r muted small">${fmt(t.epsLow)} – ${fmt(t.epsHigh)}</td><td class="r ${cls(t.epsGrowth)}">${Number.isFinite(t.epsGrowth) ? sgn(t.epsGrowth * 100, 1) + '%' : '--'}</td><td class="r">${bigN(t.rev)}</td><td class="r muted">${t.n || '--'}</td></tr>`).join('')}</tbody></table></div>`;
  if (x.holders) { const o = x.holders; h += `<div class="csec"><h3>持股结构</h3><div class="kv"><div><span class="muted small">机构持股</span><b>${pcN(o.inst)}</b></div><div><span class="muted small">内部人持股</span><b>${pcN(o.insiders, 2)}</b></div><div><span class="muted small">机构数量</span><b>${o.count ? o.count.toLocaleString('en-US') : '--'}</b></div></div>
    ${o.top.length ? `<table><thead><tr><th>前几大机构</th><th class="r">占比</th><th class="r">季度变化</th></tr></thead><tbody>${o.top.map(i => `<tr><td>${esc(i.org || '')}</td><td class="r">${pcN(i.pct, 2)}</td><td class="r ${cls(i.chg)}">${Number.isFinite(i.chg) ? (i.chg >= 0 ? '+' : '') + (i.chg * 100).toFixed(2) + '%' : '--'}</td></tr>`).join('')}</tbody></table>` : ''}</div>`; }
  if (x.insiders) { const n = x.insiders.net, l = x.insiders.list; h += `<div class="csec"><h3>内部人交易</h3>${n ? `<div class="small" style="margin-bottom:8px">近 ${esc(n.period || '6m').replace('m', ' 个月')}:<span class="up">买入 ${n.buyN || 0} 笔 / ${bigN(n.buy)} 股</span> · <span class="down">卖出 ${n.sellN || 0} 笔 / ${bigN(n.sell)} 股</span></div>` : ''}
    ${l.length ? `<table><thead><tr><th>日期</th><th>人员</th><th>说明</th><th class="r">金额</th></tr></thead><tbody>${l.map(i => `<tr><td class="muted small">${esc(i.date || '')}</td><td>${esc(i.name || '')} <span class="muted small">${esc(i.rel || '')}</span></td><td class="small">${esc(i.text || '')}</td><td class="r">${i.value ? '$' + bigN(i.value) : '--'}</td></tr>`).join('')}</tbody></table>` : ''}</div>`; }
  return h;
}

// ===== 财报趋势(SEC 官方数据):每个指标一张图,可切换季报 / 年报;下方有解读和收入构成 =====
const finCache = {}, segCache = {};
let finMode = 'Q', finAxis = 0;
try { finMode = localStorage.getItem('finMode') === 'Y' ? 'Y' : 'Q'; } catch { }
const FIN_METRICS = [['rev', '营收', 'm'], ['ni', '净利润', 'm'], ['ocf', '经营现金流', 'm'], ['fcf', '自由现金流', 'm'], ['gm', '毛利率', 'p'], ['om', '营业利润率', 'p'], ['nm', '净利率', 'p'], ['eps', '每股收益(摊薄)', 'e'], ['dr', '资产负债率', 'p'], ['cr', '流动比率', 'x'], ['cash', '现金', 'm'], ['debt', '长期债务', 'm']];
const FIN_SHOW = ['rev', 'ni', 'fcf', 'gm'];      // 页面上只画最重要的四项;其余指标放进文字解读
const finFmt = (v, t) => !Number.isFinite(v) ? '--' : t === 'p' ? v.toFixed(1) + '%' : t === 'e' ? fmt(v) : t === 'x' ? v.toFixed(2) : (v < 0 ? '-' : '') + bigN(Math.abs(v));
const finLbl = (r, mode) => mode === 'Y' ? 'FY' + r.end.slice(0, 4) + '·' + r.end.slice(5, 7) + '月' : r.end.slice(2, 7);
function finSeries(f, mode, key) {            // 取最近 4 个季度 / 5 个财年,并附上去年同期(用来算同比)
  const all = mode === 'Y' ? f.years : f.rows, n = mode === 'Y' ? 5 : 4, gap = mode === 'Y' ? 1 : 4, out = [];
  for (let i = Math.max(0, all.length - n); i < all.length; i++) out.push({ r: all[i], v: all[i][key], p: i - gap >= 0 ? all[i - gap][key] : null });
  return out;
}
function finChart(f, mode, [key, name, t]) {
  const ser = finSeries(f, mode, key), vals = ser.map(x => x.v).filter(Number.isFinite); if (!vals.length) return `<div class="fincard"><div class="muted small">${name}</div><div class="muted small">暂无数据</div></div>`;
  const W = 420, H = 170, top = 22, bot = 22, mx = Math.max(...vals, 0), mn = Math.min(...vals, 0), span = (mx - mn) || 1, y0 = top + mx / span * (H - top - bot), gw = W / ser.length, bw = Math.min(46, gw * .5);
  let g = `<line x1="0" x2="${W}" y1="${y0.toFixed(1)}" y2="${y0.toFixed(1)}" stroke="var(--line)"/>`;
  ser.forEach((x, i) => { if (!Number.isFinite(x.v)) return; const bh = Math.max(1.5, Math.abs(x.v) / span * (H - top - bot)), cx = i * gw + gw / 2, y = x.v >= 0 ? y0 - bh : y0, last = i === ser.length - 1;
    g += `<rect x="${(cx - bw / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="2" fill="${x.v < 0 ? 'var(--down)' : 'var(--accent)'}" opacity="${last ? 1 : .55}"/>
      <text x="${cx.toFixed(1)}" y="${(x.v >= 0 ? y - 4 : y + bh + 11).toFixed(1)}" text-anchor="middle" class="finv">${finFmt(x.v, t)}</text>
      <text x="${cx.toFixed(1)}" y="${H - 5}" text-anchor="middle" class="finx">${esc(finLbl(x.r, mode))}</text>`; });
  const l = ser[ser.length - 1], d = (t === 'p' || t === 'x') ? (Number.isFinite(l.v) && Number.isFinite(l.p) ? l.v - l.p : NaN) : (Number.isFinite(l.v) && Number.isFinite(l.p) && l.p > 0 ? (l.v / l.p - 1) * 100 : NaN);
  const dtxt = Number.isFinite(d) ? `<span class="${cls(d)}">${mode === 'Y' ? '较上年' : '较去年同期'} ${t === 'p' ? sgn(d, 1) + ' 个百分点' : t === 'x' ? sgn(d, 2) : sgn(d, 1) + '%'}</span>` : `<span class="muted">${l.p != null && l.p <= 0 ? '基数为负,不算同比' : '无同比数据'}</span>`;
  return `<div class="fincard"><div class="fch"><b>${name}</b><span class="small">${dtxt}</span></div><svg viewBox="0 0 ${W} ${H}" class="finsvg" role="img">${g}</svg></div>`;
}
const esc_ = x => x;
function finRead(f, mode) {                   // 规则解读:所有结论都由代码按数字算出来,每条先给结论再给依据
  const Y = mode === 'Y', all = Y ? f.years : f.rows, per = Y ? '最近一个财年' : '最近一个季度', vs = Y ? '上一财年' : '去年同期', gap = Y ? 1 : 4;
  const cur = all[all.length - 1], old = all[all.length - 1 - gap];
  const ch = (k) => cur && old && Number.isFinite(cur[k]) && Number.isFinite(old[k]) && old[k] > 0 ? (cur[k] / old[k] - 1) * 100 : NaN;
  const pp = (k) => cur && old && Number.isFinite(cur[k]) && Number.isFinite(old[k]) ? cur[k] - old[k] : NaN;
  const yoys = (k) => { const out = []; for (let i = Math.max(gap, all.length - (Y ? 4 : 4)); i < all.length; i++) { const a = all[i][k], b = all[i - gap] && all[i - gap][k]; if (Number.isFinite(a) && Number.isFinite(b) && b > 0) out.push((a / b - 1) * 100); } return out; };
  const L = [], add = (lv, t) => L.push([lv, t]), Lv = { s: ['强劲', 'up'], m: ['稳健', 'up'], w: ['偏弱', ''], d: ['下滑', 'down'], a: ['留意', ''] };
  const trend = a => a.length >= 3 ? (a[a.length - 1] > a[0] + 3 ? '增速在加快' : a[a.length - 1] < a[0] - 3 ? '增速在放慢' : '增速比较稳定') : '';
  const tx = a => a.map(x => sgn(x, 1) + '%').join(' → ');
  // 1 营收
  const g = ch('rev'), gs = yoys('rev');
  if (Number.isFinite(g)) { const lv = g >= 25 ? Lv.s : g >= 8 ? Lv.m : g >= 0 ? Lv.w : Lv.d;
    add(lv, `【营收】${per}营收 ${finFmt(cur.rev, 'm')},同比 ${sgn(g, 1)}%。${lv[0]}:${g >= 25 ? '增长很快,生意在明显扩张' : g >= 8 ? '稳步增长' : g >= 0 ? '增长偏慢,接近停滞' : '收入在萎缩'}。${gs.length >= 3 ? `近 ${gs.length} 期同比依次为 ${tx(gs)},${trend(gs)}。` : ''}${Y && f.years.length >= 5 && f.years[0].rev > 0 ? `近 ${f.years.length - 1} 年年均增长 ${(((f.years[f.years.length - 1].rev / f.years[0].rev) ** (1 / (f.years.length - 1)) - 1) * 100).toFixed(1)}%。` : ''}`); }
  // 2 净利润与每股收益
  const gn = ch('ni'), ge = ch('eps');
  if (Number.isFinite(gn) && Number.isFinite(g)) { const lv = gn >= g + 5 ? Lv.s : gn >= g - 5 ? Lv.m : gn >= 0 ? Lv.w : Lv.d;
    add(lv, `【净利润】${finFmt(cur.ni, 'm')},同比 ${sgn(gn, 1)}%。${gn >= g + 5 ? '利润涨得比营收快,说明每卖一块钱赚得更多(经营杠杆)' : gn >= g - 5 ? '利润和营收同步增长,盈利能力基本稳定' : '利润增速落后于营收,成本或费用在吞噬利润,要查原因(涨价、加大投入还是一次性费用)'}。${Number.isFinite(ge) ? `每股收益 ${fmt(cur.eps)},同比 ${sgn(ge, 1)}%${ge < gn - 5 ? '(比净利润涨得慢,可能是股本增加摊薄了)' : ge > gn + 5 ? '(比净利润涨得快,回购减少股数起了作用)' : ''}。` : ''}`); }
  else if (cur && cur.ni < 0) add(Lv.d, `【净利润】${per}亏损 ${finFmt(cur.ni, 'm')}。要看亏损在收窄还是扩大、账上现金能撑多久。`);
  // 3 三层利润率
  if (cur && Number.isFinite(cur.gm)) { const d1 = pp('gm'), d2 = pp('om'), d3 = pp('nm'), lv = cur.gm >= 50 ? Lv.s : cur.gm >= 30 ? Lv.m : Lv.w;
    add(lv, `【赚钱效率】每卖 100 元:毛利 ${cur.gm.toFixed(0)} 元${Number.isFinite(d1) ? `(${sgn(d1, 1)} 个百分点)` : ''},扣完运营费用剩营业利润 ${Number.isFinite(cur.om) ? cur.om.toFixed(0) : '--'} 元${Number.isFinite(d2) ? `(${sgn(d2, 1)})` : ''},最终净利润 ${Number.isFinite(cur.nm) ? cur.nm.toFixed(0) : '--'} 元${Number.isFinite(d3) ? `(${sgn(d3, 1)})` : ''}。毛利率高说明产品有定价权${Number.isFinite(d1) && d1 < -2 ? ';毛利率明显下降,留意是否在降价抢份额或成本上升' : Number.isFinite(d1) && d1 > 2 ? ';毛利率明显提升,议价能力在变强' : ''}${Number.isFinite(d1) && Number.isFinite(d2) && d2 < d1 - 2 ? ';营业利润率降得比毛利率多,说明费用(研发、销售)涨得快' : ''}。`); }
  // 4 现金流
  const cg = ch('ocf'), conv = cur && cur.ni > 0 && Number.isFinite(cur.fcf) ? cur.fcf / cur.ni : NaN, cxr = cur && cur.ocf > 0 && Number.isFinite(cur.capex) ? Math.abs(cur.capex) / cur.ocf : NaN;
  if (cur && Number.isFinite(cur.fcf)) { const lv = cur.fcf < 0 ? Lv.d : conv >= 0.9 ? Lv.s : conv >= 0.6 ? Lv.m : Lv.w, one = !Y ? '(单季数字波动大,看全年更准)' : '';
    add(lv, `【现金流】经营现金流 ${finFmt(cur.ocf, 'm')}${Number.isFinite(cg) ? `(同比 ${sgn(cg, 1)}%)` : ''},花在设备厂房上 ${Number.isFinite(cur.capex) ? finFmt(Math.abs(cur.capex), 'm') : '--'},剩下自由现金流 ${finFmt(cur.fcf, 'm')}${one}。${cur.fcf < 0 ? '自由现金流为负:经营赚的钱不够投资花,靠借债或存款撑着,要盯现金和债务。' : Number.isFinite(conv) ? `自由现金流相当于净利润的 ${(conv * 100).toFixed(0)}%,${conv >= 0.9 ? '利润含金量高,赚的是真金白银' : conv >= 0.6 ? '利润大部分变成了现金' : '利润变现能力一般,留意应收款和存货是否堆积'}。` : ''}${Number.isFinite(cxr) && cxr >= 0.5 ? `设备投入占了经营现金流的 ${(cxr * 100).toFixed(0)}%,属于重投入阶段。` : ''}`); }
  // 5 资产负债
  const bs = Y ? f.years[f.years.length - 1] : f.rows[f.rows.length - 1];
  if (bs && Number.isFinite(bs.dr)) { const nd = Number.isFinite(bs.debt) && Number.isFinite(bs.cash) ? bs.debt - bs.cash : NaN, lv = bs.dr < 50 ? Lv.m : bs.dr < 70 ? Lv.a : Lv.w;
    add(lv, `【资产负债】资产负债率 ${bs.dr.toFixed(0)}%(每 100 元资产有 ${bs.dr.toFixed(0)} 元是欠别人的)${Number.isFinite(bs.cr) ? `;流动比率 ${bs.cr.toFixed(2)}(${bs.cr >= 1.5 ? '短期还债很宽裕' : bs.cr >= 1 ? '短期够用' : '小于 1,短期偿债偏紧'})` : ''}${Number.isFinite(nd) ? `;现金 ${finFmt(bs.cash, 'm')} 对长期债务 ${finFmt(bs.debt, 'm')},${nd <= 0 ? '现金比债务多(净现金)' : '净负债 ' + finFmt(nd, 'm')}` : ''}。${bs.dr >= 70 ? '负债率偏高;也可能是大额回购、分红压低了股东权益造成的,要和现金流、现金一起看。' : ''}(截至 ${bs.end})`); }
  // 0 综合
  const sc = L.reduce((a, [lv]) => a + (lv[0] === '强劲' ? 2 : lv[0] === '稳健' ? 1 : lv[0] === '下滑' ? -2 : lv[0] === '偏弱' ? -1 : 0), 0), n = L.length;
  if (n >= 3) { const lv = sc >= n * 1.2 ? Lv.s : sc >= n * 0.5 ? Lv.m : sc >= 0 ? Lv.a : Lv.d; L.unshift([lv, `【一句话】按${Y ? '年度' : '季度'}数据,这家公司的财报整体${lv[0] === '强劲' ? '很强:增长、利润、现金流都在线' : lv[0] === '稳健' ? '稳健:没有明显短板' : lv[0] === '留意' ? '喜忧参半:有强项也有需要留意的地方' : '偏弱:多项指标在走弱'}。(只是对财报数字的客观归纳,不含估值和股价判断)`]); }
  return L;
}
function segHTML(sg) {
  if (!sg) return '<div class="muted small">正在读取收入构成…</div>';
  if (sg.error || !sg.views || !sg.views.length) return `<div class="muted small">${sg.error === 'no_cik' ? '' : '这家公司的年报没有按产品 / 分部 / 地区披露收入,或格式暂不支持。'}</div>`;
  const v = sg.views[Math.min(finAxis, sg.views.length - 1)], n = v.ends.length, tot = v.items.reduce((a, i) => a + i.vals[n - 1], 0);
  const rowH = v.items.map((i, k) => { const cur = i.vals[n - 1], pr = n > 1 ? i.vals[n - 2] : null, g = pr > 0 ? (cur / pr - 1) * 100 : NaN, sh = cur / tot * 100, psh = pr > 0 && n > 1 ? pr / v.items.reduce((a, x) => a + (x.vals[n - 2] || 0), 0) * 100 : NaN;
    return `<div class="segrow"><span class="segn">${esc(i.name)}</span><span class="segbar"><i style="width:${Math.max(1, sh).toFixed(1)}%"></i></span><span class="segs"><b>${sh.toFixed(1)}%</b> ${bigN(cur)}</span><span class="segg ${cls(g)}">${Number.isFinite(g) ? sgn(g, 1) + '%' : '--'}</span></div>`; }).join('');
  const rd = [], big = v.items[0], bsh = big.vals[n - 1] / tot * 100;
  rd.push(`最大的一块是「${esc(big.name)}」,占 ${bsh.toFixed(0)}%${bsh >= 50 ? '(依赖度较高)' : ''}。`);
  const gs = v.items.filter(i => n > 1 && i.vals[n - 2] > 0).map(i => ({ n: i.name, g: (i.vals[n - 1] / i.vals[n - 2] - 1) * 100, sh: i.vals[n - 1] / tot * 100 })).sort((a, b) => b.g - a.g);
  if (gs.length >= 2) { rd.push(`增长最快的是「${esc(gs[0].n)}」(${sgn(gs[0].g, 1)}%)${gs[gs.length - 1].g < 0 ? `;在下滑的是「${esc(gs[gs.length - 1].n)}」(${sgn(gs[gs.length - 1].g, 1)}%)` : ''}。`);
    const dr = gs.filter(x => x.sh >= 5 && x.g >= 20); if (dr.length && dr[0].n !== gs[0].n) rd.push(`「${esc(dr[0].n)}」也在快速增长(${sgn(dr[0].g, 1)}%)。`); }
  return `<div class="segtabs">${sg.views.map((x, k) => `<button data-seg="${k}" class="${k === finAxis ? 'on' : ''}">${esc(x.axis)}</button>`).join('')}</div>
    <div class="seghead muted small"><span>项目</span><span></span><span>占比 / 金额(财年末 ${esc(v.ends[n - 1])})</span><span>同比</span></div>${rowH}
    <p class="small segrd">${rd.join(' ')}</p>${v.overlap ? '<div class="muted small">注意:这几项之间可能有重叠,占比仅供参考。</div>' : ''}
    <div class="muted small">来源:${esc(sg.source)}(<a href="${esc(sg.doc)}" target="_blank" rel="noopener noreferrer">${esc(sg.filed)} 提交</a>)。名称按年报原文;没有中文对照的显示英文。</div>`;
}
function finHTML(f, sg) {
  if (!f) return '<div class="muted small">正在读取 SEC 财报…</div>';
  if (f.error) return `<div class="muted small">${{ no_cik: 'ETF / 指数没有公司财报', no_us_gaap: '这是外国公司,使用国际会计准则(20-F),暂不支持', no_contact: '后台还没设置 SEC_CONTACT', no_facts: 'SEC 没有这个代码的财报数据(例如部分信托型 ETF)', stale: '财报数据最新只到 ' + f.asof + ',太旧,所以不显示(原因见上方说明)', not_stock: '指数没有公司财报', too_short: '上市时间太短,财报不足 4 个季度', mock: '演示模式没有财报数据' }[f.error] || '暂无财报数据'}</div>`;
  const last = f.rows[f.rows.length - 1], ck = f.check, lv = ck && { ok: ['✅', '与 Yahoo 一致'], warn: ['⚠️', '与 Yahoo 有小差异'], bad: ['❌', '与 Yahoo 差异大,请以 SEC 原文为准'] }[ck.level];
  const rd = finRead(f, finMode);
  let h = `<div class="fintoggle"><button data-fm="Q" class="${finMode === 'Q' ? 'on' : ''}">季报(最近 4 季)</button><button data-fm="Y" class="${finMode === 'Y' ? 'on' : ''}">年报(最近 5 年)</button></div>
    <div class="fingrid">${FIN_METRICS.filter(m => FIN_SHOW.includes(m[0])).map(m => finChart(f, finMode, m)).join('')}</div>
    <h4 class="finh">财报解读 <span class="muted small">按${finMode === 'Y' ? '年度' : '季度'}数据,由代码按数字自动判断</span></h4>
    <ul class="finread">${rd.map(([lv_, t]) => `<li><span class="ftag ${lv_[1]}">${lv_[0]}</span>${esc(t)}</li>`).join('')}</ul>
    <h4 class="finh">收入从哪来 <span class="muted small">来自最新年报,看收入结构和增速</span></h4><div id="segbox">${segHTML(sg)}</div>
    <div class="muted small finfoot">来源:${esc(f.source)};最新一期 ${esc(f.asof)}(${esc(last.filed)} 公告)。季度里第四季或现金流数据由全年数减前三季推算。${lv ? `数据核对:${lv[0]} ${lv[1]}(核对 ${ck.n} 项,最大误差 ${ck.worst}%)。` : '数据核对:Yahoo 暂时没有可比数据。'}</div>`;
  return h;
}
// 「这家公司怎么样」:财报(SEC)+ 体检模型 + Yahoo 估值指标 的大白话四问(规则和测试见 fundread.js、tools/test_fundread.js)
const COMPX = {};
function paintFund(s) {
  const b = $('#fundbox'); if (!b || state.sel !== s || state.dt !== 'company') return;
  const f = finCache[s], h = healthCache[s]; if (!f) return;               // 财报还在加载:先不画
  if (f.error === 'stale') { b.innerHTML = fundReadHTML({ stale: true, asof: f.asof }); return; }
  const c = COMPX[s], q = Data.quote(s), wasOpen = [...b.querySelectorAll('details')].map(d => d.open);
  try { const r = fundRead({ fin: f, health: h && !h.error ? h : null, stats: c && c.extra && c.extra.stats, price: q && q.price }), why = fundReason(f, r); b.innerHTML = why ? fundReadHTML({ note: why }) : fundReadHTML(r); } catch (e) { b.innerHTML = ''; }       // 解读出任何错都不能影响页面的其他部分
  b.querySelectorAll('details').forEach((d, i) => { if (wasOpen[i]) d.open = true; });
}
function paintFin(s) {
  const box = $('#finbox'); if (!box || state.sel !== s) return;
  box.innerHTML = '<h3>财报趋势</h3>' + finHTML(finCache[s], segCache[s]); pfData(s);
  box.onclick = e => { const m = e.target.closest('[data-fm]'), g = e.target.closest('[data-seg]');
    if (m) { finMode = m.dataset.fm; try { localStorage.setItem('finMode', finMode); } catch { } paintFin(s); }
    if (g) { finAxis = +g.dataset.seg; paintFin(s); } };
  paintFund(s);
}
// ===== 公司简介(代码拼装:维基百科 / 年报业务描述 + 基本信息卡)=====
const aboutCache = {};
function aboutHTML(d, c, factsOnly) {
  if (!d || d.error) {                         // ETF 等:退回到原来的 Yahoo 简介
    const ab = c && c.about; if (!ab) return '';
    return `<h3>公司简介 <span class="muted small">${[ab.sector, ab.industry].filter(Boolean).map(esc).join(' · ')}</span></h3><p class="intro">${esc(ab.zh || ab.summary)}</p>`;
  }
  const f = d.facts || {}, kv = (l, v) => v ? `<div><span class="muted small">${l}</span><b>${esc(String(v))}</b></div>` : '';
  return `<h3>公司简介 <span class="muted small">${[f.sector, f.industry].filter(Boolean).map(esc).join(' · ')}</span></h3>
    ${factsOnly ? '' : d.text ? `<p class="intro">${esc(d.text)}</p>` : '<p class="muted">暂时没有找到这家公司的中文介绍。</p>'}
    <div class="kv aboutkv">${kv('总部', f.loc)}${kv('员工', f.emp ? f.emp.toLocaleString('en-US') + ' 人' : '')}${kv('首席执行官', f.ceo)}${f.web && /^https?:\/\//.test(f.web) ? `<div><span class="muted small">官网</span><b><a href="${esc(f.web)}" target="_blank" rel="noopener noreferrer">${esc(f.web.replace(/^https?:\/\/(www\.)?/, ''))}</a></b></div>` : ''}</div>
    ${factsOnly ? `<div class="muted small">基本信息来自 Yahoo,${esc(d.asof)} 取。</div>` : ''}${factsOnly ? '' : `<div class="muted small">来源:${d.url ? `<a href="${esc(d.url)}" target="_blank" rel="noopener noreferrer">${esc(d.src)}</a>(内容采用 CC BY-SA 协议,可能不是最新)` : esc(d.src)};基本信息来自 Yahoo,${esc(d.asof)} 取。深度解读(护城河、订单线索、风险)目前只有部分公司,在持续补充。</div>`}
    ${!factsOnly && d.orig ? `<details class="muted small"><summary>查看英文原文</summary><p>${esc(d.orig)}</p></details>` : ''}`;
}
async function fillAbout(s, c) {
  if (!Data.loadProfile || !$('#aboutbox')) return;
  const paint = () => { const b = $('#aboutbox'); if (b && state.sel === s && state.dt === 'company') b.innerHTML = aboutHTML(aboutCache[s], c, !!profileOf(s)); };
  if (aboutCache[s] === undefined) { try { aboutCache[s] = await Data.loadProfile(s); } catch { aboutCache[s] = { error: 'fail' }; } }
  paint();
}
// ===== 财务健康体检 / 质量分 / 风险分 / 内在价值 / 财报前预期波动 =====
const healthCache = {}, emCache = {};
const RATE = { good: ['良好', 'up'], ok: ['一般', ''], bad: ['偏弱', 'down'] };
function healthHTML(h, em) {
  if (h && h.error === 'stale') return `<div class="csec muted small">财务体检:财报数据最新只到 ${esc(h.asof)},太旧,所以不显示(避免用旧盈利配上今天的股价)。</div>`;
  if (!h || h.error) return '';
  let o = '';
  const cu = h.checkup, cnt = k => cu.filter(x => x.rate === k).length;
  o += `<div class="csec"><h3>财务健康体检 <span class="muted small">财年截至 ${esc(h.asof)} · 良好 ${cnt('good')} · 一般 ${cnt('ok')} · 偏弱 ${cnt('bad')}</span></h3>
    <table class="hc"><tbody>${cu.map(x => { const r = RATE[x.rate] || ['--', 'muted']; return `<tr><td class="hn">${esc(x.name)}</td><td class="r"><b>${esc(x.val)}</b></td><td><span class="ftag ${r[1]}">${r[0]}</span></td><td class="muted small">${esc(x.why)}</td></tr>`; }).join('')}</tbody></table>
    <div class="muted small">良好 / 一般 / 偏弱只表示相对常见经验区间,不是买卖结论;不同行业标准不同(银行、保险等没有毛利率这类指标)。数据:${esc(h.source)}。</div></div>`;
  const f = h.fscore, z = h.zscore;
  o += `<div class="csec"><h3>质量分与风险分</h3><div class="grid2">
    <div class="card"><div class="dh"><b>质量分 Piotroski F-Score</b>${f.of >= 5 ? `<span class="${f.score >= 7 ? 'up' : f.score >= 4 ? '' : 'down'}"><b style="font-size:20px">${f.score}</b> / ${f.of}${f.level ? ' · ' + f.level : ''}</span>` : '<span class="muted">数据不足</span>'}</div>
      <div class="muted small" style="margin-bottom:6px">9 条是/否检验,每满足一条加 1 分:7 分以上财务质量强,3 分以下偏弱。</div>
      ${f.checks.map(c => `<div class="small">${c.ok === null ? '<span class="muted">—</span>' : c.ok ? '<span class="up">✓</span>' : '<span class="down">✗</span>'} ${esc(c.name)} <span class="muted">· ${esc(c.why)}</span></div>`).join('')}</div>
    <div class="card"><div class="dh"><b>风险分 Altman Z 分数</b>${z.error ? '<span class="muted">不适用</span>' : `<span class="${z.zone === '安全区' ? 'up' : z.zone === '危险区' ? 'down' : ''}"><b style="font-size:20px">${z.z}</b> · ${z.zone}</span>`}</div>
      ${z.error ? `<div class="muted small">${esc(z.msg)}</div>` : `<div class="muted small" style="margin-bottom:6px">衡量未来两年陷入财务困境的风险:高于 2.6 安全,1.1 到 2.6 是灰色地带,低于 1.1 危险。</div>
      ${z.parts.map(p => `<div class="small">${esc(p[0])} <span class="muted">${p[1]}</span></div>`).join('')}`}</div></div></div>`;
  const d = h.dcf;
  o += `<div class="csec"><h3>内在价值区间 <span class="muted small">现金流折现模型,仅供学习,不是目标价</span></h3>`;
  if (d.error) o += `<div class="muted small">${esc(d.msg)}</div>`;
  else {
    const sc = d.scenarios;
    o += `<div class="kv">${sc.map(x => `<div><span class="muted small">${x.name}(增速 ${x.g}% · 折现率 ${x.r}%)</span><b>$${x.value}</b></div>`).join('')}<div><span class="muted small">当前股价</span><b>$${fmt(d.price)}</b>${d.ratio ? `<span class="small muted">是中性估值的 ${d.ratio} 倍</span>` : ''}</div></div>
    <div class="muted small" style="line-height:1.7">假设:起点自由现金流 ${bigN(d.base_fcf)}(最近一年为主,加近 3 年均值);未来 10 年增速从起始值线性降到 3%,之后永续增长 2.5%;起始增速取过去 5 年营收年均增速(${d.hist_growth}%,限制在 3%–25%),保守 / 中性 / 乐观分别取 50% / 75% / 100%。加上现金、减去有息负债,除以最新股数。<br><b>局限:</b>对增速很快或现金流波动大的公司会严重低估,对稳定成熟的公司更可靠;这是一个把假设摆出来的算术练习,改一个假设结果就大变,不能当作买卖依据。</div>`;
  }
  o += '</div>';
  if (em && em.msg && em.error !== 'no_options') o += `<div class="csec"><h3>财报前预期波动</h3><div class="muted small">${esc(em.msg)}</div></div>`;
  else if (em && !em.error) o += `<div class="csec"><h3>财报前预期波动 <span class="muted small">来自期权价格</span></h3><div class="kv"><div><span class="muted small">下次财报</span><b>${esc(em.earn)}</b>${em.estimate ? '<span class="small muted">(日期为预估)</span>' : ''}</div><div><span class="muted small">期权隐含波动(到 ${esc(em.expiry)} 到期)</span><b>±${em.pct}%</b></div><div><span class="muted small">平值跨式组合价格</span><b>$${em.straddle}</b><span class="small muted">行权价 ${em.strike}</span></div></div>
    <div class="muted small" style="line-height:1.7">算法:同时买入平值看涨和看跌期权的总价 ÷ 现价,大致就是市场预期到期前股价会波动的幅度(不分涨跌方向)。这个数字也包含了财报之前这 ${em.dte} 天的日常波动,所以会比纯财报当天的波动略大;盘后或休市时报价可能不准。</div></div>`;
  return o;
}
async function fillHealth(s) {
  const box = $('#hbox'); if (!box || !Data.loadHealth) return;
  const paint = () => { const b = $('#hbox'); if (b && state.sel === s && state.dt === 'company') b.innerHTML = healthHTML(healthCache[s], emCache[s]); paintFund(s); };
  if (healthCache[s] === undefined) { box.innerHTML = '<div class="csec muted small">体检数据加载中…</div>'; try { healthCache[s] = await Data.loadHealth(s); } catch { healthCache[s] = { error: 'fail' }; } }
  paint();
  if (healthCache[s] && !healthCache[s].error && emCache[s] === undefined) { try { emCache[s] = await Data.loadEM(s); } catch { emCache[s] = { error: 'fail' }; } paint(); }
}
async function fillFin(s) {
  paintFin(s);
  if (finCache[s] === undefined) {
    let f; try { f = await Data.loadFin(s); } catch { f = { error: 'fail' }; }
    finCache[s] = f; if (state.sel === s && state.dt === 'company') paintFin(s);
  }
  if (finCache[s] && !finCache[s].error && segCache[s] === undefined && Data.loadSeg) {
    let g; try { g = await Data.loadSeg(s); } catch { g = { error: 'fail' }; }
    segCache[s] = g; if (state.sel === s && state.dt === 'company') paintFin(s);
  }
}

let GEN = {}; fetch('profiles_gen.json').then(r => r.json()).then(j => { GEN = j || {}; }).catch(() => { });
const PROF_ALIAS = { GOOG: 'GOOGL', 'BRK-A': 'BRK-B', FOX: 'FOXA', NWS: 'NWSA' };       // 同一家公司的不同股份类别共用一份解读
const profileOf = s => { s = PROF_ALIAS[s] || s; return (typeof PROFILES !== 'undefined' && PROFILES[s]) || GEN[s] || null; };
function profileHTML(s) {
  const p = profileOf(s); if (!p) return '';
  return `<div class="csec"><h3>通俗解读 <span class="muted small">${esc(GRADE_TXT[p.grade] || '')} · ${esc(p.date || PROFILE_ASOF)}</span></h3>
    <p class="intro"><b>${esc(p.one)}</b></p><div id="pfdata"></div>
    <div class="pf"><div><span class="muted small">靠什么赚钱</span>${list(p.money)}</div>
    <div><span class="muted small">强在哪</span><p>${esc(p.strong)}</p></div>
    <div><span class="muted small">产业链位置 / 卡脖子</span><p>${esc(p.choke)}</p></div>
    <div><span class="muted small">订单线索(合同≠收入)</span><p>${esc(p.orders)}</p></div>
    <div><span class="muted small">主要风险</span>${list(p.risk)}</div>
    <div><span class="muted small">接下来盯什么</span><p>${esc(p.watch)}</p></div></div>
    <div class="muted small">${esc(p.note)}定性内容为一般性介绍;上方数字来自 SEC 财报,自动更新。</div></div>`;
}
function pfData(s) {                      // 通俗解读里的「关键数字」:全部来自 SEC 数据,不手写
  const box = $('#pfdata'), f = finCache[s]; if (!box || !f || f.error) return;
  const t = f.ttm, sg = segCache[s], v = sg && sg.views && sg.views[0], n = v ? v.ends.length : 0, tot = v ? v.items.reduce((a, i) => a + i.vals[n - 1], 0) : 0;
  const bs = f.rows[f.rows.length - 1], chip = (l, x, y) => `<div><span class="muted small">${l}</span><b>${x}</b>${Number.isFinite(y) ? `<span class="small ${cls(y)}">${sgn(y, 1)}%</span>` : ''}</div>`;
  box.innerHTML = `<div class="kv pfkv">${chip('近 12 个月营收', finFmt(t.rev, 'm'), t.rev_yoy)}${chip('净利润', finFmt(t.ni, 'm'), t.ni_yoy)}${chip('毛利率', finFmt(t.gm, 'p'))}${chip('自由现金流', finFmt(t.fcf, 'm'), t.fcf_yoy)}${Number.isFinite(bs.dr) ? chip('资产负债率', finFmt(bs.dr, 'p')) : ''}${v ? chip('最大业务', esc(v.items[0].name) + ' ' + (v.items[0].vals[n - 1] / tot * 100).toFixed(0) + '%') : ''}</div>`;
}
const list = a => `<ul class="clist">${(a || []).map(x => `<li>${esc(x)}</li>`).join('')}</ul>`;
let SHORTI = {}; fetch('short_interest.json').then(r => r.json()).then(j => { SHORTI = j || {}; }).catch(() => { });
// 做空趋势(FINRA 半月申报,由后台定时生成快照;没有快照的股票不显示这一栏)
function shortHTML(s) {
  const rows = SHORTI.symbols && SHORTI.symbols[s]; if (!rows || rows.length < 2) return '';
  const last = rows.slice(-6).reverse(), v = rows.map(r => r.pos), lo = Math.min(...v), hi = Math.max(...v), W = 220, H = 42;
  const pts = v.map((x, i) => `${(i / (v.length - 1) * W).toFixed(1)},${(H - 4 - (hi > lo ? (x - lo) / (hi - lo) : 0.5) * (H - 8)).toFixed(1)}`).join(' ');
  const spark = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-label="空头持仓趋势" style="display:block;margin:6px 0 10px"><polyline fill="none" stroke="currentColor" stroke-width="1.6" opacity=".7" points="${pts}"/></svg>`;
  const first = rows[0].pos, now = rows[rows.length - 1].pos, tr = first ? (now / first - 1) : null;
  return `<div class="csec"><h3>做空趋势 <span class="muted small">FINRA 半月申报,最新 ${esc(rows[rows.length - 1].d)}</span></h3>
    <div class="small">近 ${rows.length} 期空头持仓${Number.isFinite(tr) ? (tr >= 0 ? '增加 ' : '减少 ') + Math.abs(tr * 100).toFixed(1) + '%' : ''}(${bigN(first)} → ${bigN(now)} 股)</div>${spark}
    <table><thead><tr><th>申报日</th><th class="r">空头持仓</th><th class="r">较上期</th><th class="r">回补天数</th></tr></thead><tbody>${last.map(r => `<tr><td class="muted small">${esc(r.d)}</td><td class="r">${bigN(r.pos)}</td><td class="r">${Number.isFinite(r.chg) ? (r.chg >= 0 ? '+' : '') + (r.chg * 100).toFixed(1) + '%' : '--'}</td><td class="r">${Number.isFinite(r.dtc) ? fmt(r.dtc, 1) : '--'}</td></tr>`).join('')}</tbody></table>
    <div class="small muted" style="margin-top:6px">回补天数 = 空头持仓 ÷ 日均成交量。数据每半月更新,有约一周滞后;空头增加不等于会下跌。</div></div>`;
}
let ETFH = {}; fetch('etf_holdings.json').then(r => r.json()).then(j => { ETFH = j || {}; }).catch(() => { });
function etfHTML(s, c) {                      // ETF 前 15 大持仓:优先用 SEC 季度披露的完整持仓,没有就用 Yahoo 的前 10 大
  const f = ETFH[s]; let rows, note;
  if (f && f.top && f.top.length) { rows = f.top.slice(0, 15).map(x => ({ name: x.name, sym: x.ticker, pct: x.pct })); note = `来源:SEC N-PORT 基金持仓披露,数据截止 ${esc(f.asof)}(共 ${f.n} 项持仓;这类披露每季度更新一次,滞后约两个月,所以比例和最新有出入)`; }
  else if (c && c.etf && c.etf.length) { rows = c.etf.map(x => ({ name: x.name, sym: x.sym, pct: (x.pct || 0) * 100 })); note = '来源:Yahoo,只有前 10 大'; }
  else return '';
  const tot = rows.reduce((a, x) => a + (x.pct || 0), 0), mx = Math.max(...rows.map(x => x.pct || 0), 1);
  return `<div class="csec"><h3>前 ${rows.length} 大持仓 <span class="muted small">合计占 ${tot.toFixed(1)}%</span></h3><table><thead><tr><th>#</th><th>持仓</th><th class="r">占比</th><th></th></tr></thead><tbody>${rows.map((x, i) => `<tr><td class="muted">${i + 1}</td><td>${x.sym ? `<span class="sym" data-go="${esc(x.sym)}">${esc(x.sym)}</span> ` : ''}<span class="${x.sym ? 'muted small' : ''}">${esc(x.name || '')}</span></td><td class="r">${(x.pct || 0).toFixed(2)}%</td><td style="width:34%"><div style="height:6px;border-radius:3px;background:var(--accent);opacity:.7;width:${((x.pct || 0) / mx * 100).toFixed(0)}%"></div></td></tr>`).join('')}</tbody></table><div class="muted small">${note}</div></div>`;
}
function companyHTML(s, c) {
  const k = COMPANIES[s], p = (c && c.profile) || {}, q = Data.quote(s);
  const meta = [p.finnhubIndustry, p.exchange, p.ipo ? '上市 ' + p.ipo : '', p.country].filter(Boolean).map(esc).join(' · ');
  const web = /^https?:\/\//.test(p.weburl || '') ? ` · <a href="${p.weburl}" target="_blank" rel="noopener noreferrer">官网</a>` : '';
  const peers = (k && k.comp) || (c && c.peers ? c.peers.filter(x => x !== s).slice(0, 8) : []);
  const chips = peers.map(x => /^[A-Z.]{1,6}$/.test(x) ? `<button class="chip" data-go="${x}">${x}</button>` : `<span class="chip plain">${esc(x)}</span>`).join('');
  const note = c && c.error ? '暂无数据' : '';
  let h = `<div class="csec"><h3>${esc(k ? k.n : q.name)} <span class="muted small">${meta}${web}</span></h3>${k ? `<p class="intro">${esc(k.intro)}</p>` : c && c.about ? '' : '<p class="muted">暂无这家公司的详细分析</p>'}</div>`;
  h += profileHTML(s) + etfHTML(s, c);
  if (!isIdx(s)) h += '<div class="csec" id="fundbox"></div>';
  if (k) h += `<div class="csec"><h3>主营业务</h3>${list(k.segs)}</div>`;
  else if (!isIdx(s)) h +='<div class="csec" id="aboutbox"><h3>公司简介</h3><div class="muted small">加载中…</div></div>';
  h += `<div class="csec"><h3>分析师评级</h3>${note && !(c && c.rec) ? `<div class="muted small">${note}</div>` : recHTML(c)}</div>`;
  if (c && c.target) h += `<div class="csec"><h3>分析师目标价</h3>${targetHTML(c)}</div>`;      // 没数据(如 ETF)就不显示这一栏
  if (c && Array.isArray(c.grades) && c.grades.length) h += `<div class="csec"><h3>最近机构评级变动</h3>${gradesHTML(c)}</div>`;
  if (peers.length) h += `<div class="csec"><h3>竞争对手</h3><div class="chips">${chips}</div></div>`;
  if (!isIdx(s)) h += '<div class="csec" id="finbox"></div><div id="hbox"></div>';
  h += extraHTML(c);
  if (!isIdx(s)) h += shortHTML(s);
  if (!k && backlogHTML(c)) h += `<div class="csec"><h3>在手订单</h3>${backlogHTML(c)}</div>`;
  if (k) {
    h += `<div class="csec"><h3>竞争优势</h3>${list(k.adv)}</div>
      <div class="csec"><h3>护城河</h3><div class="tags">${k.moat.tags.map(t => `<span class="mtag">${esc(t)}</span>`).join('')}</div><p>${esc(k.moat.text)}</p></div>
      <div class="csec"><h3>领先领域</h3>${list(k.lead)}</div>
      <div class="csec"><h3>未来订单 / 需求能见度</h3>${backlogHTML(c)}<p>${esc(k.orders)}</p></div>
      <div class="csec"><h3>主要风险</h3>${list(k.risks)}</div>`;
  }
  h += `<div class="small cfoot">${k ? `分析内容撰写于 ${COMPANY_ASOF},可能已过时,订单等数字以最新财报为准。` : ''}</div>`;
  return h;
}
async function renderCompany() {
  const s = state.sel, box = $('#dcompany'); if (!box) return;
  box.innerHTML = companyHTML(s, null); fillFin(s); fillHealth(s); fillAbout(s); fillAbout(s);
  let c; try { c = await Data.loadCompany(s); } catch { c = { error: 'fail' }; }
  COMPX[s] = c;
  if (state.sel === s && state.dt === 'company' && $('#dcompany')) { $('#dcompany').innerHTML = companyHTML(s, c); fillFin(s); fillHealth(s); fillAbout(s, c); paintFund(s); }
}
function loadStats(s) { if (Data.loadDetail) Data.loadDetail(s).then(() => { if (state.sel === s && state.tab === 'watch' && $('#dhead')) $('#dhead').innerHTML = headHTML(s); fillChartRead(s); }).catch(() => { }); }
function newsHTML(list, sym) {
  if (!Array.isArray(list)) return `<li class="muted">${list.error}</li>`;
  if (!list.length) return '<li class="muted">暂无新闻</li>';
  return list.map(n => `<li><span class="tag ${n.hot ? 'hot' : ''}">${n.hot ? '重要' : n.src}</span><div>${/^https?:\/\//.test(n.url || '') ? `<a href="${n.url}" target="_blank" rel="noopener noreferrer" style="color:inherit">${esc(n.title)}</a>` : esc(n.title)}<div class="muted small">${esc(n.src)} · ${n.minsAgo < 60 ? n.minsAgo + ' 分钟前' : Math.round(n.minsAgo / 60) + ' 小时前'}</div>${newsTagsHTML(newsRead(n.title, { sym }), sym)}</div></li>`).join('') + '<li class="muted small newsnote">标签由程序按标题里的关键词判断,粗略,可能不准,不是预测;只有标题里有明确用词时才标「利好 / 利空」。</li>';
}
const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ===== 底部工具栏(仿 Moomoo):日K 周K 月K 季K 年K [1分▾]  ...  蜡烛 缩放 指标 =====
const IND_ITEMS = [['ma0', 'MA5', MA_DEF[0][1]], ['ma1', 'MA10', MA_DEF[1][1]], ['ma2', 'MA20', MA_DEF[2][1]], ['ma3', 'MA50', MA_DEF[3][1]], ['ma4', 'MA100', MA_DEF[4][1]], ['ma5', 'MA200', MA_DEF[5][1]], ['boll', 'BOLL(20,2)'], ['chip', '筹码分布(估算)'], ['sr', '支撑 / 压力(参考)'], ['trend', '趋势线(参考)'], ['pat', '形态识别(参考)']];
const SUB_ITEMS = [['vol', '成交量'], ['macd', 'MACD(12,26,9)'], ['rsi', 'RSI(6,12,24)'], ['sig', '信号提示(放量 / 金叉死叉 / 背离)']];
const isMA = k => /^ma\d$/.test(k);     // 均线键名 ma0..ma5(注意 macd 不是均线)
const indOn = k => isMA(k) ? state.ind.ma[+k.slice(2)] : state.ind[k];
const PRESETS = {
  lite: ['简洁', { ma: [0, 0, 1, 1, 0, 0], boll: 0, chip: 0, vol: 1, macd: 0, rsi: 0, sr: 1, trend: 0, pat: 0, sig: 0 }],
  tech: ['技术派', { ma: [1, 1, 1, 1, 0, 0], boll: 0, chip: 1, vol: 1, macd: 1, rsi: 1, sr: 1, trend: 1, pat: 1, sig: 1 }],
  full: ['全部', { ma: [1, 1, 1, 1, 1, 1], boll: 1, chip: 1, vol: 1, macd: 1, rsi: 1, sr: 1, trend: 1, pat: 1, sig: 1 }]
};
const presetOf = () => Object.keys(PRESETS).find(k => { const p = PRESETS[k][1]; return JSON.stringify(p.ma) === JSON.stringify(state.ind.ma) && Object.keys(p).every(x => x === 'ma' || !!p[x] === !!state.ind[x]); }) || '';
function applyPreset(k) {      // 一键切换指标组合;之后你在「指标」菜单里仍可逐项增减
  const p = PRESETS[k]; if (!p) return;
  state.ind = { ...state.ind, ...JSON.parse(JSON.stringify(p[1])) }; store.set('ind2', state.ind);
  renderToolbar(); if (V) { layout(); paint(); }
}
function renderToolbar() {
  const p = state.period, po = presetOf(), chk = ([k, n, c]) => `<label ${c ? `style="color:${c}"` : ''}><input type="checkbox" data-ind="${k}" ${indOn(k) ? 'checked' : ''}>${n}</label>`;
  $('#tb').innerHTML = `<div class="tl"><span class="seg" role="group" aria-label="图表预设">${Object.entries(PRESETS).map(([k, [n]]) => `<button class="tb pre ${po === k ? 'on' : ''}" data-act="preset" data-v="${k}">${n}</button>`).join('')}</span><span class="tsep"></span>${Object.entries(PERIODS).map(([k, n]) => `<button class="tb ${p === k ? 'on' : ''}" data-p="${k}">${n}</button>`).join('')}
    <span class="pwrap"><button class="tb ${isIntra(p) ? 'on' : ''}" data-act="minmenu">${MINUTES[state.minute]} ▾</button>
      <div class="pop hidden" id="popMin">${Object.entries(MINUTES).map(([k, n]) => `<button data-p="${k}" class="${p === k ? 'on' : ''}">${n}</button>`).join('')}</div></span></div>
    <div class="tr"><button class="tb" data-act="type" title="切换蜡烛图 / 折线图">${state.type === 'candle' ? '蜡烛图' : '折线图'}</button>
      <button class="tb ic" data-act="zout" title="缩小">−</button><button class="tb ic" data-act="zin" title="放大">＋</button><button class="tb ic" data-act="reset" title="复位到最新">⟲</button>
      <span class="pwrap"><button class="tb" id="dwBtn" data-act="drawmenu">画图 ▾</button>
        <div class="pop right hidden" id="popDraw"></div></span>
      <span class="pwrap"><button class="tb" data-act="indmenu">指标</button>
        <div class="pop right hidden" id="popInd"><div class="pt">主图</div>${IND_ITEMS.map(chk).join('')}<div class="pt">副图</div>${SUB_ITEMS.map(chk).join('')}</div></span></div>`;
  dwTools();
}
function syncChecks() { document.querySelectorAll('#popInd input[data-ind]').forEach(i => i.checked = !!indOn(i.dataset.ind)); }
function closePops() { document.querySelectorAll('.pop').forEach(p => p.classList.add('hidden')); }
function setPeriod(p) {
  closePops(); if (p === state.period) return;
  state.period = p; store.set('period', p);
  if (isIntra(p)) { state.minute = p; store.set('minute', p); }
  state.hover = -1; renderToolbar(); loadChart(true);
}
$('#detail').addEventListener('click', e => {
  const dt = e.target.closest('[data-dt]'); if (dt) return showDT(dt.dataset.dt);
  const t = e.target.closest('[data-p],[data-act]'); if (!t) return;
  if (t.dataset.act === 'addwatch') { if (!state.watch.includes(state.sel)) { state.watch.push(state.sel); store.set('watch', state.watch); } $('#dhead').innerHTML = headHTML(state.sel); renderWatch(); return; }
  if (t.dataset.act === 'preset') return applyPreset(t.dataset.v);
  if (t.dataset.p) return setPeriod(t.dataset.p);
  const a = t.dataset.act, pop = t.parentElement.querySelector('.pop');
  if (a === 'minmenu' || a === 'indmenu' || a === 'drawmenu') { const was = pop.classList.contains('hidden'); closePops(); pop.classList.toggle('hidden', !was); e.stopPropagation(); return; }
  if (a === 'stats') { store.set('statsOpen', !store.get('statsOpen', true)); $('#dhead').innerHTML = headHTML(state.sel); return; }
  closePops(); if (!V) return;
  if (a === 'type') { state.type = state.type === 'candle' ? 'line' : 'candle'; store.set('ctype', state.type); renderToolbar(); }
  else if (a === 'zin') zoomAt(1 / 1.3, V.L.W / 2);
  else if (a === 'zout') zoomAt(1.3, V.L.W / 2);
  else if (a === 'reset') resetView();
  paint();
});
$('#detail').addEventListener('change', e => {
  const k = e.target.dataset.ind; if (!k) return;
  if (isMA(k)) state.ind.ma[+k.slice(2)] = e.target.checked ? 1 : 0; else state.ind[k] = e.target.checked ? 1 : 0;
  store.set('ind2', state.ind); document.querySelectorAll('#tb .pre').forEach(b => b.classList.toggle('on', b.dataset.v === presetOf())); if (V) { layout(); paint(); }
});
document.addEventListener('click', e => { if (!e.target.closest('.pwrap')) closePops(); });

// ===== 图表:数据、视图(缩放/拖动)、布局 =====
let V = null;                                    // 当前图表数据与布局
const view = { start: 0, count: 100 };           // 可见窗口:第 start 根K线开始,共 count 根(可为小数,左右允许留白)
const ptr = { map: new Map(), drag: null, pinch: null, mx: -1, my: -1, moved: false };
const PL = 4, PR = 58;                           // 绘图区左右边距(右侧放价格轴)

// ===== 副图信号:放量、MACD 金叉死叉、RSI / MACD 顶底背离 =====
const SIG = { surge: 2.0, surgeDays: 20, pivotW: 5, gapMin: 8, gapMax: 80 };
function pivotsOf(c, w) {   // 波段高低点:左右各 w 根都不比它更极端(右侧确认后才成立,不使用未来数据)
  const lows = [], highs = [];
  for (let i = w; i < c.length - w; i++) {
    let lo = true, hi = true;
    for (let k = i - w; k <= i + w; k++) { if (c[k] < c[i]) lo = false; if (c[k] > c[i]) hi = false; }
    if (lo && (!lows.length || i - lows[lows.length - 1] > 1)) lows.push(i);
    if (hi && (!highs.length || i - highs[highs.length - 1] > 1)) highs.push(i);
  }
  return { lows, highs };
}
function divergences(c, ind, name, piv, zoneLow, zoneHigh, minDiff) {
  const out = [];
  for (let q = 1; q < piv.lows.length; q++) {   // 底背离:价格创新低,指标没有创新低(且前一个低点处于偏弱区域)
    const a = piv.lows[q - 1], b = piv.lows[q], gap = b - a; if (gap < SIG.gapMin || gap > SIG.gapMax || ind[a] == null || ind[b] == null) continue;
    if (c[b] < c[a] * .999 && ind[b] > ind[a] + minDiff(ind[a]) && zoneLow(ind[a])) out.push({ type: 'bull', a, b, name });
  }
  for (let q = 1; q < piv.highs.length; q++) {   // 顶背离:价格创新高,指标没有创新高
    const a = piv.highs[q - 1], b = piv.highs[q], gap = b - a; if (gap < SIG.gapMin || gap > SIG.gapMax || ind[a] == null || ind[b] == null) continue;
    if (c[b] > c[a] * 1.001 && ind[b] < ind[a] - minDiff(ind[a]) && zoneHigh(ind[a])) out.push({ type: 'bear', a, b, name });
  }
  return out;
}
function signals(B, r12, mc) {
  const n = B.length, c = B.map(b => b.c), surge = new Array(n).fill(false), cross = new Array(n).fill(0);
  const pre = [0]; for (let i = 0; i < n; i++) pre.push(pre[i] + (B[i].v || 0));
  for (let i = SIG.surgeDays; i < n; i++) { const avg = (pre[i] - pre[i - SIG.surgeDays]) / SIG.surgeDays; if (avg > 0 && B[i].v >= SIG.surge * avg) surge[i] = true; }
  for (let i = 35; i < n; i++) {   // 前 35 根 EMA 还没稳定,不判断
    const d0 = mc.dif[i - 1] - mc.dea[i - 1], d1 = mc.dif[i] - mc.dea[i];
    if (d0 <= 0 && d1 > 0) cross[i] = 1; else if (d0 >= 0 && d1 < 0) cross[i] = -1;
  }
  const piv = pivotsOf(c, SIG.pivotW);
  const div = [...divergences(c, mc.dif, 'macd', piv, v => v < 0, v => v > 0, v => Math.abs(v) * .1), ...divergences(c, r12, 'rsi', piv, v => v <= 50, v => v >= 50, () => 1.5)];
  return { surge, cross, div };
}
function prepare() {
  const bars = Data.bars(state.sel, state.period).bars.slice();
  if (!isIntra(state.period) && bars.length) {   // 日K及以上:用最新报价实时更新最后一根
    const q = Data.quote(state.sel);
    if (Number.isFinite(q.price)) { const b = { ...bars[bars.length - 1] }; b.c = q.price; b.h = Math.max(b.h, q.price); b.l = Math.min(b.l, q.price); bars[bars.length - 1] = b; }
  }
  const c = bars.map(b => b.c);
  const rs = [rsi(c, 6), rsi(c, 12), rsi(c, 24)], mc = macd(c);
  return { bars, ma: MA_DEF.map(([k]) => sma(c, k)), boll: boll(c), rsi: rs, macd: mc, sig: signals(bars, rs[1], mc) };
}
async function loadChart(reset) {
  const s = state.sel, p = state.period, ld = $('#cload'), same = () => state.sel === s && state.period === p && state.tab === 'watch';
  if (ld) { ld.style.display = 'block'; ld.textContent = '图表加载中…'; }
  try { await Data.loadBars(s, p); } catch { if (same() && ld) ld.textContent = '图表数据加载失败,稍后会自动重试'; return; }
  if (!same()) return;
  const R = Data.bars(s, p);
  if (!R || !R.bars.length) { if (ld) ld.textContent = '暂无数据'; V = null; return; }
  V = prepare(); if (reset) resetView(); ld.style.display = 'none'; layout(); if (reset) animateReveal(); else paint();
}
const calm = () => window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
function animateReveal() {   // 曲线从左到右"画"出来
  const tok = V; if (!tok) return; if (calm()) { paint(); return; }
  const t0 = performance.now(), dur = 900; tok.reveal = 0; paint();
  (function f(t) { if (V !== tok) return; const k = Math.min(1, (t - t0) / dur); tok.reveal = 1 - Math.pow(1 - k, 3); paint(); if (k < 1) requestAnimationFrame(f); })(t0);
}
let lastShown = null;
function countUp(el, to, dec) {   // 价格数字滚动到新价格
  if (!el || !Number.isFinite(to)) return; const from = Number.isFinite(lastShown) ? lastShown : to; lastShown = to;
  if (calm() || from === to) return; const t0 = performance.now(), dur = 650;
  (function f(t) { const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3); el.textContent = fmt(from + (to - from) * e, dec); if (k < 1 && el.isConnected) requestAnimationFrame(f); })(t0);
}
function resetView() {
  const n = V.bars.length, c0 = Math.min(DEF_COUNT[state.period], n), pad = Math.max(2, Math.round(c0 * .05));
  view.count = c0 + pad; view.start = n - c0; clampView();
}
function clampView() {
  const n = V.bars.length; view.count = Math.max(12, Math.min(Math.max(30, n * 1.15), view.count));
  view.start = Math.max(-view.count * .25, Math.min(n - view.count * .65, view.start));
}
const plotW = () => V.L.W - PL - PR;
function zoomAt(f, mx) {
  const pw = plotW(), a = view.start + (mx - PL) / pw * view.count, n = V.bars.length;
  view.count = Math.max(12, Math.min(Math.max(30, n * 1.15), view.count * f));
  view.start = a - (mx - PL) / pw * view.count; clampView();
}
const idxAt = x => Math.max(0, Math.min(V.bars.length - 1, Math.round(view.start + (x - PL) / (plotW() / view.count) - .5)));
// 数据刷新后保持用户当前看的位置:停在最新处就继续跟随最新,否则按时间对齐
function rebase(oldB, newB) {
  if (!oldB.length || !newB.length) return;
  if (view.start + view.count >= oldB.length - .5) { view.start += newB.length - oldB.length; return; }
  const k = Math.max(0, Math.min(oldB.length - 1, Math.round(view.start))), idx = newB.findIndex(b => b.t === oldB[k].t);
  if (idx >= 0) view.start += idx - k;
}
function refreshChart() {
  if (!V) return; const L = V.L; V = prepare(); V.L = L; V.hasVol = V.bars.some(b => b.v > 0); clampView(); paint();   // hasVol 必须补上,否则每次自动刷新后筹码分布会消失
}
function drawCharts() { if (V) { layout(); paint(); } }   // 窗口大小变化时重排

function layout() {
  const cv = $('#cv'); if (!cv || !V) return;
  const W = cv.parentElement.clientWidth, dpr = window.devicePixelRatio || 1, mob = W < 520, I = state.ind, anyMA = I.ma.some(x => x);
  const maN = I.ma.filter(x => x).length, lines = (anyMA ? (mob ? Math.ceil(maN / 3) : 1) : 0) + (I.boll ? (mob ? 2 : 1) : 0), panels = [{ id: 'price', h: mob ? 260 : 340, head: 6 + lines * 16 }];
  V.hasVol = V.bars.some(b => b.v > 0);
  [['vol', I.vol && V.hasVol], ['macd', I.macd], ['rsi', I.rsi]].forEach(([id, on]) => on && panels.push({ id, h: mob ? 80 : 96, head: 20 }));
  let y = 0; panels.forEach(p => { p.y = y; y += p.h; });
  const H = y + 22;
  cv.width = W * dpr; cv.height = H * dpr; cv.style.width = W + 'px'; cv.style.height = H + 'px';
  V.L = { W, H, panels, dpr };
}
const decOf = v => v < 1 ? 4 : v < 20 ? 3 : 2;
const fmtT = t => { const p = state.period; return isIntra(p) ? t.slice(5) : (p === 'M' || p === 'Q') ? t.slice(0, 7) : p === 'Y' ? t.slice(0, 4) : t; };
function segs(ctx, parts, x, y, maxW, lh) {
  let cx = x, cy = y, lines = 1; ctx.textAlign = 'left';
  for (const [t, c] of parts) {
    const w = ctx.measureText(t).width + 9;
    if (cx + w > maxW && cx > x) { cx = x; cy += lh; lines++; }
    ctx.fillStyle = c; ctx.fillText(t, cx, cy); cx += w;
  }
  return lines;
}


// ===== 参考支撑 / 压力位 与 趋势线(纯K线 + 筹码分布推算,仅作参考,不构成预测)=====
function srCalc(B, i1) {
  const a = Math.max(0, i1 - 250), W = B.slice(a, i1 + 1), nW = W.length;
  if (nW < 40) return { lv: [], tl: [] };
  const price = W[nW - 1].c, bins = 80, lo = Math.min(...W.map(b => b.l)), hi = Math.max(...W.map(b => b.h)), step = (hi - lo) / bins || 1, arr = new Array(bins).fill(0);
  W.forEach((b, i) => { const w = Math.pow(.995, nW - 1 - i), x = Math.floor((b.l - lo) / step), z = Math.min(bins - 1, Math.floor((b.h - lo) / step)), c = z - x + 1; for (let k = x; k <= z; k++) arr[k] += b.v * w / c; });
  const sm = arr.map((_, i) => (arr[Math.max(0, i - 1)] + arr[i] + arr[Math.min(bins - 1, i + 1)]) / 3), mx = Math.max(...sm) || 1, cand = [];
  for (let i = 1; i < bins - 1; i++) if (sm[i] > 0 && sm[i] >= sm[i - 1] && sm[i] >= sm[i + 1] && sm[i] > .18 * mx) cand.push({ p: lo + (i + .5) * step, s: sm[i] / mx, src: '筹码' });
  const K = 5, pl = [], ph = [], tl3 = [], th3 = [];   // 波段低点 / 高点:左右各 5 根都不比它更极端(趋势线另用更灵敏的 3 根)
  for (let i = K; i < nW - K; i++) {
    let isL = true, isH = true;
    for (let j = i - K; j <= i + K; j++) { if (W[j].l < W[i].l) isL = false; if (W[j].h > W[i].h) isH = false; }
    if (isL) { pl.push(i); cand.push({ p: W[i].l, s: .5, src: '低点' }); }
    if (isH) { ph.push(i); cand.push({ p: W[i].h, s: .5, src: '高点' }); }
  }
  for (let i = 3; i < nW - 3; i++) {
    let isL = true, isH = true;
    for (let j = i - 3; j <= i + 3; j++) { if (W[j].l < W[i].l) isL = false; if (W[j].h > W[i].h) isH = false; }
    if (isL) tl3.push(i); if (isH) th3.push(i);
  }
  cand.sort((x, y) => x.p - y.p); const m = [];
  for (const c of cand) {   // 1% 以内合并,重复出现 = 更强
    const t = m[m.length - 1];
    if (t && Math.abs(c.p - t.p) / t.p < .01) { t.p = (t.p * t.n + c.p) / (t.n + 1); t.s += c.s; t.n++; if (!t.src.includes(c.src)) t.src += '+' + c.src; } else m.push({ ...c, n: 1 });
  }
  // 趋势线:过两个波段低点(上升支撑线)或两个波段高点(下降压力线),中间不能被价格穿破,触碰点越多越强
  const trend = (piv, low) => {
    const wick = i => Math.log(low ? W[i].l : W[i].h), clo = i => Math.log(W[i].c), ps = piv.slice(-10); let best = null;
    for (let x = 0; x < ps.length; x++) for (let y = x + 1; y < ps.length; y++) {
      const p = ps[x], q = ps[y]; if (q - p < 10) continue;
      const yp = wick(p), yq = wick(q); if (low ? yq <= yp : yq >= yp) continue;   // 上升支撑线 / 下降压力线
      const slope = (yq - yp) / (q - p); let ok = true, touches = 0;
      for (let j = p; j < nW; j++) { const lv = yp + slope * (j - p), d = low ? clo(j) - lv : lv - clo(j); if (d < -.01) { ok = false; break; } }   // 收盘价不能明显穿破
      if (!ok) continue;
      for (const r of ps) if (r !== p && r !== q && Math.abs(wick(r) - (yp + slope * (r - p))) < .012) touches++;
      const score = touches * 2 + (q - p) / 40 + q / nW * 2;
      if (!best || score > best.score) {
        let off = 0; for (let j = p; j < nW; j++) { const lv = yp + slope * (j - p), d = low ? Math.log(W[j].h) - lv : lv - Math.log(W[j].l); if (d > off) off = d; }
        best = { low, p: p + a, q: q + a, yp, slope, touches: touches + 2, score, off };
      }
    }
    return best;
  };
  return { all: m.map(x => ({ ...x, kind: x.p < price ? 'sup' : 'res' })), price, tl: [trend(tl3, true), trend(th3, false)].filter(Boolean) };
}
function drawSR(ctx, { X, Y, top, bot, W, PL, PR, i1, ext, I, lo, hi }) {
  const key = state.sel + '|' + state.period + '|' + V.bars.length + '|' + i1;
  if (!V._sr || V._sr.key !== key) V._sr = { key, val: srCalc(V.bars, i1) };
  const R = V._sr.val, dots = s => s >= 1.8 ? '●●●' : s >= 1.2 ? '●●' : '●', dec = decOf(V.bars[i1].c);
  ctx.font = '11px -apple-system,"PingFang SC",sans-serif'; ctx.textBaseline = 'middle';
  if (I.sr) {
    const pr = R.price, vis = R.all.filter(l => (l.kind === 'sup' ? l.p < pr * .995 : l.p > pr * 1.005) && l.s >= .45 && l.p >= lo && l.p <= hi);
    const top5 = k => vis.filter(l => l.kind === k).sort((a, b) => b.s - a.s).slice(0, 5);   // 每侧最多 5 条:当前可见价格范围内最强的
    const chosen = [...top5('sup'), ...top5('res')], labeled = new Set([...chosen].sort((a, b) => b.s - a.s).slice(0, 3));   // 只给最强的 3 条标文字,避免挤成一团
    let lastY = -99;
    chosen.sort((a, b) => b.p - a.p).forEach(l => {
      const y = Y(l.p); if (y < top || y > bot) return;
      const col = l.kind === 'sup' ? UP : DOWN, al = Math.min(.7, .22 + l.s * .13);
      ctx.save(); ctx.strokeStyle = col; ctx.globalAlpha = al; ctx.setLineDash([6, 4]); ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(PL, y); ctx.lineTo(W - PR, y); ctx.stroke(); ctx.restore();
      if (labeled.has(l) && Math.abs(y - lastY) > 13) { ctx.font = '10.5px -apple-system,"PingFang SC",sans-serif'; ctx.fillStyle = col; ctx.globalAlpha = .95; ctx.textAlign = 'left'; ctx.fillText(`${l.kind === 'sup' ? '支撑' : '压力'} ${fmt(l.p, dec)} ${dots(l.s)} ${l.src.replace(/筹码/g, '筹').replace(/低点/g, '低').replace(/高点/g, '高')}`, PL + 8, y - 7); ctx.globalAlpha = 1; lastY = y; }
    });
  }
  if (I.trend) R.tl.forEach(t => {
    const at = i => Math.exp(t.yp + t.slope * (i - t.p)), end = i1 + ext, col = t.low ? UP : DOWN;
    ctx.save(); ctx.strokeStyle = col; ctx.lineWidth = 1.4; ctx.globalAlpha = .9; ctx.beginPath(); ctx.moveTo(X(t.p), Y(at(t.p))); ctx.lineTo(X(end), Y(at(end))); ctx.stroke();
    ctx.fillStyle = col; [t.p, t.q].forEach(i => { ctx.beginPath(); ctx.arc(X(i), Y(at(i)), 3, 0, 7); ctx.fill(); });
    ctx.restore();
    const ly = Y(at(i1)); if (ly > top && ly < bot) { ctx.fillStyle = col; ctx.textAlign = 'right'; ctx.fillText(`${t.low ? '上升趋势线' : '下降趋势线'} · ${t.touches}点`, W - PR - 8, ly + (t.low ? 12 : -12)); }
  });
  ctx.setLineDash([]);
}

function paint() {
  const cv = $('#cv'); if (!cv || !V || !V.L) return;
  const { W, H, panels, dpr } = V.L, ctx = cv.getContext('2d'), I = state.ind, B = V.bars, n = B.length;
  const pw = W - PL - PR, cnt = view.count, bw = pw / cnt, st = view.start, X = i => PL + (i - st + .5) * bw;
  const i0 = Math.max(0, Math.floor(st)), i1 = Math.min(n - 1, Math.ceil(st + cnt) - 1);
  const hv = state.hover >= 0 ? Math.min(n - 1, state.hover) : -1, ref = hv >= 0 ? hv : Math.max(0, i1);
  const axisX = W - PR + 5;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  const revealing = V.reveal != null && V.reveal < 1; if (revealing) { ctx.save(); ctx.beginPath(); ctx.rect(0, 0, W * V.reveal, H); ctx.clip(); }
  ctx.font = '11px -apple-system,"PingFang SC",sans-serif'; ctx.textBaseline = 'middle';
  V.hits = [];
  const dash = (x0, y0, x1, y1, col, d = [3, 4]) => { ctx.strokeStyle = col; ctx.setLineDash(d); ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke(); ctx.setLineDash([]); };
  const clipPlot = (top, bot) => { ctx.save(); ctx.beginPath(); ctx.rect(PL, top, pw, bot - top); ctx.clip(); };
  const poly = (arr, Y, col, lw = 1.2) => {
    ctx.strokeStyle = col; ctx.lineWidth = lw; ctx.beginPath(); let on = false;
    for (let i = Math.max(0, i0 - 1); i <= Math.min(n - 1, i1 + 1); i++) { const v = arr[i]; if (v == null) { on = false; continue; } on ? ctx.lineTo(X(i), Y(v)) : (ctx.moveTo(X(i), Y(v)), on = true); }
    ctx.stroke(); ctx.lineWidth = 1;
  };
  const axisLabel = (txt, y, bg, fg = '#fff') => { ctx.font = '11px sans-serif'; const w = ctx.measureText(txt).width + 8; ctx.fillStyle = bg; ctx.fillRect(W - PR + 1, y - 8, w, 16); ctx.fillStyle = fg; ctx.textAlign = 'left'; ctx.fillText(txt, W - PR + 5, y); };

  const divLines = (list, arr, Y) => list.forEach(d => { if (d.b < i0 - 1 || d.a > i1 + 1) return; ctx.strokeStyle = d.type === 'bull' ? UP : DOWN; ctx.lineWidth = 1.3; ctx.setLineDash([4, 3]); ctx.beginPath(); ctx.moveTo(X(d.a), Y(arr[d.a])); ctx.lineTo(X(d.b), Y(arr[d.b])); ctx.stroke(); ctx.setLineDash([]); ctx.lineWidth = 1; });
  const divLabels = (list, arr, Y, top, bot) => { let lx = -99; list.forEach(d => { if (d.b < i0 || d.b > i1) return; const x = X(d.b), bull = d.type === 'bull'; if (Math.abs(x - lx) < 44) return; lx = x; const y = Math.max(top + 10, Math.min(bot - 8, Y(arr[d.b]) + (bull ? 13 : -13))); ctx.fillStyle = bull ? UP : DOWN; ctx.fillText(bull ? '底背离' : '顶背离', x, y); }); };

  panels.forEach(p => {
    const top = p.y + p.head, bot = p.y + p.h - 4;
    ctx.strokeStyle = C.line; ctx.beginPath(); ctx.moveTo(0, p.y + .5); ctx.lineTo(W, p.y + .5); ctx.stroke();
    let Y, lo, hi;
    const scale = (l, h) => { lo = l; hi = h; Y = v => top + (1 - (v - lo) / (hi - lo || 1)) * (bot - top); p.inv = y => lo + (1 - (y - top) / (bot - top)) * (hi - lo); };
    const grid = (vals, f) => vals.forEach(v => { const y = Y(v); dash(PL, y, W - PR, y, C.grid); ctx.fillStyle = C.text; ctx.textAlign = 'left'; ctx.fillText(f(v), axisX, y); });

    if (p.id === 'price') {
      let l = Infinity, h = -Infinity; for (let i = i0; i <= i1; i++) { l = Math.min(l, B[i].l); h = Math.max(h, B[i].h); }
      if (!isFinite(l)) { l = 0; h = 1; } const pad = (h - l) * .08 || h * .01 || 1; scale(l >= 0 ? Math.max(0, l - pad) : l - pad, h + pad);   // 价格不会为负
      const dec = decOf(B[ref].c); p.dec = dec; p.fv = v => fmt(v, dec); p.Yf = Y;
      grid([0, 1, 2, 3, 4].map(k => lo + (hi - lo) * k / 4), p.fv);
      const last = B[n - 1].c, prev = n > 1 ? B[n - 2].c : B[n - 1].o;
      clipPlot(top, bot);
      if (I.chip && V.hasVol) {   // 筹码分布(估算),叠加在绘图区右侧
        const c = chips(B, i0, i1); if (c) {
          const mx = Math.max(...c.arr), maxLen = Math.min(110, pw * .28), ref0 = B[i1].c;
          c.arr.forEach((v, k) => { const pr = c.lo + (k + .5) * c.step, y = Y(pr), bh = Math.max(Math.abs(Y(pr + c.step) - y), 1), len = v / mx * maxLen;
            ctx.fillStyle = pr <= ref0 ? 'rgba(126,211,164,.30)' : 'rgba(239,138,120,.30)'; ctx.fillRect(W - PR - len, y - bh / 2, len, bh - .5); });
          ctx.fillStyle = C.text; ctx.textAlign = 'right'; ctx.fillText('筹码分布', W - PR - 4, top + 8);
        }
      }
      if (state.type === 'candle' && bw >= 2.2) {
        const w = Math.min(Math.max(1, Math.floor(bw * .7)), 24);
        for (let i = Math.max(0, i0 - 1); i <= Math.min(n - 1, i1 + 1); i++) {
          const b = B[i], x = X(i), col = b.c >= b.o ? UP : DOWN; ctx.strokeStyle = ctx.fillStyle = col;
          ctx.beginPath(); ctx.moveTo(x, Y(b.h)); ctx.lineTo(x, Y(b.l)); ctx.stroke();
          ctx.fillRect(Math.round(x - w / 2), Math.min(Y(b.o), Y(b.c)), w, Math.max(1, Math.abs(Y(b.o) - Y(b.c))));
        }
      } else if (state.type === 'candle' && bw >= .6) {
        for (let i = Math.max(0, i0 - 1); i <= Math.min(n - 1, i1 + 1); i++) { const b = B[i], x = X(i); ctx.strokeStyle = b.c >= b.o ? UP : DOWN; ctx.beginPath(); ctx.moveTo(x, Y(b.h)); ctx.lineTo(x, Y(b.l)); ctx.stroke(); }
      } else {
        poly(B.map(b => b.c), Y, C.accent, 1.6);
      }
      V.ma.forEach((a, k) => I.ma[k] && poly(a, Y, MA_DEF[k][1]));
      if (I.boll) { poly(V.boll.mid, Y, '#f5c542'); poly(V.boll.up, Y, '#ff6fa8'); poly(V.boll.lo, Y, '#35c5e8'); }
      if (I.pat && n >= 60) {
        const pk = state.sel + '|' + state.period + '|' + n + '|' + i1;
        if (!V._pat || V._pat.key !== pk) { const a0 = Math.max(0, i1 - 250); V._pat = { key: pk, off: a0, list: detectPatterns(V.bars.slice(a0, i1 + 1), isIntra(state.period)) }; }
        drawPatterns(ctx, { X, Y, top, bot, W, PL, PR, off: V._pat.off, ext: Math.max(2, cnt * .12), list: V._pat.list, up: UP, down: DOWN, accent: C.accent, last: i1 });
      }
      if ((I.sr || I.trend) && n >= 40) drawSR(ctx, { X, Y, top, bot, W, PL, PR, i1, ext: Math.max(2, cnt * .12), I, lo, hi });
      drawUser(ctx, { X, Y, top, bot, W, PL, PR });
      // 窗口内最高/最低价标注
      let ih = i0, il = i0; for (let i = i0; i <= i1; i++) { if (B[i].h > B[ih].h) ih = i; if (B[i].l < B[il].l) il = i; }
      ctx.font = '11px sans-serif'; ctx.fillStyle = '#c9d1d9';
      [[ih, B[ih].h, -9], [il, B[il].l, 10]].forEach(([i, v, dy]) => { const x = X(i), right = x < W / 2; ctx.textAlign = right ? 'left' : 'right'; ctx.fillText((right ? '← ' : '') + p.fv(v) + (right ? '' : ' →'), x + (right ? 5 : -5), Y(v) + dy); });
      ctx.restore();
      // 现价虚线 + 价格标签
      const ly = Math.max(top, Math.min(bot, Y(last))); dash(PL, ly, W - PR, ly, last >= prev ? UP : DOWN, [4, 3]); axisLabel(p.fv(last), ly, last >= prev ? UP : DOWN);
      // 左上角:均线 / BOLL 数值
      ctx.font = '11px sans-serif'; let yy = p.y + 11;
      const maParts = []; V.ma.forEach((a, k) => { if (I.ma[k] && a[ref] != null) maParts.push([`MA${MA_DEF[k][0]}:${p.fv(a[ref])}`, MA_DEF[k][1]]); });
      if (maParts.length) yy += 16 * segs(ctx, maParts, PL + 4, yy, W - PR, 16);
      if (I.boll && V.boll.mid[ref] != null) segs(ctx, [['BOLL', C.text], [`MID:${p.fv(V.boll.mid[ref])}`, '#f5c542'], [`UPPER:${p.fv(V.boll.up[ref])}`, '#ff6fa8'], [`LOWER:${p.fv(V.boll.lo[ref])}`, '#35c5e8']], PL + 4, yy, W - PR, 16);
    } else if (p.id === 'vol') {
      let mx = 0; for (let i = i0; i <= i1; i++) mx = Math.max(mx, B[i].v); mx = mx || 1; scale(0, mx * (I.sig ? 1.3 : 1.08)); p.fv = v => big(Math.round(v));
      grid([mx], p.fv); clipPlot(top, bot);
      for (let i = Math.max(0, i0 - 1); i <= Math.min(n - 1, i1 + 1); i++) { const b = B[i], w = Math.min(Math.max(1, Math.floor(bw * .7)), 24); ctx.fillStyle = b.c >= b.o ? 'rgba(126,211,164,.75)' : 'rgba(239,138,120,.75)'; ctx.fillRect(Math.round(X(i) - w / 2), Y(b.v), w, Y(0) - Y(b.v)); }
      ctx.restore(); ctx.font = '11px sans-serif';
      if (I.sig) { ctx.font = '10px -apple-system,"PingFang SC",sans-serif'; ctx.fillStyle = '#e6a23c'; ctx.textAlign = 'center'; let lx = -99;
        for (let i = Math.max(0, i0); i <= Math.min(n - 1, i1); i++) if (V.sig.surge[i]) { const x = X(i); if (x - lx < 30) continue; lx = x; ctx.fillText('放量', x, Math.max(top + 7, Y(B[i].v) - 7)); } ctx.font = '11px sans-serif'; }
      segs(ctx, [['成交量', C.text], [`VOL:${big(B[ref].v)}`, '#e6a23c']], PL + 4, p.y + 11, W - PR - 20, 16);
    } else if (p.id === 'macd') {
      let m = 0; for (let i = i0; i <= i1; i++) [V.macd.dif[i], V.macd.dea[i], V.macd.hist[i]].forEach(v => v != null && (m = Math.max(m, Math.abs(v)))); m = m || 1; scale(-m * 1.1, m * 1.1); p.fv = v => fmt(v, 3);
      grid([-m * .8, 0, m * .8], p.fv); clipPlot(top, bot);
      for (let i = Math.max(0, i0 - 1); i <= Math.min(n - 1, i1 + 1); i++) { const v = V.macd.hist[i], w = Math.min(Math.max(1, Math.floor(bw * .5)), 14); ctx.fillStyle = v >= 0 ? 'rgba(126,211,164,.8)' : 'rgba(239,138,120,.8)'; ctx.fillRect(Math.round(X(i) - w / 2), Math.min(Y(0), Y(v)), w, Math.max(1, Math.abs(Y(v) - Y(0)))); }
      poly(V.macd.dif, Y, '#f5c542'); poly(V.macd.dea, Y, '#35c5e8');
      if (I.sig) divLines(V.sig.div.filter(d => d.name === 'macd'), V.macd.dif, Y);
      ctx.restore(); ctx.font = '11px sans-serif';
      if (I.sig) { ctx.font = '10px -apple-system,"PingFang SC",sans-serif'; ctx.textAlign = 'center'; let lx = -99;
        for (let i = Math.max(0, i0); i <= Math.min(n - 1, i1); i++) { const cr = V.sig.cross[i]; if (!cr) continue; const x = X(i), yv = Math.max(top + 12, Math.min(bot - 12, Y((V.macd.dif[i] + V.macd.dea[i]) / 2))), col = cr > 0 ? UP : DOWN, up = cr > 0;
          ctx.fillStyle = col; ctx.beginPath(); up ? (ctx.moveTo(x, yv + 3), ctx.lineTo(x - 4, yv + 10), ctx.lineTo(x + 4, yv + 10)) : (ctx.moveTo(x, yv - 3), ctx.lineTo(x - 4, yv - 10), ctx.lineTo(x + 4, yv - 10)); ctx.fill();
          if (x - lx >= 34) { lx = x; ctx.fillText(up ? '金叉' : '死叉', x, Math.max(top + 6, Math.min(bot - 4, up ? yv + 19 : yv - 18))); } }
        divLabels(V.sig.div.filter(d => d.name === 'macd'), V.macd.dif, Y, top, bot); ctx.font = '11px sans-serif'; }
      segs(ctx, [['MACD(12,26,9)', C.text], [`DIF:${fmt(V.macd.dif[ref], 3)}`, '#f5c542'], [`DEA:${fmt(V.macd.dea[ref], 3)}`, '#35c5e8'], [`MACD:${fmt(V.macd.hist[ref], 3)}`, V.macd.hist[ref] >= 0 ? UP : DOWN]], PL + 4, p.y + 11, W - PR - 20, 16);
    } else if (p.id === 'rsi') {
      scale(0, 100); p.fv = v => fmt(v, 1); grid([30, 50, 70], v => String(v)); clipPlot(top, bot);
      const rc = ['#ff9a3c', '#4c8dff', '#b57bee']; V.rsi.forEach((a, k) => poly(a, Y, rc[k], 1.1));
      if (I.sig) divLines(V.sig.div.filter(d => d.name === 'rsi'), V.rsi[1], Y);
      ctx.restore(); ctx.font = '11px sans-serif';
      if (I.sig) { ctx.font = '10px -apple-system,"PingFang SC",sans-serif'; ctx.textAlign = 'center'; divLabels(V.sig.div.filter(d => d.name === 'rsi'), V.rsi[1], Y, top, bot); ctx.font = '11px sans-serif'; }
      segs(ctx, [['RSI', C.text], ...[6, 12, 24].map((nn, k) => [`RSI${nn}:${V.rsi[k][ref] == null ? '--' : fmt(V.rsi[k][ref], 1)}`, rc[k]])], PL + 4, p.y + 11, W - PR - 20, 16);
    }
    if (p.id !== 'price') {   // 副图右上角 × 关闭按钮
      const cx = W - PR - 12, cy = p.y + 10; ctx.fillStyle = C.text; ctx.textAlign = 'center'; ctx.font = '14px sans-serif'; ctx.fillText('×', cx, cy); ctx.font = '11px sans-serif';
      V.hits.push({ x0: cx - 10, x1: cx + 10, y0: p.y, y1: p.y + 20, id: p.id });
    }
  });

  // 底部时间轴
  const ay = H - 11, nt = Math.max(2, Math.floor(pw / 125)); ctx.fillStyle = C.text; ctx.textAlign = 'center';
  for (let k = 0; k < nt; k++) { const i = Math.max(0, Math.min(n - 1, Math.round(st + (k + .5) / nt * cnt - .5))), x = Math.max(40, Math.min(W - PR - 40, X(i))); ctx.fillText(fmtT(B[i].t), x, ay); }

  // 十字光标 + 轴上数值标签
  if (hv >= 0) {
    const x = X(hv); dash(x, 0, x, H - 22, 'rgba(239,244,241,.4)');
    const p = panels.find(q => ptr.my >= q.y + q.head && ptr.my <= q.y + q.h);
    if (p && ptr.my >= 0) { dash(PL, ptr.my, W - PR, ptr.my, 'rgba(239,244,241,.4)'); axisLabel(p.fv(p.inv(ptr.my)), ptr.my, C.tag); }
    const tt = B[hv].t; ctx.font = '11px sans-serif'; const w = ctx.measureText(tt).width + 12, bx = Math.max(0, Math.min(W - PR - w, x - w / 2));
    ctx.fillStyle = C.tag; ctx.fillRect(bx, H - 21, w, 18); ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.fillText(tt, bx + w / 2, H - 11);
  }
  if (revealing) ctx.restore();
  // 顶部 OHLC 图例
  const b = B[ref], pc = ref > 0 ? B[ref - 1].c : b.o, chg = b.c - pc, d = decOf(b.c);
  $('#legend').innerHTML = `<span class="muted">${b.t}</span> 开 ${fmt(b.o, d)} 高 ${fmt(b.h, d)} 低 ${fmt(b.l, d)} <b class="${cls(chg)}">收 ${fmt(b.c, d)}</b> <span class="${cls(chg)}">${sgn(chg, d)} (${sgn(pc ? chg / pc * 100 : 0)}%)</span> 量 ${big(b.v)}`;
}

// ===== 图表交互:滚轮缩放、拖动、双指缩放、点按 =====
let paintRaf = 0;
const paintSoon = () => { if (!paintRaf) paintRaf = requestAnimationFrame(() => { paintRaf = 0; paint(); }); };   // 鼠标/手指移动时,每帧最多重画一次,画图更跟手
function bindChart() {
  const cv = $('#cv'); cv.style.touchAction = 'pan-y'; cv.style.cursor = 'crosshair';
  const pos = e => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const startDrag = q => { ptr.drag = { x: q.x, start: view.start }; };
  cv.addEventListener('pointerdown', e => {
    if (!V) return; try { cv.setPointerCapture(e.pointerId); } catch { } const q = pos(e); ptr.map.set(e.pointerId, q); ptr.moved = false;
    if (ptr.map.size === 1) { const h = dwGrab(q, e.pointerType); if (h) { draw.drag = h; ptr.drag = null; } else startDrag(q); }
    else if (ptr.map.size === 2) { draw.drag = null; const [a, b] = [...ptr.map.values()]; ptr.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) }; ptr.drag = null; }
  });
  cv.addEventListener('pointermove', e => {
    if (!V) return; const q = pos(e), had = ptr.map.has(e.pointerId); if (had) ptr.map.set(e.pointerId, q);
    if (ptr.pinch && ptr.map.size === 2) {
      const [a, b] = [...ptr.map.values()], d = Math.hypot(a.x - b.x, a.y - b.y); if (d > 5) { zoomAt(ptr.pinch.d / d, (a.x + b.x) / 2); ptr.pinch.d = d; } ptr.moved = true; state.hover = -1; paintSoon();
    } else if (draw.drag && had) {
      if (Math.hypot(q.x - draw.drag.q0.x, q.y - draw.drag.q0.y) > 3) ptr.moved = true;
      if (ptr.moved) { dwDragMove(q); state.hover = -1; paintSoon(); }
    } else if (ptr.drag && had && (e.pointerType !== 'mouse' || (e.buttons & 1))) {
      const dx = q.x - ptr.drag.x; if (Math.abs(dx) > 3) ptr.moved = true;
      if (ptr.moved) { cv.style.cursor = 'grabbing'; state.hover = -1; view.start = ptr.drag.start - dx / (plotW() / view.count); clampView(); paintSoon(); }
    } else if (e.pointerType === 'mouse') { ptr.mx = q.x; ptr.my = q.y; state.hover = idxAt(q.x); paintSoon(); }
  });
  const up = e => {
    if (!V) return; ptr.map.delete(e.pointerId); cv.style.cursor = 'crosshair';
    if (ptr.map.size < 2) ptr.pinch = null;
    if (ptr.map.size === 1) { draw.drag = null; startDrag([...ptr.map.values()][0]); ptr.moved = true; return; }
    if (ptr.map.size === 0) {
      if (draw.drag) { if (ptr.moved) dwSave(); draw.drag = null; }
      const q = pos(e);
      if (e.type === 'pointerup' && !ptr.moved) {
        const hit = (V.hits || []).find(h => q.x >= h.x0 && q.x <= h.x1 && q.y >= h.y0 && q.y <= h.y1);
        if (hit) { state.ind[hit.id] = 0; store.set('ind2', state.ind); syncChecks(); layout(); state.hover = -1; paint(); }
        else if (dwClick(q)) { dwTools(); paint(); }                       // 画图工具:点一下落一个点
        else {
          const id = dwHit(q, e.pointerType);                             // 光标模式:点中某条画线就选中它
          if (id !== draw.sel) { draw.sel = id; dwTools(); paint(); }
          if (!id && e.pointerType !== 'mouse') { state.hover = state.hover >= 0 && Math.abs(state.hover - idxAt(q.x)) < 1 ? -1 : idxAt(q.x); ptr.my = q.y; paint(); }
        }
      }
      ptr.drag = null;
    }
  };
  cv.addEventListener('contextmenu', e => e.preventDefault()); cv.addEventListener('selectstart', e => e.preventDefault());   // 手机长按不要弹出复制/选择
  cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
  cv.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse' && !ptr.drag) { state.hover = -1; ptr.mx = -1; ptr.my = -1; if (V) paint(); } });
  cv.addEventListener('wheel', e => {
    if (!V) return; e.preventDefault(); const q = pos(e);
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) { view.start += e.deltaX / (plotW() / view.count); clampView(); }
    else zoomAt(Math.exp(e.deltaY * (e.ctrlKey ? .01 : .0015)), q.x);
    paint();
  }, { passive: false });
  cv.addEventListener('dblclick', () => { if (V) { resetView(); paint(); } });
}

// ===== 画图工具(基础版):趋势线、射线、水平线、垂直线、矩形、斐波那契回撤 =====
// 每条画线只记录「时间 + 价格」(时间精确到分钟,不吸附到某根K线),所以放大缩小、数据刷新后仍然贴在原位,也可以画到最新K线右边的未来区域。
// 日K、周K、月K、季K、年K 共用同一份画线(同一只股票);分钟线各自单独存。存在本浏览器里(不上传)。
const DW_TOOLS = [['cur', '光标'], ['trend', '趋势线'], ['ray', '射线'], ['hline', '水平线'], ['vline', '垂直线'], ['rect', '矩形'], ['fib', '斐波那契'], ['measure', '测量']];
const DW_COLORS = ['#4c8dff', '#f5c542', '#b57bee', '#e6edf3'], DW_FIB = [0, .236, .382, .5, .618, .786, 1], DW_MAX = 60;
const draw = { meas: null, tool: 'cur', color: store.get('dwColor', DW_COLORS[0]), pend: null, sel: null, key: '', list: [] };
const dwOk = d => d && typeof d.id === 'string' && ['trend', 'ray', 'hline', 'vline', 'rect', 'fib'].includes(d.type) && d.a && typeof d.a.t === 'string' && Number.isFinite(d.a.p)
  && (['hline', 'vline'].includes(d.type) || (d.b && typeof d.b.t === 'string' && Number.isFinite(d.b.p)));
function dwList() {
  const k = 'dw|' + state.sel + '|' + (isIntra(state.period) ? state.period : '*');
  if (draw.key !== k) {
    draw.key = k; let l = store.get(k, null);
    if (l === null && !isIntra(state.period)) {   // 第一次用共享画线:把以前按周期分开存的画线(日/周/月/季/年)合并进来
      const seen = new Set(); l = [];
      Object.keys(PERIODS).forEach(p => { const o = store.get('dw|' + state.sel + '|' + p, []); (Array.isArray(o) ? o : []).forEach(d => { if (dwOk(d) && !seen.has(d.id)) { seen.add(d.id); l.push(d); } }); });
      l = l.slice(-DW_MAX); if (l.length) store.set(k, l);
    }
    draw.list = Array.isArray(l) ? l.filter(dwOk).slice(-DW_MAX) : []; draw.pend = null; draw.sel = null; draw.meas = null; }
  return draw.list;
}
const dwSave = () => store.set(draw.key, draw.list);
const dwMs = t => { let x = String(t).replace(' ', 'T'); if (x.length === 10) x += 'T00:00'; return Date.parse(x + 'Z'); };
function dwTm() {   // 当前K线的时间戳(毫秒)、最近 20 根的平均间隔、第一根的间隔
  const B = V.bars, n = B.length; if (V._tm && V._tm.length === n) return V._tm;
  const Tm = B.map(b => dwMs(b.t)); Tm.spL = n > 1 ? (Tm[n - 1] - Tm[Math.max(0, n - 21)]) / (Math.min(20, n - 1) || 1) : 864e5; Tm.sp0 = n > 1 ? Tm[1] - Tm[0] : 864e5;
  return (V._tm = Tm);
}
function dwIdx(t) {   // 画线端点的时间 → 小数的K线位置(第 i 根的中心 = i);超出现有K线范围时按平均间隔向两边外推
  const Tm = dwTm(), n = Tm.length, ms = dwMs(t); if (!n || !Number.isFinite(ms)) return 0;
  if (ms <= Tm[0]) return (ms - Tm[0]) / Tm.sp0;
  if (ms >= Tm[n - 1]) return n - 1 + (ms - Tm[n - 1]) / Tm.spL;
  let lo = 0, hi = n - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; Tm[m] <= ms ? lo = m : hi = m; }
  return lo + (ms - Tm[lo]) / ((Tm[hi] - Tm[lo]) || 1);
}
function dwTime(ix) {   // 小数的K线位置 → 时间字符串(精确到分钟)
  const Tm = dwTm(), n = Tm.length; let ms;
  if (ix <= 0) ms = Tm[0] + ix * Tm.sp0; else if (ix >= n - 1) ms = Tm[n - 1] + (ix - (n - 1)) * Tm.spL;
  else { const i = Math.floor(ix); ms = Tm[i] + (ix - i) * (Tm[i + 1] - Tm[i]); }
  return new Date(Math.round(ms / 60000) * 60000).toISOString().slice(0, 16);
}
function dwPoint(x, y, free) {   // 鼠标位置 → {时间, 价格};完全自由,不吸附。free=true 时不要求鼠标还在价格图里(拖动中用)
  const p = V && V.L && V.L.panels.find(q => q.id === 'price'); if (!p || !p.inv || (!free && (y < p.y || y > p.y + p.h))) return null;
  const ix = view.start + (x - PL) / (plotW() / view.count) - .5;
  return { t: dwTime(ix), p: Math.max(0, p.inv(y)) };
}
function dwAdd(o) {
  const l = dwList(); if (l.length >= DW_MAX) l.shift();
  o.id = Date.now().toString(36) + Math.random().toString(36).slice(2, 5); o.color = draw.color; l.push(o); dwSave();
  draw.sel = o.id; draw.tool = 'cur'; draw.pend = null;
}
function dwDelSel() { const l = dwList(), i = l.findIndex(d => d.id === draw.sel); if (i >= 0) { l.splice(i, 1); dwSave(); } draw.sel = null; }
function dwClick(q) {   // 返回 true = 这次点击被画图工具用掉了
  if (draw.tool === 'cur') { if (draw.meas) { draw.meas = null; return true; } return false; }   // 测量结果:点一下图就清除
  const a = dwPoint(q.x, q.y); if (!a) return true;
  const T = draw.tool; draw.meas = null;
  if (T === 'hline' || T === 'vline') { dwAdd({ type: T, a }); return true; }
  if (!draw.pend) { draw.pend = { type: T, a }; return true; }
  const A = draw.pend.a; if (A.t === a.t && A.p === a.p) return true;
  if (T === 'measure') { draw.meas = { a: A, b: a }; draw.pend = null; draw.tool = 'cur'; draw.sel = null; return true; }   // 测量不存档,只临时显示
  dwAdd({ type: T, a: A, b: a }); return true;
}
function dwHit(q, kind) {   // 点中了哪条画线(离线 7 像素内;手指 14 像素)
  let best = kind === 'mouse' ? 7 : 14, id = null;
  (V.dgeo || []).forEach(g => g.segs.forEach(([x0, y0, x1, y1]) => {
    const dx = x1 - x0, dy = y1 - y0, L = dx * dx + dy * dy, t = L ? Math.max(0, Math.min(1, ((q.x - x0) * dx + (q.y - y0) * dy) / L)) : 0, d = Math.hypot(q.x - (x0 + t * dx), q.y - (y0 + t * dy));
    if (d < best) { best = d; id = g.id; }
  }));
  return id;
}
function dwGrab(q, kind) {   // 选中一条线后:按住端点 = 调整,按住线身 = 整条移动
  if (draw.tool !== 'cur' || !draw.sel || !V || !V.dgeo) return null;
  const d = dwList().find(x => x.id === draw.sel), g = V.dgeo.find(x => x.id === draw.sel); if (!d || !g) return null;
  const R = kind === 'mouse' ? 10 : 20, orig = { a: { ...d.a }, b: d.b ? { ...d.b } : null };
  for (let k = 0; k < g.pts.length; k++) if (Math.hypot(q.x - g.pts[k][0], q.y - g.pts[k][1]) <= R) return { id: d.id, mode: k ? 'b' : 'a', q0: q, orig };
  let near = kind === 'mouse' ? 7 : 14, hit = false;
  g.segs.forEach(([x0, y0, x1, y1]) => { const dx = x1 - x0, dy = y1 - y0, L = dx * dx + dy * dy, t = L ? Math.max(0, Math.min(1, ((q.x - x0) * dx + (q.y - y0) * dy) / L)) : 0; if (Math.hypot(q.x - (x0 + t * dx), q.y - (y0 + t * dy)) < near) hit = true; });
  return hit ? { id: d.id, mode: 'move', q0: q, orig } : null;
}
function dwDragMove(q) {
  const g = draw.drag, d = dwList().find(x => x.id === g.id); if (!d) return;
  if (g.mode === 'a' || g.mode === 'b') {
    const pt = dwPoint(q.x, q.y, true); if (!pt) return;
    if (d.type === 'hline') d.a = { t: g.orig.a.t, p: pt.p }; else if (d.type === 'vline') d.a = { t: pt.t, p: g.orig.a.p }; else d[g.mode] = pt;
    return;
  }
  const P = V.L.panels.find(p => p.id === 'price'); if (!P || !P.inv) return;
  const dx = (q.x - g.q0.x) / (plotW() / view.count), dp = P.inv(q.y) - P.inv(g.q0.y);
  const mv = o => ({ t: dwTime(dwIdx(o.t) + dx), p: Math.max(0, o.p + dp) });
  d.a = mv(g.orig.a); if (g.orig.b) d.b = mv(g.orig.b);
}
function dwTools() {
  { const cv = $('#cv'); if (cv) cv.style.touchAction = draw.sel ? 'none' : 'pan-y'; }   // 选中画线时,手指拖动端点不会触发页面滚动
  const one = draw.tool === 'hline' || draw.tool === 'vline', cur = DW_TOOLS.find(t => t[0] === draw.tool), on = draw.tool !== 'cur';
  const hint = draw.pend ? '再点一下,确定第二个点' : draw.meas ? '点一下图的任意位置,清除测量' : on ? (one ? '在图上点一下' : '在图上点第一个点') : draw.sel ? '已选中:拖圆点调整形状,拖线身整体移动,按 Delete 删除' : '';
  const btn = $('#dwBtn'), pop = $('#popDraw'), el = $('#dtools');
  if (btn) { btn.className = 'tb' + (on ? ' on' : ''); btn.textContent = on ? '画图:' + cur[1] + ' ▾' : '画图 ▾'; }
  if (pop) pop.innerHTML = '<div class="pt">划线</div>' + DW_TOOLS.filter(t => t[0] !== 'cur').map(([k, n]) => `<button class="${draw.tool === k ? 'on' : ''}" data-dw="${k}">${n}</button>`).join('')
    + '<div class="pt">颜色</div><div class="dwcs">' + DW_COLORS.map(c => `<button class="dwc ${draw.color === c ? 'on' : ''}" data-dwc="${c}" style="background:${c}" title="颜色" aria-label="颜色"></button>`).join('') + '</div>'
    + '<div class="pt">其他</div><button data-dw="cur">退出画图(光标)</button><button data-dw="undo">撤销上一条</button><button data-dw="del" ' + (draw.sel ? '' : 'disabled') + '>删除选中的线</button><button data-dw="clear">清空全部画线</button>';
  if (el) el.innerHTML = hint ? `<span class="muted small">${hint}(Esc 取消)</span>` : '';
}
document.addEventListener('click', e => {
  const c = e.target.closest('[data-dwc]');
  if (c) { draw.color = c.dataset.dwc; store.set('dwColor', draw.color); const s = dwList().find(d => d.id === draw.sel); if (s) { s.color = draw.color; dwSave(); } dwTools(); if (V) paint(); return; }
  const b = e.target.closest('[data-dw]'); if (!b) return;
  const k = b.dataset.dw, l = dwList();
  if (k === 'undo') { l.pop(); dwSave(); draw.sel = null; draw.pend = null; }
  else if (k === 'del') dwDelSel();
  else if (k === 'clear') { if (l.length && confirm('清空这只股票在当前周期上的全部画线?')) { l.length = 0; dwSave(); } draw.sel = null; draw.pend = null; }
  else { draw.tool = draw.tool === k ? 'cur' : k; draw.pend = null; draw.sel = null; }
  closePops(); dwTools(); if (V) paint();
});
function fmtSpan(a, b, intra) {   // 两根K线之间的时间跨度(大白话)
  const ms = Math.abs(dwMs(b) - dwMs(a)); if (!Number.isFinite(ms)) return '';
  const m = Math.round(ms / 60000), d = Math.floor(m / 1440), h = Math.floor(m % 1440 / 60), mi = m % 60;
  if (!intra) return Math.round(ms / 864e5) + ' 天'; return (d ? d + ' 天 ' : '') + (h ? h + ' 小时 ' : '') + (mi || (!d && !h) ? mi + ' 分钟' : '');
}
function drawMeasure(ctx, g, A, B2) {   // 测量工具:价格差、百分比、K线根数、时间跨度、成交量(类似 TradingView)
  const { X, Y, top, bot, W, PL, PR } = g, R = W - PR, ia = dwIdx(A.t), ib = dwIdx(B2.t);
  const xa = X(ia), ya = Y(A.p), xb = X(ib), yb = Y(B2.p); if (![xa, ya, xb, yb].every(Number.isFinite)) return;
  const diff = B2.p - A.p, pct = A.p ? diff / A.p * 100 : 0, col = diff >= 0 ? UP : DOWN, dec = decOf(Math.max(A.p, B2.p));
  const x0 = Math.min(xa, xb), x1 = Math.max(xa, xb), y0 = Math.min(ya, yb), y1 = Math.max(ya, yb), mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
  ctx.save(); ctx.strokeStyle = ctx.fillStyle = col; ctx.lineWidth = 1.2; ctx.setLineDash([]);
  ctx.globalAlpha = .14; ctx.fillRect(x0, y0, x1 - x0, y1 - y0); ctx.globalAlpha = .9;
  const arrow = (xs, ys, xe, ye) => { ctx.beginPath(); ctx.moveTo(xs, ys); ctx.lineTo(xe, ye); ctx.stroke(); const an = Math.atan2(ye - ys, xe - xs); ctx.beginPath(); ctx.moveTo(xe, ye); ctx.lineTo(xe - 7 * Math.cos(an - .45), ye - 7 * Math.sin(an - .45)); ctx.lineTo(xe - 7 * Math.cos(an + .45), ye - 7 * Math.sin(an + .45)); ctx.closePath(); ctx.fill(); };
  if (Math.abs(yb - ya) > 3) arrow(mx, ya, mx, yb);
  if (Math.abs(xb - xa) > 3) arrow(xa, my, xb, my);
  ctx.globalAlpha = 1; [[xa, ya], [xb, yb]].forEach(([x, y]) => { ctx.beginPath(); ctx.arc(x, y, 3.5, 0, 7); ctx.fill(); });
  const lo = Math.min(ia, ib), hi = Math.max(ia, ib), nb = V.bars.length; let vol = 0; for (let i = Math.max(0, Math.ceil(lo)); i <= Math.min(nb - 1, Math.floor(hi)); i++) vol += V.bars[i].v || 0;
  const l1 = `${diff >= 0 ? '+' : ''}${fmt(diff, dec)} (${diff >= 0 ? '+' : ''}${fmt(pct, 2)}%)`, bars = Math.round(hi - lo), span = fmtSpan(A.t, B2.t, isIntra(state.period));
  const l2 = `${bars} 根K线${span ? ' · ' + span : ''}${vol > 0 ? ' · 量 ' + big(vol) : ''}`;
  ctx.font = 'bold 12px -apple-system,"PingFang SC",sans-serif'; const w1 = ctx.measureText(l1).width; ctx.font = '11px -apple-system,"PingFang SC",sans-serif'; const w2 = ctx.measureText(l2).width;
  const bw2 = Math.max(w1, w2) + 16, bh = 38; let bx = mx - bw2 / 2, by = yb < ya ? y0 - bh - 8 : y1 + 8;   // 涨:标签在上方;跌:在下方
  if (by < top) by = y0 + 6; if (by + bh > bot) by = y1 - bh - 6; bx = Math.max(PL + 2, Math.min(R - bw2 - 2, bx));
  ctx.fillStyle = col; ctx.globalAlpha = .95; ctx.fillRect(bx, by, bw2, bh); ctx.globalAlpha = 1; ctx.fillStyle = '#10201a'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = 'bold 12px -apple-system,"PingFang SC",sans-serif'; ctx.fillText(l1, bx + bw2 / 2, by + 12); ctx.font = '11px -apple-system,"PingFang SC",sans-serif'; ctx.fillText(l2, bx + bw2 / 2, by + 27);
  ctx.restore();
}
function drawUser(ctx, g) {   // 在价格图上画出所有画线(已经处于绘图区裁剪范围内)
  const { X, Y, top, bot, W, PL, PR } = g, R = W - PR, items = dwList().map(d => ({ d, pending: false }));
  V.dgeo = [];
  if (draw.meas) drawMeasure(ctx, g, draw.meas.a, draw.meas.b);
  if (draw.pend) {   // 画到一半:虚线跟着鼠标;还没有鼠标位置(手机)就只画第一个点
    const q = ptr.mx >= 0 && ptr.my >= 0 ? dwPoint(ptr.mx, ptr.my, true) : null;
    if (q && draw.pend.type === 'measure') drawMeasure(ctx, g, draw.pend.a, q);
    else if (q) items.push({ d: { type: draw.pend.type, a: draw.pend.a, b: q, color: draw.color }, pending: true });
    else { ctx.save(); ctx.fillStyle = draw.color; ctx.beginPath(); ctx.arc(X(dwIdx(draw.pend.a.t)), Y(draw.pend.a.p), 4, 0, 7); ctx.fill(); ctx.restore(); }
  }
  items.forEach(({ d, pending }) => {
    const xa = X(dwIdx(d.a.t)), ya = Y(d.a.p), two = !!d.b, xb = two ? X(dwIdx(d.b.t)) : 0, yb = two ? Y(d.b.p) : 0, sel = d.id === draw.sel;
    if (![xa, ya, xb, yb].every(Number.isFinite)) return;
    const pts = d.type === 'hline' ? [[R - 30, ya]] : d.type === 'vline' ? [[xa, (top + bot) / 2]] : two ? [[xa, ya], [xb, yb]] : [[xa, ya]];
    const segs = []; ctx.save(); ctx.strokeStyle = ctx.fillStyle = d.color; ctx.lineWidth = sel ? 2.4 : 1.5; ctx.font = '11px sans-serif'; ctx.textBaseline = 'middle'; if (pending) ctx.setLineDash([5, 4]);
    const line = (x0, y0, x1, y1) => { ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke(); segs.push([x0, y0, x1, y1]); };
    if (d.type === 'trend') line(xa, ya, xb, yb);
    else if (d.type === 'ray') {
      const dx = xb - xa; let xe, ye;
      if (Math.abs(dx) < .01) { xe = xb; ye = yb >= ya ? bot + 50 : top - 50; } else { xe = dx > 0 ? R : PL; ye = ya + (yb - ya) / dx * (xe - xa); }
      line(xa, ya, xe, ye);
    } else if (d.type === 'hline') { line(PL, ya, R, ya); ctx.textAlign = 'right'; ctx.fillText(fmt(d.a.p, decOf(d.a.p)), R - 4, ya - 8); }
    else if (d.type === 'vline') line(xa, top, xa, bot);
    else if (d.type === 'rect') {
      const x0 = Math.min(xa, xb), x1 = Math.max(xa, xb), y0 = Math.min(ya, yb), y1 = Math.max(ya, yb);
      ctx.globalAlpha = .12; ctx.fillRect(x0, y0, x1 - x0, y1 - y0); ctx.globalAlpha = 1;
      line(x0, y0, x1, y0); line(x1, y0, x1, y1); line(x1, y1, x0, y1); line(x0, y1, x0, y0);
    } else if (d.type === 'fib') {
      const x0 = Math.min(xa, xb); ctx.save(); ctx.setLineDash([3, 4]); ctx.globalAlpha = .55; line(xa, ya, xb, yb); ctx.restore(); ctx.lineWidth = 1;
      DW_FIB.forEach(lv => { const pr = d.b.p + (d.a.p - d.b.p) * lv, y = Y(pr); ctx.globalAlpha = .85; line(x0, y, R, y); ctx.globalAlpha = 1; ctx.textAlign = 'left'; ctx.fillText(`${lv} (${fmt(pr, decOf(pr))})`, x0 + 4, y - 7); });
    }
    if (sel && !pending) { ctx.setLineDash([]); ctx.fillStyle = d.color; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; pts.forEach(pt => { ctx.beginPath(); ctx.arc(pt[0], pt[1], 5.5, 0, 7); ctx.fill(); ctx.stroke(); }); }
    ctx.restore();
    if (!pending) V.dgeo.push({ id: d.id, segs, pts });
  });
}

// ===== 板块 =====
const universe = () => Object.keys(Data.U);
const loading = el => { if (!el.innerHTML.trim()) el.innerHTML = '<div class="muted" style="padding:20px">加载中…</div>'; };
function qrow(s) { const q = Data.quote(s); return `<tr><td><span class="sym" data-go="${s}">${s}</span> <span class="muted small">${esc(q.name)}</span></td><td class="r">${fmt(q.price)}</td><td class="r ${cls(q.pct)}">${sgn(q.pct)}%</td></tr>`; }
// 板块页(改版):顶部是所有板块的涨跌方块(点一格跳到对应板块),下面是强弱清单(点一行行内展开)
const secState = { open: new Set(), sort: 'chg', seen: false, play: true };
const secAvg = items => { const v = items.filter(x => Number.isFinite(x.pct)); return v.reduce((a, x) => a + x.pct, 0) / (v.length || 1); };
function secTiles(list) {      // 顶部:所有板块一格一块,颜色深浅跟着涨跌;点一格跳到下面对应的板块并展开
  const rows = list.map(s => ({ ...s, a: secAvg(s.items) }));
  if (secState.sort === 'chg') rows.sort((x, y) => y.a - x.a);
  const nUp = rows.filter(r => r.a > 0).length, all = rows.flatMap(r => r.items).filter(x => Number.isFinite(x.pct)), sUp = all.filter(x => x.pct > 0).length, hi = rows.slice().sort((x, y) => y.a - x.a)[0], lo = rows.slice().sort((x, y) => x.a - y.a)[0];
  const brief = rows.length ? `<p class="brief" title="${BRIEF_TIP}">今天 <b>${rows.length}</b> 个板块里 <span class="up">${nUp} 个上涨</span>、<span class="down">${rows.length - nUp} 个下跌</span>。领涨的是<b>${esc(hi.name)}</b>(${bChip(hi.a)}),拖后腿的是<b>${esc(lo.name)}</b>(${bChip(lo.a)})。</p>` : '';
  return `${brief}<div class="muted small" style="margin-bottom:12px">板块涨跌按各板块市值最大的几只股票的平均计算 · 点方块跳到对应板块</div><div class="heat-g${secState.play ? ' play' : ''}">${rows.map((r, i) => {
    const a = Math.min(Math.abs(r.a) / 3, 1), v = r.items.filter(x => Number.isFinite(x.pct)).sort((x, y) => y.pct - x.pct), best = v[0];
    return `<button class="heat" data-jump="${esc(r.name)}" style="--a:${(.05 + a * .28).toFixed(2)};--c:${r.a >= 0 ? '126,211,164' : '239,138,120'};--i:${i}"><span class="hn">${esc(r.name)}</span><b class="${cls(r.a)}">${sgn(r.a)}%</b><span class="hs">${best ? '领涨 ' + esc(best.sym) + ' ' + sgn(best.pct) + '%' : '&nbsp;'}</span></button>`;
  }).join('')}</div>`;
}
function secList(list, live) {
  const rows = list.map(s => ({ ...s, a: secAvg(s.items) }));
  if (secState.sort === 'chg') rows.sort((x, y) => y.a - x.a);
  if (!secState.seen && rows.length) { secState.open.add(rows[0].name); secState.seen = true; }
  const maxAbs = Math.max(1, ...rows.flatMap(s => s.items.map(x => Math.abs(Number.isFinite(x.pct) ? x.pct : 0))));
  const sec = r => {
    const v = r.items.filter(x => Number.isFinite(x.pct)), up = v.filter(x => x.pct > 0).length, open = secState.open.has(r.name);
    const ticks = v.map(x => `<i class="${cls(x.pct)}" style="height:${(3 + Math.abs(x.pct) / maxAbs * 15).toFixed(1)}px"></i>`).join('');
    const body = r.items.map(x => `<div class="sl-r"><span class="si"><span class="sym" data-go="${esc(x.sym)}">${esc(x.sym)}</span><span class="muted small nm">${esc(x.name)}</span></span><span class="spx">${fmt(x.price)}</span><span class="sbar"><i class="${cls(x.pct)}" style="width:${Math.min(Math.abs(Number.isFinite(x.pct) ? x.pct : 0) / maxAbs * 100, 100).toFixed(0)}%"></i></span><b class="spc ${cls(x.pct)}">${sgn(x.pct)}%</b>${live ? `<span class="scap muted small">${capStr(x.cap)}</span>` : ''}</div>`).join('');
    return `<section class="sl${open ? ' open' : ''}" data-n="${esc(r.name)}"><div class="sl-h" role="button" tabindex="0" aria-expanded="${open}" data-sltg="${esc(r.name)}"><span class="sl-n">${esc(r.name)}</span><span class="sl-m muted small">${live ? '市值前 ' : ''}${r.items.length} 只 · 涨 ${up} 跌 ${v.length - up}</span><span class="sl-t" aria-hidden="true">${ticks}</span><b class="sl-a ${cls(r.a)}">均值 ${sgn(r.a)}%</b><i class="chev" aria-hidden="true"></i></div><div class="sl-fold"><div>${body}${live ? `<button class="sl-more" data-sec="${esc(r.name)}">查看整个板块(前 50 只) ›</button>` : ''}</div></div></section>`;
  };
  return `<div class="sl-bar"><div class="muted small">板块强弱 · 点一行展开成分股</div><div class="seg2" role="group" aria-label="排序"><button data-slsort="chg" class="${secState.sort === 'chg' ? 'on' : ''}">按涨幅</button><button data-slsort="def" class="${secState.sort === 'def' ? 'on' : ''}">默认顺序</button></div></div><div class="sl-list${secState.play ? ' play' : ''}">${rows.map(sec).join('')}</div><div class="muted small" style="padding:14px 2px">${live ? '每个板块先列市值最大的 10 只,点「查看整个板块」看前 50 只;含在美上市的外国公司(ADR);' : ''}数据来自 Yahoo,可能有延迟。</div>`;
}
function secPage(list, live) { const h = secTiles(list) + secList(list, live); secState.play = false; return h; }
async function renderSectors() {
  if (state.secView) return renderSectorDetail(state.secView);
  const el = $('#view-sectors'); loading(el);
  if (Data.loadSectors) {                      // 实时模式:20 个板块,每个板块市值最大的几只
    let S = null; try { S = await Data.loadSectors(); } catch { }
    if (state.tab !== 'sectors' || state.secView) return;
    if (S) { el.innerHTML = secPage(S.sectors.filter(x => x.items.length), true); return; }
  }
  try { await Data.refreshQuotes(universe()); } catch { }
  if (state.tab !== 'sectors' || state.secView) return;
  el.innerHTML = secPage(Object.entries(Data.SECTORS).map(([n, list]) => ({ name: n, items: list.map(s => { const q = Data.quote(s); return { sym: s, name: q.name, price: q.price, pct: q.pct, cap: 0 }; }) })), false);
}
async function renderSectorDetail(name) {
  state.secView = name; const el = $('#view-sectors'); if (!el.querySelector('.secback')) el.innerHTML = `<div class="secback"><button data-secback="1">‹ 返回板块</button> <b>${esc(name)}</b> <span class="muted small">加载中…</span></div>`;
  let S = null; try { S = await Data.loadSector(name); } catch { }
  if (state.tab !== 'sectors') return;
  if (!S) { el.innerHTML = `<div class="secback"><button data-secback="1">‹ 返回板块</button></div><div class="card muted">这个板块暂时加载失败,稍后再试。</div>`; return; }
  const v = S.items.filter(x => Number.isFinite(x.pct)), avg = v.reduce((a, x) => a + x.pct, 0) / (v.length || 1), up = v.filter(x => x.pct > 0).length;
  el.innerHTML = `<div class="secback"><button data-secback="1">‹ 返回板块</button> <b>${esc(name)}</b> <span class="muted small">市值前 ${S.items.length} 只 · 均值 <span class="${cls(avg)}">${sgn(avg)}%</span> · 上涨 ${up} / 下跌 ${v.length - up}</span></div>
    <div class="flatbox"><table><thead><tr><th>#</th><th>股票</th><th class="r">现价</th><th class="r">涨跌</th><th class="r">市值</th></tr></thead><tbody>${S.items.map((x, i) => `<tr><td class="muted">${i + 1}</td><td><span class="sym" data-go="${esc(x.sym)}">${esc(x.sym)}</span> <span class="muted small">${esc(x.name)}</span></td><td class="r">${fmt(x.price)}</td><td class="r ${cls(x.pct)}">${sgn(x.pct)}%</td><td class="r muted small">${capStr(x.cap)}</td></tr>`).join('')}</tbody></table></div>`;
}
document.addEventListener('click', e => { const b = e.target.closest('[data-sec]'); if (b) { window.scrollTo({ top: 0 }); renderSectorDetail(b.dataset.sec); return; } if (e.target.closest('[data-secback]')) { state.secView = null; renderSectors(); } });
document.addEventListener('click', e => {
  const tg = e.target.closest('[data-sltg]');
  if (tg && !e.target.closest('[data-go]')) { const b = tg.closest('.sl'), on = !b.classList.contains('open'); b.classList.toggle('open', on); tg.setAttribute('aria-expanded', on); on ? secState.open.add(b.dataset.n) : secState.open.delete(b.dataset.n); return; }
  const j = e.target.closest('[data-jump]');
  if (j) { const b = [...document.querySelectorAll('.sl')].find(x => x.dataset.n === j.dataset.jump); if (b) { b.classList.add('open'); b.querySelector('[aria-expanded]').setAttribute('aria-expanded', 'true'); secState.open.add(b.dataset.n); b.scrollIntoView({ behavior: 'smooth', block: 'start' }); b.classList.remove('flash'); void b.offsetWidth; b.classList.add('flash'); } return; }
  const so = e.target.closest('[data-slsort]'); if (so) { secState.sort = so.dataset.slsort; renderSectors(); }
});
document.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('.sl-h')) { e.preventDefault(); e.target.click(); } });
document.addEventListener('pointermove', e => { const t = e.target.closest && e.target.closest('.sl-h'); if (!t) return; const r = t.getBoundingClientRect(); t.style.setProperty('--mx', (e.clientX - r.left) + 'px'); t.style.setProperty('--my', (e.clientY - r.top) + 'px'); });
// ===== 条件筛选(新手选行业和市值,点「筛选」)=====
const SCR_SECTORS = [['', '全部行业'], ['Technology', '科技'], ['Communication Services', '通信与传媒'], ['Consumer Cyclical', '可选消费'], ['Consumer Defensive', '必需消费'], ['Healthcare', '医疗健康'], ['Financial Services', '金融'], ['Industrials', '工业'], ['Energy', '能源'], ['Utilities', '公用事业'], ['Real Estate', '房地产'], ['Basic Materials', '基础材料']];
const SCR_INDUSTRIES = [['', '不限细分'], ['Semiconductors', '半导体'], ['Semiconductor Equipment & Materials', '半导体设备'], ['Computer Hardware', 'AI 硬件/存储'], ['Information Technology Services', 'IT 服务'], ['Communication Equipment', '通信设备'], ['Internet Content & Information', '互联网内容'], ['Entertainment', '娱乐/流媒体'], ['Telecom Services', '电信运营'], ['Internet Retail', '电商零售'], ['Specialty Retail', '专营零售'], ['Restaurants', '餐饮'], ['Auto Manufacturers', '汽车整车'], ['Airlines', '航空'], ['Biotechnology', '生物科技'], ['Medical Devices', '医疗器械'], ['Capital Markets', '投行与券商'], ['Credit Services', '信用卡/支付'], ['Insurance Brokers', '保险经纪'], ['Aerospace & Defense', '航空航天与国防'], ['Railroads', '铁路'], ['Oil & Gas Integrated', '综合油气'], ['Gold', '黄金矿业']];
const SCR_CAPS = [['2e9|1e14', '20 亿以上(全部)'], ['2e11|1e14', '超大盘 · 2000 亿以上'], ['1e10|2e11', '大盘 · 100 亿–2000 亿'], ['2e9|1e10', '中盘 · 20 亿–100 亿'], ['3e8|2e9', '小盘 · 3 亿–20 亿(波动大)']];
const SCR_SORT = [['cap', '市值从大到小'], ['pct', '今日涨幅最大'], ['pctdown', '今日跌幅最大'], ['vol', '成交量最大'], ['pe', '市盈率从低到高']];
const SCR_PE = [['0', '估值不限'], ['15', '市盈率 15 以下'], ['25', '市盈率 25 以下'], ['40', '市盈率 40 以下']];
const scr = { sector: '', industry: '', cap: '2e9|1e14', sort: 'cap', pe: '0', profit: false, res: null, busy: false };
function renderScreen() {
  const el = $('#view-screen'), sel = (id, opts, v) => `<label class="sf"><span class="muted small">${id}</span><select data-sf="${id}">${opts.map(o => `<option value="${esc(o[0])}" ${o[0] === v ? 'selected' : ''}>${esc(o[1])}</option>`).join('')}</select></label>`;
  const R = scr.res, row = (x, i) => `<tr><td class="muted">${i + 1}</td><td><span class="sym" data-go="${esc(x.sym)}">${esc(x.sym)}</span> <span class="muted small">${esc(x.name)}</span></td><td class="r">${fmt(x.price)}</td><td class="r ${cls(x.pct)}">${sgn(x.pct)}%</td><td class="r muted small">${capStr(x.cap)}</td><td class="r muted small">${Number.isFinite(x.pe) ? x.pe.toFixed(1) : '--'}</td><td class="r muted small">${Number.isFinite(x.fpe) ? x.fpe.toFixed(1) : '--'}</td></tr>`;
  el.innerHTML = `<div class="card"><div class="scrform">${sel('行业', SCR_SECTORS, scr.sector)}${sel('细分', SCR_INDUSTRIES, scr.industry)}${sel('市值', SCR_CAPS, scr.cap)}${sel('排序', SCR_SORT, scr.sort)}${sel('估值', SCR_PE, scr.pe)}
    <label class="sf chk"><input type="checkbox" data-sf="profit" ${scr.profit ? 'checked' : ''}> <span class="small">只看盈利的公司</span></label><button class="tb on" id="scrGo">${scr.busy ? '筛选中…' : '筛选'}</button></div>
    <div class="muted small">选「行业」是大类,「细分」是更具体的赛道,两个可以一起选。市值单位是美元。结果最多 30 只,点股票进入详情。</div></div>
    ${R ? (R.error ? `<div class="card muted">筛选失败,稍后再试。</div>` : R.items.length ? `<div class="card"><table><thead><tr><th>#</th><th>股票</th><th class="r">现价</th><th class="r">今日</th><th class="r">市值</th><th class="r">市盈率</th><th class="r">预期市盈率</th></tr></thead><tbody>${R.items.map(row).join('')}</tbody></table><div class="muted small" style="margin-top:8px">共 ${R.items.length} 只 · 市盈率 = 股价 ÷ 近 12 个月每股收益,「预期」是按分析师预测的未来 12 个月算;数据来自 Yahoo,可能有延迟。这只是条件筛选,不是推荐。</div></div>` : '<div class="card muted">没有符合条件的股票,放宽条件再试。</div>') : ''}`;
}
async function runScreen() {
  if (scr.busy) return; scr.busy = true; renderScreen();
  const [cmin, cmax] = scr.cap.split('|'), qs = new URLSearchParams({ part: 'screen', sector: scr.sector, industry: scr.industry, cmin, cmax, sort: scr.sort, pemax: scr.pe, profit: scr.profit ? '1' : '' });
  try { scr.res = await Data.screen(qs.toString()); } catch { scr.res = { error: 'fail' }; }
  scr.busy = false; if (state.tab === 'screen') renderScreen();
}
document.addEventListener('change', e => { const k = e.target.dataset && e.target.dataset.sf; if (!k) return; const map = { 行业: 'sector', 细分: 'industry', 市值: 'cap', 排序: 'sort', 估值: 'pe' }; if (k === 'profit') scr.profit = e.target.checked; else scr[map[k]] = e.target.value; });
document.addEventListener('click', e => { if (e.target.id === 'scrGo') runScreen(); });
// ===== 经济日历(经济事件 + 公司财报)=====
let econCache = null;
async function renderEarnings() {
  const el = $('#view-earnings'), days = [...Array(7)].map((_, i) => { const d = new Date(); d.setDate(d.getDate() + i); return d; }).filter(d => d.getDay() % 6);
  const idx = Math.min(state.day, days.length - 1), d = days[idx];
  const ymd = x => x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0');
  const today = ymd(new Date()), end = (() => { const x = new Date(); x.setDate(x.getDate() + 30); return ymd(x); })();
  // 经济事件:同一天只取一次(切换日期标签不重复请求);失败不影响下面的财报
  const pX = econCache && econCache.day === today ? Promise.resolve(econCache.data) : (Data.loadEcon ? Data.loadEcon(today, end).catch(() => null) : Promise.resolve(null)).then(x => { if (x) econCache = { day: today, data: x }; return x; });
  const pE = Data.loadEarnings(d).catch(() => ({ error: '财报数据加载失败' }));
  const gone = () => state.tab !== 'earnings' || state.day !== idx;
  let X = econCache && econCache.day === today ? econCache.data : undefined;
  const draw = E => {
    const evDays = new Set(((X && X.items) || []).map(i => i.date));
    const tabs = `<div class="daytabs">${days.map((x, i) => `<button data-day="${i}" class="${i === idx ? 'on' : ''}${evDays.has(ymd(x)) ? ' has-evt' : ''}" title="${evDays.has(ymd(x)) ? '这天有重要经济事件' : ''}">${x.getMonth() + 1}/${x.getDate()} 周${'日一二三四五六'[x.getDay()]}</button>`).join('')}</div>`;
    const econ = X === undefined ? '<div class="card muted small">经济事件加载中…</div>' : `<div class="card" id="econbox">${econHTML(X, today)}</div>`;
    const earn = E === undefined ? '<div class="muted" style="padding:20px">加载中…</div>' : E.error ? `<div class="card muted">${E.error}</div>` : earningsHTML(E);
    el.innerHTML = econ + '<h3 class="ecohead">公司财报 <span class="muted small">按日期查看;小圆点表示那天有重要经济事件</span></h3>' + tabs + earn;
  };
  draw(undefined);
  X = await pX; if (gone()) return; draw(undefined);
  const E = await pE; if (gone()) return; draw(E);
}
function earningsHTML(E) {
  const logo = sym => `<img class="clogo" src="https://static2.finnhub.io/file/publicdatany/finnhubimage/stock_logo/${encodeURIComponent(sym)}.png" alt="${esc(sym[0])}" loading="lazy" onerror="this.outerHTML='<span class=clogo-fb>'+this.alt+'</span>'">`;
  return `<div class="grid2">${['盘前', '盘后'].map(k => `<div class="card sess"><h4>${k}发布 · ${E[k].length} 家 <span class="muted small">市值 > 50 亿美元</span></h4>
    ${E[k].length ? `<table><thead><tr><th>公司</th><th class="r">预期EPS</th><th class="r">预期营收</th></tr></thead><tbody>${E[k].map(e => `<tr><td class="cname">${logo(e.sym)}<div><span class="sym" data-go="${esc(e.sym)}">${esc(e.sym)}</span><span class="muted small cfull">${esc(e.name)}</span></div></td><td class="r">${e.eps}${e.cur ? ' <span class="muted small">' + esc(e.cur) + '</span>' : ''}</td><td class="r">${e.rev}</td></tr>`).join('')}</tbody></table>` : '<div class="muted small">暂无</div>'}</div>`).join('')}</div>`;
}
// ===== 涨跌幅榜 =====
async function renderMovers() {
  const el = $('#view-movers'); loading(el);
  let M = null; if (Data.loadMovers) { try { M = await Data.loadMovers(); } catch { } }
  if (state.tab !== 'movers') return;
  if (M) {   // 全市场榜单(已过滤 5 美元以下的小壳股)
    const mrow = x => `<tr><td><span class="sym" data-go="${esc(x.sym)}">${esc(x.sym)}</span> <span class="muted small">${esc(x.name)}</span></td><td class="r">${fmt(x.price)}</td><td class="r ${cls(x.pct)}">${sgn(x.pct)}%</td><td class="r muted small">${Number.isFinite(x.vol) && Number.isFinite(x.price) ? '成交额 ' + capStr(x.vol * x.price) : ''}</td></tr>`;
    const box = (t, b) => `<div class="card"><h3 style="margin-top:0">${t}</h3>${b.items.length ? `<table><tbody>${b.items.map(mrow).join('')}</tbody></table>` : '<div class="muted small">过滤小壳股后暂无</div>'}</div>`;
    el.innerHTML = `<div class="grid2">${box('涨幅榜 · 前 20', M.gainers)}${box('跌幅榜 · 前 20', M.losers)}${box('成交榜 · 前 20(按成交量)', M.actives)}</div><div class="muted small" style="padding:10px 4px">只列市值 20 亿美元以上、股价 5 美元以上的股票;数据来自 Yahoo,可能有延迟。</div>`;
    return;
  }
  try { await Data.refreshQuotes(universe()); } catch { }
  if (state.tab !== 'movers') return;
  const all = universe().map(Data.quote).filter(q => Number.isFinite(q.price)), top = (a, t) => `<div class="card"><h3 style="margin-top:0">${t}</h3><table><tbody>${a.map(q => qrow(q.sym)).join('')}</tbody></table></div>`;
  const byPct = [...all].sort((a, b) => b.pct - a.pct), byVol = [...all].sort((a, b) => b.volume * b.price - a.volume * a.price);
  el.innerHTML = `<div class="grid2">${top(byPct.slice(0, 10), '涨幅榜')}${top(byPct.slice(-10).reverse(), '跌幅榜')}${top(byVol.slice(0, 10), '成交额榜')}</div>`;
}
// ===== 股票推荐(只有一个组合:强趋势龙头,中期)=====
const capStr = n => !n ? '--' : n >= 1e12 ? (n / 1e12).toFixed(2) + 'T' : n >= 1e10 ? (n / 1e9).toFixed(0) + 'B' : n >= 1e9 ? (n / 1e9).toFixed(1) + 'B' : (n / 1e6).toFixed(0) + 'M';
const SESSION = { pre: '盘前', mid: '盘中(K 线未走完,收盘后会更新)', post: '盘后最终' };
const ST_LABEL = { NEW: '新入选', STILL_VALID: '持续在名单' };
const REGIME = { BULL: '牛市(SPY 在 200 日线上,50 日线上升)', BEAR: '熊市(SPY 在 200 日线下,200 日线下降)', NEUTRAL: '中性' };
const pickState = { open: new Set(), play: true };
function pickRow3(r, i, maxD) {      // 改版:一行一只,点开看全部指标(原有的指标一项不少)
  const p = (v, d = 0) => Number.isFinite(v) ? (v * 100).toFixed(d) + '%' : '--', rk = r.ranks || {}, open = pickState.open.has(r.sym);
  const kv = (l, v) => `<div><span class="muted small">${l}</span><b class="num">${v}</b></div>`;
  const fl = `<span class="fl ${r.status === 'NEW' ? 'ok' : ''}">${ST_LABEL[r.status] || esc(r.status)}</span>${r.beta >= 1.5 ? '<span class="fl w">高 beta</span>' : ''}${r.atrp >= 0.05 ? '<span class="fl w">日波动大</span>' : ''}${r.rsi >= 75 ? '<span class="fl w">RSI 偏热</span>' : ''}`;
  return `<article class="pk${open ? ' open' : ''}" data-n="${esc(r.sym)}" style="--i:${i}">
    <div class="pk-h" role="button" tabindex="0" aria-expanded="${open}" data-pktg="${esc(r.sym)}">
      <span class="pk-n">${String(i).padStart(2, '0')}</span>
      <span class="pk-id"><b class="sym" data-go="${esc(r.sym)}">${esc(r.sym)}</b><span class="muted small nm">${esc(r.name)}</span></span>
      <span class="pk-px num">${fmt(r.price)}</span>
      <b class="pk-d num ${cls(r.day)}">${sgn(r.day)}%</b>
      <span class="pk-dist"><span class="pk-bar"><i style="width:${Math.max(4, Math.min((r.dist200 || 0) / maxD * 100, 100)).toFixed(0)}%"></i></span><em class="num">${sgn(r.dist200 * 100, 0)}%</em></span>
      <span class="pk-fl">${fl}</span><i class="chev" aria-hidden="true"></i>
    </div>
    <div class="pk-fold"><div><div class="pk-det">${kv('离 200 日线', sgn(r.dist200 * 100, 0) + '%(同类前 ' + (100 - (rk.dist200 || 0) * 100).toFixed(0) + '%)')}${kv('3 个月', sgn(r.mom63 * 100, 0) + '%')}${kv('6 个月', sgn(r.mom126 * 100, 0) + '%')}${kv('市值', capStr(r.cap))}${kv('日波动 ATR', p(r.atrp, 1))}${kv('beta', r.beta)}${kv('RSI', r.rsi)}${kv('离 52 周高点回撤', p(r.dd52))}${kv('入选于', esc(r.since))}</div></div></div></article>`;
}
function pickBrief(t) {      // 推荐页概括句:名单数量、新入选、离 200 日线最远、beta 与波动最高
  const cf = t.confirmed || [];
  if (!cf.length) return '';
  const by = f => cf.slice().sort((a, b) => f(b) - f(a))[0], nNew = cf.filter(r => r.status === 'NEW').length, far = by(r => r.dist200 || 0), hb = by(r => r.beta || 0), ha = by(r => r.atrp || 0);
  return `<p class="brief" title="${BRIEF_TIP}">名单共 <b>${t.confirmedTotal}</b> 只${t.confirmedTotal > cf.length ? `,下面列出离 200 日线最远的前 ${cf.length} 只` : ''},其中 ${nNew} 只是新入选。离 200 日线最远的是 <b>${esc(far.sym)}</b>(<span class="up num">${sgn(far.dist200 * 100, 0)}%</span>);beta 最高的是 <b>${esc(hb.sym)}</b>(${hb.beta}),日波动最大的是 <b>${esc(ha.sym)}</b>(ATR ${(ha.atrp * 100).toFixed(1)}%)。</p>`;
}
async function renderPicks() {
  const el = $('#view-picks'); loading(el);
  let P = null; if (Data.loadPicks) { try { P = await Data.loadPicks(); } catch { } }
  if (state.tab !== 'picks') return;
  if (!P) { el.innerHTML = '<div class="card muted">暂无推荐数据。运行 python3 tools/picks.py 生成,或等待每日自动更新。</div>'; return; }
  if (P.version !== 3) { el.innerHTML = '<div class="card muted">推荐数据版本过旧,请重新运行 python3 tools/picks.py</div>'; return; }
  const t = P.presets[0], ru = P.rules || { entry: {}, stay: {} }, play = pickState.play; pickState.play = false;
  const top = k => `前 ${((1 - ru.entry[k]) * 100).toFixed(0)}%`, maxD = Math.max(0.01, ...t.confirmed.map(r => r.dist200 || 0));
  const fact = (l, v) => `<div><span>${l}</span><b>${v}</b></div>`;
  el.innerHTML = `<div class="pk-wrap${play ? ' play' : ''}">
    <header class="pk-head"><h2>每日推荐 · 强趋势龙头<span class="pk-tag">中期</span></h2>
      <div class="pk-facts">${fact('行情日期', esc(P.dataDate) + (P.session ? ' · ' + esc(SESSION[P.session] || '') : ''))}${fact('更新于', esc(P.asof))}${fact('合格股票', P.universe + ' 只')}${fact('市场环境', esc(REGIME[P.regime] || P.regime))}</div></header>
    ${pickBrief(t)}
    <section class="pk-rule">
      <div class="pk-rule-h">这个组合选什么</div>
      <div class="pk-crit"><div><b>${top('dist200')}</b><span>离 200 日线的距离</span></div><div><b>${top('atrp')}</b><span>日波动(ATR%)</span></div><div><b>${top('mom63')}</b><span>3 个月涨幅</span></div></div>
      <p>在市值 ≥ 50 亿美元、成交额靠前的一半股票里,同时满足:<b>离 200 日线的距离 ${top('dist200')}</b>、<b>日波动(ATR%)${top('atrp')}</b>、<b>3 个月涨幅 ${top('mom63')}</b>——也就是已经走出强趋势、而且波动较大的领涨龙头。适合的参考持有期是 <b>30 到 120 天</b>,不适合短线。已在名单里的股票,只要仍满足放宽后的条件就继续保留,名单不会天天换。</p>
      <p class="pk-risk"><b>要先知道</b>这是高 beta 的趋势押注。回测里组合的 beta 约 1.8,最大回撤约 -37%(标普 -19%),收益集中在少数年份和主题(AI、存储、加密龙头)。不是稳赢,不保证收益,可能亏损,请自行判断风险。</p>
    </section>
    <section class="pk-list">
      <div class="pk-list-h"><h3>${esc(t.name)}</h3><span class="muted small">当前名单 ${t.confirmedTotal} 只${t.confirmedTotal > t.confirmed.length ? `,显示离 200 日线最远的前 ${t.confirmed.length} 只` : ''}</span></div>
      ${t.confirmed.length ? `<div class="pk-lab muted small"><span></span><span>股票</span><span class="r">现价</span><span class="r">今日</span><span>离 200 日线</span><span></span><span></span></div>${t.confirmed.map((r, i) => pickRow3(r, i + 1, maxD)).join('')}` : '<div class="muted small" style="padding:8px 0">今天没有股票满足条件。不会为了凑数降低标准。</div>'}
      ${t.others && t.others.length ? `<div class="pk-more"><div class="small"><b>名单里的其他股票</b> <span class="muted">(共 ${t.others.length} 只)</span></div><div class="chips" style="margin-top:8px">${t.others.map(x => `<button class="chip" data-go="${esc(x)}">${esc(x)}</button>`).join('')}</div></div>` : ''}
      ${t.invalidated && t.invalidated.length ? `<div class="pk-more"><div class="small"><b>最近失效(跌出放宽后的条件)</b></div>${t.invalidated.map(x => `<div class="muted small" style="margin-top:4px"><span class="sym" data-go="${esc(x.sym)}">${esc(x.sym)}</span> ${esc(x.name)}(${esc(x.date)})</div>`).join('')}</div>` : ''}
    </section>
    <section class="pk-bt"><div class="pk-rule-h">回测结论(如实披露)</div>
      <p style="margin:6px 0">用约 1200 只股票、10 年日线回测:这类条件在样本内外都有正的超额收益,但<b>不是稳赢</b>。</p>
      <details><summary class="muted">查看依据和限制</summary>
        <ul class="clist">
          <li>每笔交易(60 天,样本外 2023 年起):扣掉 beta 后超额 +4.0%、原始超标普 +7.4%(按月 t=2.0);120 天组合扣 beta 超额 +8.3%。阈值周围的 96% 到 100% 组合样本外都为正,不是单个尖峰。</li>
          <li>但等权组合的 beta 约 1.8 到 1.95:样本外年化 +34% 到 +47%,最大回撤约 -37%,标普是 +20% / -19%。和「同 beta 的杠杆标普」比,30、60 天组合多约 6 到 9 个百分点,<b>120 天组合没有跑赢</b>;夏普都低于杠杆标普。样本内的优势(+30% 对 +10%)比样本外大得多,优势在衰减。</li>
          <li>收益集中:2020 年和 2025 年贡献最大,2021 年、2026 年为负;样本外贡献最大的 10 只(LITE、WDC、MU、STX、PLTR、BE、APP、CIEN、VST、MSTR 等)占正贡献的 60% 到 70%。</li>
          <li>幸存者偏差去不掉(回测股票池里没有退市的公司),这类「强趋势、高波动」的选股方法对它最敏感;用「当时估计市值」筛选后结果几乎不变,说明不只是「今天才变大」的前视偏差。</li>
          <li>我们也测过其他条件(趋势+基本面、强势回调、超跌反转、短线「超跌-企稳-放量反弹」形态、短线 1 到 10 天的各种变量),样本外没有稳定优势,已不再使用。</li>
        </ul>
        <div class="muted">限制:只测了技术条件;样本外 2023 年起基本是牛市;试了很多参数组合,有运气成分。完整报告在代码仓库的 tools/signal_report.md、signal_validation.md、signal_validation2.md。</div>
      </details></section>
    <div class="muted small" style="padding:18px 2px;line-height:1.7">这是模型按事先写好的条件给出的信号,不保证收益,可能亏损,请自行判断风险。市场数据来自 Yahoo 免费接口,可能有延迟或错误。</div></div>`;
}
document.addEventListener('click', e => {      // 推荐页:点一行展开/收起(点代码仍是打开个股)
  const tg = e.target.closest('[data-pktg]');
  if (tg && !e.target.closest('[data-go]')) { const b = tg.closest('.pk'), on = !b.classList.contains('open'); b.classList.toggle('open', on); tg.setAttribute('aria-expanded', on); on ? pickState.open.add(b.dataset.n) : pickState.open.delete(b.dataset.n); }
});
document.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('.pk-h')) { e.preventDefault(); e.target.click(); } });
document.addEventListener('pointermove', e => { const t = e.target.closest && e.target.closest('.pk-h'); if (!t) return; const r = t.getBoundingClientRect(); t.style.setProperty('--mx', (e.clientX - r.left) + 'px'); t.style.setProperty('--my', (e.clientY - r.top) + 'px'); });
// ===== 宏观 =====
function spark(v, w = 120, h = 34) {
  if (!v || v.length < 2) return ''; const lo = Math.min(...v), hi = Math.max(...v), r = hi - lo || 1;
  const pts = v.map((y, i) => (i / (v.length - 1) * w).toFixed(1) + ',' + (h - 3 - (y - lo) / r * (h - 6)).toFixed(1)).join(' ');
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>`;
}
const MAC_TXT = {
  DGS10: { what: '借钱给美国政府 10 年,每年能拿到的利息率。它是全球资产定价的「地板」:无风险的钱都能拿这个利率,股票就得提供更高回报才有吸引力。',
    mean: '收益率上升:股票(尤其高估值的成长股)压力变大,资金容易流向债券;收益率下降:通常利好成长股,但如果是因为担心衰退才下降,要警惕。',
    watch: '看通胀能不能继续回落、美联储降息的节奏,以及美国政府发债(赤字)的规模,这几件事都会推动它。' },
  PAYEMS: { what: '美国每个月比上个月多出多少个非农就业岗位(千人),是美国经济热度最直观的数字,每月第一个周五公布。',
    mean: '太强:市场担心通胀回升、美联储不敢降息,股票可能反而跌;太弱:担心衰退。最理想的是不冷不热。新增岗位长期低于约 10 万,常被看作劳动力市场在降温(各机构口径不同)。',
    watch: '除了这个数,还要看失业率、薪资增速和前两个月数据的修正,修正有时比新数还重要。' },
  UNRATE: { what: '想找工作却没找到工作的人占劳动力的比例。它是美联储两大目标之一(充分就业)。',
    mean: '失业率低:经济强但工资压力大,通胀不易降;失业率快速上升:降息预期会升温,但也说明经济在变差。常用的衰退信号之一(萨姆规则):失业率 3 个月均值比过去一年的低点高出 0.5 个百分点。',
    watch: '看它是缓慢爬升还是突然跳升;跳升比绝对水平更要紧。' },
  CPIAUCSL: { what: '居民日常消费品和服务价格,和一年前相比涨了多少(同比)。它是衡量通胀最常用的数字,每月中旬公布。',
    mean: '通胀高:美联储不会降息,甚至要加息,压制股票估值;通胀回落:给降息打开空间。美联储正式盯的指标是 PCE 通胀,目标是 2%,CPI 一般比 PCE 略高一点。',
    watch: '看「核心 CPI」(剔除食品和能源)和房租项,它们更能反映通胀是否真的在下来。' },
  FEDFUNDS: { what: '美联储的政策利率,指银行之间隔夜互相拆借的实际利率(这里是月平均值)。它决定了整个经济的资金成本。',
    mean: '降息:钱变便宜,对股票估值、房地产、小盘股偏利好;加息或维持高位:资金成本高,压制估值。市场交易的往往不是当下的利率,而是「未来会降几次」。',
    watch: '看美联储每年 8 次的议息会议、会后的新闻发布会和每季度的利率预测(点阵图);「未来预期」一栏里的数字就来自官员的预测。' }
};
async function renderMacro() {
  const el = $('#view-macro'); loading(el);
  let M = null; if (Data.loadMacro) { try { M = await Data.loadMacro(); } catch { } }
  if (state.tab !== 'macro') return;
  if (!M || !M.items.length) { el.innerHTML = '<div class="card muted">暂无宏观数据</div>'; return; }
  const exp = i => {
    const blocks = (i.expect || []).map(e => {
      const pts = e.points.map(q => /^\d{4}$/.test(q.k) ? `${q.k} 年底 <b>${q.v.toFixed(2)}%</b>` : `<b>${q.v.toFixed(2)}%</b>`).join(' · ');
      return `<div class="small">${esc(e.label)}:${pts}</div>`;
    }).join('');
    return blocks || '<div class="small muted">这项暂时没有可用的官方预测数据</div>';
  };
  const card = i => { const d = i.prev == null ? NaN : i.value - i.prev, t = MAC_TXT[i.id] || {}, dec = i.unit === '千人' ? 0 : 2;
    return `<div class="card mac2"><div class="mhead"><div><div class="muted small">${esc(i.name)}</div><div class="mv"><b>${fmt(i.value, dec)}</b><span class="muted small"> ${esc(i.unit)}</span>
      <span class="${Number.isFinite(d) ? cls(d) : 'muted'} small" style="margin-left:10px">${Number.isFinite(d) ? '较上期 ' + sgn(d, dec) : ''}</span></div><div class="muted small">${esc(i.date)}</div></div><span class="spk">${spark(i.hist)}</span></div>
      <div class="mtxt"><div><span class="muted small">这是什么</span><p>${esc(t.what || '')}</p></div><div><span class="muted small">对市场意味着什么</span><p>${esc(t.mean || '')}</p></div>
      <div><span class="muted small">未来预期</span>${exp(i)}<p class="muted small" style="margin-top:6px">${esc(t.watch || '')}</p></div></div></div>`; };
  el.innerHTML = `<div class="macgrid">${M.items.map(card).join('')}</div>
    <div class="card"><h3 style="margin-top:0">未来一个月重要数据发布</h3>${M.calendar.length ? `<table><tbody>${M.calendar.map(x => `<tr><td class="muted">${esc(x.date)}</td><td>${esc(x.name)}</td></tr>`).join('')}</tbody></table>` : '<div class="muted small">暂无</div>'}</div>
    <div class="muted small" style="padding:6px 4px;line-height:1.7">数据来自美联储圣路易斯分行 FRED,发布日期以官方为准。「未来预期」是美联储官员(FOMC 经济预测摘要中位数)和债券市场的预期,不是预测保证,也不是投资建议;预测会随新数据调整。解释文字是一般性介绍。</div>`;
}
// ===== 推送提醒 =====
async function renderAlerts() {
  const el = $('#view-alerts');
  el.innerHTML = `<div class="card"><h3 style="margin-top:0">市场快讯</h3><ul class="news" id="macroNews"><li class="muted">加载中…</li></ul></div>`;
  let l; try { l = await Data.loadNews(''); } catch { l = { error: '新闻加载失败' }; }
  if (state.tab === 'alerts') $('#macroNews').innerHTML = newsHTML(l);
}
const renderers = { screen: () => { const v = $('#view-screen'); if (!v.innerHTML.trim() || !v.contains(document.activeElement)) renderScreen(); }, mylist: renderWatch, sectors: renderSectors, earnings: renderEarnings, movers: renderMovers, picks: renderPicks, macro: renderMacro, alerts: renderAlerts };
document.addEventListener('click', e => {
  const go = e.target.closest('[data-go]'); if (go) selectStock(go.dataset.go);
  if (e.target.dataset.day !== undefined) { state.day = +e.target.dataset.day; renderEarnings(); }
});

// ===== 标签页 / 刷新 =====
function switchTab(t) {
  state.tab = t; if (t === 'sectors') secState.play = true; if (t === 'picks') pickState.play = true;
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('hidden', v.id !== 'view-' + t));
  if (renderers[t]) renderers[t](); else { renderWatch(); renderDetail(); }
}
$('#tabs').addEventListener('click', e => { if (e.target.dataset.tab) switchTab(e.target.dataset.tab); });

const coreSymbols = () => [...new Set([...Data.INDICES.map(i => i[0]), ...state.watch, ...state.holdings.map(h => h.sym), state.sel])].filter(Boolean);
let lastOk = 0, liveErr = false;
function updLive() {      // 右上角:实时 · N 秒前更新
  const el = $('#liveTxt'); if (!el) return;
  const n = lastOk ? Math.max(0, Math.round((Date.now() - lastOk) / 1000)) : 0;
  el.textContent = liveErr ? '数据连接异常' : Data.mode === 'live' ? `实时 · ${n} 秒前更新` : '模拟数据';
  $('#liveInd').classList.toggle('bad', liveErr);
}
function setBadge(err) {
  const b = $('#dataMode'); b.textContent = err ? '数据连接异常' : Data.mode === 'live' ? '实时数据' : '模拟数据';
  b.className = 'badge' + (Data.mode === 'live' && !err ? ' live' : '');
  liveErr = !!err; if (!err) lastOk = Date.now(); updLive();
}
let left = REFRESH, busy = false;
async function refresh() {
  if (busy) return; busy = true;
  try {
    marketStatus();
    let err = false;
    try { await Data.refreshQuotes([...coreSymbols(), ...(['sectors', 'movers'].includes(state.tab) ? universe() : [])]); } catch { err = true; }
    setBadge(err); renderIndices(); renderWatch();
    if (state.tab === 'watch') {
      const h = $('#dhead'); if (h) h.innerHTML = headHTML(state.sel);   // 只更新报价头部,不打断图表悬停
      loadStats(state.sel);
      const s = state.sel, p = state.period, calm = () => state.sel === s && state.period === p && state.tab === 'watch' && state.hover < 0 && !ptr.drag && V;
      if (calm()) {
        if (isIntra(p)) {   // 分钟周期:重新取最新K线,并保持你当前看的位置
          const old = V.bars;
          Data.loadBars(s, p).then(() => { if (calm()) { rebase(old, Data.bars(s, p).bars); refreshChart(); } }).catch(() => { });
        } else refreshChart();   // 日K及以上:用最新报价更新最后一根
      }
    } else if (renderers[state.tab]) renderers[state.tab]();
  } finally { busy = false; }
}
setInterval(() => { left--; $('#countdown').textContent = Math.max(left, 0); updLive(); if (left <= 0) { left = REFRESH; refresh(); } }, 1000);
window.addEventListener('resize', () => state.tab === 'watch' && drawCharts());

async function init() {
  if (!location.search.includes('mock')) {
    try { const r = await fetch('/api/status'); if (r.ok) { const st = await r.json(); if (st.finnhub !== undefined) { Data = LiveData; if (typeof initAuth === 'function') initAuth(st.auth).catch(() => { }); } } } catch { }
  }
  marketStatus(); let err = false;
  try { await Data.refreshQuotes(coreSymbols()); } catch { err = true; }
  setBadge(err); renderIndices(); renderWatch(); renderDetail(); $('#countdown').textContent = left;
  loadIdxSpark();
}
// ===== 键盘:/ 聚焦搜索;← → 在自选股之间切换 =====
document.addEventListener('keydown', e => {
  const t = e.target, typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === '/') { e.preventDefault(); if (state.tab !== 'watch') switchTab('watch'); $('#addInput').focus(); return; }
  if ((e.key === 'Delete' || e.key === 'Backspace') && draw.sel && V && $('#cv')) { e.preventDefault(); dwDelSel(); dwTools(); paint(); return; }
  if (e.key === 'Escape' && (draw.pend || draw.meas || draw.tool !== 'cur' || draw.sel) && V && $('#cv')) { draw.pend = null; draw.meas = null; draw.tool = 'cur'; draw.sel = null; dwTools(); paint(); }
});
init();
