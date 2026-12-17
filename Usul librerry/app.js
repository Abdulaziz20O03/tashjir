/* =====================================================
   Usul Kutubxona — Reader App Engine v3
   Collapsible Sidebar + Focus Zoom + Smooth Map + RTL Fixes
   ===================================================== */

const cfg = window.APP_CONFIG || {};
const sb = (window.supabase && cfg.SUPABASE_URL && cfg.SUPABASE_KEY)
  ? window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_KEY)
  : null;

let allBooks = [];
let allChapters = [];
let currentBookId = null;
let currentChapterIdx = 0;
let currentMode = 'map';
let currentSession = null;

let fontScale = parseFloat(localStorage.getItem('usul_font_scale') || '1') || 1;
document.documentElement.style.setProperty('--font-scale', fontScale);

let focusZoom = parseFloat(localStorage.getItem('usul_focus_zoom') || '1') || 1;
focusZoom = Math.min(1.8, Math.max(0.55, focusZoom));
document.documentElement.style.setProperty('--focus-zoom', focusZoom);

if (localStorage.getItem('usul_theme') === 'dark') {
  document.documentElement.setAttribute('data-theme', 'dark');
}

const appShell = document.getElementById('app-shell');
if (localStorage.getItem('usul_sidebar_collapsed') === '1') {
  appShell.classList.add('sidebar-collapsed');
}

// Map state
let panX = 0, panY = 0, scale = 1;
let lastOffsetX = 0, lastOffsetY = 0;
let stageW = 0, stageH = 0;
let nodeIndex = {};
let nodeParents = {};
let flashNodeId = null;

// Focus mode state
let focusNodeId = null;
let focusFlashId = null;

const mapView = document.getElementById('map-view');
const focusView = document.getElementById('focus-view');
const focusScroll = document.getElementById('focus-scroll');
const stage = document.getElementById('stage');
const edgesSvg = document.getElementById('edges-svg');
const nodesLayer = document.getElementById('nodes-layer');
const outlineView = document.getElementById('outline-view');
const stateOverlay = document.getElementById('state-overlay');
const statusBanner = document.getElementById('status-banner');
const statusBannerText = document.getElementById('status-banner-text');

document.getElementById('app-title').textContent = cfg.APP_TITLE || 'أصول الفقه — المكتبة التفاعلية';
document.getElementById('app-subtitle').textContent = cfg.APP_SUBTITLE || 'الشجرات الفقهية والأصولية';
updateThemeIcon();
updateFocusZoomLabel();

// =====================================================
// UTILITIES
// =====================================================
function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function normalizeArabic(text) {
  return String(text || '')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .toLowerCase();
}

function highlightMatch(text, rawQuery) {
  const safe = String(text == null ? '' : text);
  const qNorm = normalizeArabic(rawQuery).trim();
  if (!qNorm) return escapeHtml(safe);
  const chars = Array.from(safe);
  let normStr = '';
  const mapIdx = [];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (/[\u064B-\u065F\u0670\u0640]/.test(ch)) continue;
    normStr += ch.replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').toLowerCase();
    mapIdx.push(i);
  }
  const ranges = [];
  let pos = 0;
  while ((pos = normStr.indexOf(qNorm, pos)) !== -1) {
    const origStart = mapIdx[pos];
    let origEnd = mapIdx[pos + qNorm.length - 1] + 1;
    while (origEnd < chars.length && /[\u064B-\u065F\u0670\u0640]/.test(chars[origEnd])) origEnd++;
    ranges.push([origStart, origEnd]);
    pos += qNorm.length;
  }
  if (!ranges.length) return escapeHtml(safe);
  let out = '';
  let last = 0;
  for (const [s, e] of ranges) {
    out += escapeHtml(chars.slice(last, s).join(''));
    out += '<mark class="hl">' + escapeHtml(chars.slice(s, e).join('')) + '</mark>';
    last = e;
  }
  out += escapeHtml(chars.slice(last).join(''));
  return out;
}

function toArabicDigits(num) {
  const map = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
  return String(num).replace(/\d/g, d => map[Number(d)]);
}

function countTreeNodes(node) {
  if (!node) return 0;
  return 1 + (node.children || []).reduce((sum, ch) => sum + countTreeNodes(ch), 0);
}

function shortLabelForNode(node, maxLen) {
  const limit = maxLen || 30;
  if (node.tag && node.tag.length <= limit) return node.tag;
  const txt = node.title || '';
  return txt.length > limit ? txt.slice(0, limit) + '…' : txt;
}

function prepChapterTree(chapter, chIdx) {
  let counter = 1;
  const raw = chapter.tree_json || { title: chapter.tab_label || '...', children: [] };
  const clone = JSON.parse(JSON.stringify(raw));
  function walk(node, depth, inheritedColor) {
    node._id = `c${chIdx}_n${counter++}`;
    node._depth = depth;
    node._color = node.color || inheritedColor || '#0F6E56';
    node.children = Array.isArray(node.children) ? node.children : [];
    node._collapsed = depth >= 2 && node.children.length > 0;
    for (const ch of node.children) walk(ch, depth + 1, node._color);
  }
  walk(clone, 0, '#0F6E56');
  chapter._tree = clone;
  chapter._nodeCount = countTreeNodes(clone);
}

function getBookChapters(bookId) {
  return allChapters
    .filter(ch => ch.book_id === bookId)
    .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
}

function getCurrentBook() {
  return allBooks.find(b => b.id === currentBookId) || null;
}

function getCurrentChapter() {
  const list = getBookChapters(currentBookId);
  return list[currentChapterIdx] || null;
}

function showBanner(msg) {
  if (!msg) {
    statusBanner.classList.remove('show');
    statusBannerText.textContent = '';
    return;
  }
  statusBannerText.textContent = msg;
  statusBanner.classList.add('show');
}

function dismissBanner() {
  statusBanner.classList.remove('show');
  if (currentMode === 'map') {
    requestAnimationFrame(() => applyTransform(false));
  } else if (currentMode === 'focus') {
    requestAnimationFrame(drawFocusConnectors);
  }
}

function showStateCard(title, message, showAdminBtn, extraBtnHtml) {
  stateOverlay.style.display = 'flex';
  stateOverlay.innerHTML = `
    <div class="state-card">
      <h2>${escapeHtml(title)}</h2>
      <p>${escapeHtml(message)}</p>
      <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">
        ${showAdminBtn ? '<a href="admin.html" class="btn-primary">Admin panelga o‘tish</a>' : ''}
        ${extraBtnHtml || ''}
      </div>
    </div>
  `;
}

