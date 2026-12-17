/* =====================================================
   Usul Kutubxona — Admin Panel Logic
   ===================================================== */

const cfg = window.APP_CONFIG || {};
const sb = (window.supabase && cfg.SUPABASE_URL && cfg.SUPABASE_KEY)
  ? window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_KEY)
  : null;

let currentUser = null;
let books = [];
let chapters = [];
let selectedBookId = null;

// Modal editor state
let editingChapterId = null;
let editingTree = null;
let editorMode = 'visual';

function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function toast(text) {
  const el = document.getElementById('toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), 2800);
}

function showMsg(id, text, type) {
  const el = document.getElementById(id);
  if (!text) {
    el.className = 'msg';
    el.textContent = '';
    return;
  }
  el.className = 'msg show ' + (type || 'warn');
  el.textContent = text;
}

function explainSupabaseError(err) {
  const msg = (err && err.message) ? err.message : String(err);
  if (/Email not confirmed/i.test(msg)) {
    return 'Email tasdiqlanmagan! Supabase -> Authentication -> Users bo‘limidan akkauntingizni tekshiring (yoki o‘chirib Auto Confirm User belgisi bilan qayta yarating).';
  }
  if (/Invalid login credentials/i.test(msg)) {
    return 'Email yoki parol noto‘g‘ri. Supabase -> Authentication -> Users bo‘limidagi akkaunt ma’lumotlarini tekshiring.';
  }
  if (/row-level security/i.test(msg)) {
    return 'RLS (xavfsizlik) ruxsat bermadi. SQL Editor’dagi is_admin() funksiyasida emailingiz aynan ' + (currentUser ? currentUser.email : 'turgunovabdulaziz03@gmail.com') + ' ekanligini tekshiring.';
  }
  if (/relation .* does not exist/i.test(msg)) {
    return 'Jadval topilmadi! Supabase SQL Editor’da books va chapters jadvallarini yaratuvchi SQL kodni Run qiling.';
  }
  if (err && err.code === '23505') {
    return 'Bu slug nomi allaqachon mavjud. Boshqa slug kiriting.';
  }
  return msg;
}

function countNodes(n) {
  if (!n) return 0;
  return 1 + (Array.isArray(n.children) ? n.children.reduce((s, c) => s + countNodes(c), 0) : 0);
}

function cleanTreeForDb(node) {
  const out = { title: String(node.title || '').trim() || '...' };
  ['tag', 'sub', 'note', 'color'].forEach(k => {
    const v = node[k];
    if (v && String(v).trim()) out[k] = String(v).trim();
  });
  out.children = Array.isArray(node.children) ? node.children.map(cleanTreeForDb) : [];
  return out;
}

function slugify(str) {
  return String(str || 'kitob-' + Date.now())
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '') || ('kitob-' + Date.now());
}

// =====================================================
// AUTH
// =====================================================
async function init() {
  if (!sb) {
    showMsg('login-msg', 'Supabase kutubxonasi yoki config.js yuklanmadi.', 'err');
    return;
  }
  const { data } = await sb.auth.getSession();
  if (data && data.session && data.session.user) {
    enterDashboard(data.session.user);
  }
  sb.auth.onAuthStateChange((_event, session) => {
    if (session && session.user) {
      if (!currentUser) enterDashboard(session.user);
    } else {
      currentUser = null;
      document.getElementById('dashboard').style.display = 'none';
      document.getElementById('login-screen').style.display = 'block';
    }
  });
}

document.getElementById('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  showMsg('login-msg', '');
  const btn = document.getElementById('login-btn');
  btn.disabled = true;
  btn.textContent = 'Tekshirilmoqda...';
  const email = document.getElementById('login-email').value.trim();
  const password = document.getElementById('login-password').value;
  try {
    const { data, error } = await sb.auth.signInWithPassword({ email, password });
    if (error) throw error;
    enterDashboard(data.user);
  } catch (err) {
    showMsg('login-msg', explainSupabaseError(err), 'err');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Kirish';
  }
});

document.getElementById('btn-logout').addEventListener('click', async () => {
  await sb.auth.signOut();
});

async function enterDashboard(user) {
  currentUser = user;
  document.getElementById('login-screen').style.display = 'none';
  document.getElementById('dashboard').style.display = 'block';
  document.getElementById('user-badge').textContent = user.email + (user.email_confirmed_at ? ' ✓' : ' (tasdiqlanmagan)');
  await refreshAll();
}

