(() => {
  'use strict';

  /* ==================== 定数・マスター定義 ==================== */
  const DB_NAME = 'comiket_memo_db';
  const DB_VERSION = 1;

  const PRIO_ORDER = { S: 0, A: 1, B: 2, C: 3 };
  const HALL_ORDER = [
    '東1', '東2', '東3', '東4', '東5', '東6', '東7', '東8',
    '西1', '西2', '南1', '南2'
  ];
  const DAY_ORDER = ['1日目', '2日目', '3日目'];

  const STATUS_LABELS = {
    unpurchased: '未購入',
    purchased: '購入済み',
    soldout: '売り切れ',
    absent: '不参加'
  };

  const MAP_GROUPS = ['東1-3', '東7', '西1-2', '南1-2', '東4-6', '東8'];

  const HALL_TO_GROUP = {
    '東1': '東1-3', '東2': '東1-3', '東3': '東1-3',
    '東4': '東4-6', '東5': '東4-6', '東6': '東4-6',
    '東7': '東7',
    '東8': '東8',
    '西1': '西1-2', '西2': '西1-2',
    '南1': '南1-2', '南2': '南1-2'
  };

  const GROUP_HALLS = {
    '東1-3': ['東1', '東2', '東3'],
    '東4-6': ['東4', '東5', '東6'],
    '東7': ['東7'],
    '東8': ['東8'],
    '西1-2': ['西1', '西2'],
    '南1-2': ['南1', '南2']
  };

  /* ==================== アプリ状態 ==================== */
  const state = {
    circles: [],
    corporate: [],
    maps: {}, // { [group]: dataUrl }
    activeTab: 'circles',
    activeMapGroup: '東1-3',
    mapZoom: 1,
    pickerZoom: 1,
    filters: {
      day: 'all',
      hall: 'all',
      prio: 'all',
      status: 'all',
      sort: 'space'
    },
    corpFilters: {
      status: 'all',
      sort: 'boothNo'
    }
  };

  // モーダル編集用の一時ドラフト
  const editDraft = {
    circleCut: '',
    circleMenus: [],
    circlePin: null, // { group, x, y }
    corpMenus: []
  };

  // ライトボックス状態
  const lightboxState = {
    images: [],
    index: 0,
    title: ''
  };

  let dbInstance = null;
  let toastTimer = null;

  /* ==================== ユーティリティ ==================== */
  const $ = (id) => document.getElementById(id);

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeUrl(raw) {
    if (!raw) return '';
    const trimmed = String(raw).trim();
    try {
      const u = new URL(trimmed);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        return u.href;
      }
    } catch {
      return '';
    }
    return '';
  }

  function yen(n) {
    return '¥' + (Number(n) || 0).toLocaleString('ja-JP');
  }

  function showToast(msg, duration = 2600) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.add('hidden');
    }, duration);
  }

  function newId(prefix) {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function getMapSource(group) {
    if (state.maps[group]) {
      return { src: state.maps[group], isCustom: true };
    }
    const builtin = window.C109_MAPS && window.C109_MAPS[group];
    if (builtin && builtin.file) {
      return { src: builtin.file, isCustom: false };
    }
    return { src: null, isCustom: false };
  }

  function normalizeHalfWidth(str) {
    return String(str || '')
      .replace(/[０-９Ａ-Ｚａ-ｚ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
      .replace(/[ー－−―‐]/g, '-')
      .trim();
  }

  function lookupC109Pin(spaceStr, preferredGroup) {
    if (!window.C109_SPACES || !spaceStr) return null;
    const norm = normalizeHalfWidth(spaceStr);
    // 例: "ア-01a", "W40a", "あ-12ab", "東1 ア-01a"
    const match = norm.match(/([ァ-ヶーぁ-んA-Za-z])\s*-?\s*0*(\d{1,2})/);
    if (!match) return null;
    const block = match[1];
    const num = String(parseInt(match[2], 10));

    const tryGroups = preferredGroup
      ? [preferredGroup, ...Object.keys(window.C109_SPACES).filter((g) => g !== preferredGroup)]
      : Object.keys(window.C109_SPACES);

    for (const g of tryGroups) {
      const grpMap = window.C109_SPACES[g];
      if (!grpMap) continue;
      const blockMap = grpMap[block]
        || (g === '東7' ? grpMap[block.toUpperCase()] : null)
        || (g === '南1-2' ? grpMap[block.toLowerCase()] : null);
      if (blockMap && blockMap[num]) {
        const [x, y] = blockMap[num];
        return { group: g, x, y };
      }
    }
    return null;
  }

  /* ==================== IndexedDB 層 ==================== */
  function openDB() {
    if (dbInstance) return Promise.resolve(dbInstance);
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains('circles')) {
          db.createObjectStore('circles', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('corporate')) {
          db.createObjectStore('corporate', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('maps')) {
          db.createObjectStore('maps', { keyPath: 'group' });
        }
      };
      req.onsuccess = (e) => {
        dbInstance = e.target.result;
        resolve(dbInstance);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async function dbGetAll(storeName) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  async function dbPut(storeName, value) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(value);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function dbDelete(storeName, key) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function dbReplaceAll({ circles, corporate, maps }) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['circles', 'corporate', 'maps'], 'readwrite');
      const cStore = tx.objectStore('circles');
      const cpStore = tx.objectStore('corporate');
      const mStore = tx.objectStore('maps');

      cStore.clear();
      cpStore.clear();
      mStore.clear();

      for (const c of circles) cStore.put(c);
      for (const cp of corporate) cpStore.put(cp);
      for (const [group, dataUrl] of Object.entries(maps || {})) {
        if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) {
          mStore.put({ group, dataUrl });
        }
      }

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function loadAllFromDB() {
    const [circles, corporate, mapRows] = await Promise.all([
      dbGetAll('circles'),
      dbGetAll('corporate'),
      dbGetAll('maps')
    ]);
    state.circles = circles;
    state.corporate = corporate;
    state.maps = {};
    for (const row of mapRows) {
      if (row && row.group && row.dataUrl) {
        state.maps[row.group] = row.dataUrl;
      }
    }
  }

  /* ==================== 画像自動圧縮（Canvas API） ==================== */
  function compressImageFile(file, maxDim = 1280, quality = 0.82) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('画像の読み込みに失敗しました'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('画像フォーマットの解析に失敗しました'));
        img.onload = () => {
          let { naturalWidth: w, naturalHeight: h } = img;
          if (!w || !h) {
            resolve(reader.result);
            return;
          }
          if (w > maxDim || h > maxDim) {
            const ratio = Math.min(maxDim / w, maxDim / h);
            w = Math.max(1, Math.round(w * ratio));
            h = Math.max(1, Math.round(h * ratio));
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          try {
            resolve(canvas.toDataURL('image/jpeg', quality));
          } catch (err) {
            reject(err);
          }
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  /* ==================== 絞り込み・並び替えロジック ==================== */
  function hasUnpurchased(items) {
    return (items || []).some((it) => it.status === 'unpurchased');
  }

  function parseSpaceSortKey(space) {
    const norm = normalizeHalfWidth(space);
    const m = norm.match(/^([^\d-]+)?-?(\d+)(.*)$/);
    if (!m) return { block: norm, num: 9999, suffix: '' };
    return {
      block: (m[1] || '').trim(),
      num: parseInt(m[2], 10) || 0,
      suffix: (m[3] || '').trim()
    };
  }

  function compareSpace(a, b) {
    const ha = HALL_ORDER.indexOf(a.hall);
    const hb = HALL_ORDER.indexOf(b.hall);
    if (ha !== hb) return (ha === -1 ? 99 : ha) - (hb === -1 ? 99 : hb);

    const ka = parseSpaceSortKey(a.space);
    const kb = parseSpaceSortKey(b.space);
    const blkCmp = ka.block.localeCompare(kb.block, 'ja');
    if (blkCmp !== 0) return blkCmp;
    if (ka.num !== kb.num) return ka.num - kb.num;
    return ka.suffix.localeCompare(kb.suffix, 'ja');
  }

  function getFilteredCircles() {
    const f = state.filters;
    const list = state.circles.filter((c) => {
      if (f.day !== 'all' && c.day !== f.day) return false;
      if (f.hall !== 'all') {
        if (GROUP_HALLS[f.hall]) {
          if (!GROUP_HALLS[f.hall].includes(c.hall)) return false;
        } else if (c.hall !== f.hall) {
          return false;
        }
      }
      if (f.prio !== 'all') {
        if (f.prio === 'SA') {
          if (c.prio !== 'S' && c.prio !== 'A') return false;
        } else if (c.prio !== f.prio) {
          return false;
        }
      }
      if (f.status === 'has-unpurchased' && !hasUnpurchased(c.items)) return false;
      if (f.status === 'completed' && hasUnpurchased(c.items)) return false;
      return true;
    });

    list.sort((a, b) => {
      if (f.sort === 'prio') {
        const dp = (PRIO_ORDER[a.prio] ?? 9) - (PRIO_ORDER[b.prio] ?? 9);
        if (dp !== 0) return dp;
        return compareSpace(a, b);
      }
      if (f.sort === 'hall') {
        const ha = HALL_ORDER.indexOf(a.hall);
        const hb = HALL_ORDER.indexOf(b.hall);
        if (ha !== hb) return (ha === -1 ? 99 : ha) - (hb === -1 ? 99 : hb);
        const dp = (PRIO_ORDER[a.prio] ?? 9) - (PRIO_ORDER[b.prio] ?? 9);
        if (dp !== 0) return dp;
        return compareSpace(a, b);
      }
      if (f.sort === 'day') {
        const da = DAY_ORDER.indexOf(a.day);
        const db = DAY_ORDER.indexOf(b.day);
        if (da !== db) return (da === -1 ? 99 : da) - (db === -1 ? 99 : db);
        return compareSpace(a, b);
      }
      // default: space
      const da = DAY_ORDER.indexOf(a.day);
      const db = DAY_ORDER.indexOf(b.day);
      if (f.day === 'all' && da !== db) return (da === -1 ? 99 : da) - (db === -1 ? 99 : db);
      return compareSpace(a, b);
    });

    return list;
  }

  function getFilteredCorporate() {
    const f = state.corpFilters;
    const list = state.corporate.filter((cp) => {
      if (f.status === 'has-unpurchased' && !hasUnpurchased(cp.items)) return false;
      if (f.status === 'completed' && hasUnpurchased(cp.items)) return false;
      return true;
    });

    const topPrio = (items) => {
      let best = 9;
      for (const it of items || []) {
        best = Math.min(best, PRIO_ORDER[it.prio] ?? 9);
      }
      return best;
    };

    list.sort((a, b) => {
      if (f.sort === 'booth') {
        return String(a.booth || '').localeCompare(String(b.booth || ''), 'ja');
      }
      if (f.sort === 'prio') {
        const dp = topPrio(a.items) - topPrio(b.items);
        if (dp !== 0) return dp;
      }
      return String(a.boothNo || '').localeCompare(String(b.boothNo || ''), 'ja', { numeric: true });
    });

    return list;
  }

  function getFilterSummaryText() {
    const f = state.filters;
    const parts = [];
    if (f.day !== 'all') parts.push(f.day);
    if (f.hall !== 'all') parts.push(f.hall);
    if (f.prio !== 'all') parts.push(`優先度:${f.prio === 'SA' ? 'S+A' : f.prio}`);
    if (f.status === 'has-unpurchased') parts.push('未購入あり');
    if (f.status === 'completed') parts.push('完了済');
    return parts.length ? `絞り込み: ${parts.join(' / ')}` : '絞り込み: すべて表示';
  }

  /* ==================== 予算集計ロジック ==================== */
  function collectAllItems() {
    const all = [];
    for (const c of state.circles) {
      for (const it of c.items || []) {
        all.push({ ...it, source: 'circle', day: c.day || '未設定' });
      }
    }
    for (const cp of state.corporate) {
      for (const it of cp.items || []) {
        all.push({ ...it, source: 'corporate', day: '企業' });
      }
    }
    return all;
  }

  function calcStatsForItems(items) {
    let remaining = 0;
    let purchased = 0;
    let excluded = 0;
    let countValid = 0;
    let countUnpurchased = 0;

    for (const it of items) {
      const price = Math.max(0, Number(it.price) || 0);
      if (it.status === 'unpurchased') {
        remaining += price;
        countValid++;
        countUnpurchased++;
      } else if (it.status === 'purchased') {
        purchased += price;
        countValid++;
      } else {
        excluded += price;
      }
    }
    return {
      remaining,
      purchased,
      effectiveTotal: remaining + purchased,
      excluded,
      countValid,
      countUnpurchased
    };
  }

  /* ==================== レンダリング：共通パーツ ==================== */
  function renderWishlistHtml(entryType, entryId, items) {
    if (!items || !items.length) {
      return '<div class="muted-small" style="margin-top:6px;">欲しいもの未登録</div>';
    }
    let rem = 0;
    let valid = 0;
    const rows = items.map((it, idx) => {
      const price = Math.max(0, Number(it.price) || 0);
      const st = STATUS_LABELS[it.status] ? it.status : 'unpurchased';
      if (st === 'unpurchased') { rem += price; valid += price; }
      else if (st === 'purchased') { valid += price; }

      const isChecked = st === 'purchased';
      return `
        <div class="wish-row status-${esc(st)}">
          <button type="button"
            class="quick-check ${isChecked ? 'checked' : ''}"
            data-action="toggle-bought"
            data-entry-type="${esc(entryType)}"
            data-entry-id="${esc(entryId)}"
            data-item-idx="${idx}"
            title="${isChecked ? '未購入に戻す' : '購入済みにする'}"
            aria-label="${isChecked ? '未購入に戻す' : '購入済みにする'}">✓</button>
          <div class="wish-main">
            <span class="wish-prio prio-${esc(it.prio || 'B')}">${esc(it.prio || 'B')}</span>
            <span class="wish-name">${esc(it.name || '（無題）')}</span>
            <span class="wish-price">${yen(price)}</span>
          </div>
          <select class="status-select status-${esc(st)}"
            data-action="change-status"
            data-entry-type="${esc(entryType)}"
            data-entry-id="${esc(entryId)}"
            data-item-idx="${idx}"
            aria-label="購入ステータス">
            <option value="unpurchased" ${st === 'unpurchased' ? 'selected' : ''}>未購入</option>
            <option value="purchased" ${st === 'purchased' ? 'selected' : ''}>購入済み</option>
            <option value="soldout" ${st === 'soldout' ? 'selected' : ''}>売り切れ</option>
            <option value="absent" ${st === 'absent' ? 'selected' : ''}>不参加</option>
          </select>
        </div>
      `;
    }).join('');

    return `
      <div class="wishlist-box">
        ${rows}
        <div class="card-subtotal">
          <span>残り: <strong>${yen(rem)}</strong></span>
          <span>有効小計: ${yen(valid)}</span>
        </div>
      </div>
    `;
  }

  function renderMenusStrip(entryType, entryId, menus) {
    if (!menus || !menus.length) return '';
    return `
      <div class="card-menus-strip">
        ${menus.map((src, i) => `
          <button type="button" class="menu-thumb-btn"
            data-action="open-menu-lightbox"
            data-entry-type="${esc(entryType)}"
            data-entry-id="${esc(entryId)}"
            data-img-idx="${i}"
            title="お品書き ${i + 1} を拡大">
            <img src="${esc(src)}" alt="お品書き ${i + 1}" loading="lazy">
          </button>
        `).join('')}
      </div>
    `;
  }

  /* ==================== レンダリング：ヘッダー ==================== */
  function renderHeaderSummary() {
    const allItems = collectAllItems();
    const stats = calcStatsForItems(allItems);
    $('header-remaining').textContent = `残り ${yen(stats.remaining)}`;
  }

  /* ==================== レンダリング：サークルタブ ==================== */
  function renderCirclesTab() {
    const filtered = getFilteredCircles();
    $('circles-count').textContent = `${filtered.length} 件表示（全 ${state.circles.length} 件）`;
    const container = $('circles-list');

    if (!filtered.length) {
      container.innerHTML = `
        <div class="empty-card">
          <p>${state.circles.length ? '絞り込み条件に一致するサークルがありません。' : 'まだサークルが登録されていません。'}</p>
          <div style="display:flex;justify-content:center;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn-primary btn-sm" id="btn-empty-add-circle">＋ 最初のサークルを追加</button>
            ${state.circles.length === 0 ? '<button type="button" class="btn-secondary btn-sm" id="btn-empty-sample">C109サンプルを試す</button>' : ''}
          </div>
        </div>
      `;
      const addBtn = $('btn-empty-add-circle');
      if (addBtn) addBtn.addEventListener('click', () => openCircleModal(null));
      const smpBtn = $('btn-empty-sample');
      if (smpBtn) smpBtn.addEventListener('click', loadSampleData);
      return;
    }

    container.innerHTML = filtered.map((c, idx) => {
      const num = idx + 1;
      const xHref = safeUrl(c.xurl);
      const melonHref = safeUrl(c.melonurl);
      const pinBadge = c.pin && c.pin.group
        ? `<button type="button" class="meta-pill pin-ok-pill" data-action="jump-map" data-circle-id="${esc(c.id)}" title="マップで確認">📍 ${esc(c.pin.group)}</button>`
        : `<span class="meta-pill" style="color:#64748b;">ピン未設定</span>`;

      return `
        <article class="entry-card prio-border-${esc(c.prio || 'B')}">
          <div class="entry-top">
            ${c.cut
              ? `<div class="cut-thumb" data-action="open-cut-lightbox" data-circle-id="${esc(c.id)}" title="サークルカットを拡大"><img src="${esc(c.cut)}" alt="サークルカット" loading="lazy"></div>`
              : `<div class="cut-thumb no-img">カット<br>なし</div>`
            }
            <div class="entry-info">
              <div class="entry-badges">
                <span class="num-pill" title="マップピン連動番号">#${num}</span>
                <span class="prio-badge prio-${esc(c.prio || 'B')}">${esc(c.prio || 'B')}</span>
                <span class="meta-pill">${esc(c.day || '')}</span>
                <span class="meta-pill space-pill">${esc(c.hall || '')} ${esc(c.space || '')}</span>
                ${pinBadge}
              </div>
              <div class="entry-title-row">
                <div>
                  <h3 class="entry-name">${esc(c.name)}</h3>
                  ${c.author ? `<div class="entry-author">${esc(c.author)}</div>` : ''}
                </div>
                <button type="button" class="btn-secondary btn-xs" data-action="edit-circle" data-circle-id="${esc(c.id)}">編集</button>
              </div>
              ${(xHref || melonHref) ? `
                <div class="entry-links">
                  ${xHref ? `<a class="ext-link link-x" href="${esc(xHref)}" target="_blank" rel="noopener noreferrer">𝕏 ポスト / アカウント ↗</a>` : ''}
                  ${melonHref ? `<a class="ext-link link-melon" href="${esc(melonHref)}" target="_blank" rel="noopener noreferrer">🍈 メロンブックス ↗</a>` : ''}
                </div>
              ` : ''}
              ${c.memo ? `<div class="entry-memo">${esc(c.memo)}</div>` : ''}
            </div>
          </div>
          ${renderMenusStrip('circle', c.id, c.menus)}
          ${renderWishlistHtml('circle', c.id, c.items)}
        </article>
      `;
    }).join('');
  }

  /* ==================== レンダリング：企業タブ ==================== */
  function renderCorporateTab() {
    const filtered = getFilteredCorporate();
    $('corp-count').textContent = `${filtered.length} 件表示（全 ${state.corporate.length} 件）`;
    const container = $('corp-list');

    if (!filtered.length) {
      container.innerHTML = `
        <div class="empty-card">
          <p>${state.corporate.length ? '条件に一致する企業ブースがありません。' : 'まだ企業ブースが登録されていません。'}</p>
          <button type="button" class="btn-primary btn-sm" id="btn-empty-add-corp">＋ 企業ブースを追加</button>
        </div>
      `;
      const btn = $('btn-empty-add-corp');
      if (btn) btn.addEventListener('click', () => openCorpModal(null));
      return;
    }

    container.innerHTML = filtered.map((cp) => {
      const href = safeUrl(cp.url);
      return `
        <article class="entry-card corp-card">
          <div class="entry-info">
            <div class="entry-badges">
              <span class="meta-pill space-pill">No.${esc(cp.boothNo || '-')}</span>
              <span class="meta-pill">企業ブース</span>
            </div>
            <div class="entry-title-row">
              <h3 class="entry-name">${esc(cp.booth)}</h3>
              <button type="button" class="btn-secondary btn-xs" data-action="edit-corp" data-corp-id="${esc(cp.id)}">編集</button>
            </div>
            ${href ? `<div class="entry-links"><a class="ext-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">🔗 公式 / X ↗</a></div>` : ''}
            ${cp.memo ? `<div class="entry-memo">${esc(cp.memo)}</div>` : ''}
          </div>
          ${renderMenusStrip('corporate', cp.id, cp.menus)}
          ${renderWishlistHtml('corporate', cp.id, cp.items)}
        </article>
      `;
    }).join('');
  }

  /* ==================== レンダリング：マップタブ ==================== */
  function renderMapTab() {
    const group = state.activeMapGroup;
    document.querySelectorAll('#map-area-tabs .area-pill').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.group === group);
    });

    $('map-filter-summary').textContent = getFilterSummaryText();

    const { src, isCustom } = getMapSource(group);
    const imgEl = $('map-image');
    const wrapEl = $('map-canvas-wrap');
    const emptyEl = $('map-empty-state');
    const resetBtn = $('btn-map-reset-default');

    const hasBuiltin = Boolean(window.C109_MAPS && window.C109_MAPS[group] && window.C109_MAPS[group].file);
    resetBtn.classList.toggle('hidden', !(isCustom && hasBuiltin));

    if (src) {
      wrapEl.classList.remove('hidden');
      emptyEl.classList.add('hidden');
      if (imgEl.dataset.src !== src) {
        imgEl.dataset.src = src;
        imgEl.src = src;
      }
      wrapEl.style.width = `${Math.round(state.mapZoom * 100)}%`;
    } else {
      wrapEl.classList.add('hidden');
      emptyEl.classList.remove('hidden');
    }

    $('map-zoom-label').textContent = `${Math.round(state.mapZoom * 100)}%`;

    // 現在の絞り込み結果から、このエリアにピンがあるサークルを描画（連番は一覧・PDFと完全一致！）
    const filtered = getFilteredCircles();
    const pinsLayer = $('map-pins-layer');
    const pinsInArea = [];
    const unpinnedInArea = [];

    filtered.forEach((c, idx) => {
      const seqNum = idx + 1;
      if (c.pin && c.pin.group === group && typeof c.pin.x === 'number' && typeof c.pin.y === 'number') {
        pinsInArea.push({ circle: c, num: seqNum });
      } else if ((GROUP_HALLS[group] || []).includes(c.hall)) {
        unpinnedInArea.push({ circle: c, num: seqNum });
      }
    });

    $('map-pin-count').textContent = `${pinsInArea.length} ピン表示中（タップで詳細）`;

    pinsLayer.innerHTML = pinsInArea.map(({ circle, num }) => {
      const allDone = (circle.items || []).length > 0 && !hasUnpurchased(circle.items);
      return `
        <button type="button"
          class="map-pin prio-${esc(circle.prio || 'B')} ${allDone ? 'all-done' : ''}"
          style="left:${circle.pin.x}%;top:${circle.pin.y}%;"
          data-action="open-pin-detail"
          data-circle-id="${esc(circle.id)}"
          data-seq-num="${num}"
          title="#${num} ${esc(circle.hall)} ${esc(circle.space)} ${esc(circle.name)}">
          <span class="pin-bubble">${num}</span>
        </button>
      `;
    }).join('');

    const notice = $('map-unpinned-notice');
    if (unpinnedInArea.length) {
      notice.classList.remove('hidden');
      notice.innerHTML = `このエリアのサークルでピン未設定が <strong>${unpinnedInArea.length}件</strong> あります（例: #${unpinnedInArea[0].num} ${esc(unpinnedInArea[0].circle.name)}）。編集画面で自動配置またはタップ配置できます。`;
    } else {
      notice.classList.add('hidden');
    }
  }

  /* ==================== レンダリング：予算タブ ==================== */
  function renderBudgetTab() {
    const allItems = collectAllItems();

    const tiers = [
      { key: 'S',   title: 'S のみ',                 prios: ['S'],                cls: 'tier-S' },
      { key: 'SA',  title: 'S ＋ A',                 prios: ['S', 'A'],           cls: 'tier-SA' },
      { key: 'SAB', title: 'S ＋ A ＋ B',            prios: ['S', 'A', 'B'],      cls: 'tier-SAB' },
      { key: 'ALL', title: '全体（S ＋ A ＋ B ＋ C）', prios: ['S', 'A', 'B', 'C'], cls: 'tier-ALL' }
    ];

    $('budget-tiers').innerHTML = tiers.map((t) => {
      const subset = allItems.filter((it) => t.prios.includes(it.prio || 'B'));
      const st = calcStatsForItems(subset);
      const pct = st.effectiveTotal > 0 ? Math.round((st.purchased / st.effectiveTotal) * 100) : 0;
      return `
        <div class="budget-card ${t.cls}">
          <div class="budget-card-head">
            <span class="budget-tier-title">${esc(t.title)}</span>
            <span class="budget-item-count">未購入 ${st.countUnpurchased} / 有効 ${st.countValid}点</span>
          </div>
          <div class="budget-hero">
            <span class="budget-hero-label">残り必要金額</span>
            <span class="budget-hero-value">${yen(st.remaining)}</span>
          </div>
          <div class="budget-sub-row">
            <div class="budget-sub-box">
              <span>有効合計予算</span>
              <strong>${yen(st.effectiveTotal)}</strong>
            </div>
            <div class="budget-sub-box">
              <span>購入済み金額 (${pct}%)</span>
              <strong style="color:var(--st-purchased);">${yen(st.purchased)}</strong>
            </div>
          </div>
          <div class="progress-track" aria-label="購入進捗 ${pct}%">
            <div class="progress-fill" style="width:${pct}%;"></div>
          </div>
        </div>
      `;
    }).join('');

    // 内訳（サークル / 企業）
    const circleStats = calcStatsForItems(allItems.filter((i) => i.source === 'circle'));
    const corpStats = calcStatsForItems(allItems.filter((i) => i.source === 'corporate'));
    $('budget-source-breakdown').innerHTML = `
      <div class="breakdown-row">
        <span><strong>サークル合計</strong>（残り ${yen(circleStats.remaining)}）</span>
        <strong>有効 ${yen(circleStats.effectiveTotal)}</strong>
      </div>
      <div class="breakdown-row">
        <span><strong>企業ブース合計</strong>（残り ${yen(corpStats.remaining)}）</span>
        <strong>有効 ${yen(corpStats.effectiveTotal)}</strong>
      </div>
    `;

    // 参加日別（サークル）
    $('budget-day-breakdown').innerHTML = DAY_ORDER.map((day) => {
      const st = calcStatsForItems(allItems.filter((i) => i.source === 'circle' && i.day === day));
      return `
        <div class="breakdown-row">
          <span><strong>${esc(day)}</strong>（残り ${yen(st.remaining)}）</span>
          <strong>有効 ${yen(st.effectiveTotal)}</strong>
        </div>
      `;
    }).join('');
  }

  /* ==================== レンダリング：データタブ ==================== */
  function renderDataTab() {
    const circleItems = state.circles.reduce((s, c) => s + (c.items ? c.items.length : 0), 0);
    const corpItems = state.corporate.reduce((s, cp) => s + (cp.items ? cp.items.length : 0), 0);
    const imgCount = state.circles.reduce((s, c) => s + (c.cut ? 1 : 0) + (c.menus ? c.menus.length : 0), 0)
      + state.corporate.reduce((s, cp) => s + (cp.menus ? cp.menus.length : 0), 0);
    const approxBytes = new Blob([JSON.stringify({
      circles: state.circles,
      corporate: state.corporate,
      maps: state.maps
    })]).size;
    const sizeText = approxBytes >= 1024 * 1024
      ? `${(approxBytes / (1024 * 1024)).toFixed(2)} MB`
      : `${Math.max(1, Math.round(approxBytes / 1024))} KB`;

    $('storage-stats').innerHTML = `
      <div class="stat-box"><span class="stat-value">${state.circles.length}</span><span class="stat-label">サークル</span></div>
      <div class="stat-box"><span class="stat-value">${state.corporate.length}</span><span class="stat-label">企業ブース</span></div>
      <div class="stat-box"><span class="stat-value">${circleItems + corpItems}</span><span class="stat-label">欲しい商品</span></div>
      <div class="stat-box"><span class="stat-value">${sizeText}</span><span class="stat-label">画像${imgCount}枚含む</span></div>
    `;

    $('custom-maps-list').innerHTML = MAP_GROUPS.map((g) => {
      const { isCustom } = getMapSource(g);
      const hasBuiltin = Boolean(window.C109_MAPS && window.C109_MAPS[g] && window.C109_MAPS[g].file);
      const statusLabel = isCustom
        ? 'カスタム画像登録済'
        : hasBuiltin
          ? 'C109標準マップ（内蔵）'
          : '未登録';
      return `
        <div class="custom-map-row">
          <div>
            <strong>${esc(g)}</strong>
            <span class="muted-small" style="margin-left:6px;">${esc(statusLabel)}</span>
          </div>
          <div style="display:flex;gap:6px;align-items:center;">
            <label class="btn-secondary btn-xs file-btn">
              画像登録
              <input type="file" accept="image/*" hidden data-action="upload-group-map" data-group="${esc(g)}">
            </label>
            ${isCustom ? `<button type="button" class="btn-text btn-xs" data-action="delete-group-map" data-group="${esc(g)}">解除</button>` : ''}
          </div>
        </div>
      `;
    }).join('');
  }

  function renderAll() {
    renderHeaderSummary();
    renderCirclesTab();
    renderCorporateTab();
    renderMapTab();
    renderBudgetTab();
    renderDataTab();
  }

  /* ==================== モーダル：サークル編集 ==================== */
  function createItemEditorRow(item = {}) {
    const row = document.createElement('div');
    row.className = 'item-editor-row';
    const prio = item.prio || 'A';
    const status = item.status || 'unpurchased';
    row.innerHTML = `
      <input type="text" class="ie-name" placeholder="商品名（新刊セット等）" value="${esc(item.name || '')}">
      <input type="number" class="ie-price" placeholder="金額" min="0" step="100" inputmode="numeric" value="${item.price !== undefined && item.price !== '' ? Number(item.price) : ''}">
      <select class="ie-prio" aria-label="商品優先度">
        <option value="S" ${prio === 'S' ? 'selected' : ''}>S</option>
        <option value="A" ${prio === 'A' ? 'selected' : ''}>A</option>
        <option value="B" ${prio === 'B' ? 'selected' : ''}>B</option>
        <option value="C" ${prio === 'C' ? 'selected' : ''}>C</option>
      </select>
      <select class="ie-status" aria-label="購入ステータス">
        <option value="unpurchased" ${status === 'unpurchased' ? 'selected' : ''}>未購入</option>
        <option value="purchased" ${status === 'purchased' ? 'selected' : ''}>購入済み</option>
        <option value="soldout" ${status === 'soldout' ? 'selected' : ''}>売り切れ</option>
        <option value="absent" ${status === 'absent' ? 'selected' : ''}>不参加</option>
      </select>
      <button type="button" class="item-del-btn" title="この商品を削除">✕</button>
    `;
    row.querySelector('.item-del-btn').addEventListener('click', () => row.remove());
    return row;
  }

  function readItemEditorRows(containerEl) {
    const items = [];
    containerEl.querySelectorAll('.item-editor-row').forEach((row) => {
      const name = row.querySelector('.ie-name').value.trim();
      const priceVal = row.querySelector('.ie-price').value.trim();
      if (!name && !priceVal) return;
      items.push({
        name: name || '（商品名なし）',
        price: Math.max(0, parseInt(priceVal, 10) || 0),
        prio: row.querySelector('.ie-prio').value || 'B',
        status: row.querySelector('.ie-status').value || 'unpurchased'
      });
    });
    return items;
  }

  function renderCircleCutPreview() {
    const box = $('c-cut-preview');
    const delBtn = $('c-cut-remove');
    if (editDraft.circleCut) {
      box.innerHTML = `<img src="${esc(editDraft.circleCut)}" alt="サークルカットプレビュー">`;
      delBtn.classList.remove('hidden');
    } else {
      box.innerHTML = '<span class="muted-small">未登録</span>';
      delBtn.classList.add('hidden');
    }
  }

  function renderMenusEditGrid(containerId, listRef) {
    const el = $(containerId);
    if (!listRef.length) {
      el.innerHTML = '<span class="muted-small">未登録（複数選択可）</span>';
      return;
    }
    el.innerHTML = listRef.map((src, i) => `
      <div class="menu-edit-thumb">
        <img src="${esc(src)}" alt="お品書き ${i + 1}" data-preview-idx="${i}">
        <button type="button" class="menu-edit-del" data-del-idx="${i}" aria-label="削除">✕</button>
      </div>
    `).join('');

    el.querySelectorAll('.menu-edit-del').forEach((btn) => {
      btn.addEventListener('click', () => {
        listRef.splice(Number(btn.dataset.delIdx), 1);
        renderMenusEditGrid(containerId, listRef);
      });
    });
    el.querySelectorAll('img').forEach((img) => {
      img.addEventListener('click', () => {
        openLightbox(listRef, Number(img.dataset.previewIdx), 'お品書き画像');
      });
    });
  }

  function renderPickerMap() {
    const group = $('c-pin-group').value;
    const { src } = getMapSource(group);
    const wrap = $('picker-map-wrap');
    const img = $('picker-map-img');
    const empty = $('picker-map-empty');
    const marker = $('picker-pin-marker');
    const status = $('c-pin-status');

    $('picker-zoom-label').textContent = `${Math.round(state.pickerZoom * 100)}%`;

    if (src) {
      wrap.classList.remove('hidden');
      empty.classList.add('hidden');
      if (img.dataset.src !== src) {
        img.dataset.src = src;
        img.src = src;
      }
      wrap.style.width = `${Math.round(state.pickerZoom * 100)}%`;
    } else {
      wrap.classList.add('hidden');
      empty.classList.remove('hidden');
    }

    if (editDraft.circlePin && editDraft.circlePin.group === group) {
      marker.classList.remove('hidden');
      marker.style.left = `${editDraft.circlePin.x}%`;
      marker.style.top = `${editDraft.circlePin.y}%`;
      status.textContent = `ピン設定済: ${group}（X: ${editDraft.circlePin.x}%, Y: ${editDraft.circlePin.y}%）`;
    } else {
      marker.classList.add('hidden');
      status.textContent = editDraft.circlePin
        ? `別エリア（${editDraft.circlePin.group}）にピンが設定されています。タップで ${group} へ変更できます。`
        : 'マップ上をタップするか「スペースから自動配置」でピン位置を指定できます。';
    }
  }

  function openCircleModal(circleId) {
    const isEdit = Boolean(circleId);
    const target = isEdit ? state.circles.find((c) => c.id === circleId) : null;

    $('modal-circle-title').textContent = isEdit ? 'サークルを編集' : 'サークルを追加';
    $('c-id').value = target ? target.id : '';
    $('c-day').value = target ? target.day : (state.filters.day !== 'all' ? state.filters.day : '1日目');
    $('c-hall').value = target ? target.hall : (HALL_ORDER.includes(state.filters.hall) ? state.filters.hall : '東1');
    $('c-prio').value = target ? target.prio : 'A';
    $('c-space').value = target ? target.space : '';
    $('c-name').value = target ? target.name : '';
    $('c-author').value = target ? (target.author || '') : '';
    $('c-xurl').value = target ? (target.xurl || '') : '';
    $('c-melonurl').value = target ? (target.melonurl || '') : '';
    $('c-memo').value = target ? (target.memo || '') : '';

    editDraft.circleCut = target ? (target.cut || '') : '';
    editDraft.circleMenus = target && Array.isArray(target.menus) ? [...target.menus] : [];
    editDraft.circlePin = target && target.pin ? { ...target.pin } : null;

    const pinGroup = (editDraft.circlePin && editDraft.circlePin.group)
      || HALL_TO_GROUP[$('c-hall').value]
      || '東1-3';
    $('c-pin-group').value = pinGroup;
    state.pickerZoom = 1;

    renderCircleCutPreview();
    renderMenusEditGrid('c-menus-preview', editDraft.circleMenus);
    renderPickerMap();

    const itemsBox = $('c-items-container');
    itemsBox.innerHTML = '';
    const items = target && target.items && target.items.length ? target.items : [{ name: '', price: '', prio: 'A', status: 'unpurchased' }];
    items.forEach((it) => itemsBox.appendChild(createItemEditorRow(it)));

    $('btn-delete-circle').classList.toggle('hidden', !isEdit);
    $('modal-circle').classList.remove('hidden');
  }

  /* ==================== モーダル：企業ブース編集 ==================== */
  function openCorpModal(corpId) {
    const isEdit = Boolean(corpId);
    const target = isEdit ? state.corporate.find((cp) => cp.id === corpId) : null;

    $('modal-corp-title').textContent = isEdit ? '企業ブースを編集' : '企業ブースを追加';
    $('cp-id').value = target ? target.id : '';
    $('cp-boothNo').value = target ? (target.boothNo || '') : '';
    $('cp-booth').value = target ? (target.booth || '') : '';
    $('cp-url').value = target ? (target.url || '') : '';
    $('cp-memo').value = target ? (target.memo || '') : '';

    editDraft.corpMenus = target && Array.isArray(target.menus) ? [...target.menus] : [];
    renderMenusEditGrid('cp-menus-preview', editDraft.corpMenus);

    const itemsBox = $('cp-items-container');
    itemsBox.innerHTML = '';
    const items = target && target.items && target.items.length ? target.items : [{ name: '', price: '', prio: 'A', status: 'unpurchased' }];
    items.forEach((it) => itemsBox.appendChild(createItemEditorRow(it)));

    $('btn-delete-corp').classList.toggle('hidden', !isEdit);
    $('modal-corp').classList.remove('hidden');
  }

  /* ==================== モーダル：マップピン詳細 ==================== */
  function openPinDetailModal(circleId, seqNum) {
    const c = state.circles.find((x) => x.id === circleId);
    if (!c) return;
    $('pin-detail-title').textContent = `#${seqNum} ${c.hall} ${c.space}`;
    const xHref = safeUrl(c.xurl);
    const melonHref = safeUrl(c.melonurl);

    $('pin-detail-body').innerHTML = `
      <div class="entry-top">
        ${c.cut
          ? `<div class="cut-thumb" data-action="open-cut-lightbox" data-circle-id="${esc(c.id)}"><img src="${esc(c.cut)}" alt="サークルカット"></div>`
          : ''
        }
        <div class="entry-info">
          <div class="entry-badges">
            <span class="prio-badge prio-${esc(c.prio || 'B')}">${esc(c.prio || 'B')}</span>
            <span class="meta-pill">${esc(c.day)}</span>
            <span class="meta-pill space-pill">${esc(c.hall)} ${esc(c.space)}</span>
          </div>
          <h3 class="entry-name">${esc(c.name)}</h3>
          ${c.author ? `<div class="entry-author">${esc(c.author)}</div>` : ''}
          ${(xHref || melonHref) ? `
            <div class="entry-links">
              ${xHref ? `<a class="ext-link link-x" href="${esc(xHref)}" target="_blank" rel="noopener noreferrer">𝕏 ↗</a>` : ''}
              ${melonHref ? `<a class="ext-link link-melon" href="${esc(melonHref)}" target="_blank" rel="noopener noreferrer">🍈 メロン ↗</a>` : ''}
            </div>
          ` : ''}
          ${c.memo ? `<div class="entry-memo">${esc(c.memo)}</div>` : ''}
        </div>
      </div>
      ${renderMenusStrip('circle', c.id, c.menus)}
      ${renderWishlistHtml('circle', c.id, c.items)}
      <div class="modal-footer">
        <button type="button" class="btn-secondary" data-close-modal="modal-pin-detail">閉じる</button>
        <button type="button" class="btn-primary" id="btn-pin-detail-edit">このサークルを編集</button>
      </div>
    `;

    $('btn-pin-detail-edit').addEventListener('click', () => {
      $('modal-pin-detail').classList.add('hidden');
      openCircleModal(c.id);
    });
    $('modal-pin-detail').dataset.circleId = circleId;
    $('modal-pin-detail').dataset.seqNum = String(seqNum);
    $('modal-pin-detail').classList.remove('hidden');
  }

  /* ==================== ライトボックス ==================== */
  function openLightbox(images, startIndex = 0, title = '') {
    if (!images || !images.length) return;
    lightboxState.images = images;
    lightboxState.index = Math.max(0, Math.min(startIndex, images.length - 1));
    lightboxState.title = title;
    updateLightboxView();
    $('lightbox').classList.remove('hidden');
  }

  function updateLightboxView() {
    const img = $('lightbox-img');
    img.classList.remove('zoomed');
    img.src = lightboxState.images[lightboxState.index];
    const total = lightboxState.images.length;
    $('lightbox-caption').textContent = total > 1
      ? `${lightboxState.title} (${lightboxState.index + 1} / ${total})`
      : lightboxState.title;
    $('lightbox-prev').classList.toggle('hidden', total <= 1);
    $('lightbox-next').classList.toggle('hidden', total <= 1);
  }

  /* ==================== ステータス即更新 ==================== */
  async function updateItemStatus(entryType, entryId, itemIdx, newStatus) {
    const list = entryType === 'corporate' ? state.corporate : state.circles;
    const store = entryType === 'corporate' ? 'corporate' : 'circles';
    const entry = list.find((e) => e.id === entryId);
    if (!entry || !entry.items || !entry.items[itemIdx]) return;

    entry.items[itemIdx].status = newStatus;
    await dbPut(store, entry);

    renderHeaderSummary();
    if (entryType === 'corporate') renderCorporateTab();
    else {
      renderCirclesTab();
      renderMapTab();
    }
    renderBudgetTab();

    // ピン詳細モーダルが開いていれば最新状態へ反映
    const pinModal = $('modal-pin-detail');
    if (!pinModal.classList.contains('hidden') && pinModal.dataset.circleId === entryId) {
      openPinDetailModal(entryId, Number(pinModal.dataset.seqNum));
    }
  }

  /* ==================== PDF出力・印刷 ==================== */
  async function handlePrintPDF() {
    const filtered = getFilteredCircles();
    if (!filtered.length) {
      showToast('印刷対象のサークルがありません（絞り込み条件を確認してください）');
      return;
    }

    // マップエリアごとにピンをグルーピング（番号は filtered の idx + 1 で完全一致）
    const areaMapBuckets = new Map();
    const filteredItems = [];

    filtered.forEach((c, idx) => {
      const seqNum = idx + 1;
      for (const it of c.items || []) filteredItems.push(it);
      if (c.pin && c.pin.group && typeof c.pin.x === 'number' && typeof c.pin.y === 'number') {
        const { src } = getMapSource(c.pin.group);
        if (src) {
          if (!areaMapBuckets.has(c.pin.group)) {
            areaMapBuckets.set(c.pin.group, { group: c.pin.group, src, pins: [] });
          }
          areaMapBuckets.get(c.pin.group).pins.push({ circle: c, num: seqNum });
        }
      }
    });

    const stats = calcStatsForItems(filteredItems);
    const nowStr = new Date().toLocaleString('ja-JP');

    const mapsHtml = Array.from(areaMapBuckets.values()).map((bucket) => `
      <section class="print-map-section">
        <h2 class="print-map-title">配置図マップ：${esc(bucket.group)}（${bucket.pins.length}サークル）</h2>
        <div class="print-map-box">
          <img src="${esc(bucket.src)}" alt="${esc(bucket.group)} 配置図">
          ${bucket.pins.map(({ circle, num }) => `
            <span class="print-pin prio-${esc(circle.prio || 'B')}"
              style="left:${circle.pin.x}%;top:${circle.pin.y}%;">${num}</span>
          `).join('')}
        </div>
        <div class="print-legend">
          <span>■ ピン色（サークル優先度）: 赤=S / 橙=A / 緑=B / 灰=C</span>
          <span>■ ピンの番号は下のリスト番号（1, 2, 3...）と一致しています</span>
        </div>
      </section>
    `).join('');

    const rowsHtml = filtered.map((c, idx) => {
      const num = idx + 1;
      const itemsHtml = (c.items && c.items.length)
        ? c.items.map((it) => {
            const st = STATUS_LABELS[it.status] || '未購入';
            const doneCls = it.status !== 'unpurchased' ? 'print-item-done' : '';
            return `
              <div class="print-item-line ${doneCls}">
                <span>[${esc(it.prio || 'B')}] ${esc(it.name)}</span>
                <span style="white-space:nowrap;">${yen(it.price)}（${esc(st)}）</span>
              </div>
            `;
          }).join('')
        : '<span style="color:#64748b;">未登録</span>';

      const pinNote = c.pin && c.pin.group ? `${esc(c.pin.group)}` : '未配置';
      return `
        <tr>
          <td style="text-align:center;width:32px;">
            <span class="print-num-badge prio-${esc(c.prio || 'B')}">${num}</span>
          </td>
          <td style="white-space:nowrap;width:92px;">
            <strong>${esc(c.hall)} ${esc(c.space)}</strong><br>
            <span style="color:#475569;">${esc(c.day)} / ${pinNote}</span>
          </td>
          <td style="width:130px;">
            <strong>${esc(c.name)}</strong>
            ${c.author ? `<br><span style="color:#475569;">${esc(c.author)}</span>` : ''}
          </td>
          <td style="text-align:center;width:30px;"><strong>${esc(c.prio || 'B')}</strong></td>
          <td>${itemsHtml}</td>
          <td style="width:110px;">${esc(c.memo || '')}</td>
        </tr>
      `;
    }).join('');

    const printArea = $('print-area');
    printArea.innerHTML = `
      <div class="print-header">
        <div>
          <h1>コミケ買い物リスト＆配置マップ</h1>
          <div class="print-meta">${esc(getFilterSummaryText())} ／ 出力日時: ${esc(nowStr)}</div>
        </div>
        <div class="print-meta" style="text-align:right;">
          対象: <strong>${filtered.length}サークル</strong><br>
          残り: <strong>${yen(stats.remaining)}</strong> / 有効計: ${yen(stats.effectiveTotal)}
        </div>
      </div>
      ${mapsHtml || '<p style="font-size:11px;color:#475569;margin:0 0 10px;">※対象サークルにマップピンが設定されていないため、リストのみ出力します。</p>'}
      <section class="print-list-section">
        <h2 class="print-map-title">サークル買い物リスト（番号はマップピンと一致）</h2>
        <table class="print-table">
          <thead>
            <tr>
              <th>No</th>
              <th>配置・日程</th>
              <th>サークル / 作家</th>
              <th>優</th>
              <th>欲しいもの（[優先度] 商品名 / 金額 / 状態）</th>
              <th>メモ</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </section>
    `;

    // 印刷前にマップ画像の読み込み完了を待つ
    const imgs = Array.from(printArea.querySelectorAll('img'));
    await Promise.all(imgs.map((img) => {
      if (img.complete && img.naturalWidth > 0) return Promise.resolve();
      return new Promise((res) => {
        img.onload = res;
        img.onerror = res;
      });
    }));

    window.print();
  }

  /* ==================== JSON エクスポート / インポート ==================== */
  function handleExportJSON() {
    const payload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      circles: state.circles,
      corporate: state.corporate,
      maps: state.maps
    };
    const jsonStr = JSON.stringify(payload, null, 2);
    const blob = new Blob([jsonStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const filename = `comiket-memo-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.json`;

    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`JSONファイルを書き出しました（${filename}）`);
  }

  async function handleImportJSON(file) {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!parsed || (!Array.isArray(parsed.circles) && !Array.isArray(parsed.corporate))) {
        throw new Error('有効なコミケメモJSON形式ではありません。');
      }
      const cList = Array.isArray(parsed.circles) ? parsed.circles : [];
      const cpList = Array.isArray(parsed.corporate) ? parsed.corporate : [];
      const mObj = parsed.maps && typeof parsed.maps === 'object' ? parsed.maps : {};

      const ok = confirm(
        `JSONデータを読み込みますか？\n\n` +
        `サークル: ${cList.length}件 / 企業: ${cpList.length}件 / カスタムマップ: ${Object.keys(mObj).length}件\n` +
        `※現在の端末内データは上書きされます。`
      );
      if (!ok) return;

      await dbReplaceAll({ circles: cList, corporate: cpList, maps: mObj });
      await loadAllFromDB();
      renderAll();
      showToast(`データを復元しました（サークル${cList.length}件・企業${cpList.length}件）`);
    } catch (err) {
      alert(`インポートに失敗しました：\n${err.message || err}`);
    }
  }

  /* ==================== サンプルデータ ==================== */
  async function loadSampleData() {
    const samples = [
      {
        id: newId('c'),
        day: '1日目',
        hall: '東1',
        space: 'ア-01a',
        name: 'サンプル壁サークル',
        author: '見本太郎',
        prio: 'S',
        xurl: 'https://x.com/',
        melonurl: 'https://www.melonbooks.co.jp/',
        memo: '開場ダッシュ最優先！新刊セットは1人1部まで',
        cut: '',
        menus: [],
        pin: lookupC109Pin('ア-01a', '東1-3') || { group: '東1-3', x: 92, y: 15 },
        items: [
          { name: '新刊会場限定セット', price: 2500, prio: 'S', status: 'unpurchased' },
          { name: 'アクリルスタンド', price: 1500, prio: 'A', status: 'unpurchased' }
        ]
      },
      {
        id: newId('c'),
        day: '1日目',
        hall: '東2',
        space: 'ス-15a',
        name: '蒼天イラスト工房',
        author: 'アオ',
        prio: 'A',
        xurl: '',
        melonurl: '',
        memo: '既刊の総集編もチェック',
        cut: '',
        menus: [],
        pin: lookupC109Pin('ス-15a', '東1-3') || { group: '東1-3', x: 50, y: 50 },
        items: [
          { name: 'イラスト集 Vol.4', price: 1000, prio: 'A', status: 'unpurchased' },
          { name: '既刊総集編', price: 1500, prio: 'B', status: 'purchased' }
        ]
      },
      {
        id: newId('c'),
        day: '2日目',
        hall: '東7',
        space: 'W-40a',
        name: '東7ゲーム研究会',
        author: 'ナナ',
        prio: 'B',
        xurl: '',
        melonurl: '',
        memo: '午後でも余裕ありそう',
        cut: '',
        menus: [],
        pin: lookupC109Pin('W-40a', '東7') || { group: '東7', x: 75, y: 80 },
        items: [
          { name: '攻略＆設定資料集', price: 1200, prio: 'B', status: 'unpurchased' },
          { name: 'ポストカードセット', price: 500, prio: 'C', status: 'soldout' }
        ]
      },
      {
        id: newId('c'),
        day: '3日目',
        hall: '西1',
        space: 'あ-12a',
        name: '西ホール創作堂',
        author: 'ニシムラ',
        prio: 'S',
        xurl: '',
        melonurl: '',
        memo: '西館移動後すぐに向かう',
        cut: '',
        menus: [],
        pin: lookupC109Pin('あ-12a', '西1-2') || { group: '西1-2', x: 30, y: 85 },
        items: [
          { name: '冬コミ新刊フルセット', price: 3000, prio: 'S', status: 'unpurchased' }
        ]
      }
    ];

    const sampleCorp = {
      id: newId('cp'),
      booth: 'サンプル企業スタジオ',
      boothNo: '1234',
      url: 'https://www.comiket.co.jp/',
      menus: [],
      memo: '午前中に整理券状況を確認',
      items: [
        { name: 'C109限定タペストリー', price: 4000, prio: 'A', status: 'unpurchased' },
        { name: 'クリアファイルセット', price: 1000, prio: 'C', status: 'unpurchased' }
      ]
    };

    for (const c of samples) await dbPut('circles', c);
    await dbPut('corporate', sampleCorp);
    await loadAllFromDB();
    renderAll();
    showToast('C109サンプルデータを追加しました');
  }

  /* ==================== イベント登録 ==================== */
  function bindEvents() {
    // タブ切り替え
    document.querySelectorAll('.bottom-nav .nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab;
        state.activeTab = tab;
        document.querySelectorAll('.bottom-nav .nav-btn').forEach((b) => b.classList.toggle('active', b === btn));
        document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tab}`));
        if (tab === 'map') renderMapTab();
        if (tab === 'budget') renderBudgetTab();
        if (tab === 'data') renderDataTab();
      });
    });

    // PDF出力
    $('btn-print-pdf').addEventListener('click', handlePrintPDF);

    // サークル絞り込み・並び替え
    const bindFilter = (id, key) => {
      $(id).addEventListener('change', (e) => {
        state.filters[key] = e.target.value;
        renderCirclesTab();
        renderMapTab();
      });
    };
    bindFilter('filter-day', 'day');
    bindFilter('filter-hall', 'hall');
    bindFilter('filter-prio', 'prio');
    bindFilter('filter-status', 'status');
    bindFilter('sort-circles', 'sort');

    $('btn-reset-filters').addEventListener('click', () => {
      state.filters = { day: 'all', hall: 'all', prio: 'all', status: 'all', sort: 'space' };
      $('filter-day').value = 'all';
      $('filter-hall').value = 'all';
      $('filter-prio').value = 'all';
      $('filter-status').value = 'all';
      $('sort-circles').value = 'space';
      renderCirclesTab();
      renderMapTab();
      showToast('絞り込みを解除しました');
    });

    $('btn-add-circle').addEventListener('click', () => openCircleModal(null));

    // 企業絞り込み・並び替え
    $('filter-corp-status').addEventListener('change', (e) => {
      state.corpFilters.status = e.target.value;
      renderCorporateTab();
    });
    $('sort-corp').addEventListener('change', (e) => {
      state.corpFilters.sort = e.target.value;
      renderCorporateTab();
    });
    $('btn-add-corp').addEventListener('click', () => openCorpModal(null));

    // マップエリア切替＆ズーム＆画像登録
    $('map-area-tabs').addEventListener('click', (e) => {
      const btn = e.target.closest('.area-pill');
      if (!btn) return;
      state.activeMapGroup = btn.dataset.group;
      state.mapZoom = 1;
      renderMapTab();
    });

    $('btn-map-zoom-in').addEventListener('click', () => {
      state.mapZoom = Math.min(4, +(state.mapZoom + 0.5).toFixed(2));
      renderMapTab();
    });
    $('btn-map-zoom-out').addEventListener('click', () => {
      state.mapZoom = Math.max(1, +(state.mapZoom - 0.5).toFixed(2));
      renderMapTab();
    });
    $('btn-map-zoom-reset').addEventListener('click', () => {
      state.mapZoom = 1;
      renderMapTab();
    });

    $('input-map-upload').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        showToast('マップ画像を圧縮・保存中...');
        const dataUrl = await compressImageFile(file, 2200, 0.86);
        state.maps[state.activeMapGroup] = dataUrl;
        await dbPut('maps', { group: state.activeMapGroup, dataUrl });
        renderMapTab();
        renderDataTab();
        showToast(`${state.activeMapGroup} のマップ画像を更新しました`);
      } catch (err) {
        alert(`マップ画像の保存に失敗しました: ${err.message}`);
      }
    });

    $('btn-map-reset-default').addEventListener('click', async () => {
      const group = state.activeMapGroup;
      if (!confirm(`${group} のカスタム画像を解除し、C109標準マップに戻しますか？`)) return;
      delete state.maps[group];
      await dbDelete('maps', group);
      renderMapTab();
      renderDataTab();
      showToast(`${group} を標準マップに戻しました`);
    });

    // グローバルイベント委譲（一覧カード・マップピン・ピン詳細内の操作）
    document.addEventListener('click', async (e) => {
      const closeBtn = e.target.closest('[data-close-modal]');
      if (closeBtn) {
        $(closeBtn.dataset.closeModal).classList.add('hidden');
        return;
      }

      const actionEl = e.target.closest('[data-action]');
      if (!actionEl) return;
      const action = actionEl.dataset.action;

      if (action === 'edit-circle') {
        openCircleModal(actionEl.dataset.circleId);
      } else if (action === 'edit-corp') {
        openCorpModal(actionEl.dataset.corpId);
      } else if (action === 'toggle-bought') {
        const entryType = actionEl.dataset.entryType;
        const entryId = actionEl.dataset.entryId;
        const itemIdx = Number(actionEl.dataset.itemIdx);
        const list = entryType === 'corporate' ? state.corporate : state.circles;
        const entry = list.find((x) => x.id === entryId);
        if (!entry || !entry.items || !entry.items[itemIdx]) return;
        const nextSt = entry.items[itemIdx].status === 'purchased' ? 'unpurchased' : 'purchased';
        await updateItemStatus(entryType, entryId, itemIdx, nextSt);
      } else if (action === 'open-cut-lightbox') {
        const c = state.circles.find((x) => x.id === actionEl.dataset.circleId);
        if (c && c.cut) openLightbox([c.cut], 0, `${c.name}（サークルカット）`);
      } else if (action === 'open-menu-lightbox') {
        const entryType = actionEl.dataset.entryType;
        const list = entryType === 'corporate' ? state.corporate : state.circles;
        const entry = list.find((x) => x.id === actionEl.dataset.entryId);
        if (entry && entry.menus && entry.menus.length) {
          const title = entryType === 'corporate' ? entry.booth : entry.name;
          openLightbox(entry.menus, Number(actionEl.dataset.imgIdx) || 0, `${title}（お品書き）`);
        }
      } else if (action === 'open-pin-detail') {
        openPinDetailModal(actionEl.dataset.circleId, Number(actionEl.dataset.seqNum));
      } else if (action === 'jump-map') {
        const c = state.circles.find((x) => x.id === actionEl.dataset.circleId);
        if (c && c.pin && c.pin.group) {
          state.activeMapGroup = c.pin.group;
          state.activeTab = 'map';
          document.querySelectorAll('.bottom-nav .nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === 'map'));
          document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === 'tab-map'));
          renderMapTab();
        }
      } else if (action === 'delete-group-map') {
        const g = actionEl.dataset.group;
        if (!confirm(`${g} のカスタムマップ画像を解除しますか？`)) return;
        delete state.maps[g];
        await dbDelete('maps', g);
        renderMapTab();
        renderDataTab();
        showToast(`${g} のカスタム画像を解除しました`);
      }
    });

    document.addEventListener('change', async (e) => {
      const actionEl = e.target.closest('[data-action]');
      if (!actionEl) return;
      const action = actionEl.dataset.action;

      if (action === 'change-status') {
        await updateItemStatus(
          actionEl.dataset.entryType,
          actionEl.dataset.entryId,
          Number(actionEl.dataset.itemIdx),
          actionEl.value
        );
      } else if (action === 'upload-group-map') {
        const file = actionEl.files[0];
        const g = actionEl.dataset.group;
        actionEl.value = '';
        if (!file || !g) return;
        try {
          showToast('マップ画像を圧縮・保存中...');
          const dataUrl = await compressImageFile(file, 2200, 0.86);
          state.maps[g] = dataUrl;
          await dbPut('maps', { group: g, dataUrl });
          renderMapTab();
          renderDataTab();
          showToast(`${g} のマップ画像を保存しました`);
        } catch (err) {
          alert(`保存失敗: ${err.message}`);
        }
      }
    });

    // モーダル背景クリックで閉じる
    document.querySelectorAll('.modal-backdrop').forEach((bd) => {
      bd.addEventListener('click', (e) => {
        if (e.target === bd) bd.classList.add('hidden');
      });
    });

    /* ----- サークル編集フォーム内イベント ----- */
    $('c-hall').addEventListener('change', () => {
      const inferred = HALL_TO_GROUP[$('c-hall').value];
      if (inferred) {
        $('c-pin-group').value = inferred;
        renderPickerMap();
      }
    });

    $('c-pin-group').addEventListener('change', renderPickerMap);

    $('btn-picker-zoom-in').addEventListener('click', () => {
      state.pickerZoom = Math.min(3.5, +(state.pickerZoom + 0.5).toFixed(2));
      renderPickerMap();
    });
    $('btn-picker-zoom-out').addEventListener('click', () => {
      state.pickerZoom = Math.max(1, +(state.pickerZoom - 0.5).toFixed(2));
      renderPickerMap();
    });

    $('picker-map-wrap').addEventListener('click', (e) => {
      const img = $('picker-map-img');
      const rect = img.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const x = Math.max(0, Math.min(100, Math.round(((e.clientX - rect.left) / rect.width) * 1000) / 10));
      const y = Math.max(0, Math.min(100, Math.round(((e.clientY - rect.top) / rect.height) * 1000) / 10));
      editDraft.circlePin = { group: $('c-pin-group').value, x, y };
      renderPickerMap();
    });

    $('btn-auto-pin').addEventListener('click', () => {
      const space = $('c-space').value.trim();
      if (!space) {
        showToast('先に配置スペース（例: ア-01a）を入力してください');
        return;
      }
      const preferred = $('c-pin-group').value;
      const pin = lookupC109Pin(space, preferred);
      if (!pin) {
        showToast('該当スペースが見つかりませんでした（マップを直接タップして設定できます）');
        return;
      }
      editDraft.circlePin = pin;
      $('c-pin-group').value = pin.group;
      renderPickerMap();
      showToast(`C109配置図の ${pin.group}（${space}）へ自動配置しました`);
    });

    $('btn-clear-pin').addEventListener('click', () => {
      editDraft.circlePin = null;
      renderPickerMap();
    });

    $('c-cut-input').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        editDraft.circleCut = await compressImageFile(file, 640, 0.82);
        renderCircleCutPreview();
      } catch (err) {
        alert(`画像の処理に失敗しました: ${err.message}`);
      }
    });

    $('c-cut-remove').addEventListener('click', () => {
      editDraft.circleCut = '';
      renderCircleCutPreview();
    });

    $('c-menus-input').addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      e.target.value = '';
      if (!files.length) return;
      for (const f of files) {
        try {
          const compressed = await compressImageFile(f, 1400, 0.82);
          editDraft.circleMenus.push(compressed);
        } catch (err) {
          console.error(err);
        }
      }
      renderMenusEditGrid('c-menus-preview', editDraft.circleMenus);
    });

    $('btn-add-circle-item').addEventListener('click', () => {
      $('c-items-container').appendChild(createItemEditorRow({ prio: $('c-prio').value || 'A', status: 'unpurchased' }));
    });

    $('form-circle').addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = $('c-id').value || newId('c');
      const space = $('c-space').value.trim();
      const hall = $('c-hall').value;
      const inferredGroup = HALL_TO_GROUP[hall] || '東1-3';

      // ピン未設定かつC109標準マップにスペースが存在する場合は自動で補助配置（カスタム上書きなしのとき）
      let pin = editDraft.circlePin ? { ...editDraft.circlePin } : null;
      if (!pin && !state.maps[inferredGroup]) {
        const autoPin = lookupC109Pin(space, inferredGroup);
        if (autoPin && autoPin.group === inferredGroup) {
          pin = autoPin;
        }
      }

      const circleObj = {
        id,
        day: $('c-day').value,
        hall,
        space,
        name: $('c-name').value.trim(),
        author: $('c-author').value.trim(),
        prio: $('c-prio').value,
        xurl: $('c-xurl').value.trim(),
        melonurl: $('c-melonurl').value.trim(),
        memo: $('c-memo').value.trim(),
        cut: editDraft.circleCut,
        menus: [...editDraft.circleMenus],
        pin,
        items: readItemEditorRows($('c-items-container'))
      };

      await dbPut('circles', circleObj);
      const idx = state.circles.findIndex((c) => c.id === id);
      if (idx >= 0) state.circles[idx] = circleObj;
      else state.circles.push(circleObj);

      $('modal-circle').classList.add('hidden');
      renderAll();
      showToast('サークルを保存しました');
    });

    $('btn-delete-circle').addEventListener('click', async () => {
      const id = $('c-id').value;
      if (!id || !confirm('このサークルを削除しますか？')) return;
      await dbDelete('circles', id);
      state.circles = state.circles.filter((c) => c.id !== id);
      $('modal-circle').classList.add('hidden');
      renderAll();
      showToast('サークルを削除しました');
    });

    /* ----- 企業ブース編集フォーム内イベント ----- */
    $('cp-menus-input').addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      e.target.value = '';
      if (!files.length) return;
      for (const f of files) {
        try {
          const compressed = await compressImageFile(f, 1400, 0.82);
          editDraft.corpMenus.push(compressed);
        } catch (err) {
          console.error(err);
        }
      }
      renderMenusEditGrid('cp-menus-preview', editDraft.corpMenus);
    });

    $('btn-add-corp-item').addEventListener('click', () => {
      $('cp-items-container').appendChild(createItemEditorRow({ prio: 'A', status: 'unpurchased' }));
    });

    $('form-corp').addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = $('cp-id').value || newId('cp');
      const corpObj = {
        id,
        booth: $('cp-booth').value.trim(),
        boothNo: $('cp-boothNo').value.trim(),
        url: $('cp-url').value.trim(),
        menus: [...editDraft.corpMenus],
        memo: $('cp-memo').value.trim(),
        items: readItemEditorRows($('cp-items-container'))
      };

      await dbPut('corporate', corpObj);
      const idx = state.corporate.findIndex((cp) => cp.id === id);
      if (idx >= 0) state.corporate[idx] = corpObj;
      else state.corporate.push(corpObj);

      $('modal-corp').classList.add('hidden');
      renderAll();
      showToast('企業ブースを保存しました');
    });

    $('btn-delete-corp').addEventListener('click', async () => {
      const id = $('cp-id').value;
      if (!id || !confirm('この企業ブースを削除しますか？')) return;
      await dbDelete('corporate', id);
      state.corporate = state.corporate.filter((cp) => cp.id !== id);
      $('modal-corp').classList.add('hidden');
      renderAll();
      showToast('企業ブースを削除しました');
    });

    /* ----- ライトボックス ----- */
    $('lightbox-close').addEventListener('click', () => $('lightbox').classList.add('hidden'));
    $('lightbox-prev').addEventListener('click', () => {
      const n = lightboxState.images.length;
      lightboxState.index = (lightboxState.index - 1 + n) % n;
      updateLightboxView();
    });
    $('lightbox-next').addEventListener('click', () => {
      const n = lightboxState.images.length;
      lightboxState.index = (lightboxState.index + 1) % n;
      updateLightboxView();
    });
    $('lightbox-img').addEventListener('click', (e) => {
      e.target.classList.toggle('zoomed');
    });
    $('lightbox-stage').addEventListener('click', (e) => {
      if (e.target === $('lightbox-stage')) $('lightbox').classList.add('hidden');
    });

    /* ----- データタブ ----- */
    $('btn-export-json').addEventListener('click', handleExportJSON);
    $('input-import-json').addEventListener('change', (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      handleImportJSON(file);
    });
    $('btn-load-sample').addEventListener('click', loadSampleData);
    $('btn-clear-all').addEventListener('click', async () => {
      if (!confirm('保存されているすべてのサークル・企業ブース・画像・カスタムマップを削除します。\n本当に初期化しますか？')) return;
      if (!confirm('最終確認：この操作は取り消せません。本当にすべて削除しますか？')) return;
      await dbReplaceAll({ circles: [], corporate: [], maps: {} });
      await loadAllFromDB();
      renderAll();
      showToast('すべてのデータを初期化しました');
    });

    // オフライン状態表示
    const updateOnlineUI = () => {
      const badge = $('offline-badge');
      if (navigator.onLine) {
        badge.textContent = 'オフライン準備OK';
        badge.classList.remove('is-offline');
      } else {
        badge.textContent = 'オフライン動作中';
        badge.classList.add('is-offline');
      }
    };
    window.addEventListener('online', updateOnlineUI);
    window.addEventListener('offline', updateOnlineUI);
    updateOnlineUI();
  }

  /* ==================== Service Worker 登録 ==================== */
  function registerSW() {
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      navigator.serviceWorker.register('./sw.js').catch((err) => {
        console.warn('ServiceWorker registration failed:', err);
      });
    }
  }

  /* ==================== 初期化 ==================== */
  async function init() {
    bindEvents();
    registerSW();
    try {
      await loadAllFromDB();
    } catch (err) {
      console.error('IndexedDB load error:', err);
      showToast('データ読み込みエラー（プライベートブラウズでは保存できない場合があります）', 4000);
    }
    renderAll();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