// =====================================================
// DATA LOADING (Supabase + Local Cache fallback)
// =====================================================
async function initApp() {
  if (!sb) {
    showStateCard(
      'Konfiguratsiya xatosi',
      'Supabase JS yoki config.js yuklanmadi. Live Server orqali ochganingizni va internet borligini tekshiring.',
      true
    );
    return;
  }

  try {
    const { data: sessionData } = await sb.auth.getSession();
    currentSession = sessionData ? sessionData.session : null;
    if (currentSession && currentSession.user) {
      document.getElementById('admin-status-text').textContent = '⚙️ Admin (' + currentSession.user.email.split('@')[0] + ')';
    }
  } catch (e) {
    currentSession = null;
  }

  try {
    const [booksRes, chaptersRes] = await Promise.all([
      sb.from('books').select('*').order('sort_order', { ascending: true }).order('created_at', { ascending: true }),
      sb.from('chapters').select('*').order('sort_order', { ascending: true }).order('updated_at', { ascending: true })
    ]);

    if (booksRes.error) throw booksRes.error;
    if (chaptersRes.error) throw chaptersRes.error;

    allBooks = booksRes.data || [];
    allChapters = chaptersRes.data || [];

    if (!currentSession) {
      try {
        localStorage.setItem(cfg.CACHE_KEY || 'usul_library_cache_v1', JSON.stringify({
          savedAt: new Date().toISOString(),
          books: allBooks,
          chapters: allChapters
        }));
      } catch (e) {}
    }

    if (currentSession) {
      showBanner('Admin rejimi faol — qoralama (yopiq) kitob va boblar ham ko‘rinmoqda.');
    } else {
      showBanner('');
    }
  } catch (err) {
    console.warn('Supabase error:', err);
    const cachedRaw = localStorage.getItem(cfg.CACHE_KEY || 'usul_library_cache_v1');
    if (cachedRaw) {
      const cached = JSON.parse(cachedRaw);
      allBooks = cached.books || [];
      allChapters = cached.chapters || [];
      showBanner('Internet yoki serverga ulanib bo‘lmadi — oxirgi saqlangan kesh ko‘rsatilmoqda.');
    } else {
      showStateCard(
        'Bazaga ulanib bo‘lmadi',
        'Xato tafsiloti: ' + (err.message || err) + '. SQL jadvallari yaratilgani va internet borligini tekshiring.',
        true,
        '<button type="button" class="dock-btn" onclick="location.reload()">Qayta urinish</button>'
      );
      return;
    }
  }

  allChapters.forEach((ch, idx) => prepChapterTree(ch, idx));

  if (allBooks.length === 0 || allChapters.length === 0) {
    showStateCard(
      'Baza hozircha bo‘sh',
      allBooks.length === 0
        ? 'Admin panelga kirib, tayyor "Nur al-Anvor (269–287)" kitobini 1 bosishda yuklashingiz yoki yangi kitob yaratishingiz mumkin.'
        : 'Kitob yaratilgan, lekin hali ichiga bob/shajara qo‘shilmagan (yoki ommaga ochiq qilinmagan).',
      true
    );
    return;
  }

  const params = new URLSearchParams(location.search);
  const slugParam = params.get('book');
  const chParam = parseInt(params.get('ch'), 10);
  const matchedBook = slugParam ? allBooks.find(b => b.slug === slugParam) : null;
  currentBookId = matchedBook ? matchedBook.id : (allBooks.find(b => getBookChapters(b.id).length > 0)?.id || allBooks[0].id);

  const curChapters = getBookChapters(currentBookId);
  currentChapterIdx = (!isNaN(chParam) && chParam >= 0 && chParam < curChapters.length) ? chParam : 0;

  const ch = getCurrentChapter();
  focusNodeId = ch && ch._tree ? ch._tree._id : null;

  stateOverlay.style.display = 'none';
  renderBookSelect();
  renderChapterLists();
  renderHeaderMeta();

  renderMap(null);
  requestAnimationFrame(() => fitView(true, false));
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => {
      if (currentMode === 'map') {
        renderMap(null);
        fitView(true, false);
      } else if (currentMode === 'focus') {
        drawFocusConnectors();
      }
    });
  }
  renderOutline('');
}

// =====================================================
// SIDEBAR, TABS & HEADERS
// =====================================================
function toggleDesktopSidebar() {
  const collapsed = appShell.classList.toggle('sidebar-collapsed');
  try {
    localStorage.setItem('usul_sidebar_collapsed', collapsed ? '1' : '0');
  } catch (e) {}
  requestAnimationFrame(() => {
    if (currentMode === 'map') {
      applyTransform(false);
    } else if (currentMode === 'focus') {
      drawFocusConnectors();
    }
  });
}

function renderBookSelect() {
  const sel = document.getElementById('book-select');
  sel.innerHTML = allBooks.map(b => {
    const draft = b.is_public ? '' : ' [Qoralama]';
    return `<option value="${escapeHtml(b.id)}" ${b.id === currentBookId ? 'selected' : ''}>${escapeHtml(b.title)}${draft}</option>`;
  }).join('');
  sel.onchange = () => {
    currentBookId = sel.value;
    currentChapterIdx = 0;
    const ch = getCurrentChapter();
    focusNodeId = ch && ch._tree ? ch._tree._id : null;
    closeDetailDrawer();
    renderChapterLists();
    renderHeaderMeta();
    renderActiveView(false);
  };
  document.getElementById('books-count-label').textContent = allBooks.length + ' ta';
}

function renderChapterLists() {
  const list = getBookChapters(currentBookId);
  const sideEl = document.getElementById('sidebar-chapters');
  const mobEl = document.getElementById('mobile-tabs');

  if (!list.length) {
    sideEl.innerHTML = '<div style="padding:14px;font-family:var(--font-ui);font-size:12.5px;color:var(--text-muted);text-align:center;" dir="ltr">Bu kitobda hali ochiq bob yo‘q.</div>';
    mobEl.innerHTML = '';
    return;
  }

  sideEl.innerHTML = list.map((ch, idx) => `
    <button type="button" class="chapter-item ${idx === currentChapterIdx ? 'active' : ''}" data-idx="${idx}">
      <span class="chapter-num">${escapeHtml(ch.num_label || String(idx + 1))}</span>
      <span class="chapter-meta">
        <span class="chapter-label">${escapeHtml(ch.tab_label)}</span>
        <span class="chapter-sub">
          <span dir="ltr">${ch._nodeCount} ta tugun</span>
          ${!ch.is_public ? '<span class="draft-badge">Qoralama</span>' : ''}
        </span>
      </span>
    </button>
  `).join('');

  sideEl.querySelectorAll('.chapter-item').forEach(btn => {
    btn.addEventListener('click', () => {
      switchChapter(parseInt(btn.dataset.idx, 10));
      toggleSidebar(false);
    });
  });

  mobEl.innerHTML = list.map((ch, idx) => `
    <button type="button" class="pill-tab ${idx === currentChapterIdx ? 'active' : ''}" data-idx="${idx}" id="mob-tab-${idx}">
      <span class="num">${escapeHtml(ch.num_label || String(idx + 1))}</span>
      <span>${escapeHtml(ch.tab_label)}</span>
    </button>
  `).join('');

  mobEl.querySelectorAll('.pill-tab').forEach(btn => {
    btn.addEventListener('click', () => switchChapter(parseInt(btn.dataset.idx, 10)));
  });

  const activeMob = document.getElementById('mob-tab-' + currentChapterIdx);
  if (activeMob && activeMob.scrollIntoView) {
    activeMob.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
  }
}

function buildPagerHtml(list) {
  const atStart = currentChapterIdx <= 0;
  const atEnd = currentChapterIdx >= list.length - 1;
  const prevLabel = !atStart ? ('→ ' + (list[currentChapterIdx - 1].short_label || list[currentChapterIdx - 1].tab_label)) : '→ بداية الكتاب';
  const nextLabel = !atEnd ? ((list[currentChapterIdx + 1].short_label || list[currentChapterIdx + 1].tab_label) + ' ←') : 'نهاية الصفحات ←';
  return `
    <button type="button" class="pager-btn" ${atStart ? 'disabled' : ''} onclick="stepChapter(-1)">${escapeHtml(prevLabel)}</button>
    <button type="button" class="pager-btn primary" ${atEnd ? 'disabled' : ''} onclick="stepChapter(1)">${escapeHtml(nextLabel)}</button>
  `;
}