// Tabs
document.querySelectorAll('.tab-btn[data-tab]').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn[data-tab]').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    document.querySelectorAll('.tab-pane').forEach(p => p.style.display = 'none');
    document.getElementById('tab-' + btn.dataset.tab).style.display = 'block';
    if (btn.dataset.tab === 'diag') renderDiagnostics();
  });
});

// =====================================================
// LOAD & RENDER DATA
// =====================================================
async function refreshAll() {
  showMsg('global-msg', '');
  try {
    const [bRes, cRes] = await Promise.all([
      sb.from('books').select('*').order('sort_order', { ascending: true }).order('created_at', { ascending: true }),
      sb.from('chapters').select('*').order('sort_order', { ascending: true }).order('updated_at', { ascending: true })
    ]);
    if (bRes.error) throw bRes.error;
    if (cRes.error) throw cRes.error;
    books = bRes.data || [];
    chapters = cRes.data || [];

    if (!selectedBookId || !books.find(b => b.id === selectedBookId)) {
      selectedBookId = books.length ? books[0].id : null;
    }

    renderStats();
    renderBookDropdowns();
    renderBooksList();
    renderChaptersList();
    renderDiagnostics();
  } catch (err) {
    showMsg('global-msg', 'Yuklashda xato: ' + explainSupabaseError(err), 'err');
  }
}

function renderStats() {
  document.getElementById('stat-books').textContent = books.length;
  document.getElementById('stat-chapters').textContent = chapters.length;
  document.getElementById('stat-public').textContent = chapters.filter(c => c.is_public).length;
  const totalNodes = chapters.reduce((sum, c) => sum + countNodes(c.tree_json), 0);
  document.getElementById('stat-nodes').textContent = totalNodes;
}

function renderBookDropdowns() {
  const filter = document.getElementById('admin-book-filter');
  const imp = document.getElementById('import-book-select');
  const opts = books.map(b => `<option value="${escapeHtml(b.id)}">${escapeHtml(b.title)}${b.is_public ? '' : ' [Yopiq]'}</option>`).join('');
  filter.innerHTML = opts || '<option value="">— Kitob yo‘q —</option>';
  imp.innerHTML = opts || '<option value="">— Avval kitob yarating —</option>';
  if (selectedBookId) {
    filter.value = selectedBookId;
    imp.value = selectedBookId;
  }
  filter.onchange = () => {
    selectedBookId = filter.value || null;
    renderChaptersList();
  };
}

function renderBooksList() {
  const el = document.getElementById('books-list');
  if (!books.length) {
    el.innerHTML = '<p style="color:var(--muted);font-size:13px;">Hali kitob yo‘q. Yuqoridagi forma orqali yarating yoki Import bo‘limidan <code>seed_data.json</code> ni yuklang.</p>';
    return;
  }
  el.innerHTML = books.map(b => {
    const chCount = chapters.filter(c => c.book_id === b.id).length;
    return `
      <div class="list-row">
        <div style="min-width:200px;flex:1;">
          <div class="ar" style="font-weight:700;font-size:16px;text-align:left;direction:rtl;display:inline-block;">${escapeHtml(b.title)}</div>
          <span class="badge ${b.is_public ? 'badge-ok' : 'badge-warn'}" style="margin-left:8px;">${b.is_public ? 'Ochiq' : 'Yopiq (Qoralama)'}</span>
          <div style="font-size:12px;color:var(--muted);margin-top:3px;">
            slug: <code>${escapeHtml(b.slug)}</code> • ${chCount} ta bob • tartib: ${b.sort_order ?? 0}
          </div>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button type="button" class="btn btn-sm" data-action="toggle-book" data-id="${escapeHtml(b.id)}">${b.is_public ? 'Yopish' : 'Ochish'}</button>
          <button type="button" class="btn btn-sm" data-action="edit-book" data-id="${escapeHtml(b.id)}">Tahrirlash</button>
          <button type="button" class="btn btn-sm btn-danger" data-action="del-book" data-id="${escapeHtml(b.id)}">O‘chirish</button>
        </div>
      </div>
    `;
  }).join('');

  el.querySelectorAll('[data-action]').forEach(btn => {
    btn.addEventListener('click', () => handleBookAction(btn.dataset.action, btn.dataset.id));
  });
}

async function handleBookAction(action, id) {
  const book = books.find(b => b.id === id);
  if (!book) return;
  try {
    if (action === 'toggle-book') {
      const { error } = await sb.from('books').update({ is_public: !book.is_public }).eq('id', id);
      if (error) throw error;
      toast(book.is_public ? 'Kitob yopildi (qoralama)' : 'Kitob ommaga ochildi');
      await refreshAll();
    } else if (action === 'edit-book') {
      document.getElementById('book-id').value = book.id;
      document.getElementById('book-title').value = book.title || '';
      document.getElementById('book-author').value = book.author || '';
      document.getElementById('book-slug').value = book.slug || '';
      document.getElementById('book-order').value = book.sort_order ?? 0;
      document.getElementById('book-desc').value = book.description || '';
      document.getElementById('book-public').checked = !!book.is_public;
      document.getElementById('btn-book-reset').style.display = 'inline-flex';
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (action === 'del-book') {
      if (!confirm(`"${book.title}" kitobi va uning barcha boblari o‘chiriladi. Tasdiqlaysizmi?`)) return;
      const { error } = await sb.from('books').delete().eq('id', id);
      if (error) throw error;
      toast('Kitob o‘chirildi');
      await refreshAll();
    }
  } catch (err) {
    showMsg('global-msg', explainSupabaseError(err), 'err');
  }
}

document.getElementById('btn-book-reset').addEventListener('click', resetBookForm);
function resetBookForm() {
  document.getElementById('book-form').reset();
  document.getElementById('book-id').value = '';
  document.getElementById('btn-book-reset').style.display = 'none';
}

document.getElementById('book-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = document.getElementById('book-id').value;
  const payload = {
    title: document.getElementById('book-title').value.trim(),
    author: document.getElementById('book-author').value.trim() || null,
    slug: slugify(document.getElementById('book-slug').value.trim()),
    sort_order: parseInt(document.getElementById('book-order').value, 10) || 0,
    description: document.getElementById('book-desc').value.trim() || null,
    is_public: document.getElementById('book-public').checked
  };
  try {
    if (id) {
      const { error } = await sb.from('books').update(payload).eq('id', id);
      if (error) throw error;
      toast('Kitob yangilandi');
    } else {
      const { error } = await sb.from('books').insert(payload);
      if (error) throw error;
      toast('Yangi kitob qo‘shildi');
    }
    resetBookForm();
    await refreshAll();
  } catch (err) {
    showMsg('global-msg', explainSupabaseError(err), 'err');
  }
});

// =====================================================
// CHAPTERS LIST
// =====================================================
function renderChaptersList() {
  const el = document.getElementById('chapters-list');
  if (!selectedBookId) {
    el.innerHTML = '<div style="padding:18px;text-align:center;color:var(--muted);font-size:13.5px;">Avval kitob yarating yoki yuqoridagi <strong>"Nur al-Anvor (4 sahifa) yuklash"</strong> tugmasini bosing.</div>';
    return;
  }
  const list = chapters.filter(c => c.book_id === selectedBookId).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
  if (!list.length) {
    el.innerHTML = '<div style="padding:18px;text-align:center;color:var(--muted);font-size:13.5px;">Bu kitobda hali bob yo‘q. "+ Yangi bob" tugmasini bosing.</div>';
    return;
  }
  el.innerHTML = list.map((c, idx) => `
    <div class="list-row">
      <div style="flex:1;min-width:220px;">
        <div>
          <span class="badge" style="background:var(--surface-2);color:var(--text);margin-right:6px;">${escapeHtml(c.num_label || (idx + 1))}</span>
          <span class="ar" style="font-weight:700;font-size:15.5px;display:inline-block;">${escapeHtml(c.tab_label)}</span>
          <span class="badge ${c.is_public ? 'badge-ok' : 'badge-warn'}" style="margin-left:6px;">${c.is_public ? 'Ochiq' : 'Qoralama'}</span>
        </div>
        <div style="font-size:12px;color:var(--muted);margin-top:4px;">
          ${countNodes(c.tree_json)} ta tugun • tartib: ${c.sort_order ?? 0} • yangilangan: ${new Date(c.updated_at).toLocaleString()}
        </div>
      </div>
      <div style="display:flex;gap:5px;flex-wrap:wrap;">
        <button type="button" class="btn btn-sm" data-ch-act="up" data-id="${escapeHtml(c.id)}" ${idx === 0 ? 'disabled' : ''}>↑</button>
        <button type="button" class="btn btn-sm" data-ch-act="down" data-id="${escapeHtml(c.id)}" ${idx === list.length - 1 ? 'disabled' : ''}>↓</button>
        <button type="button" class="btn btn-sm" data-ch-act="toggle" data-id="${escapeHtml(c.id)}">${c.is_public ? 'Yopish' : 'Ochish'}</button>
        <button type="button" class="btn btn-sm btn-primary" data-ch-act="edit" data-id="${escapeHtml(c.id)}">Tahrirlash</button>
        <button type="button" class="btn btn-sm btn-danger" data-ch-act="del" data-id="${escapeHtml(c.id)}">O‘chirish</button>
      </div>
    </div>
  `).join('');

  el.querySelectorAll('[data-ch-act]').forEach(btn => {
    btn.addEventListener('click', () => handleChapterAction(btn.dataset.chAct, btn.dataset.id));
  });
}