function renderHeaderMeta() {
  const book = getCurrentBook();
  const list = getBookChapters(currentBookId);
  const ch = getCurrentChapter();

  document.getElementById('mobile-book-title').textContent = book ? book.title : (cfg.APP_TITLE || '');
  document.getElementById('mobile-chapter-sub').textContent = ch ? (ch.subtitle || ch.tab_label) : '—';
  document.getElementById('desktop-chapter-title').textContent = ch ? ch.tab_label : '—';
  document.getElementById('desktop-chapter-sub').textContent = ch ? (ch.subtitle || '') : '';
  document.getElementById('footer-note').textContent = ch ? (ch.footer_note || '') : '';
  document.getElementById('focus-footer-note').textContent = ch ? (ch.footer_note || '') : '';
  document.getElementById('outline-info-badge').innerHTML = ch
    ? `${book ? escapeHtml(book.title) + ' • ' : ''}<span dir="ltr" style="unicode-bidi:isolate;">${ch._nodeCount} ta tugun</span>`
    : '';

  const atStart = currentChapterIdx <= 0;
  const atEnd = currentChapterIdx >= list.length - 1;
  ['top-prev', 'dock-prev'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.disabled = atStart;
  });
  ['top-next', 'dock-next'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.disabled = atEnd;
  });

  const pagerHtml = buildPagerHtml(list);
  document.getElementById('outline-pager').innerHTML = pagerHtml;
  document.getElementById('focus-pager').innerHTML = pagerHtml;
}

function renderActiveView(skipFit) {
  if (currentMode === 'map') {
    renderMap(null);
    if (!skipFit) fitView(true, false);
  } else if (currentMode === 'focus') {
    renderFocusView();
  } else {
    renderOutline(getSearchQuery());
  }
}

function switchChapter(idx, opts) {
  const list = getBookChapters(currentBookId);
  if (idx < 0 || idx >= list.length) return;
  currentChapterIdx = idx;
  const ch = getCurrentChapter();
  focusNodeId = ch && ch._tree ? ch._tree._id : null;
  closeDetailDrawer();
  renderChapterLists();
  renderHeaderMeta();
  renderMap(null);
  if (!opts || !opts.skipFit) {
    fitView(true, false);
  }
  if (currentMode === 'focus') {
    renderFocusView();
    if (focusScroll) focusScroll.scrollTop = 0;
  }
  if (!opts || !opts.keepSearch) {
    renderOutline(getSearchQuery());
  }
  outlineView.scrollTop = 0;
}

function stepChapter(delta) {
  switchChapter(currentChapterIdx + delta);
}

function toggleSidebar(open) {
  document.getElementById('sidebar').classList.toggle('open', open);
  document.getElementById('sidebar-backdrop').classList.toggle('open', open);
}

// =====================================================
// 1. RTL MIND MAP ENGINE (Smooth Zoom + Soft Bounds + Auto-Pan)
// =====================================================
function getMaxWidth(depth) {
  if (depth === 0) return 260;
  if (depth === 1) return 280;
  if (depth === 2) return 310;
  return 350;
}

function collectVisible(node, list, parent) {
  list.push(node);
  nodeIndex[node._id] = node;
  nodeParents[node._id] = parent || null;
  if (!node._collapsed) {
    for (const ch of node.children) collectVisible(ch, list, node);
  }
}

function createNodeElement(node) {
  const el = document.createElement('div');
  const isLeaf = node.children.length === 0;
  el.className = 'mm-node depth-' + node._depth + (isLeaf ? ' depth-leaf' : ' has-children') + (flashNodeId === node._id ? ' flash-match' : '');
  el.style.setProperty('--node-color', node._color);
  el.style.maxWidth = getMaxWidth(node._depth) + 'px';
  el.dataset.id = node._id;

  let html = '';
  if (node.tag) html += '<span class="node-tag">' + escapeHtml(node.tag) + '</span>';
  html += '<span class="node-title">' + escapeHtml(node.title) + '</span>';
  if (node.note) html += '<span class="note-dot" title="Izoh mavjud">izoh</span>';
  if (node.sub) html += '<div class="node-sub">' + escapeHtml(node.sub) + '</div>';
  el.innerHTML = html;

  const infoBtn = document.createElement('button');
  infoBtn.type = 'button';
  infoBtn.className = 'info-trigger';
  infoBtn.textContent = 'i';
  infoBtn.title = 'To‘liq ko‘rish';
  infoBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    openDetailDrawer(node);
  });
  el.appendChild(infoBtn);

  if (!isLeaf) {
    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = 'toggle-pill' + (node._collapsed ? ' collapsed' : '');
    pill.textContent = node._collapsed ? ('+' + node.children.length) : '−';
    el.appendChild(pill);

    el.addEventListener('click', (e) => {
      if (wasDragging) return;
      e.stopPropagation();
      toggleNode(node._id);
    });
  } else {
    el.addEventListener('click', (e) => {
      if (wasDragging) return;
      e.stopPropagation();
      openDetailDrawer(node);
    });
  }

  return el;
}

const GAP_X = 52;
const GAP_Y = 12;
const PAD = 56;

function computeSubtreeHeight(node) {
  if (node._collapsed || node.children.length === 0) {
    node._subH = node._h;
    return node._subH;
  }
  let total = 0;
  for (let i = 0; i < node.children.length; i++) {
    total += computeSubtreeHeight(node.children[i]);
    if (i > 0) total += GAP_Y;
  }
  node._childrenH = total;
  node._subH = Math.max(node._h, total);
  return node._subH;
}

function layoutRTL(node, rightX, centerY) {
  node._right = rightX;
  node._left = rightX - node._w;
  node._cy = centerY;
  node._top = centerY - node._h / 2;
  if (!node._collapsed && node.children.length > 0) {
    let curY = centerY - node._childrenH / 2;
    const childRight = node._left - GAP_X;
    for (const ch of node.children) {
      const chCy = curY + ch._subH / 2;
      layoutRTL(ch, childRight, chCy);
      curY += ch._subH + GAP_Y;
    }
  }
}

function clampPan() {
  const vw = mapView.clientWidth;
  const vh = mapView.clientHeight;
  if (!vw || !vh || !stageW || !stageH) return;
  const scaledW = stageW * scale;
  const scaledH = stageH * scale;
  const marginX = Math.min(120, vw * 0.25);
  const marginY = Math.min(100, vh * 0.22);
  const minPanX = marginX - scaledW;
  const maxPanX = vw - marginX;
  const minPanY = marginY - scaledH;
  const maxPanY = vh - marginY;
  if (panX < minPanX) panX = minPanX;
  if (panX > maxPanX) panX = maxPanX;
  if (panY < minPanY) panY = minPanY;
  if (panY > maxPanY) panY = maxPanY;
}

function applyTransform(animate) {
  clampPan();
  if (animate) {
    stage.classList.add('animating');
    clearTimeout(applyTransform._t);
    applyTransform._t = setTimeout(() => stage.classList.remove('animating'), 260);
  } else {
    stage.classList.remove('animating');
  }
  stage.style.transform = `translate(${panX}px, ${panY}px) scale(${scale})`;
  const labelEl = document.getElementById('map-zoom-label');
  if (labelEl) labelEl.textContent = Math.round(scale * 100) + '%';
}

function nudgeSubtreeIntoView(parentNode) {
  const vw = mapView.clientWidth;
  const vh = mapView.clientHeight;
  if (!vw || !vh || !parentNode || parentNode._collapsed || !parentNode.children.length) return;

  let minLeft = parentNode._left;
  let maxRight = parentNode._right;
  let minTop = parentNode._top;
  let maxBottom = parentNode._top + parentNode._h;

  for (const ch of parentNode.children) {
    if (ch._left < minLeft) minLeft = ch._left;
    if (ch._right > maxRight) maxRight = ch._right;
    if (ch._top < minTop) minTop = ch._top;
    if (ch._top + ch._h > maxBottom) maxBottom = ch._top + ch._h;
  }

  const sLeft = (minLeft + lastOffsetX) * scale + panX;
  const sRight = (maxRight + lastOffsetX) * scale + panX;
  const sTop = (minTop + lastOffsetY) * scale + panY;
  const sBottom = (maxBottom + lastOffsetY) * scale + panY;

  const padL = 24, padR = 24, padT = 24, padB = 76;
  let dx = 0, dy = 0;

  if (sLeft < padL) {
    const wantDx = padL - sLeft;
    dx = Math.min(wantDx, Math.max(0, (vw - padR) - sRight));
  }
  if (sTop < padT && sBottom <= vh - padB) {
    dy = padT - sTop;
  } else if (sBottom > vh - padB && sTop >= padT) {
    dy = (vh - padB) - sBottom;
    if (sTop + dy < padT) dy = padT - sTop;
  }

  if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
    panX += dx;
    panY += dy;
    applyTransform(true);
  }
}

function renderMap(anchorNodeId, autoPanExpanded) {
  const ch = getCurrentChapter();
  if (!ch || !ch._tree) {
    nodesLayer.innerHTML = '';
    edgesSvg.innerHTML = '';
    return;
  }
  const tree = ch._tree;

  let prevAnchor = null;
  if (anchorNodeId && nodeIndex[anchorNodeId]) {
    const an = nodeIndex[anchorNodeId];
    if (typeof an._right === 'number') {
      prevAnchor = {
        x: (an._right + lastOffsetX) * scale + panX,
        y: (an._cy + lastOffsetY) * scale + panY
      };
    }
  }

  nodeIndex = {};
  nodeParents = {};
  const visible = [];
  collectVisible(tree, visible, null);

  nodesLayer.innerHTML = '';
  const domMap = {};
  for (const n of visible) {
    const el = createNodeElement(n);
    el.style.left = '0px';
    el.style.top = '0px';
    nodesLayer.appendChild(el);
    domMap[n._id] = el;
  }

  for (const n of visible) {
    const el = domMap[n._id];
    n._w = Math.ceil(el.offsetWidth);
    n._h = Math.ceil(el.offsetHeight);
  }

  computeSubtreeHeight(tree);
  layoutRTL(tree, 0, 0);

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const n of visible) {
    if (n._left < minX) minX = n._left;
    if (n._right > maxX) maxX = n._right;
    if (n._top < minY) minY = n._top;
    if (n._top + n._h > maxY) maxY = n._top + n._h;
  }

  const offsetX = -minX + PAD;
  const offsetY = -minY + PAD;
  stageW = (maxX - minX) + PAD * 2;
  stageH = (maxY - minY) + PAD * 2;
  lastOffsetX = offsetX;
  lastOffsetY = offsetY;

  nodesLayer.style.width = Math.max(stageW, 1000) + 'px';
  nodesLayer.style.height = Math.max(stageH, 1000) + 'px';

  for (const n of visible) {
    const el = domMap[n._id];
    el.style.left = (n._left + offsetX) + 'px';
    el.style.top = (n._top + offsetY) + 'px';
  }

  edgesSvg.setAttribute('width', stageW);
  edgesSvg.setAttribute('height', stageH);
  const paths = [];
  for (const n of visible) {
    if (!n._collapsed && n.children.length > 0) {
      const x1 = n._left + offsetX;
      const y1 = n._cy + offsetY;
      for (const ch of n.children) {
        const x2 = ch._right + offsetX;
        const y2 = ch._cy + offsetY;
        const midX = (x1 + x2) / 2;
        const sw = n._depth === 0 ? 2.8 : 2.1;
        paths.push(`<path d="M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}" fill="none" stroke="${ch._color}" stroke-width="${sw}" stroke-opacity="0.72" stroke-linecap="round"/>`);
      }
    }
  }
  edgesSvg.innerHTML = paths.join('');

  if (prevAnchor && nodeIndex[anchorNodeId]) {
    const an = nodeIndex[anchorNodeId];
    panX = prevAnchor.x - (an._right + offsetX) * scale;
    panY = prevAnchor.y - (an._cy + offsetY) * scale;
    applyTransform(false);
    if (autoPanExpanded) {
      requestAnimationFrame(() => nudgeSubtreeIntoView(an));
    }
  }
}

function fitView(focusRightIfSmall, animate) {
  const ch = getCurrentChapter();
  if (!ch || !ch._tree || !stageW || !stageH) return;
  const vw = mapView.clientWidth;
  const vh = mapView.clientHeight;
  if (!vw || !vh) return;

  const padX = 28;
  const padTop = 24;
  const padBottom = 72;
  const availW = Math.max(200, vw - padX * 2);
  const availH = Math.max(200, vh - padTop - padBottom);

  const sx = availW / stageW;
  const sy = availH / stageH;
  const targetScale = Math.min(sx, sy, 1.0);

  if (focusRightIfSmall && targetScale < 0.52 && vw < 760) {
    scale = 0.68;
    const rootRight = (ch._tree._right + lastOffsetX) * scale;
    const rootCy = (ch._tree._cy + lastOffsetY) * scale;
    panX = vw - rootRight - 18;
    panY = padTop + availH / 2 - rootCy;
  } else {
    scale = Math.max(0.24, targetScale);
    panX = (vw - stageW * scale) / 2;
    panY = padTop + (availH - stageH * scale) / 2;
  }
  applyTransform(!!animate);
}

function focusOnNode(nodeId, animate) {
  const n = nodeIndex[nodeId];
  if (!n) return;
  const vw = mapView.clientWidth;
  const vh = mapView.clientHeight;
  scale = Math.max(scale, 0.85);
  const cx = (n._left + n._right) / 2 + lastOffsetX;
  const cy = n._cy + lastOffsetY;
  panX = vw / 2 - cx * scale;
  panY = (vh - 60) / 2 - cy * scale;
  applyTransform(animate !== false);
}

function zoomBy(factor, clientX, clientY, animate) {
  const rect = mapView.getBoundingClientRect();
  const pivotX = typeof clientX === 'number' ? (clientX - rect.left) : rect.width / 2;
  const pivotY = typeof clientY === 'number' ? (clientY - rect.top) : rect.height / 2;
  const newScale = Math.min(2.2, Math.max(0.18, scale * factor));
  const ratio = newScale / scale;
  panX = pivotX - (pivotX - panX) * ratio;
  panY = pivotY - (pivotY - panY) * ratio;
  scale = newScale;
  applyTransform(!!animate);
}

function toggleNode(id) {
  const node = nodeIndex[id];
  if (!node || !node.children.length) return;
  const willExpand = node._collapsed;
  node._collapsed = !node._collapsed;
  renderMap(id, willExpand);
}