async function handleChapterAction(action, id) {
  const list = chapters.filter(c => c.book_id === selectedBookId).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
  const idx = list.findIndex(c => c.id === id);
  const ch = list[idx];
  if (!ch) return;

  try {
    if (action === 'toggle') {
      const { error } = await sb.from('chapters').update({ is_public: !ch.is_public, updated_at: new Date().toISOString() }).eq('id', id);
      if (error) throw error;
      toast(ch.is_public ? 'Bob qoralamaga olindi' : 'Bob ommaga ochildi');
      await refreshAll();
    } else if (action === 'up' && idx > 0) {
      const prev = list[idx - 1];
      await Promise.all([
        sb.from('chapters').update({ sort_order: idx }).eq('id', ch.id),
        sb.from('chapters').update({ sort_order: idx + 1 }).eq('id', prev.id)
      ]);
      await refreshAll();
    } else if (action === 'down' && idx < list.length - 1) {
      const next = list[idx + 1];
      await Promise.all([
        sb.from('chapters').update({ sort_order: idx + 2 }).eq('id', ch.id),
        sb.from('chapters').update({ sort_order: idx + 1 }).eq('id', next.id)
      ]);
      await refreshAll();
    } else if (action === 'edit') {
      openChapterModal(ch);
    } else if (action === 'del') {
      if (!confirm(`"${ch.tab_label}" bobini butunlay o‘chirishni tasdiqlaysizmi?`)) return;
      const { error } = await sb.from('chapters').delete().eq('id', id);
      if (error) throw error;
      toast('Bob o‘chirildi');
      await refreshAll();
    }
  } catch (err) {
    showMsg('global-msg', explainSupabaseError(err), 'err');
  }
}

document.getElementById('btn-new-chapter').addEventListener('click', () => {
  if (!selectedBookId) {
    alert('Avval kitob yarating (Kitoblar bo‘limida).');
    return;
  }
  const count = chapters.filter(c => c.book_id === selectedBookId).length;
  openChapterModal({
    id: null,
    book_id: selectedBookId,
    num_label: String(count + 1),
    tab_label: '',
    short_label: '',
    subtitle: '',
    footer_note: '',
    sort_order: count + 1,
    is_public: false,
    tree_json: {
      title: 'عنوان الباب الجديد',
      color: '#0F6E56',
      children: [
        { tag: 'أولاً', title: 'الفرع الأول', color: '#1D4E89', children: [] }
      ]
    }
  });
});

// =====================================================
// DUAL CHAPTER EDITOR MODAL
// =====================================================
function openChapterModal(ch) {
  editingChapterId = ch.id || null;
  editingTree = JSON.parse(JSON.stringify(ch.tree_json || { title: 'عنوان الباب', children: [] }));
  document.getElementById('modal-title').textContent = editingChapterId ? 'Bobni tahrirlash' : 'Yangi bob yaratish';
  document.getElementById('ch-num').value = ch.num_label || '';
  document.getElementById('ch-order').value = ch.sort_order ?? 1;
  document.getElementById('ch-tab').value = ch.tab_label || '';
  document.getElementById('ch-short').value = ch.short_label || '';
  document.getElementById('ch-sub').value = ch.subtitle || '';
  document.getElementById('ch-footer').value = ch.footer_note || '';
  document.getElementById('ch-public').checked = !!ch.is_public;
  document.getElementById('ch-json').value = JSON.stringify(editingTree, null, 2);
  showMsg('modal-msg', '');
  setEditorMode('visual');
  document.getElementById('chapter-modal').classList.add('open');
}