function setCollapseRecursive(node, fn) {
  node._collapsed = fn(node);
  for (const ch of node.children) setCollapseRecursive(ch, fn);
}

function expandAllMap() {
  const ch = getCurrentChapter();
  if (!ch || !ch._tree) return;
  setCollapseRecursive(ch._tree, () => false);
  renderMap(null);
  fitView(true, true);
}

function collapseToLevel(lvl) {
  const ch = getCurrentChapter();
  if (!ch || !ch._tree) return;
  setCollapseRecursive(ch._tree, (n) => n._depth >= lvl && n.children.length > 0);
  renderMap(null);
  fitView(true, true);
}

function expandPathToNode(tree, targetId) {
  function dfs(n) {
    if (n._id === targetId) return true;
    for (const ch of n.children) {
      if (dfs(ch)) {
        n._collapsed = false;
        return true;
      }
    }
    return false;
  }
  dfs(tree);
}

// =====================================================
// 2. FOCUS MODE ENGINE (Zoomable RTL Interactive Tree)
// =====================================================
function updateFocusZoomLabel() {
  const el = document.getElementById('focus-zoom-label');
  if (el) el.textContent = Math.round(focusZoom * 100) + '%';
}

function setFocusZoom(nextVal) {
  focusZoom = Math.min(1.8, Math.max(0.55, +nextVal.toFixed(2)));
  document.documentElement.style.setProperty('--focus-zoom', focusZoom);
  try {
    localStorage.setItem('usul_focus_zoom', String(focusZoom));
  } catch (e) {}
  updateFocusZoomLabel();
  requestAnimationFrame(drawFocusConnectors);
}

function changeFocusZoom(delta) {
  setFocusZoom(focusZoom + delta);
}

function resetFocusZoom() {
  setFocusZoom(1);
}

// Ctrl+Wheel zoom inside Focus mode (normal wheel scrolls vertically smoothly!)
focusView.addEventListener('wheel', (e) => {
  if (!e.ctrlKey && !e.metaKey) return;
  e.preventDefault();
  let dy = e.deltaY;
  if (e.deltaMode === 1) dy *= 18;
  else if (e.deltaMode === 2) dy *= 300;
  dy = Math.max(-180, Math.min(180, dy));
  const next = focusZoom * Math.exp(-dy * 0.0022);
  setFocusZoom(next);
}, { passive: false });

// Two-finger pinch-to-zoom inside Focus mode on mobile/touchscreens
let fPinchDist = 0, fPinchStartZoom = 1;
focusScroll.addEventListener('touchstart', (e) => {
  if (e.touches.length === 2) {
    const a = e.touches[0], b = e.touches[1];
    fPinchDist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1;
    fPinchStartZoom = focusZoom;
  }
}, { passive: true });

focusScroll.addEventListener('touchmove', (e) => {
  if (e.touches.length === 2) {
    e.preventDefault();
    const a = e.touches[0], b = e.touches[1];
    const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1;
    setFocusZoom(fPinchStartZoom * (dist / fPinchDist));
  }
}, { passive: false });

function findPathToNode(tree, targetId) {
  if (!tree) return null;
  if (!targetId || tree._id === targetId) return [tree];
  for (const ch of tree.children) {
    const sub = findPathToNode(ch, targetId);
    if (sub) return [tree].concat(sub);
  }
  return null;
}

function setFocusNode(nodeId) {
  focusNodeId = nodeId;
  renderFocusView();
  if (focusScroll) focusScroll.scrollTop = 0;
}

function focusGoBack() {
  const ch = getCurrentChapter();
  if (!ch || !ch._tree) return;
  const path = findPathToNode(ch._tree, focusNodeId);
  if (path && path.length > 1) {
    setFocusNode(path[path.length - 2]._id);
  }
}

function focusGoRoot() {
  const ch = getCurrentChapter();
  if (!ch || !ch._tree) return;
  setFocusNode(ch._tree._id);
}

function openNodeInMap(nodeId) {
  const ch = getCurrentChapter();
  if (!ch || !ch._tree) return;
  setMode('map');
  expandPathToNode(ch._tree, nodeId);
  flashNodeId = nodeId;
  renderMap(null);
  requestAnimationFrame(() => focusOnNode(nodeId, true));
  setTimeout(() => {
    flashNodeId = null;
    document.querySelectorAll('.mm-node.flash-match').forEach(el => el.classList.remove('flash-match'));
  }, 2400);
}

function renderFocusView() {
  const ch = getCurrentChapter();
  const bcEl = document.getElementById('focus-breadcrumbs');
  const parentCol = document.getElementById('focus-parent-col');
  const childrenCol = document.getElementById('focus-children-col');
  const sibBar = document.getElementById('focus-siblings-bar');
  const backBtn = document.getElementById('focus-btn-back');
  const rootBtn = document.getElementById('focus-btn-root');

  if (!ch || !ch._tree) {
    bcEl.innerHTML = '';
    parentCol.innerHTML = '<div class="footer-note" dir="ltr">Tanlangan kitobda bob mavjud emas.</div>';
    childrenCol.innerHTML = '';
    sibBar.classList.remove('show');
    return;
  }

  let path = findPathToNode(ch._tree, focusNodeId);
  if (!path) {
    focusNodeId = ch._tree._id;
    path = [ch._tree];
  }

  const current = path[path.length - 1];
  const parent = path.length > 1 ? path[path.length - 2] : null;
  const isRoot = path.length === 1;

  backBtn.disabled = isRoot;
  rootBtn.disabled = isRoot;

  bcEl.innerHTML = path.map((n, i) => {
    const isLast = i === path.length - 1;
    const lbl = shortLabelForNode(n, 28);
    const sep = i > 0 ? '<span class="crumb-sep">‹</span>' : '';
    return `${sep}<button type="button" class="crumb-btn ${isLast ? 'current' : ''}" data-fid="${escapeHtml(n._id)}" ${isLast ? 'disabled' : ''}>${escapeHtml(lbl)}</button>`;
  }).join('');

  bcEl.querySelectorAll('.crumb-btn:not(.current)').forEach(btn => {
    btn.addEventListener('click', () => setFocusNode(btn.dataset.fid));
  });

  const chCount = current.children.length;
  const countLabel = chCount > 0 ? `${toArabicDigits(chCount)} فروع مباشرة` : 'نهاية هذا الفرع';
  parentCol.innerHTML = `
    <div class="focus-parent-card ${isRoot ? 'is-root' : ''}" id="focus-parent-card" style="--node-color:${current._color}">
      <div class="focus-parent-title">
        ${current.tag ? `<span class="node-tag">${escapeHtml(current.tag)}</span>` : ''}
        <span>${escapeHtml(current.title)}</span>
      </div>
      ${current.sub ? `<div class="focus-parent-sub">${escapeHtml(current.sub)}</div>` : ''}
      ${current.note ? `<div class="focus-child-note"><strong>Izoh / Hoshiya:</strong> ${escapeHtml(current.note)}</div>` : ''}
      <div class="focus-parent-actions">
        <span class="focus-meta-count">${escapeHtml(countLabel)}</span>
        <button type="button" class="focus-map-jump" onclick="openNodeInMap('${escapeHtml(current._id)}')">عرض في الخريطة ↖</button>
      </div>
    </div>
  `;

  if (chCount === 0) {
    childrenCol.innerHTML = `
      <div class="focus-child-card" style="--node-color:${current._color};opacity:0.85;">
        <div class="focus-child-body">لا توجد تفرعات أخرى تحت هذا البند.</div>
      </div>
    `;
  } else {
    childrenCol.innerHTML = current.children.map(child => {
      const hasGrand = child.children.length > 0;
      const isFlash = focusFlashId === child._id;
      const badgeTxt = hasGrand
        ? `${toArabicDigits(child.children.length)} ${child.children.length === 1 ? 'فرع' : 'فروع'} ❮`
        : '';
      return `
        <div class="focus-child-card ${hasGrand ? 'is-branch' : 'is-leaf'} ${isFlash ? 'flash-match' : ''}"
             data-cid="${escapeHtml(child._id)}"
             style="--node-color:${child._color}">
          <div class="focus-child-head">
            <div class="focus-child-body">
              ${child.tag ? `<span class="node-tag">${escapeHtml(child.tag)}</span>` : ''}
              <span class="focus-child-title">${escapeHtml(child.title)}</span>
            </div>
            ${hasGrand ? `<span class="focus-branch-pill">${badgeTxt}</span>` : ''}
          </div>
          ${child.sub ? `<div class="focus-child-sub">${escapeHtml(child.sub)}</div>` : ''}
          ${child.note ? `<div class="focus-child-note"><strong>Izoh:</strong> ${escapeHtml(child.note)}</div>` : ''}
        </div>
      `;
    }).join('');

    childrenCol.querySelectorAll('.focus-child-card.is-branch').forEach(card => {
      card.addEventListener('click', () => setFocusNode(card.dataset.cid));
    });
  }

  if (parent && parent.children.length > 1) {
    const branchSiblings = parent.children.filter(s => s.children.length > 0 || s._id === current._id);
    if (branchSiblings.length > 1) {
      sibBar.classList.add('show');
      sibBar.innerHTML = `
        <div class="focus-siblings-label">الفروع المجاورة في «${escapeHtml(shortLabelForNode(parent, 32))}»:</div>
        <div class="focus-siblings-list">
          ${branchSiblings.map(s => `
            <button type="button" class="sib-pill ${s._id === current._id ? 'active' : ''}" data-sid="${escapeHtml(s._id)}">
              ${escapeHtml(shortLabelForNode(s, 28))}
            </button>
          `).join('')}
        </div>
      `;
      sibBar.querySelectorAll('.sib-pill').forEach(btn => {
        btn.addEventListener('click', () => setFocusNode(btn.dataset.sid));
      });
    } else {
      sibBar.classList.remove('show');
    }
  } else {
    sibBar.classList.remove('show');
  }

  const focusStage = document.getElementById('focus-stage');
  focusStage.style.animation = 'none';
  void focusStage.offsetWidth;
  focusStage.style.animation = '';

  requestAnimationFrame(drawFocusConnectors);
}