function closeChapterModal() {
  document.getElementById('chapter-modal').classList.remove('open');
}

document.getElementById('btn-modal-close').addEventListener('click', closeChapterModal);
document.getElementById('btn-modal-cancel').addEventListener('click', closeChapterModal);

function setEditorMode(mode) {
  if (mode === 'json' && editorMode === 'visual') {
    document.getElementById('ch-json').value = JSON.stringify(cleanTreeForDb(editingTree), null, 2);
    validateRawJson();
  } else if (mode === 'visual' && editorMode === 'json') {
    try {
      const parsed = JSON.parse(document.getElementById('ch-json').value);
      if (!parsed || typeof parsed !== 'object' || !parsed.title) throw new Error('JSON da "title" maydoni bo‘lishi shart.');
      editingTree = parsed;
      editingTree.children = Array.isArray(editingTree.children) ? editingTree.children : [];
    } catch (err) {
      showMsg('modal-msg', 'JSON xatosi: ' + err.message, 'err');
      return;
    }
  }
  showMsg('modal-msg', '');
  editorMode = mode;
  document.getElementById('ed-tab-visual').classList.toggle('active', mode === 'visual');
  document.getElementById('ed-tab-json').classList.toggle('active', mode === 'json');
  document.getElementById('ed-visual-pane').style.display = mode === 'visual' ? 'block' : 'none';
  document.getElementById('ed-json-pane').style.display = mode === 'json' ? 'block' : 'none';
  if (mode === 'visual') renderVisualEditor();
}

document.getElementById('ed-tab-visual').addEventListener('click', () => setEditorMode('visual'));
document.getElementById('ed-tab-json').addEventListener('click', () => setEditorMode('json'));

function validateRawJson() {
  const badge = document.getElementById('json-valid-badge');
  try {
    const parsed = JSON.parse(document.getElementById('ch-json').value);
    if (!parsed || !parsed.title) throw new Error('"title" yetishmayapti');
    badge.className = 'badge badge-ok';
    badge.textContent = `JSON to‘g‘ri (${countNodes(parsed)} tugun)`;
    return parsed;
  } catch (err) {
    badge.className = 'badge badge-err';
    badge.textContent = 'Xato: ' + err.message;
    return null;
  }
}

document.getElementById('ch-json').addEventListener('input', validateRawJson);
document.getElementById('btn-format-json').addEventListener('click', () => {
  const p = validateRawJson();
  if (p) document.getElementById('ch-json').value = JSON.stringify(p, null, 2);
});
document.getElementById('btn-copy-json').addEventListener('click', () => {
  navigator.clipboard.writeText(document.getElementById('ch-json').value);
  toast('JSON nusxalandi');
});

function getNodeByPath(path) {
  let cur = editingTree;
  for (const idx of path) cur = cur.children[idx];
  return cur;
}

function renderVisualEditor() {
  const pane = document.getElementById('ed-visual-pane');
  pane.innerHTML = '';
  pane.appendChild(buildNodeEditorEl(editingTree, [], 0));
}