function drawFocusConnectors() {
  const svg = document.getElementById('focus-svg');
  if (!svg || currentMode !== 'focus') return;
  if (window.innerWidth < 860) {
    svg.innerHTML = '';
    return;
  }
  const focusStage = document.getElementById('focus-stage');
  const parentCard = document.getElementById('focus-parent-card');
  const childCards = focusStage.querySelectorAll('.focus-child-card');
  if (!parentCard || !childCards.length) {
    svg.innerHTML = '';
    return;
  }

  const stageRect = focusStage.getBoundingClientRect();
  const pRect = parentCard.getBoundingClientRect();
  const x1 = pRect.left - stageRect.left;
  const y1 = (pRect.top + pRect.height / 2) - stageRect.top;

  svg.setAttribute('width', Math.ceil(stageRect.width));
  svg.setAttribute('height', Math.ceil(stageRect.height));

  const paths = [];
  childCards.forEach(card => {
    const cRect = card.getBoundingClientRect();
    const x2 = cRect.right - stageRect.left;
    const y2 = (cRect.top + cRect.height / 2) - stageRect.top;
    const midX = (x1 + x2) / 2;
    const color = card.style.getPropertyValue('--node-color') || '#0F6E56';
    paths.push(`<path d="M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}" fill="none" stroke="${color}" stroke-width="2.4" stroke-opacity="0.68" stroke-linecap="round"/>`);
  });
  svg.innerHTML = paths.join('');
}

// =====================================================
// DETAIL / NOTE DRAWER
// =====================================================
function openDetailDrawer(node) {
  const crumbs = [];
  let cur = node;
  while (cur) {
    crumbs.unshift(shortLabelForNode(cur, 26));
    cur = nodeParents[cur._id];
  }
  document.getElementById('detail-path').textContent = crumbs.join('  ‹  ');
  const body = document.getElementById('detail-body');
  body.innerHTML = `
    <div class="detail-title">
      ${node.tag ? `<span class="node-tag" style="--node-color:${node._color}">${escapeHtml(node.tag)}</span>` : ''}
      ${escapeHtml(node.title)}
    </div>
    ${node.sub ? `<div class="detail-sub">${escapeHtml(node.sub)}</div>` : ''}
    ${node.note ? `<div class="detail-note-box"><div class="detail-note-label">IZOH / HOSHIYA</div>${escapeHtml(node.note)}</div>` : ''}
  `;
  document.getElementById('detail-drawer').classList.add('open');
}

function closeDetailDrawer() {
  document.getElementById('detail-drawer').classList.remove('open');
}

// =====================================================
// MAP PAN & SMOOTH PROPORTIONAL ZOOM EVENTS
// =====================================================
let isPointerDown = false;
let wasDragging = false;
let startX = 0, startY = 0, startPanX = 0, startPanY = 0;
const activeTouches = new Map();
let pinchStartDist = 0, pinchStartScale = 1, pinchMidX = 0, pinchMidY = 0, pinchStartPanX = 0, pinchStartPanY = 0;

function endPointerDrag() {
  if (!isPointerDown) return;
  isPointerDown = false;
  mapView.classList.remove('dragging');
  setTimeout(() => { wasDragging = false; }, 35);
}

mapView.addEventListener('mousedown', (e) => {
  if ((e.button !== 0 && e.button !== 1) || e.target.closest('.map-dock, .detail-drawer, .kbd-hint')) return;
  if (e.button === 1) e.preventDefault();
  isPointerDown = true;
  wasDragging = false;
  startX = e.clientX;
  startY = e.clientY;
  startPanX = panX;
  startPanY = panY;
  stage.classList.remove('animating');
  mapView.classList.add('dragging');
});

window.addEventListener('mousemove', (e) => {
  if (!isPointerDown) return;
  const dx = e.clientX - startX;
  const dy = e.clientY - startY;
  if (Math.abs(dx) > 8 || Math.abs(dy) > 8) wasDragging = true;
  panX = startPanX + dx;
  panY = startPanY + dy;
  applyTransform(false);
});

window.addEventListener('mouseup', endPointerDrag);
window.addEventListener('blur', endPointerDrag);

mapView.addEventListener('dblclick', (e) => {
  if (e.target.closest('.mm-node, .map-dock, .detail-drawer')) return;
  fitView(true, true);
});

mapView.addEventListener('wheel', (e) => {
  if (e.target.closest('.detail-drawer')) return;
  e.preventDefault();
  let dy = e.deltaY;
  if (e.deltaMode === 1) dy *= 18;
  else if (e.deltaMode === 2) dy *= 300;
  dy = Math.max(-180, Math.min(180, dy));
  const factor = Math.exp(-dy * 0.0018);
  zoomBy(factor, e.clientX, e.clientY, false);
}, { passive: false });

mapView.addEventListener('touchstart', (e) => {
  if (e.target.closest('.map-dock, .detail-drawer')) return;
  stage.classList.remove('animating');
  for (const t of e.changedTouches) activeTouches.set(t.identifier, { x: t.clientX, y: t.clientY });
  if (activeTouches.size === 1) {
    const t = Array.from(activeTouches.values())[0];
    wasDragging = false;
    startX = t.x;
    startY = t.y;
    startPanX = panX;
    startPanY = panY;
  } else if (activeTouches.size === 2) {
    wasDragging = true;
    const [a, b] = Array.from(activeTouches.values());
    pinchStartDist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    pinchStartScale = scale;
    const rect = mapView.getBoundingClientRect();
    pinchMidX = (a.x + b.x) / 2 - rect.left;
    pinchMidY = (a.y + b.y) / 2 - rect.top;
    pinchStartPanX = panX;
    pinchStartPanY = panY;
  }
}, { passive: true });

mapView.addEventListener('touchmove', (e) => {
  if (e.target.closest('.detail-drawer')) return;
  for (const t of e.changedTouches) {
    if (activeTouches.has(t.identifier)) activeTouches.set(t.identifier, { x: t.clientX, y: t.clientY });
  }
  if (activeTouches.size === 1) {
    const t = Array.from(activeTouches.values())[0];
    const dx = t.x - startX;
    const dy = t.y - startY;
    if (Math.abs(dx) > 8 || Math.abs(dy) > 8) {
      wasDragging = true;
      e.preventDefault();
      panX = startPanX + dx;
      panY = startPanY + dy;
      applyTransform(false);
    }
  } else if (activeTouches.size === 2) {
    e.preventDefault();
    const [a, b] = Array.from(activeTouches.values());
    const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    const rect = mapView.getBoundingClientRect();
    const midX = (a.x + b.x) / 2 - rect.left;
    const midY = (a.y + b.y) / 2 - rect.top;
    const newScale = Math.min(2.2, Math.max(0.18, pinchStartScale * (dist / pinchStartDist)));
    const ratio = newScale / pinchStartScale;
    panX = midX - (pinchMidX - pinchStartPanX) * ratio;
    panY = midY - (pinchMidY - pinchStartPanY) * ratio;
    scale = newScale;
    applyTransform(false);
  }
}, { passive: false });

mapView.addEventListener('touchend', (e) => {
  for (const t of e.changedTouches) activeTouches.delete(t.identifier);
  if (activeTouches.size === 1) {
    const t = Array.from(activeTouches.values())[0];
    startX = t.x;
    startY = t.y;
    startPanX = panX;
    startPanY = panY;
  }
  if (activeTouches.size === 0) setTimeout(() => { wasDragging = false; }, 45);
});

// =====================================================
// 3. OUTLINE & GLOBAL SEARCH VIEW
// =====================================================
function getSearchQuery() {
  return document.getElementById('global-search').value || '';
}

function onSearchInput(val) {
  document.getElementById('global-search').value = val;
  document.getElementById('mobile-search-input').value = val;
  const hasVal = val.trim().length > 0;
  document.getElementById('search-clear').style.display = hasVal ? 'inline-flex' : 'none';
  document.getElementById('mobile-search-clear').style.display = hasVal ? 'inline-flex' : 'none';
  if (hasVal && currentMode !== 'outline') {
    setMode('outline');
  } else {
    renderOutline(val);
  }
}

function clearSearch() {
  onSearchInput('');
}

function openSearchFocus() {
  setMode('outline');
  setTimeout(() => {
    const isDesktop = window.innerWidth >= 960;
    document.getElementById(isDesktop ? 'global-search' : 'mobile-search-input').focus();
  }, 60);
}

function buildOutlineHTML(node, query, matchCounter) {
  const qNorm = normalizeArabic(query).trim();
  const selfText = [node.tag, node.title, node.sub, node.note].filter(Boolean).join(' ');
  const selfMatch = qNorm ? normalizeArabic(selfText).includes(qNorm) : true;
  if (qNorm && selfMatch) matchCounter.count++;

  let childrenHTML = '';
  let childMatched = false;
  for (const ch of node.children) {
    const res = buildOutlineHTML(ch, query, matchCounter);
    if (res.visible) {
      childMatched = true;
      childrenHTML += res.html;
    }
  }

  const visible = !qNorm || selfMatch || childMatched;
  if (!visible) return { visible: false, html: '' };

  const hasCh = node.children.length > 0;
  const openByDefault = qNorm ? true : (node._depth <= 1);
  const tagHtml = node.tag ? `<span class="node-tag">${highlightMatch(node.tag, query)}</span>` : '';
  const titleHtml = `<span class="${hasCh ? 'node-title' : ''}">${highlightMatch(node.title, query)}</span>`;
  const subHtml = node.sub ? `<div class="node-sub">${highlightMatch(node.sub, query)}</div>` : '';
  const noteHtml = node.note ? `<div class="ol-note"><strong>Izoh:</strong> ${highlightMatch(node.note, query)}</div>` : '';

  const html = `
    <div class="ol-item ${openByDefault ? 'open' : ''}" style="--node-color:${node._color}">
      <div class="ol-row ${hasCh ? 'clickable' : ''}" ${hasCh ? 'onclick="toggleOlRow(this)"' : ''}>
        <div class="ol-content">${tagHtml}${titleHtml}${subHtml}${noteHtml}</div>
        ${hasCh ? '<span class="ol-chevron">❮</span>' : ''}
      </div>
      ${hasCh ? `<div class="ol-children">${childrenHTML}</div>` : ''}
    </div>
  `;
  return { visible: true, html };
}

function jumpToSearchHit(bookId, chapterIdx, targetNodeId, targetMode) {
  currentBookId = bookId;
  renderBookSelect();
  switchChapter(chapterIdx, { skipFit: true, keepSearch: true });
  const ch = getCurrentChapter();

  if (targetMode === 'focus') {
    if (ch && ch._tree && targetNodeId) {
      const path = findPathToNode(ch._tree, targetNodeId);
      if (path) {
        const hitNode = path[path.length - 1];
        if (hitNode.children.length === 0 && path.length > 1) {
          focusNodeId = path[path.length - 2]._id;
          focusFlashId = hitNode._id;
        } else {
          focusNodeId = hitNode._id;
          focusFlashId = null;
        }
      }
    }
    setMode('focus');
    if (focusFlashId) {
      setTimeout(() => {
        focusFlashId = null;
        document.querySelectorAll('.focus-child-card.flash-match').forEach(el => el.classList.remove('flash-match'));
      }, 2400);
    }
    return;
  }

  setMode('map');
  if (ch && ch._tree && targetNodeId) {
    expandPathToNode(ch._tree, targetNodeId);
    flashNodeId = targetNodeId;
    renderMap(null);
    requestAnimationFrame(() => focusOnNode(targetNodeId, true));
    setTimeout(() => {
      flashNodeId = null;
      document.querySelectorAll('.mm-node.flash-match').forEach(el => el.classList.remove('flash-match'));
    }, 2400);
  } else {
    fitView(true, true);
  }
}

function findFirstMatchNodeId(node, qNorm) {
  const selfText = [node.tag, node.title, node.sub, node.note].filter(Boolean).join(' ');
  if (normalizeArabic(selfText).includes(qNorm)) return node._id;
  for (const ch of node.children) {
    const hit = findFirstMatchNodeId(ch, qNorm);
    if (hit) return hit;
  }
  return null;
}