function buildNodeEditorEl(node, path, depth) {
  const card = document.createElement('div');
  card.className = 'tree-node-card';
  card.style.setProperty('--nc', node.color || '#0F6E56');

  const pathKey = path.join('.');
  const head = document.createElement('div');
  head.className = 'node-head';
  head.innerHTML = `<span style="font-size:11.5px;font-weight:700;color:var(--muted);">${depth === 0 ? 'ILDIZ (Asosiy sarlavha)' : 'Shoxcha • daraja ' + depth}</span>`;

  const btns = document.createElement('div');
  btns.style.display = 'flex';
  btns.style.gap = '4px';

  const colorInput = document.createElement('input');
  colorInput.type = 'color';
  colorInput.value = node.color || '#0F6E56';
  colorInput.title = 'Rang';
  colorInput.style.width = '28px';
  colorInput.style.height = '24px';
  colorInput.style.padding = '0';
  colorInput.style.border = 'none';
  colorInput.style.background = 'none';
  colorInput.style.cursor = 'pointer';
  colorInput.addEventListener('input', () => {
    node.color = colorInput.value;
    card.style.setProperty('--nc', colorInput.value);
  });
  btns.appendChild(colorInput);

  const addChildBtn = document.createElement('button');
  addChildBtn.type = 'button';
  addChildBtn.className = 'btn btn-sm';
  addChildBtn.textContent = '+ Bola';
  addChildBtn.addEventListener('click', () => {
    node.children = node.children || [];
    node.children.push({ tag: '', title: 'فرع جديد', children: [] });
    renderVisualEditor();
  });
  btns.appendChild(addChildBtn);

  if (depth > 0) {
    const parent = getNodeByPath(path.slice(0, -1));
    const idx = path[path.length - 1];

    const upBtn = document.createElement('button');
    upBtn.type = 'button';
    upBtn.className = 'btn btn-sm';
    upBtn.textContent = '↑';
    upBtn.disabled = idx === 0;
    upBtn.addEventListener('click', () => {
      const tmp = parent.children[idx - 1];
      parent.children[idx - 1] = parent.children[idx];
      parent.children[idx] = tmp;
      renderVisualEditor();
    });
    btns.appendChild(upBtn);

    const dnBtn = document.createElement('button');
    dnBtn.type = 'button';
    dnBtn.className = 'btn btn-sm';
    dnBtn.textContent = '↓';
    dnBtn.disabled = idx === parent.children.length - 1;
    dnBtn.addEventListener('click', () => {
      const tmp = parent.children[idx + 1];
      parent.children[idx + 1] = parent.children[idx];
      parent.children[idx] = tmp;
      renderVisualEditor();
    });
    btns.appendChild(dnBtn);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-sm btn-danger';
    delBtn.textContent = '×';
    delBtn.addEventListener('click', () => {
      if (node.children && node.children.length > 0 && !confirm('Bu tugun va uning ichidagi barcha shoxchalar o‘chiriladi!')) return;
      parent.children.splice(idx, 1);
      renderVisualEditor();
    });
    btns.appendChild(delBtn);
  }

  head.appendChild(btns);
  card.appendChild(head);

  const inputs = document.createElement('div');
  inputs.className = 'node-inputs';

  const tagInp = document.createElement('input');
  tagInp.type = 'text';
  tagInp.className = 'ar';
  tagInp.placeholder = 'Teg (masalan: مثاله)';
  tagInp.value = node.tag || '';
  tagInp.addEventListener('input', () => { node.tag = tagInp.value; });

  const titleInp = document.createElement('input');
  titleInp.type = 'text';
  titleInp.className = 'ar';
  titleInp.placeholder = 'Asosiy matn (title)';
  titleInp.value = node.title || '';
  titleInp.addEventListener('input', () => { node.title = titleInp.value; });

  inputs.appendChild(tagInp);
  inputs.appendChild(titleInp);
  card.appendChild(inputs);

  const subRow = document.createElement('div');
  subRow.className = 'grid-2';
  subRow.style.gap = '6px';

  const subInp = document.createElement('input');
  subInp.type = 'text';
  subInp.className = 'ar';
  subInp.placeholder = 'Ostki matn (sub, ixtiyoriy)';
  subInp.style.fontSize = '12.5px';
  subInp.value = node.sub || '';
  subInp.addEventListener('input', () => { node.sub = subInp.value; });

  const noteInp = document.createElement('input');
  noteInp.type = 'text';
  noteInp.placeholder = 'Izoh / hoshiya (o‘zbekcha yoki arabcha, ixtiyoriy)';
  noteInp.style.fontSize = '12.5px';
  noteInp.value = node.note || '';
  noteInp.addEventListener('input', () => { node.note = noteInp.value; });

  subRow.appendChild(subInp);
  subRow.appendChild(noteInp);
  card.appendChild(subRow);

  if (Array.isArray(node.children) && node.children.length > 0) {
    const chWrap = document.createElement('div');
    chWrap.className = 'tree-node-children';
    node.children.forEach((child, i) => {
      chWrap.appendChild(buildNodeEditorEl(child, path.concat(i), depth + 1));
    });
    card.appendChild(chWrap);
  }

  return card;
}