function renderOutline(query) {
  const rootEl = document.getElementById('outline-root');
  const pagerEl = document.getElementById('outline-pager');
  const footerEl = document.getElementById('footer-note');
  const countEl = document.getElementById('search-count');
  const qNorm = normalizeArabic(query).trim();

  if (qNorm) {
    const searchAllBooks = document.getElementById('search-all-books').checked;
    const targetBooks = searchAllBooks ? allBooks : allBooks.filter(b => b.id === currentBookId);

    let totalMatches = 0;
    let matchedChapters = 0;
    let sectionsHtml = '';

    for (const book of targetBooks) {
      const chList = getBookChapters(book.id);
      for (let idx = 0; idx < chList.length; idx++) {
        const ch = chList[idx];
        const tree = ch._tree;
        if (!tree) continue;
        const counter = { count: 0 };
        const rootText = [tree.title, tree.sub, tree.note].filter(Boolean).join(' ');
        const rootMatch = normalizeArabic(rootText).includes(qNorm);
        if (rootMatch) counter.count++;

        let body = '';
        for (const child of tree.children) {
          const res = buildOutlineHTML(child, query, counter);
          if (res.visible) body += res.html;
        }

        if (rootMatch || body) {
          matchedChapters++;
          totalMatches += counter.count;
          const firstHitId = findFirstMatchNodeId(tree, qNorm) || tree._id;
          const bookPrefix = searchAllBooks ? `${escapeHtml(book.title)} — ` : '';
          sectionsHtml += `
            <div class="search-section-banner">
              <div class="search-section-title">${bookPrefix}صفحة ${escapeHtml(ch.num_label || String(idx + 1))}: ${escapeHtml(ch.tab_label)} (${counter.count})</div>
              <div class="search-jump-group">
                <button type="button" class="jump-btn" data-mode="focus" data-book="${escapeHtml(book.id)}" data-ch="${idx}" data-node="${escapeHtml(firstHitId)}">في التركيز ↖</button>
                <button type="button" class="jump-btn secondary" data-mode="map" data-book="${escapeHtml(book.id)}" data-ch="${idx}" data-node="${escapeHtml(firstHitId)}">في الخريطة</button>
              </div>
            </div>
            ${rootMatch ? `<div class="outline-root-card" style="padding:12px 15px;margin-bottom:8px;"><div class="outline-root-title" style="font-size:16px;">${highlightMatch(tree.title, query)}</div></div>` : ''}
            ${body}
          `;
        }
      }
    }

    countEl.textContent = `${totalMatches} natija (${matchedChapters} bob)`;
    pagerEl.style.display = 'none';
    footerEl.style.display = 'none';
    rootEl.innerHTML = sectionsHtml || '<div class="footer-note" dir="ltr">Qidiruv bo‘yicha mos natija topilmadi.</div>';

    rootEl.querySelectorAll('.jump-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        jumpToSearchHit(btn.dataset.book, parseInt(btn.dataset.ch, 10), btn.dataset.node, btn.dataset.mode);
      });
    });
    return;
  }

  countEl.textContent = '';
  pagerEl.style.display = 'flex';
  footerEl.style.display = 'block';

  const ch = getCurrentChapter();
  if (!ch || !ch._tree) {
    rootEl.innerHTML = '<div class="footer-note" dir="ltr">Tanlangan kitobda bob mavjud emas.</div>';
    return;
  }
  const tree = ch._tree;
  const dummy = { count: 0 };
  let body = '';
  for (const child of tree.children) {
    body += buildOutlineHTML(child, '', dummy).html;
  }
  rootEl.innerHTML = `
    <div class="outline-root-card">
      <div class="outline-root-title">${escapeHtml(tree.title)}</div>
      ${tree.sub ? `<div class="outline-root-sub">${escapeHtml(tree.sub)}</div>` : ''}
    </div>
    ${body}
  `;
}

function toggleOlRow(rowEl) {
  rowEl.parentElement.classList.toggle('open');
}

function toggleAllOutline(open) {
  document.querySelectorAll('#outline-root .ol-item').forEach(el => {
    el.classList.toggle('open', open);
  });
}

// =====================================================
// MODE, THEME, FONT & KEYBOARD SHORTCUTS
// =====================================================
function setMode(mode) {
  currentMode = mode;
  ['map', 'focus', 'outline'].forEach(m => {
    const deskBtn = document.getElementById('btn-mode-' + m);
    const mobBtn = document.getElementById('mob-mode-' + m);
    if (deskBtn) deskBtn.classList.toggle('active', m === mode);
    if (mobBtn) mobBtn.classList.toggle('active', m === mode);
  });
  mapView.style.display = mode === 'map' ? 'block' : 'none';
  focusView.style.display = mode === 'focus' ? 'flex' : 'none';
  outlineView.style.display = mode === 'outline' ? 'block' : 'none';

  if (mode === 'map') {
    renderMap(null);
    requestAnimationFrame(() => applyTransform(false));
  } else if (mode === 'focus') {
    renderFocusView();
  } else {
    renderOutline(getSearchQuery());
  }
}

function changeFont(delta) {
  fontScale = Math.min(1.4, Math.max(0.8, +(fontScale + delta * 0.1).toFixed(2)));
  localStorage.setItem('usul_font_scale', String(fontScale));
  document.documentElement.style.setProperty('--font-scale', fontScale);
  if (currentMode === 'map') renderMap(null);
  else if (currentMode === 'focus') requestAnimationFrame(drawFocusConnectors);
}

function updateThemeIcon() {
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  const btn = document.getElementById('btn-theme');
  if (btn) btn.textContent = isDark ? '☀️' : '🌙';
}

function toggleTheme() {
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  const next = isDark ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('usul_theme', next);
  updateThemeIcon();
}

window.addEventListener('resize', () => {
  if (currentMode === 'map' && getCurrentChapter()) {
    renderMap(null);
    applyTransform(false);
  } else if (currentMode === 'focus') {
    requestAnimationFrame(drawFocusConnectors);
  }
});

window.addEventListener('keydown', (e) => {
  const tag = (e.target && e.target.tagName) || '';
  const isTyping = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    openSearchFocus();
    return;
  }

  if (e.key === 'Escape') {
    closeDetailDrawer();
    toggleSidebar(false);
    if (getSearchQuery().trim()) clearSearch();
    return;
  }

  if (isTyping) return;

  if (e.key === '/') {
    e.preventDefault();
    openSearchFocus();
  } else if (e.key === 'Backspace' && currentMode === 'focus') {
    e.preventDefault();
    focusGoBack();
  } else if (e.key === 'ArrowLeft') {
    stepChapter(1); // RTL next
  } else if (e.key === 'ArrowRight') {
    stepChapter(-1); // RTL prev
  } else if (e.key === '+' || e.key === '=') {
    if (currentMode === 'map') zoomBy(1.18, undefined, undefined, true);
    else if (currentMode === 'focus') changeFocusZoom(0.12);
  } else if (e.key === '-') {
    if (currentMode === 'map') zoomBy(0.84, undefined, undefined, true);
    else if (currentMode === 'focus') changeFocusZoom(-0.12);
  } else if (e.key === '0') {
    if (currentMode === 'map') fitView(true, true);
    else if (currentMode === 'focus') resetFocusZoom();
  }
});

initApp();