document.getElementById('btn-modal-save').addEventListener('click', async () => {
  showMsg('modal-msg', '');
  const tabLabel = document.getElementById('ch-tab').value.trim();
  if (!tabLabel) {
    showMsg('modal-msg', 'Tab sarlavhasi (tab_label) majburiy!', 'err');
    return;
  }

  let finalTree;
  if (editorMode === 'json') {
    const parsed = validateRawJson();
    if (!parsed) {
      showMsg('modal-msg', 'JSON formatida xato bor. Tuzatib qayta urinib ko‘ring.', 'err');
      return;
    }
    finalTree = cleanTreeForDb(parsed);
  } else {
    finalTree = cleanTreeForDb(editingTree);
  }

  const payload = {
    book_id: selectedBookId,
    num_label: document.getElementById('ch-num').value.trim() || null,
    tab_label: tabLabel,
    short_label: document.getElementById('ch-short').value.trim() || null,
    subtitle: document.getElementById('ch-sub').value.trim() || null,
    footer_note: document.getElementById('ch-footer').value.trim() || null,
    sort_order: parseInt(document.getElementById('ch-order').value, 10) || 0,
    is_public: document.getElementById('ch-public').checked,
    tree_json: finalTree,
    updated_at: new Date().toISOString()
  };

  const btn = document.getElementById('btn-modal-save');
  btn.disabled = true;
  btn.textContent = 'Saqlanmoqda...';
  try {
    if (editingChapterId) {
      const { error } = await sb.from('chapters').update(payload).eq('id', editingChapterId);
      if (error) throw error;
      toast('Bob yangilandi!');
    } else {
      const { error } = await sb.from('chapters').insert(payload);
      if (error) throw error;
      toast('Yangi bob saqlandi!');
    }
    closeChapterModal();
    await refreshAll();
  } catch (err) {
    showMsg('modal-msg', explainSupabaseError(err), 'err');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Bazaga saqlash';
  }
});

// =====================================================
// SEED IMPORT, JSON IMPORT & FULL BACKUP
// =====================================================
async function loadSeedData() {
  const isPublic = document.getElementById('seed-public') ? document.getElementById('seed-public').checked : true;
  try {
    const res = await fetch('./seed_data.json');
    if (!res.ok) throw new Error('seed_data.json topilmadi (Live Server orqali ochilganiga ishonch hosil qiling).');
    const data = await res.json();
    const added = await importBooksPayload(data.books || [], isPublic);
    showMsg('global-msg', `Muvaffaqiyatli! ${added.books} ta kitob va ${added.chapters} ta yangi bob bazaga yuklandi.`, 'ok');
    toast('Yuklash tugadi!');
    await refreshAll();
  } catch (err) {
    showMsg('global-msg', 'Import xatosi: ' + explainSupabaseError(err), 'err');
  }
}

document.getElementById('btn-seed-load').addEventListener('click', loadSeedData);
document.getElementById('btn-quick-seed-2').addEventListener('click', loadSeedData);

async function importBooksPayload(bookList, overridePublic) {
  let addedBooks = 0, addedChapters = 0;
  for (const b of bookList) {
    let bookRow = books.find(x => x.slug === b.slug);
    if (!bookRow) {
      const { data: inserted, error } = await sb.from('books').insert({
        title: b.title,
        author: b.author || null,
        slug: b.slug || slugify(b.title),
        description: b.description || null,
        sort_order: b.sort_order ?? 1,
        is_public: overridePublic !== undefined ? overridePublic : !!b.is_public
      }).select().single();
      if (error) throw error;
      bookRow = inserted;
      books.push(bookRow);
      addedBooks++;
    }
    const existingTabs = new Set(
      chapters.filter(c => c.book_id === bookRow.id).map(c => c.tab_label)
    );
    for (let i = 0; i < (b.chapters || []).length; i++) {
      const c = b.chapters[i];
      const tabLabel = c.tab_label || c.tabLabel;
      if (existingTabs.has(tabLabel)) continue;
      const { error } = await sb.from('chapters').insert({
        book_id: bookRow.id,
        num_label: c.num_label || c.numAr || String(i + 1),
        tab_label: tabLabel,
        short_label: c.short_label || c.shortLabel || null,
        subtitle: c.subtitle || null,
        footer_note: c.footer_note || c.footerNote || null,
        sort_order: c.sort_order ?? (i + 1),
        is_public: overridePublic !== undefined ? overridePublic : !!c.is_public,
        tree_json: cleanTreeForDb(c.tree_json || c.tree || { title: tabLabel, children: [] })
      });
      if (error) throw error;
      addedChapters++;
    }
  }
  return { books: addedBooks, chapters: addedChapters };
}

document.getElementById('btn-import-json').addEventListener('click', async () => {
  const bookId = document.getElementById('import-book-select').value;
  if (!bookId) return alert('Avval kitob yarating.');
  const isPub = document.getElementById('import-public').checked;
  const raw = document.getElementById('import-json').value.trim();
  if (!raw) return;

  try {
    const parsed = JSON.parse(raw);
    const items = Array.isArray(parsed) ? parsed : [parsed];
    const baseOrder = chapters.filter(c => c.book_id === bookId).length;
    let added = 0;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const tree = it.tree_json || it.tree || (it.children ? it : null);
      if (!tree || !tree.title) throw new Error('JSON da "tree" yoki "title/children" tuzilmasi topilmadi.');
      const tabLabel = it.tab_label || it.tabLabel || tree.title;
      const { error } = await sb.from('chapters').insert({
        book_id: bookId,
        num_label: it.num_label || it.numAr || String(baseOrder + i + 1),
        tab_label: tabLabel,
        short_label: it.short_label || it.shortLabel || null,
        subtitle: it.subtitle || null,
        footer_note: it.footer_note || it.footerNote || null,
        sort_order: it.sort_order ?? (baseOrder + i + 1),
        is_public: isPub,
        tree_json: cleanTreeForDb(tree)
      });
      if (error) throw error;
      added++;
    }
    document.getElementById('import-json').value = '';
    showMsg('global-msg', `${added} ta bob JSON orqali muvaffaqiyatli qo‘shildi!`, 'ok');
    toast('Import tayyor!');
    await refreshAll();
  } catch (err) {
    showMsg('global-msg', 'JSON import xatosi: ' + explainSupabaseError(err), 'err');
  }
});

// Export full backup
document.getElementById('btn-export-backup').addEventListener('click', () => {
  const backup = {
    version: 1,
    exported_at: new Date().toISOString(),
    books: books.map(b => ({
      title: b.title,
      author: b.author,
      slug: b.slug,
      description: b.description,
      sort_order: b.sort_order,
      is_public: b.is_public,
      chapters: chapters
        .filter(c => c.book_id === b.id)
        .sort((a, b2) => (a.sort_order || 0) - (b2.sort_order || 0))
        .map(c => ({
          num_label: c.num_label,
          tab_label: c.tab_label,
          short_label: c.short_label,
          subtitle: c.subtitle,
          footer_note: c.footer_note,
          sort_order: c.sort_order,
          is_public: c.is_public,
          tree_json: c.tree_json
        }))
    }))
  };
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  const dateStr = new Date().toISOString().slice(0, 10);
  a.download = `usul_backup_${dateStr}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
  toast('Zaxira fayli yuklab olindi!');
});

// Restore backup
document.getElementById('input-restore-backup').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    const list = data.books || [];
    if (!Array.isArray(list) || !list.length) throw new Error('Zaxira faylida "books" ro‘yxati topilmadi.');
    const added = await importBooksPayload(list, undefined);
    showMsg('global-msg', `Zaxira tiklandi! ${added.books} ta yangi kitob va ${added.chapters} ta yangi bob qo‘shildi.`, 'ok');
    await refreshAll();
  } catch (err) {
    showMsg('global-msg', 'Tiklash xatosi: ' + explainSupabaseError(err), 'err');
  } finally {
    e.target.value = '';
  }
});

// Diagnostics
function renderDiagnostics() {
  const el = document.getElementById('diag-content');
  const confirmed = currentUser && currentUser.email_confirmed_at
    ? `<span class="badge badge-ok">Ha (${new Date(currentUser.email_confirmed_at).toLocaleString()})</span>`
    : `<span class="badge badge-warn">Tasdiqlanmagan</span>`;
  el.innerHTML = `
    <div><strong>Supabase URL:</strong> <code>${escapeHtml(cfg.SUPABASE_URL)}</code></div>
    <div><strong>Admin email:</strong> <code>${escapeHtml(currentUser ? currentUser.email : '—')}</code></div>
    <div><strong>Email tasdiqlanganmi:</strong> ${confirmed}</div>
    <div><strong>Kalit turi:</strong> <code>${(cfg.SUPABASE_KEY || '').startsWith('sb_publishable_') ? 'sb_publishable_ (to‘g‘ri, ochiq kalit)' : 'Boshqa'}</code></div>
    <div><strong>Jadvallar:</strong> <code>books</code> (${books.length} qator), <code>chapters</code> (${chapters.length} qator)</div>
  `;
}

init();
