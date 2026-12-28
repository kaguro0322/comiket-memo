(() => {
  'use strict';

  /* ==================== 定数・マスター定義 ==================== */
  const DB_NAME = 'comiket_memo_db';
  const DB_VERSION = 1;
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const PRIO_ORDER = { S: 0, A: 1, B: 2, C: 3 };
  const PRIO_COLORS = {
    S: { fill: '#dc2626', stroke: '#7f1d1d' },
    A: { fill: '#f97316', stroke: '#9a3412' },
    B: { fill: '#10b981', stroke: '#065f46' },
    C: { fill: '#64748b', stroke: '#1e293b' }
  };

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

  const MAP_GROUPS = ['東1-3', '東7', '西1-2', '南1-2', '企業 西3-4', '企業 南3-4'];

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

  /* ==================== C109 データインデックス構築 ==================== */
  // seatIndex[group]["block:num"] = desk ([x, y, w, h, block, num, isWall])
  const seatIndex = {};
  (function buildSeatIndex() {
    const allData = window.C109_MAP_DATA || {};
    for (const [group, data] of Object.entries(allData)) {
      const idx = {};
      for (const d of data.desks || []) {
        idx[`${d[4]}:${d[5]}`] = d;
      }
      seatIndex[group] = idx;
    }
  })();

  /* ==================== アプリ状態 ==================== */
  const state = {
    circles: [],
    corporate: [],
    maps: {}, // カスタム差し替え画像のみ { [group]: dataUrl }
    activeTab: 'circles',
    activeMapGroup: '東1-3',
    activeZoneId: 'all',
    focusedSeatKey: null,
    selectedEmptyDesk: null, // { group, block, num, hall }
    imgMapZoom: 1,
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
    },
    checklistFilters: {
      source: 'all',
      day: 'all',
      hall: 'all',
      prio: 'all',
      onlyUnpurchased: false
    }
  };

  const editDraft = {
    circleCut: '',
    circleMenus: [],
    circleSeat: null, // { group, block, num }
    circlePin: null,  // { group, x, y }（カスタム画像・互換用）
    corpMenus: []
  };

  const lightboxState = {
    images: [],
    index: 0,
    title: ''
  };

  let dbInstance = null;
  let toastTimer = null;
  let mainMapViewer = null;
  let pickerMapViewer = null;
  let pickerActiveZoneId = 'all';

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
    try {
      const u = new URL(String(raw).trim());
      if (u.protocol === 'http:' || u.protocol === 'https:') return u.href;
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
    toastTimer = setTimeout(() => el.classList.add('hidden'), duration);
  }

  function newId(prefix) {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function normalizeHalfWidth(str) {
    return String(str || '')
      .normalize('NFKC')
      .replace(/[ー－−―‐]/g, '-')
      .trim();
  }

  function hasBuiltinMapData(group) {
    return Boolean(window.C109_MAP_DATA && window.C109_MAP_DATA[group]);
  }

  function isUsingDataMap(group) {
    return !state.maps[group] && hasBuiltinMapData(group);
  }

  function deskToPercent(group, desk) {
    const data = window.C109_MAP_DATA && window.C109_MAP_DATA[group];
    if (!data || !desk) return null;
    const [vx, vy, vw, vh] = data.vb;
    const cx = desk[0] + desk[2] / 2;
    const cy = desk[1] + desk[3] / 2;
    return {
      group,
      x: Math.round(((cx - vx) / vw) * 1000) / 10,
      y: Math.round(((cy - vy) / vh) * 1000) / 10
    };
  }

  function inferHallFromDesk(group, desk) {
    if (!desk) return (GROUP_HALLS[group] && GROUP_HALLS[group][0]) || '東1';
    const cx = desk[0] + desk[2] / 2;
    if (group === '東1-3') {
      if (cx > 3494) return '東1';
      if (cx > 1670) return '東2';
      return '東3';
    }
    if (group === '東7') return '東7';
    if (group === '西1-2') return cx < 2986 ? '西1' : '西2';
    if (group === '南1-2') return cx > 1765 ? '南1' : '南2';
    return (GROUP_HALLS[group] && GROUP_HALLS[group][0]) || '東1';
  }

  function lookupC109Seat(spaceStr, preferredGroup) {
    if (!window.C109_MAP_DATA || !spaceStr) return null;
    const norm = normalizeHalfWidth(spaceStr).replace(/\s+/g, '');
    // ハイフンあり/なし両対応: "ア01a", "ア1a", "ア-01a", "ｱ01a", "W40a", "あ12b", "t5a"
    const match = norm.match(/([ァ-ヶぁ-んA-Za-z])-?0*(\d{1,2})/);
    if (!match) return null;
    const rawBlock = match[1];
    const num = parseInt(match[2], 10);

    const groups = preferredGroup && seatIndex[preferredGroup]
      ? [preferredGroup, ...Object.keys(seatIndex).filter((g) => g !== preferredGroup)]
      : Object.keys(seatIndex);

    for (const g of groups) {
      if (isCorporateMapGroup(g)) continue;
      const idx = seatIndex[g];
      if (!idx) continue;
      const candidates = [rawBlock];
      if (g === '東7') candidates.push(rawBlock.toUpperCase());
      if (g === '南1-2') candidates.push(rawBlock.toLowerCase());
      for (const blk of candidates) {
        const desk = idx[`${blk}:${num}`];
        if (desk) {
          return {
            group: g,
            block: blk,
            num,
            desk,
            hall: inferHallFromDesk(g, desk),
            pin: deskToPercent(g, desk)
          };
        }
      }
    }
    return null;
  }

  function findNearestDesk(group, xPct, yPct) {
    const data = window.C109_MAP_DATA && window.C109_MAP_DATA[group];
    if (!data) return null;
    const [vx, vy, vw, vh] = data.vb;
    const tx = vx + (xPct / 100) * vw;
    const ty = vy + (yPct / 100) * vh;
    let best = null;
    let bestDist = Infinity;
    for (const d of data.desks) {
      const dist = Math.hypot((d[0] + d[2] / 2) - tx, (d[1] + d[3] / 2) - ty);
      if (dist < bestDist) {
        bestDist = dist;
        best = d;
      }
    }
    return best ? { group, block: best[4], num: best[5], desk: best } : null;
  }

  // サークルが対応するC109データ上の席（group, block, num, desk）を解決
  function resolveCircleSeat(c) {
    if (c.seat && c.seat.group && c.seat.block && c.seat.num) {
      const d = seatIndex[c.seat.group] && seatIndex[c.seat.group][`${c.seat.block}:${c.seat.num}`];
      if (d) return { group: c.seat.group, block: c.seat.block, num: Number(c.seat.num), desk: d };
    }
    const inferredGroup = (c.pin && c.pin.group) || HALL_TO_GROUP[c.hall] || null;
    const fromSpace = lookupC109Seat(c.space, inferredGroup);
    if (fromSpace) return fromSpace;
    if (c.pin && c.pin.group && typeof c.pin.x === 'number' && typeof c.pin.y === 'number') {
      return findNearestDesk(c.pin.group, c.pin.x, c.pin.y);
    }
    return null;
  }

  function isCorporateMapGroup(group) {
    return Boolean(window.C109_MAP_DATA && window.C109_MAP_DATA[group] && window.C109_MAP_DATA[group].isCorporate);
  }

  function extractCorpBoothKey(boothNo) {
    const norm = normalizeHalfWidth(boothNo);
    const m = norm.match(/\d{3,4}/);
    return m ? m[0] : '';
  }

  function resolveCorpBooth(cp) {
    const keyNum = extractCorpBoothKey(cp && cp.boothNo);
    if (!keyNum || !window.C109_CORP_DIRECTORY) return null;
    const info = window.C109_CORP_DIRECTORY[keyNum];
    if (!info) return null;
    const desk = seatIndex[info.group] && seatIndex[info.group][`企:${Number(keyNum)}`];
    if (!desk) return null;
    return { group: info.group, hall: info.hall, num: Number(keyNum), officialName: info.name, desk };
  }

  function getCorpTopPrio(items) {
    let bestRank = 9;
    let best = 'B';
    for (const it of items || []) {
      const r = PRIO_ORDER[it.prio] ?? 3;
      if (r < bestRank) {
        bestRank = r;
        best = it.prio || 'B';
      }
    }
    return best;
  }

  function shortenCorpLabel(name, maxChars) {
    const s = String(name || '').replace(/株式会社/g, '').trim();
    if (s.length <= maxChars) return s;
    return s.slice(0, Math.max(2, maxChars - 1)) + '…';
  }

  function formatSpaceNum(block, num) {
    if (block === '企') return `No.${num}`;
    return `${block}-${String(num).padStart(2, '0')}`;
  }

  /* ==================== IndexedDB 層 ==================== */
  function openDB() {
    if (dbInstance) return Promise.resolve(dbInstance);
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains('circles')) db.createObjectStore('circles', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('corporate')) db.createObjectStore('corporate', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('maps')) db.createObjectStore('maps', { keyPath: 'group' });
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
      if (row && row.group && row.dataUrl) state.maps[row.group] = row.dataUrl;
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
          if (!w || !h) { resolve(reader.result); return; }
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

  /* ==================== データ駆動 SVG マップコントローラー ==================== */
  function createSvgMapViewer(containerEl, { onDeskTap, onZoomChange }) {
    let currentGroup = null;
    let baseVb = [0, 0, 1000, 1000];
    let curVb = [0, 0, 1000, 1000];
    let svgEl = null;
    let deskRects = new Map(); // "block:num" -> SVGRectElement
    let highlightLayer = null;
    let paintedKeys = new Set();

    // Pointer / touch gesture state
    const activePointers = new Map();
    let dragStart = null;
    let pinchStart = null;
    let lastTapTime = 0;

    function clampViewBox(vb) {
      let [x, y, w, h] = vb;
      const minW = baseVb[2] / 12;
      const maxW = baseVb[2] * 1.05;
      if (w < minW) {
        const s = minW / w;
        x -= (minW - w) / 2;
        y -= (h * s - h) / 2;
        w = minW;
        h *= s;
      } else if (w > maxW) {
        const s = maxW / w;
        x -= (maxW - w) / 2;
        y -= (h * s - h) / 2;
        w = maxW;
        h *= s;
      }
      // Keep camera tightly framed over the hall map without huge blank margins
      const maxX = baseVb[0] + baseVb[2] - w;
      const maxY = baseVb[1] + baseVb[3] - h;
      if (w >= baseVb[2]) {
        x = baseVb[0] - (w - baseVb[2]) / 2;
      } else {
        x = Math.max(baseVb[0] - w * 0.08, Math.min(maxX + w * 0.08, x));
      }
      if (h >= baseVb[3]) {
        y = baseVb[1] - (h - baseVb[3]) / 2;
      } else {
        y = Math.max(baseVb[1] - h * 0.08, Math.min(maxY + h * 0.08, y));
      }
      return [x, y, w, h];
    }

    function fitBoxToAspect(vb) {
      const rect = containerEl.getBoundingClientRect();
      if (!rect.width || !rect.height) return vb;
      const aspect = rect.width / rect.height;
      let [x, y, w, h] = vb;
      const cx = x + w / 2;
      const cy = y + h / 2;
      if (w / h > aspect) {
        h = w / aspect;
      } else {
        w = h * aspect;
      }
      return [cx - w / 2, cy - h / 2, w, h];
    }

    function applyViewBox(vb) {
      curVb = clampViewBox(vb);
      if (svgEl) {
        svgEl.setAttribute('viewBox', `${curVb[0].toFixed(1)} ${curVb[1].toFixed(1)} ${curVb[2].toFixed(1)} ${curVb[3].toFixed(1)}`);
      }
      if (onZoomChange) onZoomChange(getZoomPercent());
    }

    function getZoomPercent() {
      if (!baseVb[2] || !baseVb[3] || !curVb[2] || !curVb[3]) return 100;
      const rect = containerEl.getBoundingClientRect();
      if (rect.width && rect.height) {
        const baseScale = Math.min(rect.width / baseVb[2], rect.height / baseVb[3]);
        const curScale = Math.min(rect.width / curVb[2], rect.height / curVb[3]);
        return Math.max(100, Math.round((curScale / baseScale) * 100));
      }
      return Math.round((baseVb[2] / curVb[2]) * 100);
    }

    function clientToSvg(clientX, clientY) {
      const rect = containerEl.getBoundingClientRect();
      if (!rect.width || !rect.height) return [curVb[0], curVb[1]];
      // SVG preserveAspectRatio="xMidYMid meet" 補正
      const scale = Math.min(rect.width / curVb[2], rect.height / curVb[3]);
      const renderedW = curVb[2] * scale;
      const renderedH = curVb[3] * scale;
      const offsetX = rect.left + (rect.width - renderedW) / 2;
      const offsetY = rect.top + (rect.height - renderedH) / 2;
      return [
        curVb[0] + (clientX - offsetX) / scale,
        curVb[1] + (clientY - offsetY) / scale
      ];
    }

    function zoomAt(factor, clientX, clientY) {
      const rect = containerEl.getBoundingClientRect();
      const cx = clientX ?? (rect.left + rect.width / 2);
      const cy = clientY ?? (rect.top + rect.height / 2);
      const [sx, sy] = clientToSvg(cx, cy);
      const newW = curVb[2] / factor;
      const newH = curVb[3] / factor;
      const rx = (sx - curVb[0]) / curVb[2];
      const ry = (sy - curVb[1]) / curVb[3];
      applyViewBox([sx - rx * newW, sy - ry * newH, newW, newH]);
    }

    function buildGroupSvg(group) {
      const data = window.C109_MAP_DATA && window.C109_MAP_DATA[group];
      if (!data) {
        containerEl.innerHTML = '';
        svgEl = null;
        deskRects.clear();
        highlightLayer = null;
        currentGroup = null;
        return false;
      }

      currentGroup = group;
      baseVb = [...data.vb];
      curVb = [...data.vb];
      deskRects = new Map();
      paintedKeys = new Set();

      const [vx, vy, vw, vh] = data.vb;
      const hallTitleFs = Math.round(Math.min(vw, vh) * 0.028);

      const parts = [];
      parts.push(`<svg class="cm-svg" xmlns="${SVG_NS}" viewBox="${vx} ${vy} ${vw} ${vh}" preserveAspectRatio="xMidYMid meet">`);
      parts.push(`<rect class="cm-bg" x="${vx}" y="${vy}" width="${vw}" height="${vh}"/>`);

      if (data.gy && data.gy.length) {
        parts.push('<g class="cm-gy">' + data.gy.map((d) => `<path d="${d}"/>`).join('') + '</g>');
      }
      if (data.ln && data.ln.length) {
        parts.push('<g class="cm-ln">' + data.ln.map(([sw, d]) => `<path d="${d}" stroke-width="${sw}"/>`).join('') + '</g>');
      }
      if (data.dk && data.dk.length) {
        parts.push('<g class="cm-dk">' + data.dk.map((d) => `<path d="${d}"/>`).join('') + '</g>');
      }
      if (data.hallLabels && data.hallLabels.length) {
        parts.push('<g>' + data.hallLabels.map((hl) =>
          `<text class="cm-hall-label" x="${hl.x}" y="${hl.y}" font-size="${hallTitleFs}">${esc(hl.text)}</text>`
        ).join('') + '</g>');
      }

      // Desks / Corporate Booths (clickable vector seats!)
      parts.push('<g class="cm-desks">');
      for (const d of data.desks) {
        const [x, y, w, h, blk, num, isWall] = d;
        const extraCls = data.isCorporate ? ' cm-corp-booth' : (isWall ? ' is-wall' : '');
        parts.push(`<rect class="cm-desk${extraCls}" data-block="${esc(blk)}" data-num="${num}" x="${x}" y="${y}" width="${w}" height="${h}" rx="${data.isCorporate ? 6 : 0}"/>`);
      }
      parts.push('</g>');

      // Desk space numbers (& short exhibitor names for corporate booths!)
      parts.push('<g class="cm-nums">');
      for (const d of data.desks) {
        const [x, y, w, h, , num, , corpName] = d;
        const cx = x + w / 2;
        const cy = y + h / 2;
        if (data.isCorporate) {
          const numFs = Math.max(13, Math.min(w * 0.27, h * 0.36, 30)).toFixed(1);
          const showName = corpName && w >= 80 && h >= 58;
          if (showName) {
            const nameFs = Math.max(11, Math.min(w * 0.13, h * 0.22, 22)).toFixed(1);
            const maxChars = Math.max(4, Math.floor(w / (Number(nameFs) * 1.05)));
            parts.push(`<text class="cm-desk-num" x="${cx.toFixed(1)}" y="${(cy - h * 0.18).toFixed(1)}" font-size="${numFs}">${num}</text>`);
            parts.push(`<text class="cm-corp-name" x="${cx.toFixed(1)}" y="${(cy + h * 0.20).toFixed(1)}" font-size="${nameFs}">${esc(shortenCorpLabel(corpName, maxChars))}</text>`);
          } else {
            parts.push(`<text class="cm-desk-num" x="${cx.toFixed(1)}" y="${cy.toFixed(1)}" font-size="${numFs}">${num}</text>`);
          }
        } else {
          const fs = Math.max(9, Math.min(w, h) * 0.42).toFixed(1);
          parts.push(`<text class="cm-desk-num" x="${cx.toFixed(1)}" y="${cy.toFixed(1)}" font-size="${fs}">${num}</text>`);
        }
      }
      parts.push('</g>');

      // Restrooms
      if (data.wc && data.wc.length) {
        parts.push('<g class="cm-wc">' + data.wc.map(([x, y, g]) => {
          const color = g === 'f' ? '#e11d48' : '#2563eb';
          const lbl = g === 'f' ? '♀' : '♂';
          return `<g transform="translate(${x},${y})"><circle r="24" fill="${color}" opacity="0.14"/><text fill="${color}" font-size="24" font-weight="700" text-anchor="middle" dominant-baseline="central">${lbl}</text></g>`;
        }).join('') + '</g>');
      }

      // Block letters
      parts.push('<g class="cm-blocks">' + data.lab.map(([x, y, sz, text]) =>
        `<text class="cm-blk" x="${x}" y="${y}" font-size="${sz}">${esc(text)}</text>`
      ).join('') + '</g>');

      // Dynamic colored-seat halos, expanded hit targets & sequence number badges
      parts.push('<g class="cm-highlights"></g>');
      parts.push('</svg>');

      containerEl.innerHTML = parts.join('');
      svgEl = containerEl.querySelector('svg');
      highlightLayer = svgEl.querySelector('.cm-highlights');

      svgEl.querySelectorAll('.cm-desk').forEach((el) => {
        deskRects.set(`${el.dataset.block}:${el.dataset.num}`, el);
      });

      if (onZoomChange) onZoomChange(getZoomPercent());
      return true;
    }

    function updateSeats(seatEntriesMap, { selectedKey = null, focusedKey = null } = {}) {
      if (!svgEl || !highlightLayer) return;

      // Reset previously painted desks
      for (const k of paintedKeys) {
        const rect = deskRects.get(k);
        if (rect) {
          rect.classList.remove('seat-prio-S', 'seat-prio-A', 'seat-prio-B', 'seat-prio-C', 'seat-done', 'seat-selected');
        }
      }
      paintedKeys.clear();

      const overlayParts = [];
      const data = window.C109_MAP_DATA && window.C109_MAP_DATA[currentGroup];
      const baseScale = data ? Math.min(data.vb[2], data.vb[3]) : 3000;
      const badgeFs = Math.round(baseScale * 0.0155);
      const hitPad = Math.round(baseScale * 0.012);

      // Paint registered circle seats
      for (const [key, info] of seatEntriesMap.entries()) {
        const rect = deskRects.get(key);
        if (!rect) continue;
        const prio = info.topPrio || 'B';
        rect.classList.add(`seat-prio-${prio}`);
        if (info.allDone) rect.classList.add('seat-done');
        paintedKeys.add(key);

        const [x, y, w, h, blk, num] = info.desk;
        const cx = x + w / 2;
        const cy = y + h / 2;
        const isFocused = focusedKey === key;

        // Visible halo ring so colored seats pop even when viewing the whole hall
        const haloPad = isFocused ? 14 : 7;
        overlayParts.push(
          `<rect class="cm-seat-halo prio-${prio}${info.allDone ? ' seat-done' : ''}${isFocused ? ' is-focused' : ''}" ` +
          `x="${(x - haloPad).toFixed(1)}" y="${(y - haloPad).toFixed(1)}" ` +
          `width="${(w + haloPad * 2).toFixed(1)}" height="${(h + haloPad * 2).toFixed(1)}" rx="6"/>`
        );

        // Crisp sequence number right over the colored seat
        if (info.label) {
          overlayParts.push(
            `<text class="cm-seat-label" x="${cx.toFixed(1)}" y="${cy.toFixed(1)}" font-size="${badgeFs}">${esc(info.label)}</text>`
          );
        }

        // Expanded invisible tap target so tapping colored seats on iPhone is effortless
        overlayParts.push(
          `<rect class="cm-seat-hit" data-block="${esc(blk)}" data-num="${num}" ` +
          `x="${(x - hitPad).toFixed(1)}" y="${(y - hitPad).toFixed(1)}" ` +
          `width="${(w + hitPad * 2).toFixed(1)}" height="${(h + hitPad * 2).toFixed(1)}"/>`
        );
      }

      // Picker selected seat highlight
      if (selectedKey && deskRects.has(selectedKey)) {
        const rect = deskRects.get(selectedKey);
        rect.classList.add('seat-selected');
        paintedKeys.add(selectedKey);
        const desk = seatIndex[currentGroup] && seatIndex[currentGroup][selectedKey];
        if (desk) {
          const [x, y, w, h] = desk;
          overlayParts.push(
            `<rect class="cm-seat-halo is-focused" x="${(x - 14).toFixed(1)}" y="${(y - 14).toFixed(1)}" ` +
            `width="${(w + 28).toFixed(1)}" height="${(h + 28).toFixed(1)}" rx="8"/>`
          );
        }
      }

      highlightLayer.innerHTML = overlayParts.join('');
    }

    function focusOnDesks(desks, padRatio = 0.25) {
      if (!desks || !desks.length || !svgEl) return;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const d of desks) {
        minX = Math.min(minX, d[0]);
        minY = Math.min(minY, d[1]);
        maxX = Math.max(maxX, d[0] + d[2]);
        maxY = Math.max(maxY, d[1] + d[3]);
      }
      const rect = containerEl.getBoundingClientRect();
      const aspect = rect.width && rect.height ? rect.width / rect.height : 1.25;
      const minSpan = Math.min(baseVb[2], baseVb[3]) * (desks.length === 1 ? 0.14 : 0.22);
      let w = Math.max(maxX - minX, minSpan);
      let h = Math.max(maxY - minY, minSpan);
      w *= (1 + padRatio * 2);
      h *= (1 + padRatio * 2);
      if (w / h < aspect) w = h * aspect;
      else h = w / aspect;
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      applyViewBox([cx - w / 2, cy - h / 2, w, h]);
    }

    // Gesture listeners (1-finger/mouse pan, 2-finger pinch zoom, wheel zoom, tap desk)
    containerEl.addEventListener('pointerdown', (e) => {
      if (!svgEl) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      containerEl.setPointerCapture(e.pointerId);
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (activePointers.size === 1) {
        dragStart = {
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          vb: [...curVb],
          moved: false,
          targetEl: e.target
        };
        pinchStart = null;
      } else if (activePointers.size === 2) {
        const pts = Array.from(activePointers.values());
        pinchStart = {
          dist: Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1,
          midX: (pts[0].x + pts[1].x) / 2,
          midY: (pts[0].y + pts[1].y) / 2,
          vb: [...curVb]
        };
        dragStart = null;
      }
    });

    containerEl.addEventListener('pointermove', (e) => {
      if (!activePointers.has(e.pointerId) || !svgEl) return;
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (activePointers.size === 2 && pinchStart) {
        const pts = Array.from(activePointers.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
        const midX = (pts[0].x + pts[1].x) / 2;
        const midY = (pts[0].y + pts[1].y) / 2;
        const zoomFactor = dist / pinchStart.dist;

        const rect = containerEl.getBoundingClientRect();
        const scale0 = Math.min(rect.width / pinchStart.vb[2], rect.height / pinchStart.vb[3]);
        const rW0 = pinchStart.vb[2] * scale0;
        const rH0 = pinchStart.vb[3] * scale0;
        const offX0 = rect.left + (rect.width - rW0) / 2;
        const offY0 = rect.top + (rect.height - rH0) / 2;
        const anchorSvgX = pinchStart.vb[0] + (pinchStart.midX - offX0) / scale0;
        const anchorSvgY = pinchStart.vb[1] + (pinchStart.midY - offY0) / scale0;

        const newW = pinchStart.vb[2] / zoomFactor;
        const newH = pinchStart.vb[3] / zoomFactor;
        const scale1 = Math.min(rect.width / newW, rect.height / newH);
        const rW1 = newW * scale1;
        const rH1 = newH * scale1;
        const offX1 = rect.left + (rect.width - rW1) / 2;
        const offY1 = rect.top + (rect.height - rH1) / 2;

        const newX = anchorSvgX - (midX - offX1) / scale1;
        const newY = anchorSvgY - (midY - offY1) / scale1;
        applyViewBox([newX, newY, newW, newH]);
        return;
      }

      if (activePointers.size === 1 && dragStart && dragStart.pointerId === e.pointerId) {
        const dx = e.clientX - dragStart.startX;
        const dy = e.clientY - dragStart.startY;
        if (!dragStart.moved && Math.hypot(dx, dy) > 7) {
          dragStart.moved = true;
          containerEl.classList.add('is-dragging');
        }
        if (dragStart.moved) {
          const rect = containerEl.getBoundingClientRect();
          const scale = Math.min(rect.width / dragStart.vb[2], rect.height / dragStart.vb[3]) || 1;
          applyViewBox([
            dragStart.vb[0] - dx / scale,
            dragStart.vb[1] - dy / scale,
            dragStart.vb[2],
            dragStart.vb[3]
          ]);
        }
      }
    });

    const handlePointerEnd = (e) => {
      const wasSingleTap = dragStart && dragStart.pointerId === e.pointerId && !dragStart.moved && activePointers.size === 1;
      const tapTarget = dragStart ? dragStart.targetEl : null;

      activePointers.delete(e.pointerId);
      if (activePointers.size < 2) pinchStart = null;
      if (activePointers.size === 0) {
        dragStart = null;
        containerEl.classList.remove('is-dragging');
      }

      if (wasSingleTap && tapTarget) {
        const deskEl = tapTarget.closest && tapTarget.closest('[data-block][data-num]');
        if (deskEl && onDeskTap) {
          const blk = deskEl.dataset.block;
          const num = Number(deskEl.dataset.num);
          const desk = seatIndex[currentGroup] && seatIndex[currentGroup][`${blk}:${num}`];
          if (desk) {
            onDeskTap(currentGroup, blk, num, desk);
            return;
          }
        }
        // Double tap empty space to zoom in
        const now = Date.now();
        if (now - lastTapTime < 300) {
          zoomAt(1.85, e.clientX, e.clientY);
          lastTapTime = 0;
        } else {
          lastTapTime = now;
        }
      }
    };

    containerEl.addEventListener('pointerup', handlePointerEnd);
    containerEl.addEventListener('pointercancel', handlePointerEnd);

    containerEl.addEventListener('wheel', (e) => {
      if (!svgEl) return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.22 : 1 / 1.22;
      zoomAt(factor, e.clientX, e.clientY);
    }, { passive: false });

    return {
      ensureGroup(group) {
        if (currentGroup !== group) return buildGroupSvg(group);
        return Boolean(svgEl);
      },
      updateSeats,
      setViewBox(vb) {
        if (!vb) {
          applyViewBox([...baseVb]);
          return;
        }
        // On wide screens, fill the zone width cleanly so zooming into 東1/東2/東3 actually magnifies
        const rect = containerEl.getBoundingClientRect();
        if (rect.width && rect.height && (rect.width / rect.height) > (vb[2] / vb[3]) * 1.15) {
          const aspect = rect.width / rect.height;
          const targetW = vb[2] * 1.06;
          const targetH = targetW / aspect;
          const cx = vb[0] + vb[2] / 2;
          const cy = vb[1] + vb[3] / 2;
          applyViewBox([cx - targetW / 2, cy - targetH / 2, targetW, targetH]);
        } else {
          applyViewBox(fitBoxToAspect([...vb]));
        }
      },
      resetView() {
        applyViewBox([...baseVb]);
      },
      zoomBy(factor) {
        zoomAt(factor);
      },
      focusOnDesks,
      getZoomPercent
    };
  }

  /* ==================== 絞り込み・並び替えロジック ==================== */
  function hasUnpurchased(items) {
    return (items || []).some((it) => it.status === 'unpurchased');
  }

  function parseSpaceSortKey(space) {
    const norm = normalizeHalfWidth(space).replace(/\s+/g, '');
    const m = norm.match(/^([^\d-]+)?-?0*(\d+)(.*)$/);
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
      for (const it of items || []) best = Math.min(best, PRIO_ORDER[it.prio] ?? 9);
      return best;
    };

    list.sort((a, b) => {
      if (f.sort === 'booth') return String(a.booth || '').localeCompare(String(b.booth || ''), 'ja');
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
    return parts.length ? `絞り込み: ${parts.join(' / ')}` : 'すべて表示';
  }

  // 指定エリア内の色塗り席マップを構築: Map<"block:num", { desk, entries: [{circle, num}], topPrio, allDone, label }>
  function buildSeatHighlightMap(filteredCircles, group) {
    const map = new Map();
    const unmapped = [];

    filteredCircles.forEach((c, idx) => {
      const seqNum = idx + 1;
      const resolved = resolveCircleSeat(c);
      if (resolved && resolved.group === group && resolved.desk) {
        const key = `${resolved.block}:${resolved.num}`;
        if (!map.has(key)) {
          map.set(key, {
            key,
            block: resolved.block,
            num: resolved.num,
            desk: resolved.desk,
            entries: []
          });
        }
        map.get(key).entries.push({ circle: c, num: seqNum });
      } else if ((GROUP_HALLS[group] || []).includes(c.hall)) {
        unmapped.push({ circle: c, num: seqNum });
      }
    });

    for (const info of map.values()) {
      let bestRank = 9;
      let topPrio = 'C';
      let anyRemaining = false;
      let anyItems = false;

      for (const { circle } of info.entries) {
        const r = PRIO_ORDER[circle.prio] ?? 3;
        if (r < bestRank) {
          bestRank = r;
          topPrio = circle.prio || 'B';
        }
        if (circle.items && circle.items.length) {
          anyItems = true;
          if (hasUnpurchased(circle.items)) anyRemaining = true;
        }
      }
      info.topPrio = topPrio;
      info.allDone = anyItems && !anyRemaining;
      info.label = info.entries.length === 1
        ? String(info.entries[0].num)
        : info.entries.length === 2
          ? `${info.entries[0].num},${info.entries[1].num}`
          : `${info.entries[0].num}+`;
    }

    return { seatMap: map, unmapped };
  }

  // 企業ブースマップの色塗りマップを構築: Map<"企:1111", { desk, entries: [{corp, num}], topPrio, allDone, label }>
  function buildCorpHighlightMap(filteredCorp, group) {
    const map = new Map();
    const unmapped = [];

    filteredCorp.forEach((cp, idx) => {
      const seqNum = idx + 1;
      const resolved = resolveCorpBooth(cp);
      if (resolved && resolved.group === group && resolved.desk) {
        const key = `企:${resolved.num}`;
        if (!map.has(key)) {
          map.set(key, {
            key,
            block: '企',
            num: resolved.num,
            desk: resolved.desk,
            entries: []
          });
        }
        map.get(key).entries.push({ corp: cp, num: seqNum });
      } else if (!resolved) {
        unmapped.push({ corp: cp, num: seqNum });
      }
    });

    for (const info of map.values()) {
      let bestRank = 9;
      let topPrio = 'B';
      let anyRemaining = false;
      let anyItems = false;

      for (const { corp } of info.entries) {
        const p = getCorpTopPrio(corp.items);
        const r = PRIO_ORDER[p] ?? 3;
        if (r < bestRank) {
          bestRank = r;
          topPrio = p;
        }
        if (corp.items && corp.items.length) {
          anyItems = true;
          if (hasUnpurchased(corp.items)) anyRemaining = true;
        }
      }
      info.topPrio = topPrio;
      info.allDone = anyItems && !anyRemaining;
      info.label = info.entries.length === 1
        ? String(info.entries[0].num)
        : `${info.entries[0].num}+`;
    }

    return { seatMap: map, unmapped };
  }

  /* ==================== 予算集計ロジック ==================== */
  function collectAllItems() {
    const all = [];
    for (const c of state.circles) {
      for (const it of c.items || []) all.push({ ...it, source: 'circle', day: c.day || '未設定' });
    }
    for (const cp of state.corporate) {
      for (const it of cp.items || []) all.push({ ...it, source: 'corporate', day: '企業' });
    }
    return all;
  }

  function calcStatsForItems(items) {
    let remaining = 0, purchased = 0, excluded = 0, countValid = 0, countUnpurchased = 0;
    for (const it of items) {
      const price = Math.max(0, Number(it.price) || 0);
      if (it.status === 'unpurchased') {
        remaining += price; countValid++; countUnpurchased++;
      } else if (it.status === 'purchased') {
        purchased += price; countValid++;
      } else {
        excluded += price;
      }
    }
    return { remaining, purchased, effectiveTotal: remaining + purchased, excluded, countValid, countUnpurchased };
  }

  /* ==================== レンダリング：共通パーツ ==================== */
  function renderWishlistHtml(entryType, entryId, items) {
    if (!items || !items.length) {
      return '<div class="muted-small" style="margin-top:6px;">欲しいもの未登録</div>';
    }
    let rem = 0, valid = 0;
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
    const stats = calcStatsForItems(collectAllItems());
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
      const resolvedSeat = resolveCircleSeat(c);
      const hasCustomPin = !resolvedSeat && c.pin && c.pin.group;
      const mapBadge = resolvedSeat
        ? `<button type="button" class="meta-pill pin-ok-pill" data-action="jump-map" data-circle-id="${esc(c.id)}" title="マップで席を見る">🗺 ${esc(resolvedSeat.group)} ${esc(formatSpaceNum(resolvedSeat.block, resolvedSeat.num))}</button>`
        : hasCustomPin
          ? `<button type="button" class="meta-pill pin-ok-pill" data-action="jump-map" data-circle-id="${esc(c.id)}" title="マップで確認">🗺 ${esc(c.pin.group)}</button>`
          : `<span class="meta-pill" style="color:#64748b;">席未設定</span>`;

      return `
        <article class="entry-card prio-border-${esc(c.prio || 'B')}">
          <div class="entry-top">
            ${c.cut
              ? `<div class="cut-thumb" data-action="open-cut-lightbox" data-circle-id="${esc(c.id)}" title="サークルカットを拡大"><img src="${esc(c.cut)}" alt="サークルカット" loading="lazy"></div>`
              : `<div class="cut-thumb no-img">カット<br>なし</div>`
            }
            <div class="entry-info">
              <div class="entry-badges">
                <span class="num-pill" title="マップ連動番号">#${num}</span>
                <span class="prio-badge prio-${esc(c.prio || 'B')}">${esc(c.prio || 'B')}</span>
                <span class="meta-pill">${esc(c.day || '')}</span>
                <span class="meta-pill space-pill">${esc(c.hall || '')} ${esc(c.space || '')}</span>
                ${mapBadge}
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

    container.innerHTML = filtered.map((cp, idx) => {
      const seqNum = idx + 1;
      const href = safeUrl(cp.url);
      const resolved = resolveCorpBooth(cp);
      const mapBadge = resolved
        ? `<button type="button" class="meta-pill pin-ok-pill" data-action="jump-corp-map" data-corp-id="${esc(cp.id)}" title="企業マップで位置を見る">🗺 ${esc(resolved.hall)} No.${resolved.num}</button>`
        : '';
      return `
        <article class="entry-card corp-card">
          <div class="entry-info">
            <div class="entry-badges">
              <span class="num-pill" title="企業マップ連動番号">#${seqNum}</span>
              <span class="meta-pill space-pill">No.${esc(cp.boothNo || '-')}</span>
              ${mapBadge}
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

  /* ==================== レンダリング：チェックリスト専用タブ ==================== */
  function matchChecklistPrio(itemPrio, filterPrio) {
    const p = itemPrio || 'B';
    if (filterPrio === 'all') return true;
    if (filterPrio === 'SA') return p === 'S' || p === 'A';
    if (filterPrio === 'SAB') return p === 'S' || p === 'A' || p === 'B';
    return p === filterPrio;
  }

  function renderChecklistTab() {
    const f = state.checklistFilters;
    document.querySelectorAll('#cl-source-seg .seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.source === f.source);
    });
    const disableCircleFilters = f.source === 'corporate';
    $('cl-filter-day').disabled = disableCircleFilters;
    $('cl-filter-hall').disabled = disableCircleFilters;

    const groupsHtml = [];
    const matchedItemsForStats = [];

    // 1. サークル商品
    if (f.source === 'all' || f.source === 'circle') {
      const circlesSorted = [...state.circles]
        .filter((c) => {
          if (f.day !== 'all' && c.day !== f.day) return false;
          if (f.hall !== 'all') {
            if (GROUP_HALLS[f.hall]) {
              if (!GROUP_HALLS[f.hall].includes(c.hall)) return false;
            } else if (c.hall !== f.hall) {
              return false;
            }
          }
          return true;
        })
        .sort((a, b) => {
          const da = DAY_ORDER.indexOf(a.day);
          const db = DAY_ORDER.indexOf(b.day);
          if (da !== db) return (da === -1 ? 99 : da) - (db === -1 ? 99 : db);
          return compareSpace(a, b);
        });

      for (const c of circlesSorted) {
        const itemsWithIdx = (c.items || [])
          .map((it, idx) => ({ it, idx }))
          .filter(({ it }) => matchChecklistPrio(it.prio, f.prio));

        for (const { it } of itemsWithIdx) matchedItemsForStats.push(it);

        const visibleItems = f.onlyUnpurchased
          ? itemsWithIdx.filter(({ it }) => it.status === 'unpurchased')
          : itemsWithIdx;

        if (!visibleItems.length) continue;

        const resolved = resolveCircleSeat(c);
        const rowsHtml = visibleItems.map(({ it, idx }) => {
          const st = STATUS_LABELS[it.status] ? it.status : 'unpurchased';
          const isChecked = st === 'purchased';
          return `
            <div class="cl-item-row status-${esc(st)}">
              <button type="button"
                class="quick-check ${isChecked ? 'checked' : ''}"
                data-action="toggle-bought"
                data-entry-type="circle"
                data-entry-id="${esc(c.id)}"
                data-item-idx="${idx}"
                aria-label="${isChecked ? '未購入に戻す' : '購入済みにする'}">✓</button>
              <div class="wish-main">
                <span class="wish-prio prio-${esc(it.prio || 'B')}">${esc(it.prio || 'B')}</span>
                <span class="wish-name">${esc(it.name || '（無題）')}</span>
                <span class="wish-price">${yen(it.price)}</span>
              </div>
              <select class="status-select status-${esc(st)}"
                data-action="change-status"
                data-entry-type="circle"
                data-entry-id="${esc(c.id)}"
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

        groupsHtml.push(`
          <div class="cl-group-card">
            <div class="cl-group-head">
              <span class="prio-badge prio-${esc(c.prio || 'B')}" style="min-width:19px;height:19px;font-size:11px;">${esc(c.prio || 'B')}</span>
              <span class="cl-group-space">${esc(c.day)} ${esc(c.hall)} ${esc(c.space)}</span>
              <span class="cl-group-name">${esc(c.name)}</span>
              ${resolved ? `<button type="button" class="cl-group-map-btn" data-action="jump-map" data-circle-id="${esc(c.id)}">マップ</button>` : ''}
            </div>
            <div class="cl-items-list">${rowsHtml}</div>
          </div>
        `);
      }
    }

    // 2. 企業ブース商品
    if (f.source === 'all' || f.source === 'corporate') {
      const corpSorted = [...state.corporate].sort((a, b) =>
        String(a.boothNo || '').localeCompare(String(b.boothNo || ''), 'ja', { numeric: true })
      );

      for (const cp of corpSorted) {
        const itemsWithIdx = (cp.items || [])
          .map((it, idx) => ({ it, idx }))
          .filter(({ it }) => matchChecklistPrio(it.prio, f.prio));

        for (const { it } of itemsWithIdx) matchedItemsForStats.push(it);

        const visibleItems = f.onlyUnpurchased
          ? itemsWithIdx.filter(({ it }) => it.status === 'unpurchased')
          : itemsWithIdx;

        if (!visibleItems.length) continue;

        const resolved = resolveCorpBooth(cp);
        const rowsHtml = visibleItems.map(({ it, idx }) => {
          const st = STATUS_LABELS[it.status] ? it.status : 'unpurchased';
          const isChecked = st === 'purchased';
          return `
            <div class="cl-item-row status-${esc(st)}">
              <button type="button"
                class="quick-check ${isChecked ? 'checked' : ''}"
                data-action="toggle-bought"
                data-entry-type="corporate"
                data-entry-id="${esc(cp.id)}"
                data-item-idx="${idx}"
                aria-label="${isChecked ? '未購入に戻す' : '購入済みにする'}">✓</button>
              <div class="wish-main">
                <span class="wish-prio prio-${esc(it.prio || 'B')}">${esc(it.prio || 'B')}</span>
                <span class="wish-name">${esc(it.name || '（無題）')}</span>
                <span class="wish-price">${yen(it.price)}</span>
              </div>
              <select class="status-select status-${esc(st)}"
                data-action="change-status"
                data-entry-type="corporate"
                data-entry-id="${esc(cp.id)}"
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

        groupsHtml.push(`
          <div class="cl-group-card">
            <div class="cl-group-head is-corp">
              <span class="cl-group-space">企業 No.${esc(cp.boothNo)}</span>
              <span class="cl-group-name">${esc(cp.booth)}</span>
              ${resolved ? `<button type="button" class="cl-group-map-btn" data-action="jump-corp-map" data-corp-id="${esc(cp.id)}">マップ</button>` : ''}
            </div>
            <div class="cl-items-list">${rowsHtml}</div>
          </div>
        `);
      }
    }

    const st = calcStatsForItems(matchedItemsForStats);
    const doneValid = st.countValid - st.countUnpurchased;
    const pct = st.countValid > 0 ? Math.round((doneValid / st.countValid) * 100) : 0;
    $('cl-summary-count').textContent = `未購入 ${st.countUnpurchased} / 有効 ${st.countValid}点（購入済 ${pct}%）`;
    $('cl-summary-remaining').textContent = `残り ${yen(st.remaining)}`;
    $('cl-progress-fill').style.width = `${pct}%`;

    const body = $('checklist-body');
    if (!groupsHtml.length) {
      body.innerHTML = `
        <div class="empty-card">
          <p>${matchedItemsForStats.length ? '未購入の商品はすべて完了しました！' : '表示できる商品がありません。サークルまたは企業ブースから欲しいものを追加してください。'}</p>
        </div>
      `;
    } else {
      body.innerHTML = groupsHtml.join('');
    }
  }

  /* ==================== レンダリング：マップタブ（データ直接描画＆席色塗り） ==================== */
  function renderZoneChips(containerId, group, activeZoneId, showFocusMine, onSelectZone, onFocusMine) {
    const box = $(containerId);
    const data = window.C109_MAP_DATA && window.C109_MAP_DATA[group];
    if (!data || !isUsingDataMap(group)) {
      box.innerHTML = '';
      return;
    }
    const chips = (data.zones || []).map((z) => `
      <button type="button" class="zone-chip ${activeZoneId === z.id ? 'active' : ''}" data-zone-id="${esc(z.id)}">${esc(z.label)}</button>
    `);
    if (showFocusMine) {
      chips.push(`<button type="button" class="zone-chip zone-focus" data-zone-id="__focus__">自分の席へ</button>`);
    }
    box.innerHTML = chips.join('');
    box.querySelectorAll('.zone-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        const zid = btn.dataset.zoneId;
        if (zid === '__focus__') {
          if (onFocusMine) onFocusMine();
        } else {
          const z = (data.zones || []).find((x) => x.id === zid);
          if (onSelectZone) onSelectZone(zid, z ? z.vb : null);
        }
      });
    });
  }

  function renderMapTab({ resetCamera = false } = {}) {
    const group = state.activeMapGroup;
    document.querySelectorAll('#map-area-tabs .area-pill').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.group === group);
    });

    $('map-filter-summary').textContent = getFilterSummaryText();

    const viewport = $('map-viewport');
    const svgBox = $('map-svg-container');
    const imgStage = $('map-stage');
    const emptyEl = $('map-empty-state');
    const resetBtn = $('btn-map-reset-default');
    const seatStrip = $('map-seat-strip');
    const notice = $('map-unpinned-notice');

    const isCustom = Boolean(state.maps[group]);
    const hasData = hasBuiltinMapData(group);
    const isCorpMap = isCorporateMapGroup(group);
    resetBtn.classList.toggle('hidden', !(isCustom && hasData));

    // 日程切替バー（サークルマップで表示・企業マップは全日程共通のため非表示）
    const dayBar = $('map-day-tabs');
    if (dayBar) {
      dayBar.classList.toggle('hidden', isCorpMap);
      dayBar.querySelectorAll('.day-pill').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.day === state.filters.day);
      });
    }

    if (isCorpMap) {
      const cf = state.corpFilters.status;
      $('map-filter-summary').textContent = cf === 'has-unpurchased'
        ? '企業ブース：未購入ありのみ'
        : cf === 'completed'
          ? '企業ブース：完了済のみ'
          : '企業ブース（全127社配置図）';
    } else {
      $('map-filter-summary').textContent = getFilterSummaryText();
    }

    const filtered = getFilteredCircles();
    const filteredCorp = getFilteredCorporate();

    if (!isCustom && hasData) {
      // ===== データ駆動インタラクティブSVGマップモード =====
      viewport.classList.remove('image-mode');
      svgBox.classList.remove('hidden');
      imgStage.classList.add('hidden');
      emptyEl.classList.add('hidden');

      const { seatMap, unmapped } = isCorpMap
        ? buildCorpHighlightMap(filteredCorp, group)
        : buildSeatHighlightMap(filtered, group);

      mainMapViewer.ensureGroup(group);
      if (resetCamera) {
        state.activeZoneId = 'all';
        mainMapViewer.resetView();
      }
      mainMapViewer.updateSeats(seatMap, { focusedKey: state.focusedSeatKey });
      $('map-zoom-label').textContent = `${mainMapViewer.getZoomPercent()}%`;

      const totalCountInArea = Array.from(seatMap.values()).reduce((s, v) => s + v.entries.length, 0);
      $('map-pin-count').textContent = isCorpMap
        ? `${seatMap.size} ブース色塗り中（タップで詳細 / 未登録ブースも追加可）`
        : `${seatMap.size} 席色塗り中（${totalCountInArea}サークル）`;

      renderZoneChips(
        'map-zone-chips',
        group,
        state.activeZoneId,
        seatMap.size > 0,
        (zid, vb) => {
          state.activeZoneId = zid;
          state.focusedSeatKey = null;
          mainMapViewer.setViewBox(vb);
          renderMapTab();
        },
        () => {
          const desks = Array.from(seatMap.values()).map((v) => v.desk);
          if (desks.length) {
            state.activeZoneId = '';
            mainMapViewer.focusOnDesks(desks, 0.25);
            renderZoneChips('map-zone-chips', group, '', true, (zid, vb) => {
              state.activeZoneId = zid;
              mainMapViewer.setViewBox(vb);
              renderMapTab();
            }, () => mainMapViewer.focusOnDesks(desks, 0.25));
          }
        }
      );

      // 色塗り席 / ブースのクイックジャンプバー
      const entriesFlat = [];
      for (const info of seatMap.values()) {
        for (const e of info.entries) {
          entriesFlat.push({ ...e, seatKey: info.key, desk: info.desk, block: info.block, seatNum: info.num });
        }
      }
      entriesFlat.sort((a, b) => a.num - b.num);

      if (entriesFlat.length) {
        seatStrip.classList.remove('hidden');
        if (isCorpMap) {
          seatStrip.innerHTML = entriesFlat.map(({ corp, num, seatKey, seatNum }) => {
            const prio = getCorpTopPrio(corp.items);
            const done = (corp.items || []).length > 0 && !hasUnpurchased(corp.items);
            return `
              <button type="button"
                class="seat-jump-chip prio-${esc(prio)} ${done ? 'all-done' : ''}"
                data-action="focus-seat"
                data-seat-key="${esc(seatKey)}"
                data-seq-num="${num}">
                <span class="chip-num">${num}</span>
                <span>No.${seatNum} ${esc(corp.booth)}</span>
              </button>
            `;
          }).join('');
        } else {
          seatStrip.innerHTML = entriesFlat.map(({ circle, num, seatKey, block, seatNum }) => {
            const done = (circle.items || []).length > 0 && !hasUnpurchased(circle.items);
            return `
              <button type="button"
                class="seat-jump-chip prio-${esc(circle.prio || 'B')} ${done ? 'all-done' : ''}"
                data-action="focus-seat"
                data-seat-key="${esc(seatKey)}"
                data-circle-id="${esc(circle.id)}"
                data-seq-num="${num}">
                <span class="chip-num">${num}</span>
                <span>${esc(formatSpaceNum(block, seatNum))} ${esc(circle.name)}</span>
              </button>
            `;
          }).join('');
        }
      } else {
        seatStrip.classList.add('hidden');
      }

      if (!isCorpMap && unmapped.length) {
        notice.classList.remove('hidden');
        notice.innerHTML = `このエリアで席位置を自動判別できなかったサークルが <strong>${unmapped.length}件</strong> あります（例: #${unmapped[0].num} ${esc(unmapped[0].circle.name)}）。編集画面で席をタップして設定してください。`;
      } else {
        notice.classList.add('hidden');
      }
      return;
    }

    // ===== カスタム画像フォールバックモード（東4-6 / 東8 / ユーザー差し替え時） =====
    $('map-zone-chips').innerHTML = '';
    $('map-desk-bar').classList.add('hidden');
    seatStrip.classList.add('hidden');
    svgBox.classList.add('hidden');
    viewport.classList.add('image-mode');

    if (isCustom) {
      imgStage.classList.remove('hidden');
      emptyEl.classList.add('hidden');
      const imgEl = $('map-image');
      if (imgEl.dataset.src !== state.maps[group]) {
        imgEl.dataset.src = state.maps[group];
        imgEl.src = state.maps[group];
      }
      $('map-canvas-wrap').style.width = `${Math.round(state.imgMapZoom * 100)}%`;
      $('map-zoom-label').textContent = `${Math.round(state.imgMapZoom * 100)}%`;

      const pinsInArea = [];
      filtered.forEach((c, idx) => {
        if (c.pin && c.pin.group === group && typeof c.pin.x === 'number' && typeof c.pin.y === 'number') {
          pinsInArea.push({ circle: c, num: idx + 1 });
        }
      });
      $('map-pin-count').textContent = `${pinsInArea.length} 箇所表示中（カスタム画像）`;
      $('map-pins-layer').innerHTML = pinsInArea.map(({ circle, num }) => {
        const allDone = (circle.items || []).length > 0 && !hasUnpurchased(circle.items);
        return `
          <button type="button"
            class="map-pin prio-${esc(circle.prio || 'B')} ${allDone ? 'all-done' : ''}"
            style="left:${circle.pin.x}%;top:${circle.pin.y}%;"
            data-action="open-pin-detail"
            data-circle-id="${esc(circle.id)}"
            data-seq-num="${num}">
            <span class="pin-bubble">${num}</span>
          </button>
        `;
      }).join('');
      notice.classList.add('hidden');
    } else {
      imgStage.classList.add('hidden');
      emptyEl.classList.remove('hidden');
      $('map-pin-count').textContent = 'マップ未登録';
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
      const isCustom = Boolean(state.maps[g]);
      const hasData = hasBuiltinMapData(g);
      const statusLabel = isCustom
        ? 'カスタム画像に差替中'
        : hasData
          ? 'C109構造化データ（席色塗り対応）'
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
            ${isCustom ? `<button type="button" class="btn-text btn-xs" data-action="delete-group-map" data-group="${esc(g)}">データに戻す</button>` : ''}
          </div>
        </div>
      `;
    }).join('');
  }

  function renderAll() {
    renderHeaderSummary();
    renderCirclesTab();
    renderCorporateTab();
    renderChecklistTab();
    renderMapTab();
    renderBudgetTab();
    renderDataTab();
  }

  /* ==================== モーダル：サークル編集＆インタラクティブ席選択 ==================== */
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
      img.addEventListener('click', () => openLightbox(listRef, Number(img.dataset.previewIdx), 'お品書き画像'));
    });
  }

  function renderPickerMap({ resetCamera = false, focusSelected = false } = {}) {
    const group = $('c-pin-group').value;
    const viewport = $('picker-map-viewport');
    const svgBox = $('picker-svg-container');
    const imgWrap = $('picker-map-wrap');
    const img = $('picker-map-img');
    const empty = $('picker-map-empty');
    const marker = $('picker-pin-marker');
    const status = $('c-pin-status');

    const isCustom = Boolean(state.maps[group]);
    const hasData = hasBuiltinMapData(group);

    if (!isCustom && hasData) {
      viewport.classList.remove('image-mode');
      svgBox.classList.remove('hidden');
      imgWrap.classList.add('hidden');
      empty.classList.add('hidden');

      pickerMapViewer.ensureGroup(group);
      if (resetCamera) {
        pickerActiveZoneId = 'all';
        pickerMapViewer.resetView();
      }

      const selectedKey = editDraft.circleSeat && editDraft.circleSeat.group === group
        ? `${editDraft.circleSeat.block}:${editDraft.circleSeat.num}`
        : null;

      // 選択中の席を色塗り表示（他サークルの席も薄く参考表示はせずシンプルに選択席を強調）
      const mapHighlight = new Map();
      if (selectedKey) {
        const desk = seatIndex[group] && seatIndex[group][selectedKey];
        if (desk) {
          mapHighlight.set(selectedKey, {
            key: selectedKey,
            block: editDraft.circleSeat.block,
            num: editDraft.circleSeat.num,
            desk,
            entries: [],
            topPrio: $('c-prio').value || 'A',
            allDone: false,
            label: ''
          });
          if (focusSelected) pickerMapViewer.focusOnDesks([desk], 0.5);
        }
      }
      pickerMapViewer.updateSeats(mapHighlight, { selectedKey });
      $('picker-zoom-label').textContent = `${pickerMapViewer.getZoomPercent()}%`;

      renderZoneChips(
        'picker-zone-chips',
        group,
        pickerActiveZoneId,
        false,
        (zid, vb) => {
          pickerActiveZoneId = zid;
          pickerMapViewer.setViewBox(vb);
          renderPickerMap();
        }
      );

      if (editDraft.circleSeat && editDraft.circleSeat.group === group) {
        status.textContent = `選択中の席: ${group} ${formatSpaceNum(editDraft.circleSeat.block, editDraft.circleSeat.num)}（別の席をタップで変更）`;
      } else {
        status.textContent = '配置スペースを入力するか、下のマップで該当の席を直接タップして色塗りしてください。';
      }
      return;
    }

    // カスタム画像フォールバック
    $('picker-zone-chips').innerHTML = '';
    svgBox.classList.add('hidden');
    viewport.classList.add('image-mode');
    if (isCustom) {
      imgWrap.classList.remove('hidden');
      empty.classList.add('hidden');
      if (img.dataset.src !== state.maps[group]) {
        img.dataset.src = state.maps[group];
        img.src = state.maps[group];
      }
      if (editDraft.circlePin && editDraft.circlePin.group === group) {
        marker.classList.remove('hidden');
        marker.style.left = `${editDraft.circlePin.x}%`;
        marker.style.top = `${editDraft.circlePin.y}%`;
        status.textContent = `カスタム画像位置設定済: ${group} (${editDraft.circlePin.x}%, ${editDraft.circlePin.y}%)`;
      } else {
        marker.classList.add('hidden');
        status.textContent = 'カスタム画像上をタップして位置を指定してください。';
      }
    } else {
      imgWrap.classList.add('hidden');
      empty.classList.remove('hidden');
      status.textContent = 'このエリアはマップ未登録です。';
    }
  }

  function openCircleModal(circleId, prefillDesk = null) {
    const isEdit = Boolean(circleId);
    const target = isEdit ? state.circles.find((c) => c.id === circleId) : null;

    $('modal-circle-title').textContent = isEdit ? 'サークルを編集' : 'サークルを追加';
    $('c-id').value = target ? target.id : '';
    $('c-day').value = target ? target.day : (state.filters.day !== 'all' ? state.filters.day : '1日目');
    $('c-hall').value = target
      ? target.hall
      : prefillDesk
        ? prefillDesk.hall
        : (HALL_ORDER.includes(state.filters.hall) ? state.filters.hall : '東1');
    $('c-prio').value = target ? target.prio : 'A';
    $('c-space').value = target
      ? target.space
      : prefillDesk
        ? `${formatSpaceNum(prefillDesk.block, prefillDesk.num)}a`
        : '';
    $('c-name').value = target ? target.name : '';
    $('c-author').value = target ? (target.author || '') : '';
    $('c-xurl').value = target ? (target.xurl || '') : '';
    $('c-melonurl').value = target ? (target.melonurl || '') : '';
    $('c-memo').value = target ? (target.memo || '') : '';

    editDraft.circleCut = target ? (target.cut || '') : '';
    editDraft.circleMenus = target && Array.isArray(target.menus) ? [...target.menus] : [];

    if (target) {
      const resolved = resolveCircleSeat(target);
      editDraft.circleSeat = resolved ? { group: resolved.group, block: resolved.block, num: resolved.num } : null;
      editDraft.circlePin = target.pin ? { ...target.pin } : (resolved ? deskToPercent(resolved.group, resolved.desk) : null);
    } else if (prefillDesk) {
      editDraft.circleSeat = { group: prefillDesk.group, block: prefillDesk.block, num: prefillDesk.num };
      const desk = seatIndex[prefillDesk.group] && seatIndex[prefillDesk.group][`${prefillDesk.block}:${prefillDesk.num}`];
      editDraft.circlePin = desk ? deskToPercent(prefillDesk.group, desk) : null;
    } else {
      editDraft.circleSeat = null;
      editDraft.circlePin = null;
    }

    const pinGroup = (editDraft.circleSeat && editDraft.circleSeat.group)
      || (editDraft.circlePin && editDraft.circlePin.group)
      || HALL_TO_GROUP[$('c-hall').value]
      || '東1-3';
    $('c-pin-group').value = pinGroup;

    renderCircleCutPreview();
    renderMenusEditGrid('c-menus-preview', editDraft.circleMenus);

    const itemsBox = $('c-items-container');
    itemsBox.innerHTML = '';
    const items = target && target.items && target.items.length
      ? target.items
      : [{ name: '', price: '', prio: 'A', status: 'unpurchased' }];
    items.forEach((it) => itemsBox.appendChild(createItemEditorRow(it)));

    $('btn-delete-circle').classList.toggle('hidden', !isEdit);
    $('modal-circle').classList.remove('hidden');

    // モーダル表示後にレイアウト幅が確定してからマップ描画＆選択席へフォーカス
    requestAnimationFrame(() => {
      renderPickerMap({ resetCamera: true, focusSelected: Boolean(editDraft.circleSeat) });
    });
  }

  /* ==================== モーダル：企業ブース編集 ==================== */
  function updateCorpBoothHint(boothNoRaw, autoFillName = false) {
    const hint = $('cp-map-hint');
    const keyNum = extractCorpBoothKey(boothNoRaw);
    const info = keyNum && window.C109_CORP_DIRECTORY && window.C109_CORP_DIRECTORY[keyNum];
    if (info) {
      hint.textContent = `C109企業マップ連動OK: ${info.group}（${info.hall}） No.${keyNum}「${info.name}」`;
      if (autoFillName && !$('cp-booth').value.trim()) {
        $('cp-booth').value = info.name;
      }
    } else if (boothNoRaw && boothNoRaw.trim()) {
      hint.textContent = '※C109公式企業ブース番号（1111〜1943 / 2121〜2916 / 111〜913）を入力するとマップと連動します。';
    } else {
      hint.textContent = 'ブース番号を選ぶと企業名・マップ位置が自動で連動します。';
    }
  }

  function populateCorpDatalist() {
    const dl = $('c109-corp-list');
    if (!dl || !window.C109_CORP_DIRECTORY) return;
    dl.innerHTML = Object.entries(window.C109_CORP_DIRECTORY)
      .sort((a, b) => Number(a[0]) - Number(b[0]))
      .map(([no, info]) => `<option value="${esc(no)}">${esc(info.name)}（${esc(info.hall)}）</option>`)
      .join('');
  }

  function openCorpModal(corpId, prefillCorp = null) {
    const isEdit = Boolean(corpId);
    const target = isEdit ? state.corporate.find((cp) => cp.id === corpId) : null;

    $('modal-corp-title').textContent = isEdit ? '企業ブースを編集' : '企業ブースを追加';
    $('cp-id').value = target ? target.id : '';
    $('cp-boothNo').value = target ? (target.boothNo || '') : (prefillCorp ? String(prefillCorp.num) : '');
    $('cp-booth').value = target ? (target.booth || '') : (prefillCorp ? prefillCorp.name : '');
    $('cp-url').value = target ? (target.url || '') : '';
    $('cp-memo').value = target ? (target.memo || '') : '';

    updateCorpBoothHint($('cp-boothNo').value, false);

    editDraft.corpMenus = target && Array.isArray(target.menus) ? [...target.menus] : [];
    renderMenusEditGrid('cp-menus-preview', editDraft.corpMenus);

    const itemsBox = $('cp-items-container');
    itemsBox.innerHTML = '';
    const items = target && target.items && target.items.length
      ? target.items
      : [{ name: '', price: '', prio: 'A', status: 'unpurchased' }];
    items.forEach((it) => itemsBox.appendChild(createItemEditorRow(it)));

    $('btn-delete-corp').classList.toggle('hidden', !isEdit);
    $('modal-corp').classList.remove('hidden');
  }

  function openCorpDetailModal(entries, titleText) {
    if (!entries || !entries.length) return;
    $('pin-detail-title').textContent = titleText || `企業ブース No.${entries[0].corp.boothNo}`;

    $('pin-detail-body').innerHTML = entries.map(({ corp: cp, num }) => {
      const href = safeUrl(cp.url);
      const resolved = resolveCorpBooth(cp);
      return `
        <div class="seat-detail-block" style="padding-bottom:12px;border-bottom:1px solid var(--border);margin-bottom:10px;">
          <div class="entry-info">
            <div class="entry-badges">
              <span class="num-pill">#${num}</span>
              <span class="meta-pill space-pill">No.${esc(cp.boothNo)}</span>
              ${resolved ? `<span class="meta-pill">${esc(resolved.hall)}</span>` : ''}
            </div>
            <div class="entry-title-row">
              <h3 class="entry-name">${esc(cp.booth)}</h3>
              <button type="button" class="btn-secondary btn-xs" data-action="edit-corp-from-detail" data-corp-id="${esc(cp.id)}">編集</button>
            </div>
            ${href ? `<div class="entry-links"><a class="ext-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">🔗 公式 / X ↗</a></div>` : ''}
            ${cp.memo ? `<div class="entry-memo">${esc(cp.memo)}</div>` : ''}
          </div>
          ${renderMenusStrip('corporate', cp.id, cp.menus)}
          ${renderWishlistHtml('corporate', cp.id, cp.items)}
        </div>
      `;
    }).join('') + `
      <div class="modal-footer" style="border-top:none;padding-top:0;margin-top:0;">
        <button type="button" class="btn-secondary" data-close-modal="modal-pin-detail" style="margin-left:auto;">閉じる</button>
      </div>
    `;

    $('modal-pin-detail').dataset.detailKind = 'corporate';
    $('modal-pin-detail').dataset.circleIds = entries.map((e) => e.corp.id).join(',');
    $('modal-pin-detail').dataset.seqNums = entries.map((e) => e.num).join(',');
    $('modal-pin-detail').dataset.titleText = $('pin-detail-title').textContent;
    $('modal-pin-detail').classList.remove('hidden');
  }

  /* ==================== モーダル：席詳細（同一机に複数サークル対応） ==================== */
  function openSeatDetailModal(entries, titleText) {
    if (!entries || !entries.length) return;
    $('pin-detail-title').textContent = titleText || `#${entries[0].num} ${entries[0].circle.hall} ${entries[0].circle.space}`;

    $('pin-detail-body').innerHTML = entries.map(({ circle: c, num }) => {
      const xHref = safeUrl(c.xurl);
      const melonHref = safeUrl(c.melonurl);
      return `
        <div class="seat-detail-block" style="padding-bottom:12px;border-bottom:1px solid var(--border);margin-bottom:10px;">
          <div class="entry-top">
            ${c.cut ? `<div class="cut-thumb" data-action="open-cut-lightbox" data-circle-id="${esc(c.id)}"><img src="${esc(c.cut)}" alt="サークルカット"></div>` : ''}
            <div class="entry-info">
              <div class="entry-badges">
                <span class="num-pill">#${num}</span>
                <span class="prio-badge prio-${esc(c.prio || 'B')}">${esc(c.prio || 'B')}</span>
                <span class="meta-pill">${esc(c.day)}</span>
                <span class="meta-pill space-pill">${esc(c.hall)} ${esc(c.space)}</span>
              </div>
              <div class="entry-title-row">
                <div>
                  <h3 class="entry-name">${esc(c.name)}</h3>
                  ${c.author ? `<div class="entry-author">${esc(c.author)}</div>` : ''}
                </div>
                <button type="button" class="btn-secondary btn-xs" data-action="edit-circle-from-detail" data-circle-id="${esc(c.id)}">編集</button>
              </div>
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
        </div>
      `;
    }).join('') + `
      <div class="modal-footer" style="border-top:none;padding-top:0;margin-top:0;">
        <button type="button" class="btn-secondary" data-close-modal="modal-pin-detail" style="margin-left:auto;">閉じる</button>
      </div>
    `;

    $('modal-pin-detail').dataset.detailKind = 'circle';
    $('modal-pin-detail').dataset.circleIds = entries.map((e) => e.circle.id).join(',');
    $('modal-pin-detail').dataset.seqNums = entries.map((e) => e.num).join(',');
    $('modal-pin-detail').dataset.titleText = $('pin-detail-title').textContent;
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
    if (entryType === 'corporate') {
      renderCorporateTab();
    } else {
      renderCirclesTab();
    }
    renderChecklistTab();
    renderMapTab();
    renderBudgetTab();

    const pinModal = $('modal-pin-detail');
    if (!pinModal.classList.contains('hidden')) {
      const ids = (pinModal.dataset.circleIds || '').split(',').filter(Boolean);
      const nums = (pinModal.dataset.seqNums || '').split(',').map(Number);
      if (ids.includes(entryId)) {
        if (pinModal.dataset.detailKind === 'corporate') {
          const entries = ids.map((id, i) => ({
            corp: state.corporate.find((x) => x.id === id),
            num: nums[i]
          })).filter((e) => e.corp);
          openCorpDetailModal(entries, pinModal.dataset.titleText);
        } else {
          const entries = ids.map((id, i) => ({
            circle: state.circles.find((x) => x.id === id),
            num: nums[i]
          })).filter((e) => e.circle);
          openSeatDetailModal(entries, pinModal.dataset.titleText);
        }
      }
    }
  }

  /* ==================== PDF出力・印刷（データ駆動ベクター色塗りマップ） ==================== */
  function buildPrintVectorSvg(group, seatMap) {
    const data = window.C109_MAP_DATA && window.C109_MAP_DATA[group];
    if (!data) return '';
    const [vx, vy, vw, vh] = data.vb;
    const hallTitleFs = Math.round(Math.min(vw, vh) * 0.028);
    const badgeFs = Math.round(Math.min(vw, vh) * 0.0175);

    const parts = [];
    parts.push(`<svg class="cm-svg" xmlns="${SVG_NS}" viewBox="${vx} ${vy} ${vw} ${vh}">`);
    parts.push(`<rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="#ffffff"/>`);
    if (data.gy && data.gy.length) {
      parts.push('<g fill="#e2e8f0" stroke="#cbd5e1" stroke-width="2">' + data.gy.map((d) => `<path d="${d}"/>`).join('') + '</g>');
    }
    if (data.ln && data.ln.length) {
      parts.push('<g fill="none" stroke="#94a3b8" stroke-dasharray="16 10">' + data.ln.map(([sw, d]) => `<path d="${d}" stroke-width="${sw}"/>`).join('') + '</g>');
    }
    if (data.dk && data.dk.length) {
      parts.push('<g fill="#334155">' + data.dk.map((d) => `<path d="${d}"/>`).join('') + '</g>');
    }
    if (data.hallLabels && data.hallLabels.length) {
      parts.push('<g>' + data.hallLabels.map((hl) =>
        `<text x="${hl.x}" y="${hl.y}" font-size="${hallTitleFs}" font-weight="900" fill="#1e3a8a" opacity="0.28" text-anchor="middle" dominant-baseline="central">${esc(hl.text)}</text>`
      ).join('') + '</g>');
    }

    // All desks / corporate booths, with target seats filled solidly in priority colors
    parts.push('<g>');
    for (const d of data.desks) {
      const [x, y, w, h, blk, num, isWall, corpName] = d;
      const key = `${blk}:${num}`;
      const info = seatMap.get(key);
      if (info) {
        const col = PRIO_COLORS[info.topPrio] || PRIO_COLORS.B;
        parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${data.isCorporate ? 6 : 0}" fill="${col.fill}" stroke="${col.stroke}" stroke-width="4"/>`);
      } else if (data.isCorporate) {
        parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="#eef2ff" stroke="#6366f1" stroke-width="2.5"/>`);
        const numFs = Math.max(12, Math.min(w * 0.25, h * 0.34, 26)).toFixed(1);
        parts.push(`<text x="${(x + w / 2).toFixed(1)}" y="${(y + h / 2).toFixed(1)}" font-size="${numFs}" font-weight="700" fill="#475569" text-anchor="middle" dominant-baseline="central">${num}</text>`);
      } else {
        const fill = isWall ? '#fef3c7' : '#ffffff';
        const stroke = isWall ? '#d97706' : '#94a3b8';
        parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="1.8"/>`);
      }
    }
    parts.push('</g>');

    // Block labels
    parts.push('<g>' + data.lab.map(([x, y, sz, text]) =>
      `<text x="${x}" y="${y}" font-size="${sz}" font-weight="900" fill="#0f172a" text-anchor="middle" dominant-baseline="central" paint-order="stroke" stroke="#ffffff" stroke-width="12" stroke-linejoin="round">${esc(text)}</text>`
    ).join('') + '</g>');

    // Colored seat halos & matching sequence numbers (1, 2, 3...)
    parts.push('<g>');
    for (const info of seatMap.values()) {
      const [x, y, w, h] = info.desk;
      const col = PRIO_COLORS[info.topPrio] || PRIO_COLORS.B;
      const cx = x + w / 2;
      const cy = y + h / 2;
      parts.push(`<rect x="${(x - 10).toFixed(1)}" y="${(y - 10).toFixed(1)}" width="${(w + 20).toFixed(1)}" height="${(h + 20).toFixed(1)}" rx="6" fill="none" stroke="${col.fill}" stroke-width="8" stroke-opacity="0.55"/>`);
      parts.push(`<text x="${cx.toFixed(1)}" y="${cy.toFixed(1)}" font-size="${badgeFs}" font-weight="900" fill="#ffffff" text-anchor="middle" dominant-baseline="central" paint-order="stroke" stroke="#0f172a" stroke-width="8" stroke-linejoin="round">${esc(info.label)}</text>`);
    }
    parts.push('</g>');
    parts.push('</svg>');
    return parts.join('');
  }

  async function handlePrintPDF() {
    const printCorporate = state.activeTab === 'corporate'
      || (state.activeTab === 'map' && isCorporateMapGroup(state.activeMapGroup));

    if (printCorporate) {
      const filteredCorp = getFilteredCorporate();
      if (!filteredCorp.length) {
        showToast('印刷対象の企業ブースがありません');
        return;
      }
      const allCorpItems = [];
      filteredCorp.forEach((cp) => { for (const it of cp.items || []) allCorpItems.push(it); });
      const stats = calcStatsForItems(allCorpItems);
      const nowStr = new Date().toLocaleString('ja-JP');

      const mapSections = [];
      for (const group of ['企業 西3-4', '企業 南3-4']) {
        if (isUsingDataMap(group)) {
          const { seatMap } = buildCorpHighlightMap(filteredCorp, group);
          if (seatMap.size > 0) {
            mapSections.push(`
              <section class="print-map-section">
                <h2 class="print-map-title">企業ブース配置図：${esc(group)}（${seatMap.size}ブース）</h2>
                <div class="print-map-box">${buildPrintVectorSvg(group, seatMap)}</div>
                <div class="print-legend">
                  <span>■ ブース色塗り（商品の最高優先度）: 赤=S / 橙=A / 緑=B / 灰=C</span>
                  <span>■ 番号は下のリスト番号（1, 2, 3...）と一致しています</span>
                </div>
              </section>
            `);
          }
        }
      }

      const rowsHtml = filteredCorp.map((cp, idx) => {
        const num = idx + 1;
        const prio = getCorpTopPrio(cp.items);
        const resolved = resolveCorpBooth(cp);
        const itemsHtml = (cp.items && cp.items.length)
          ? cp.items.map((it) => {
              const st = STATUS_LABELS[it.status] || '未購入';
              const doneCls = it.status !== 'unpurchased' ? 'print-item-done' : '';
              return `<div class="print-item-line ${doneCls}"><span>[${esc(it.prio || 'B')}] ${esc(it.name)}</span><span style="white-space:nowrap;">${yen(it.price)}（${esc(st)}）</span></div>`;
            }).join('')
          : '<span style="color:#64748b;">未登録</span>';
        return `
          <tr>
            <td style="text-align:center;width:32px;"><span class="print-num-badge prio-${esc(prio)}">${num}</span></td>
            <td style="white-space:nowrap;width:96px;"><strong>No.${esc(cp.boothNo)}</strong><br><span style="color:#475569;">${esc(resolved ? resolved.hall : '企業')}</span></td>
            <td style="width:140px;"><strong>${esc(cp.booth)}</strong></td>
            <td>${itemsHtml}</td>
            <td style="width:110px;">${esc(cp.memo || '')}</td>
          </tr>
        `;
      }).join('');

      $('print-area').innerHTML = `
        <div class="print-header">
          <div>
            <h1>コミケ企業ブース買い物リスト＆配置マップ</h1>
            <div class="print-meta">出力日時: ${esc(nowStr)}</div>
          </div>
          <div class="print-meta" style="text-align:right;">
            対象: <strong>${filteredCorp.length}ブース</strong><br>
            残り: <strong>${yen(stats.remaining)}</strong> / 有効計: ${yen(stats.effectiveTotal)}
          </div>
        </div>
        ${mapSections.join('')}
        <section class="print-list-section">
          <h2 class="print-map-title">企業ブース買い物リスト（番号はマップ色塗りブースと一致）</h2>
          <table class="print-table">
            <thead><tr><th>No</th><th>ブース番号</th><th>企業名</th><th>欲しいもの（[優先度] 商品名 / 金額 / 状態）</th><th>メモ</th></tr></thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </section>
      `;
      window.print();
      return;
    }

    const filtered = getFilteredCircles();
    if (!filtered.length) {
      showToast('印刷対象のサークルがありません（絞り込み条件を確認してください）');
      return;
    }

    const filteredItems = [];
    filtered.forEach((c) => { for (const it of c.items || []) filteredItems.push(it); });
    const stats = calcStatsForItems(filteredItems);
    const nowStr = new Date().toLocaleString('ja-JP');

    const mapSections = [];
    for (const group of MAP_GROUPS) {
      if (isCorporateMapGroup(group)) continue;
      if (isUsingDataMap(group)) {
        const { seatMap } = buildSeatHighlightMap(filtered, group);
        if (seatMap.size > 0) {
          const totalC = Array.from(seatMap.values()).reduce((s, v) => s + v.entries.length, 0);
          mapSections.push(`
            <section class="print-map-section">
              <h2 class="print-map-title">配置図マップ：${esc(group)}（${seatMap.size}席 / ${totalC}サークル）</h2>
              <div class="print-map-box">
                ${buildPrintVectorSvg(group, seatMap)}
              </div>
              <div class="print-legend">
                <span>■ 席の色塗り（サークル優先度）: 赤=S / 橙=A / 緑=B / 灰=C</span>
                <span>■ 席の番号は下のリスト番号（1, 2, 3...）と一致しています</span>
              </div>
            </section>
          `);
        }
      } else if (state.maps[group]) {
        const pins = [];
        filtered.forEach((c, idx) => {
          if (c.pin && c.pin.group === group && typeof c.pin.x === 'number') {
            pins.push({ circle: c, num: idx + 1 });
          }
        });
        if (pins.length) {
          mapSections.push(`
            <section class="print-map-section">
              <h2 class="print-map-title">配置図マップ：${esc(group)}（${pins.length}サークル）</h2>
              <div class="print-map-box">
                <img src="${esc(state.maps[group])}" alt="${esc(group)} 配置図">
                ${pins.map(({ circle, num }) => `
                  <span class="print-pin prio-${esc(circle.prio || 'B')}" style="left:${circle.pin.x}%;top:${circle.pin.y}%;">${num}</span>
                `).join('')}
              </div>
            </section>
          `);
        }
      }
    }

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

      const resolved = resolveCircleSeat(c);
      const locNote = resolved ? `${resolved.group}` : (c.pin && c.pin.group ? c.pin.group : '未配置');
      return `
        <tr>
          <td style="text-align:center;width:32px;">
            <span class="print-num-badge prio-${esc(c.prio || 'B')}">${num}</span>
          </td>
          <td style="white-space:nowrap;width:92px;">
            <strong>${esc(c.hall)} ${esc(c.space)}</strong><br>
            <span style="color:#475569;">${esc(c.day)} / ${esc(locNote)}</span>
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
      ${mapSections.join('') || '<p style="font-size:11px;color:#475569;margin:0 0 10px;">※対象サークルにマップ席が設定されていないため、リストのみ出力します。</p>'}
      <section class="print-list-section">
        <h2 class="print-map-title">サークル買い物リスト（番号はマップ色塗り席と一致）</h2>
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

    const imgs = Array.from(printArea.querySelectorAll('img'));
    await Promise.all(imgs.map((img) => {
      if (img.complete && img.naturalWidth > 0) return Promise.resolve();
      return new Promise((res) => { img.onload = res; img.onerror = res; });
    }));

    window.print();
  }

  /* ==================== JSON エクスポート / インポート ==================== */
  function handleExportJSON() {
    const payload = {
      version: 2,
      exportedAt: new Date().toISOString(),
      circles: state.circles,
      corporate: state.corporate,
      maps: state.maps
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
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
      const parsed = JSON.parse(await file.text());
      if (!parsed || (!Array.isArray(parsed.circles) && !Array.isArray(parsed.corporate))) {
        throw new Error('有効なコミケメモJSON形式ではありません。');
      }
      const cList = Array.isArray(parsed.circles) ? parsed.circles : [];
      const cpList = Array.isArray(parsed.corporate) ? parsed.corporate : [];
      const mObj = parsed.maps && typeof parsed.maps === 'object' ? parsed.maps : {};

      if (parsed.partial) {
        const okMerge = confirm(
          `共有ファイル「${parsed.label || '部分データ'}」を取り込みますか？\n\n` +
          `サークル: ${cList.length}件 / 企業: ${cpList.length}件（お品書き画像含む）\n` +
          `※現在のデータは消さずに「追加（マージ）」されます。`
        );
        if (!okMerge) return;
        await mergeImportedData(cList, cpList);
        showToast(`共有データを追加しました（サークル${cList.length}件・企業${cpList.length}件）`);
        return;
      }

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

  async function mergeImportedData(circlesToAdd, corpsToAdd) {
    for (const rawC of circlesToAdd || []) {
      const c = { ...rawC, id: rawC.id || newId('c') };
      if (!c.seat) {
        const found = lookupC109Seat(c.space, HALL_TO_GROUP[c.hall]);
        if (found) {
          c.seat = { group: found.group, block: found.block, num: found.num };
          c.pin = found.pin;
        }
      }
      await dbPut('circles', c);
    }
    for (const rawCp of corpsToAdd || []) {
      const cp = { ...rawCp, id: rawCp.id || newId('cp') };
      await dbPut('corporate', cp);
    }
    await loadAllFromDB();
    renderAll();
  }

  /* ==================== 共有機能（HTMLファイル / 圧縮短縮URL / 部分JSON） ==================== */
  const PRIO_CODES = ['S', 'A', 'B', 'C'];
  const STATUS_CODES = ['unpurchased', 'purchased', 'soldout', 'absent'];

  function packXUrl(u) {
    const s = safeUrl(u);
    if (!s) return '';
    const m = s.match(/^https:\/\/(?:x\.com|twitter\.com)\/(.+)$/i);
    return m ? '@' + m[1] : s;
  }

  function unpackXUrl(v) {
    if (!v) return '';
    if (v.startsWith('@')) return 'https://x.com/' + v.slice(1);
    return safeUrl(v);
  }

  function bytesToBase64Url(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function base64UrlToBytes(b64u) {
    const pad = b64u.length % 4 ? '='.repeat(4 - (b64u.length % 4)) : '';
    const bin = atob(b64u.replace(/-/g, '+').replace(/_/g, '/') + pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function compressTextToHash(text) {
    const rawBytes = new TextEncoder().encode(text);
    if (typeof CompressionStream === 'function') {
      try {
        const cs = new CompressionStream('deflate-raw');
        const writer = cs.writable.getWriter();
        writer.write(rawBytes);
        writer.close();
        const buf = await new Response(cs.readable).arrayBuffer();
        return '#s=' + bytesToBase64Url(new Uint8Array(buf));
      } catch {
        // fallback below
      }
    }
    return '#s0=' + bytesToBase64Url(rawBytes);
  }

  async function decompressHashToText(hashStr) {
    if (hashStr.startsWith('#s=')) {
      const bytes = base64UrlToBytes(hashStr.slice(3));
      const ds = new DecompressionStream('deflate-raw');
      const writer = ds.writable.getWriter();
      writer.write(bytes);
      writer.close();
      const buf = await new Response(ds.readable).arrayBuffer();
      return new TextDecoder().decode(buf);
    }
    if (hashStr.startsWith('#s0=')) {
      return new TextDecoder().decode(base64UrlToBytes(hashStr.slice(4)));
    }
    return null;
  }

  function getShareSelection() {
    const selGroup = $('sh-group').value;
    const selDay = $('sh-day').value;
    const onlyUnp = $('sh-only-unpurchased').checked;
    const isCorp = isCorporateMapGroup(selGroup);
    const mapGroup = isCorp ? selGroup : (GROUP_HALLS[selGroup] ? selGroup : (HALL_TO_GROUP[selGroup] || '東1-3'));

    const cloneFilterItems = (items) => {
      const arr = (items || []).map((it) => ({ ...it }));
      return onlyUnp ? arr.filter((it) => it.status === 'unpurchased') : arr;
    };

    let entries = [];
    if (isCorp) {
      entries = [...state.corporate]
        .filter((cp) => {
          const r = resolveCorpBooth(cp);
          return r && r.group === mapGroup;
        })
        .sort((a, b) => String(a.boothNo || '').localeCompare(String(b.boothNo || ''), 'ja', { numeric: true }))
        .map((cp) => ({ ...cp, items: cloneFilterItems(cp.items) }))
        .filter((cp) => !onlyUnp || cp.items.length > 0);
    } else {
      entries = [...state.circles]
        .filter((c) => {
          if (selDay !== 'all' && c.day !== selDay) return false;
          if (GROUP_HALLS[selGroup]) return GROUP_HALLS[selGroup].includes(c.hall);
          return c.hall === selGroup;
        })
        .sort((a, b) => {
          const da = DAY_ORDER.indexOf(a.day);
          const db = DAY_ORDER.indexOf(b.day);
          if (da !== db) return (da === -1 ? 99 : da) - (db === -1 ? 99 : db);
          return compareSpace(a, b);
        })
        .map((c) => ({ ...c, items: cloneFilterItems(c.items) }))
        .filter((c) => !onlyUnp || c.items.length > 0);
    }

    let itemCount = 0;
    let menuImgCount = 0;
    let remaining = 0;
    for (const e of entries) {
      menuImgCount += (e.menus ? e.menus.length : 0) + (e.cut ? 1 : 0);
      for (const it of e.items || []) {
        itemCount++;
        if (it.status === 'unpurchased') remaining += Math.max(0, Number(it.price) || 0);
      }
    }

    const dayLabel = isCorp ? '企業' : (selDay === 'all' ? '全日程' : selDay);
    const label = isCorp ? `${selGroup}` : `${dayLabel}_${selGroup}`;

    return {
      isCorp,
      selGroup,
      mapGroup,
      day: isCorp ? 'all' : selDay,
      dayLabel,
      label,
      onlyUnp,
      entries,
      itemCount,
      menuImgCount,
      remaining
    };
  }

  async function buildCompactShareUrl(sel) {
    let payload;
    if (sel.isCorp) {
      payload = [
        1, 1, 0, sel.mapGroup,
        sel.entries.map((cp) => [
          cp.boothNo || '',
          cp.booth || '',
          packXUrl(cp.url),
          cp.memo || '',
          (cp.items || []).map((it) => [
            it.name || '',
            Math.max(0, Number(it.price) || 0),
            Math.max(0, PRIO_CODES.indexOf(it.prio || 'B')),
            Math.max(0, STATUS_CODES.indexOf(it.status || 'unpurchased'))
          ])
        ])
      ];
    } else {
      const dayIdx = DAY_ORDER.indexOf(sel.day);
      payload = [
        1, 0, dayIdx, sel.mapGroup,
        sel.entries.map((c) => [
          Math.max(0, DAY_ORDER.indexOf(c.day)),
          Math.max(0, HALL_ORDER.indexOf(c.hall)),
          c.space || '',
          c.name || '',
          Math.max(0, PRIO_CODES.indexOf(c.prio || 'B')),
          packXUrl(c.xurl),
          c.memo || '',
          (c.items || []).map((it) => [
            it.name || '',
            Math.max(0, Number(it.price) || 0),
            Math.max(0, PRIO_CODES.indexOf(it.prio || 'B')),
            Math.max(0, STATUS_CODES.indexOf(it.status || 'unpurchased'))
          ])
        ])
      ];
    }

    const hash = await compressTextToHash(JSON.stringify(payload));
    const base = `${location.origin}${location.pathname}`;
    return base + hash;
  }

  async function decodeCompactShareHash(hashStr) {
    const jsonText = await decompressHashToText(hashStr);
    if (!jsonText) return null;
    const arr = JSON.parse(jsonText);
    if (!Array.isArray(arr) || arr[0] !== 1) return null;
    const isCorp = arr[1] === 1;
    const dayIdx = arr[2];
    const mapGroup = arr[3];
    const rawEntries = Array.isArray(arr[4]) ? arr[4] : [];

    if (isCorp) {
      const entries = rawEntries.map((r) => ({
        id: newId('cp'),
        boothNo: r[0] || '',
        booth: r[1] || '',
        url: unpackXUrl(r[2]),
        memo: r[3] || '',
        menus: [],
        items: (r[4] || []).map((it) => ({
          name: it[0] || '',
          price: Number(it[1]) || 0,
          prio: PRIO_CODES[it[2]] || 'B',
          status: STATUS_CODES[it[3]] || 'unpurchased'
        }))
      }));
      return { isCorp: true, day: 'all', mapGroup, title: `共有リスト：${mapGroup}`, entries };
    }

    const entries = rawEntries.map((r) => {
      const hall = HALL_ORDER[r[1]] || '東1';
      const space = r[2] || '';
      const found = lookupC109Seat(space, HALL_TO_GROUP[hall]);
      return {
        id: newId('c'),
        day: DAY_ORDER[r[0]] || '1日目',
        hall,
        space,
        name: r[3] || '',
        author: '',
        prio: PRIO_CODES[r[4]] || 'B',
        xurl: unpackXUrl(r[5]),
        melonurl: '',
        memo: r[6] || '',
        cut: '',
        menus: [],
        seat: found ? { group: found.group, block: found.block, num: found.num } : null,
        pin: found ? found.pin : null,
        items: (r[7] || []).map((it) => ({
          name: it[0] || '',
          price: Number(it[1]) || 0,
          prio: PRIO_CODES[it[2]] || 'B',
          status: STATUS_CODES[it[3]] || 'unpurchased'
        }))
      };
    });
    const dayLabel = dayIdx >= 0 && DAY_ORDER[dayIdx] ? DAY_ORDER[dayIdx] : '全日程';
    return { isCorp: false, day: dayLabel, mapGroup, title: `共有リスト：${dayLabel} ${mapGroup}`, entries };
  }

  function generateStandaloneShareHtml(sel) {
    const shareKey = `c109_share_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const { seatMap } = sel.isCorp
      ? buildCorpHighlightMap(sel.entries, sel.mapGroup)
      : buildSeatHighlightMap(sel.entries, sel.mapGroup);
    const svgMarkup = buildPrintVectorSvg(sel.mapGroup, seatMap);
    const mapData = window.C109_MAP_DATA && window.C109_MAP_DATA[sel.mapGroup];
    const baseVb = mapData ? mapData.vb : [0, 0, 1000, 1000];
    const zones = mapData && mapData.zones ? mapData.zones : [{ id: 'all', label: '全体', vb: null }];

    const seatCardsAnchor = {};
    for (const info of seatMap.values()) {
      const firstNum = info.entries[0] ? info.entries[0].num : 1;
      seatCardsAnchor[info.key] = `card-${firstNum}`;
    }

    // Add interactive data-card attributes onto highlighted seats in SVG
    let interactiveSvg = svgMarkup;
    if (mapData) {
      const overlayHitRects = [];
      const pad = Math.round(Math.min(baseVb[2], baseVb[3]) * 0.014);
      for (const info of seatMap.values()) {
        const [x, y, w, h] = info.desk;
        const firstNum = info.entries[0] ? info.entries[0].num : 1;
        overlayHitRects.push(
          `<rect class="hit" data-card="card-${firstNum}" x="${(x - pad).toFixed(1)}" y="${(y - pad).toFixed(1)}" width="${(w + pad * 2).toFixed(1)}" height="${(h + pad * 2).toFixed(1)}" fill="transparent" style="cursor:pointer"/>`
        );
      }
      interactiveSvg = svgMarkup.replace('</svg>', `<g>${overlayHitRects.join('')}</g></svg>`);
    }

    const cardsHtml = sel.entries.map((entry, idx) => {
      const num = idx + 1;
      const prio = sel.isCorp ? getCorpTopPrio(entry.items) : (entry.prio || 'B');
      const title = sel.isCorp ? entry.booth : entry.name;
      const locText = sel.isCorp ? `No.${entry.boothNo}` : `${entry.day} ${entry.hall} ${entry.space}`;
      const xHref = sel.isCorp ? safeUrl(entry.url) : safeUrl(entry.xurl);
      const melonHref = sel.isCorp ? '' : safeUrl(entry.melonurl);

      const imgs = [];
      if (!sel.isCorp && entry.cut) imgs.push({ src: entry.cut, label: 'サークルカット' });
      (entry.menus || []).forEach((src, i) => imgs.push({ src, label: `お品書き ${i + 1}` }));

      const imgsHtml = imgs.length ? `
        <div class="img-strip">
          ${imgs.map((im) => `<button type="button" class="img-btn" data-zoom-src="${esc(im.src)}" data-zoom-label="${esc(title + ' - ' + im.label)}"><img src="${esc(im.src)}" alt="${esc(im.label)}"><span>${esc(im.label)}</span></button>`).join('')}
        </div>
      ` : '';

      const itemsHtml = (entry.items || []).map((it, j) => {
        const st = STATUS_CODES.includes(it.status) ? it.status : 'unpurchased';
        const itemKey = `${idx}_${j}`;
        return `
          <div class="item st-${esc(st)}" data-ikey="${itemKey}" data-price="${Math.max(0, Number(it.price) || 0)}">
            <button type="button" class="chk ${st === 'purchased' ? 'on' : ''}" data-toggle="${itemKey}">✓</button>
            <span class="pr p-${esc(it.prio || 'B')}">${esc(it.prio || 'B')}</span>
            <span class="iname">${esc(it.name || '（無題）')}</span>
            <span class="iprice">${yen(it.price)}</span>
            <select class="stsel st-${esc(st)}" data-sel="${itemKey}">
              <option value="unpurchased" ${st === 'unpurchased' ? 'selected' : ''}>未購入</option>
              <option value="purchased" ${st === 'purchased' ? 'selected' : ''}>購入済み</option>
              <option value="soldout" ${st === 'soldout' ? 'selected' : ''}>売り切れ</option>
              <option value="absent" ${st === 'absent' ? 'selected' : ''}>不参加</option>
            </select>
          </div>
        `;
      }).join('');

      return `
        <article class="card p-border-${esc(prio)}" id="card-${num}">
          <div class="card-head">
            <span class="num p-${esc(prio)}">#${num}</span>
            <span class="loc">${esc(locText)}</span>
            <span class="pr p-${esc(prio)}">${esc(prio)}</span>
            <strong class="cname">${esc(title)}</strong>
          </div>
          ${(!sel.isCorp && entry.author) ? `<div class="author">${esc(entry.author)}</div>` : ''}
          ${(xHref || melonHref) ? `
            <div class="links">
              ${xHref ? `<a class="lnk lnk-x" href="${esc(xHref)}" target="_blank" rel="noopener noreferrer">${sel.isCorp ? '🔗 公式 / X ↗' : '𝕏 (Twitter) ↗'}</a>` : ''}
              ${melonHref ? `<a class="lnk lnk-m" href="${esc(melonHref)}" target="_blank" rel="noopener noreferrer">🍈 メロンブックス ↗</a>` : ''}
            </div>
          ` : ''}
          ${entry.memo ? `<div class="memo">${esc(entry.memo)}</div>` : ''}
          ${imgsHtml}
          <div class="items">${itemsHtml || '<div class="muted">商品未登録</div>'}</div>
        </article>
      `;
    }).join('');

    const titleStr = `C109 共有リスト：${sel.isCorp ? sel.mapGroup : `${sel.dayLabel} ${sel.selGroup}`}`;
    const zonesJson = JSON.stringify(zones).replace(/</g, '\\u003c');
    const baseVbJson = JSON.stringify(baseVb);
    const focusDesks = Array.from(seatMap.values()).map((v) => v.desk);
    const focusDesksJson = JSON.stringify(focusDesks);

    return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${esc(titleStr)}</title>
<style>
*{box-sizing:border-box}
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Hiragino Sans","Yu Gothic UI",sans-serif;background:#f1f5f9;color:#0f172a;font-size:14.5px;line-height:1.45}
header{position:sticky;top:0;z-index:20;background:linear-gradient(135deg,#0f172a,#1d4ed8);color:#fff;padding:10px 14px;display:flex;justify-content:space-between;align-items:center;gap:8px;box-shadow:0 2px 8px rgba(0,0,0,.2)}
header h1{margin:0;font-size:15px;font-weight:800}
.rem{background:rgba(15,23,42,.35);padding:3px 10px;border-radius:999px;font-weight:800;font-size:13px;white-space:nowrap}
main{max-width:860px;margin:0 auto;padding:10px}
.map-card{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:9px;margin-bottom:12px;box-shadow:0 1px 3px rgba(0,0,0,.07)}
.map-bar{display:flex;flex-wrap:wrap;gap:6px;align-items:center;justify-content:space-between;margin-bottom:7px}
.zones{display:flex;flex-wrap:wrap;gap:5px}
.zbtn{border:1px solid #cbd5e1;background:#f8fafc;color:#0f172a;border-radius:6px;padding:4px 9px;font-size:12px;font-weight:700;cursor:pointer}
.zbtn.active{background:#0f172a;color:#fff;border-color:#0f172a}
.zbtn.focus{background:#eff6ff;color:#1d4ed8;border-color:#93c5fd}
.map-box{height:340px;border:1px solid #cbd5e1;border-radius:9px;overflow:hidden;background:#f8fafc;touch-action:none;cursor:grab}
.map-box svg{width:100%;height:100%;display:block}
.hint{font-size:11.5px;color:#64748b;margin-top:6px}
.card{background:#fff;border:1px solid #e2e8f0;border-left:5px solid #475569;border-radius:11px;padding:11px;margin-bottom:10px;box-shadow:0 1px 3px rgba(0,0,0,.06);scroll-margin-top:62px}
.p-border-S{border-left-color:#dc2626}.p-border-A{border-left-color:#f97316}.p-border-B{border-left-color:#10b981}.p-border-C{border-left-color:#64748b}
.card-head{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.num{display:inline-flex;align-items:center;justify-content:center;min-width:24px;height:24px;padding:0 6px;border-radius:999px;color:#fff;font-weight:900;font-size:12px}
.pr{display:inline-flex;align-items:center;justify-content:center;padding:1px 6px;border-radius:5px;color:#fff;font-weight:900;font-size:11px}
.p-S{background:#dc2626}.p-A{background:#f97316}.p-B{background:#10b981}.p-C{background:#64748b}
.loc{background:#dbeafe;color:#1e3a8a;padding:2px 7px;border-radius:6px;font-weight:800;font-size:12px}
.cname{font-size:16px}
.author{font-size:12px;color:#475569;margin-top:2px}
.links{display:flex;flex-wrap:wrap;gap:6px;margin-top:7px}
.lnk{display:inline-flex;align-items:center;padding:4px 9px;border-radius:6px;font-size:12px;font-weight:700;text-decoration:none}
.lnk-x{background:#0f172a;color:#fff}.lnk-m{background:#ecfdf5;color:#047857;border:1px solid #6ee7b7}
.memo{margin-top:7px;padding:6px 8px;border-radius:7px;background:#fffbeb;border:1px solid #fde68a;color:#78350f;font-size:12.5px;white-space:pre-wrap}
.img-strip{display:flex;gap:8px;overflow-x:auto;margin-top:9px;padding-bottom:3px}
.img-btn{flex-shrink:0;border:1px solid #cbd5e1;border-radius:8px;padding:0;background:#f8fafc;overflow:hidden;cursor:pointer;display:flex;flex-direction:column;width:110px}
.img-btn img{width:110px;height:110px;object-fit:cover;display:block}
.img-btn span{font-size:10.5px;font-weight:700;padding:3px;color:#334155;text-align:center}
.items{margin-top:9px;padding-top:8px;border-top:1px solid #e2e8f0;display:flex;flex-direction:column;gap:6px}
.item{display:flex;align-items:center;gap:6px;padding:6px 8px;border-radius:8px;background:#f8fafc;border:1px solid #e2e8f0}
.item.st-purchased{background:#f0fdf4;border-color:#bbf7d0}.item.st-soldout{background:#fff1f2;border-color:#fecdd3}.item.st-absent{background:#f1f5f9;opacity:.75}
.item.st-purchased .iname,.item.st-soldout .iname,.item.st-absent .iname{text-decoration:line-through;color:#64748b}
.chk{width:28px;height:28px;border-radius:7px;border:2px solid #cbd5e1;background:#fff;color:transparent;font-weight:900;cursor:pointer;flex-shrink:0}
.chk.on{background:#059669;border-color:#059669;color:#fff}
.iname{flex:1;font-weight:600;word-break:break-word}
.iprice{font-weight:800;white-space:nowrap}
.stsel{border-radius:7px;padding:4px 6px;font-size:12px;font-weight:800;border:1px solid #cbd5e1;background:#eff6ff;color:#1d4ed8}
.stsel.st-purchased{background:#dcfce7;color:#059669;border-color:#86efac}
.stsel.st-soldout{background:#ffe4e6;color:#e11d48;border-color:#fda4af}
.stsel.st-absent{background:#e2e8f0;color:#64748b}
.lb{position:fixed;inset:0;z-index:99;background:rgba(2,6,23,.94);display:none;flex-direction:column}
.lb.open{display:flex}
.lb-top{display:flex;justify-content:space-between;align-items:center;padding:10px 14px;color:#fff}
.lb-top button{background:rgba(255,255,255,.18);color:#fff;border:1px solid rgba(255,255,255,.35);border-radius:8px;padding:6px 12px;font-weight:800;cursor:pointer}
.lb-body{flex:1;overflow:auto;display:flex;align-items:center;justify-content:center;padding:10px}
.lb-body img{max-width:100%;max-height:100%;object-fit:contain}
.lb-body img.zoomed{max-width:none;max-height:none;width:180%}
.muted{color:#64748b;font-size:12px}
</style>
</head>
<body>
<header>
  <h1>${esc(titleStr)}</h1>
  <div class="rem" id="rem">残り ¥0</div>
</header>
<main>
  <section class="map-card">
    <div class="map-bar">
      <div class="zones" id="zones"></div>
      <div>
        <button type="button" class="zbtn" id="zout">－</button>
        <button type="button" class="zbtn" id="zin">＋</button>
        <button type="button" class="zbtn" id="zrst">↺</button>
      </div>
    </div>
    <div class="map-box" id="mapbox">${interactiveSvg}</div>
    <div class="hint">■ ドラッグで移動・ピンチ/ホイールで拡大・色塗りの席をタップすると下の該当リストへ移動します（お品書き画像はタップで拡大）</div>
  </section>
  <section>${cardsHtml}</section>
</main>
<div class="lb" id="lb">
  <div class="lb-top"><span id="lbcap"></span><button type="button" id="lbcls">閉じる ✕</button></div>
  <div class="lb-body" id="lbb"><img id="lbimg" alt="拡大"></div>
</div>
<script>
(()=>{
const KEY=${JSON.stringify(shareKey)};
const BASE=${baseVbJson};
const ZONES=${zonesJson};
const DESKS=${focusDesksJson};
let vb=[...BASE];
const box=document.getElementById('mapbox');
const svg=box.querySelector('svg');
function setVb(n){
  let[x,y,w,h]=n;
  const minW=BASE[2]/12,maxW=BASE[2]*1.05;
  if(w<minW){const s=minW/w;x-=(minW-w)/2;y-=(h*s-h)/2;w=minW;h*=s}
  if(w>maxW){const s=maxW/w;x-=(maxW-w)/2;y-=(h*s-h)/2;w=maxW;h*=s}
  vb=[x,y,w,h];
  if(svg)svg.setAttribute('viewBox',vb.map(v=>v.toFixed(1)).join(' '));
}
function focusDesks(){
  if(!DESKS.length)return;
  let x0=1e9,y0=1e9,x1=-1e9,y1=-1e9;
  DESKS.forEach(d=>{x0=Math.min(x0,d[0]);y0=Math.min(y0,d[1]);x1=Math.max(x1,d[0]+d[2]);y1=Math.max(y1,d[1]+d[3])});
  const r=box.getBoundingClientRect(),asp=(r.width&&r.height)?r.width/r.height:1.4;
  let w=Math.max(x1-x0,BASE[2]*0.2)*1.5,h=Math.max(y1-y0,BASE[3]*0.2)*1.5;
  if(w/h<asp)w=h*asp;else h=w/asp;
  setVb([(x0+x1)/2-w/2,(y0+y1)/2-h/2,w,h]);
}
const zc=document.getElementById('zones');
ZONES.forEach(z=>{
  const b=document.createElement('button');b.className='zbtn'+(z.id==='all'?' active':'');b.textContent=z.label;
  b.onclick=()=>{zc.querySelectorAll('.zbtn').forEach(x=>x.classList.remove('active'));b.classList.add('active');setVb(z.vb||BASE)};
  zc.appendChild(b);
});
if(DESKS.length){
  const fb=document.createElement('button');fb.className='zbtn focus';fb.textContent='対象席へ';
  fb.onclick=()=>{zc.querySelectorAll('.zbtn').forEach(x=>x.classList.remove('active'));focusDesks()};
  zc.appendChild(fb);
}
function zoom(f,cx,cy){
  const r=box.getBoundingClientRect();
  const px=cx??(r.left+r.width/2),py=cy??(r.top+r.height/2);
  const sc=Math.min(r.width/vb[2],r.height/vb[3])||1;
  const ox=r.left+(r.width-vb[2]*sc)/2,oy=r.top+(r.height-vb[3]*sc)/2;
  const sx=vb[0]+(px-ox)/sc,sy=vb[1]+(py-oy)/sc;
  const nw=vb[2]/f,nh=vb[3]/f;
  setVb([sx-((sx-vb[0])/vb[2])*nw,sy-((sy-vb[1])/vb[3])*nh,nw,nh]);
}
document.getElementById('zin').onclick=()=>zoom(1.45);
document.getElementById('zout').onclick=()=>zoom(1/1.45);
document.getElementById('zrst').onclick=()=>setVb(BASE);
box.addEventListener('wheel',e=>{e.preventDefault();zoom(e.deltaY<0?1.22:1/1.22,e.clientX,e.clientY)},{passive:false});
const ptrs=new Map();let drag=null,pinch=null;
box.addEventListener('pointerdown',e=>{
  box.setPointerCapture(e.pointerId);ptrs.set(e.pointerId,{x:e.clientX,y:e.clientY});
  if(ptrs.size===1){drag={id:e.pointerId,x:e.clientX,y:e.clientY,vb:[...vb],moved:false,el:e.target};pinch=null}
  else if(ptrs.size===2){const a=[...ptrs.values()];pinch={d:Math.hypot(a[1].x-a[0].x,a[1].y-a[0].y)||1,vb:[...vb]};drag=null}
});
box.addEventListener('pointermove',e=>{
  if(!ptrs.has(e.pointerId))return;ptrs.set(e.pointerId,{x:e.clientX,y:e.clientY});
  if(ptrs.size===2&&pinch){
    const a=[...ptrs.values()],nd=Math.hypot(a[1].x-a[0].x,a[1].y-a[0].y)||1,f=nd/pinch.d;
    const nw=pinch.vb[2]/f,nh=pinch.vb[3]/f;
    setVb([pinch.vb[0]+(pinch.vb[2]-nw)/2,pinch.vb[1]+(pinch.vb[3]-nh)/2,nw,nh]);
  }else if(ptrs.size===1&&drag&&drag.id===e.pointerId){
    const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
    if(!drag.moved&&Math.hypot(dx,dy)>7)drag.moved=true;
    if(drag.moved){
      const r=box.getBoundingClientRect(),sc=Math.min(r.width/drag.vb[2],r.height/drag.vb[3])||1;
      setVb([drag.vb[0]-dx/sc,drag.vb[1]-dy/sc,drag.vb[2],drag.vb[3]]);
    }
  }
});
const end=e=>{
  const tap=drag&&drag.id===e.pointerId&&!drag.moved&&ptrs.size===1;
  const el=drag&&drag.el;
  ptrs.delete(e.pointerId);if(ptrs.size<2)pinch=null;if(ptrs.size===0)drag=null;
  if(tap&&el){
    const hit=el.closest&&el.closest('[data-card]');
    if(hit){const c=document.getElementById(hit.dataset.card);if(c)c.scrollIntoView({behavior:'smooth',block:'start'})}
  }
};
box.addEventListener('pointerup',end);box.addEventListener('pointercancel',end);

// Interactive status persistence in localStorage
let saved={};try{saved=JSON.parse(localStorage.getItem(KEY)||'{}')}catch{}
function applySt(ikey,st){
  const row=document.querySelector('.item[data-ikey="'+ikey+'"]');
  if(!row)return;
  row.className='item st-'+st;
  const btn=row.querySelector('.chk');if(btn)btn.classList.toggle('on',st==='purchased');
  const sel=row.querySelector('.stsel');if(sel){sel.value=st;sel.className='stsel st-'+st}
  saved[ikey]=st;try{localStorage.setItem(KEY,JSON.stringify(saved))}catch{}
  recalc();
}
function recalc(){
  let rem=0,cnt=0;
  document.querySelectorAll('.item').forEach(r=>{
    if(r.classList.contains('st-unpurchased')){rem+=Number(r.dataset.price)||0;cnt++}
  });
  document.getElementById('rem').textContent='残り ¥'+rem.toLocaleString('ja-JP')+'（'+cnt+'点）';
}
Object.entries(saved).forEach(([k,v])=>applySt(k,v));
recalc();
document.addEventListener('click',e=>{
  const t=e.target.closest('[data-toggle]');
  if(t){const r=t.closest('.item');applySt(t.dataset.toggle,r.classList.contains('st-purchased')?'unpurchased':'purchased');return}
  const z=e.target.closest('[data-zoom-src]');
  if(z){const img=document.getElementById('lbimg');img.classList.remove('zoomed');img.src=z.dataset.zoomSrc;document.getElementById('lbcap').textContent=z.dataset.zoomLabel;document.getElementById('lb').classList.add('open')}
});
document.addEventListener('change',e=>{const s=e.target.closest('[data-sel]');if(s)applySt(s.dataset.sel,s.value)});
document.getElementById('lbcls').onclick=()=>document.getElementById('lb').classList.remove('open');
document.getElementById('lbimg').onclick=e=>e.target.classList.toggle('zoomed');
document.getElementById('lbb').onclick=e=>{if(e.target.id==='lbb')document.getElementById('lb').classList.remove('open')};
})();
</script>
</body>
</html>`;
  }

  async function refreshShareModalPreview() {
    const selGroup = $('sh-group').value;
    const isCorp = isCorporateMapGroup(selGroup);
    $('sh-day-field').classList.toggle('hidden', isCorp);

    const sel = getShareSelection();
    const box = $('sh-preview-box');
    const urlBadge = $('sh-url-len-badge');
    const hasEntries = sel.entries.length > 0;

    $('btn-share-html').disabled = !hasEntries;
    $('btn-share-url').disabled = !hasEntries;
    $('btn-share-url-preview').disabled = !hasEntries;
    $('btn-share-partial-json').disabled = !hasEntries;

    if (!hasEntries) {
      box.classList.add('is-empty');
      box.textContent = `対象（${sel.isCorp ? sel.selGroup : `${sel.dayLabel}・${sel.selGroup}`}）に該当するデータがありません。`;
      urlBadge.textContent = '対象なし';
      return;
    }

    box.classList.remove('is-empty');
    box.textContent = `共有対象: ${sel.entries.length}${sel.isCorp ? 'ブース' : 'サークル'} ／ 商品 ${sel.itemCount}点（残り ${yen(sel.remaining)}） ／ 画像 ${sel.menuImgCount}枚`;

    try {
      const url = await buildCompactShareUrl(sel);
      urlBadge.textContent = `URL長さ: 約${url.length}文字（画像なし）`;
    } catch {
      urlBadge.textContent = '短縮URL対応';
    }
  }

  function openShareModal() {
    // 現在表示中のエリア・日程を初期選択にする
    const curGroup = state.activeMapGroup || '東1-3';
    if ($('sh-group').querySelector(`option[value="${curGroup}"]`)) {
      $('sh-group').value = curGroup;
    }
    $('sh-day').value = state.filters.day !== 'all' ? state.filters.day : '1日目';
    $('sh-only-unpurchased').checked = false;
    $('modal-share').classList.remove('hidden');
    refreshShareModalPreview();
  }

  async function handleShareHtmlFile() {
    const sel = getShareSelection();
    if (!sel.entries.length) return;
    const html = generateStandaloneShareHtml(sel);
    const filename = `c109-share-${sel.label}.html`;
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });

    // iPhone Safari等のネイティブ共有シート（AirDrop/LINE/Discord等）が使える場合は直接起動
    try {
      const file = new File([blob], filename, { type: 'text/html' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          title: `C109 共有リスト（${sel.label}）`,
          text: `コミケ C109 買い物リスト（${sel.label}・${sel.entries.length}件）`,
          files: [file]
        });
        showToast('共有用HTMLファイルを送信しました');
        return;
      }
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }

    // PC・非対応ブラウザはファイルダウンロード
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`共有用HTMLファイルを保存しました（${filename}）`);
  }

  async function handleCopyShareUrl() {
    const sel = getShareSelection();
    if (!sel.entries.length) return;
    const url = await buildCompactShareUrl(sel);
    try {
      await navigator.clipboard.writeText(url);
      showToast(`短縮共有URL（${url.length}文字）をコピーしました！`);
    } catch {
      prompt('以下の短縮共有URLをコピーして共有してください：', url);
    }
  }

  function handleExportPartialJSON() {
    const sel = getShareSelection();
    if (!sel.entries.length) return;
    const payload = {
      version: 2,
      partial: true,
      label: sel.label,
      exportedAt: new Date().toISOString(),
      circles: sel.isCorp ? [] : sel.entries,
      corporate: sel.isCorp ? sel.entries : [],
      maps: {}
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const filename = `c109-share-${sel.label}.json`;
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`部分共有JSONを書き出しました（${filename}）`);
  }

  function openSharedViewModal(decoded) {
    if (!decoded || !decoded.entries) return;
    $('shared-view-title').textContent = decoded.title || '共有された買い物リスト';

    const { seatMap } = decoded.isCorp
      ? buildCorpHighlightMap(decoded.entries, decoded.mapGroup)
      : buildSeatHighlightMap(decoded.entries, decoded.mapGroup);
    const svgHtml = buildPrintVectorSvg(decoded.mapGroup, seatMap);

    let totalRem = 0;
    const cardsHtml = decoded.entries.map((e, idx) => {
      const num = idx + 1;
      const prio = decoded.isCorp ? getCorpTopPrio(e.items) : (e.prio || 'B');
      const title = decoded.isCorp ? e.booth : e.name;
      const loc = decoded.isCorp ? `No.${e.boothNo}` : `${e.day} ${e.hall} ${e.space}`;
      const href = decoded.isCorp ? safeUrl(e.url) : safeUrl(e.xurl);
      const itemsHtml = (e.items || []).map((it) => {
        if (it.status === 'unpurchased') totalRem += Math.max(0, Number(it.price) || 0);
        const st = STATUS_LABELS[it.status] || '未購入';
        return `
          <div class="wish-row status-${esc(it.status || 'unpurchased')}">
            <span class="wish-prio prio-${esc(it.prio || 'B')}">${esc(it.prio || 'B')}</span>
            <span class="wish-name">${esc(it.name)}</span>
            <span class="wish-price">${yen(it.price)}</span>
            <span class="meta-pill" style="font-size:11px;">${esc(st)}</span>
          </div>
        `;
      }).join('');
      return `
        <article class="entry-card prio-border-${esc(prio)}">
          <div class="entry-badges">
            <span class="num-pill">#${num}</span>
            <span class="prio-badge prio-${esc(prio)}">${esc(prio)}</span>
            <span class="meta-pill space-pill">${esc(loc)}</span>
          </div>
          <h3 class="entry-name">${esc(title)}</h3>
          ${href ? `<div class="entry-links"><a class="ext-link link-x" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${decoded.isCorp ? '🔗 公式 / X ↗' : '𝕏 (Twitter) ↗'}</a></div>` : ''}
          ${e.memo ? `<div class="entry-memo">${esc(e.memo)}</div>` : ''}
          <div class="wishlist-box">${itemsHtml || '<div class="muted-small">商品未登録</div>'}</div>
        </article>
      `;
    }).join('');

    $('shared-view-body').innerHTML = `
      <div class="share-preview-box">
        ${decoded.entries.length}${decoded.isCorp ? 'ブース' : 'サークル'} ／ 未購入合計: ${yen(totalRem)}
      </div>
      ${svgHtml ? `<div class="shared-view-map-box">${svgHtml}</div>` : ''}
      <div class="card-list">${cardsHtml}</div>
      <div class="modal-footer">
        <button type="button" class="btn-secondary" id="btn-shared-close-footer">閉じる</button>
        <button type="button" class="btn-primary" id="btn-shared-import">自分のアプリに追加（マージ）</button>
      </div>
    `;

    const closeFn = () => {
      $('modal-shared-view').classList.add('hidden');
      if (location.hash.startsWith('#s=') || location.hash.startsWith('#s0=')) {
        history.replaceState(null, '', location.pathname + location.search);
      }
    };
    $('btn-close-shared-view').onclick = closeFn;
    $('btn-shared-close-footer').onclick = closeFn;
    $('btn-shared-import').onclick = async () => {
      if (!confirm(`この共有リスト（${decoded.entries.length}件）を自分のアプリに追加しますか？\n※既存データは消えません。`)) return;
      await mergeImportedData(
        decoded.isCorp ? [] : decoded.entries,
        decoded.isCorp ? decoded.entries : []
      );
      closeFn();
      showToast(`共有リスト（${decoded.entries.length}件）をアプリに追加しました！`);
    };

    $('modal-shared-view').classList.remove('hidden');
  }

  async function checkIncomingShareHash() {
    if (!location.hash.startsWith('#s=') && !location.hash.startsWith('#s0=')) return;
    try {
      const decoded = await decodeCompactShareHash(location.hash);
      if (decoded && decoded.entries && decoded.entries.length) {
        openSharedViewModal(decoded);
      }
    } catch (err) {
      console.error('Share hash decode error:', err);
      showToast('共有URLの読み込みに失敗しました');
    }
  }

  /* ==================== サンプルデータ ==================== */
  async function loadSampleData() {
    const makeSample = (day, hall, space, name, author, prio, memo, items, xurl = '', melonurl = '') => {
      const s = lookupC109Seat(space, HALL_TO_GROUP[hall]);
      return {
        id: newId('c'),
        day, hall, space, name, author, prio, xurl, melonurl, memo,
        cut: '', menus: [],
        seat: s ? { group: s.group, block: s.block, num: s.num } : null,
        pin: s ? s.pin : null,
        items
      };
    };

    const samples = [
      makeSample('1日目', '東1', 'ア-01a', 'サンプル壁サークル', '見本太郎', 'S',
        '開場ダッシュ最優先！新刊セットは1人1部まで',
        [
          { name: '新刊会場限定セット', price: 2500, prio: 'S', status: 'unpurchased' },
          { name: 'アクリルスタンド', price: 1500, prio: 'A', status: 'unpurchased' }
        ], 'https://x.com/', 'https://www.melonbooks.co.jp/'),
      makeSample('1日目', '東2', 'ス-15a', '蒼天イラスト工房', 'アオ', 'A',
        '既刊の総集編もチェック',
        [
          { name: 'イラスト集 Vol.4', price: 1000, prio: 'A', status: 'unpurchased' },
          { name: '既刊総集編', price: 1500, prio: 'B', status: 'purchased' }
        ]),
      makeSample('2日目', '東7', 'W-40a', '東7ゲーム研究会', 'ナナ', 'B',
        '午後でも余裕ありそう',
        [
          { name: '攻略＆設定資料集', price: 1200, prio: 'B', status: 'unpurchased' },
          { name: 'ポストカードセット', price: 500, prio: 'C', status: 'soldout' }
        ]),
      makeSample('3日目', '西1', 'あ-12a', '西ホール創作堂', 'ニシムラ', 'S',
        '西館移動後すぐに向かう',
        [
          { name: '冬コミ新刊フルセット', price: 3000, prio: 'S', status: 'unpurchased' }
        ])
    ];

    const sampleCorps = [
      {
        id: newId('cp'),
        booth: 'Yostar',
        boothNo: '1111',
        url: 'https://www.yostar.co.jp/',
        menus: [],
        memo: '西3ホール最大手！午前中に待機列を確認',
        items: [
          { name: 'C109限定グッズセット', price: 4500, prio: 'S', status: 'unpurchased' },
          { name: 'アクリルスタンド', price: 1500, prio: 'B', status: 'unpurchased' }
        ]
      },
      {
        id: newId('cp'),
        booth: '『崩壊：スターレイル』&『ゼンレスゾーンゼロ』物販ブース',
        boothNo: '2511',
        url: 'https://www.comiket.co.jp/',
        menus: [],
        memo: '南4ホール物販（展示は2621）',
        items: [
          { name: '限定タペストリー', price: 4000, prio: 'A', status: 'unpurchased' },
          { name: 'クリアファイルセット', price: 1000, prio: 'C', status: 'unpurchased' }
        ]
      }
    ];

    for (const c of samples) await dbPut('circles', c);
    for (const cp of sampleCorps) await dbPut('corporate', cp);
    await loadAllFromDB();
    renderAll();
    showToast('C109サンプルデータ（サークル＋企業ブース）を追加しました');
  }

  /* ==================== イベント登録 ==================== */
  function bindEvents() {
    // データ駆動SVGマップビューワーを2箇所初期化（メインマップタブ & 編集モーダル）
    mainMapViewer = createSvgMapViewer($('map-svg-container'), {
      onZoomChange(pct) {
        $('map-zoom-label').textContent = `${pct}%`;
      },
      onDeskTap(group, block, num, desk) {
        if (isCorporateMapGroup(group)) {
          const filteredCorp = getFilteredCorporate();
          const { seatMap } = buildCorpHighlightMap(filteredCorp, group);
          const key = `企:${num}`;
          const hit = seatMap.get(key);
          if (hit && hit.entries.length) {
            $('map-desk-bar').classList.add('hidden');
            state.focusedSeatKey = key;
            mainMapViewer.updateSeats(seatMap, { focusedKey: key });
            const corpName = desk[7] || hit.entries[0].corp.booth;
            openCorpDetailModal(hit.entries, `${desk[8] || group} No.${num} ${corpName}`);
          } else {
            const corpName = desk[7] || `企業ブース ${num}`;
            const hallName = desk[8] || group;
            state.selectedEmptyDesk = { isCorporate: true, group, num, name: corpName, hall: hallName };
            $('map-desk-bar-label').textContent = `${hallName} No.${num}：${corpName}`;
            $('btn-desk-add-circle').textContent = '＋ 企業リストに追加';
            $('map-desk-bar').classList.remove('hidden');
          }
          return;
        }

        const filtered = getFilteredCircles();
        const { seatMap } = buildSeatHighlightMap(filtered, group);
        const key = `${block}:${num}`;
        const hit = seatMap.get(key);
        if (hit && hit.entries.length) {
          $('map-desk-bar').classList.add('hidden');
          state.focusedSeatKey = key;
          mainMapViewer.updateSeats(seatMap, { focusedKey: key });
          const title = `${group} ${formatSpaceNum(block, num)}（${hit.entries.length}サークル）`;
          openSeatDetailModal(hit.entries, title);
        } else {
          const hall = inferHallFromDesk(group, desk);
          state.selectedEmptyDesk = { isCorporate: false, group, block, num, hall };
          $('map-desk-bar-label').textContent = `${hall} ${formatSpaceNum(block, num)}（未登録の席）`;
          $('btn-desk-add-circle').textContent = '＋ この席に追加';
          $('map-desk-bar').classList.remove('hidden');
        }
      }
    });

    pickerMapViewer = createSvgMapViewer($('picker-svg-container'), {
      onZoomChange(pct) {
        $('picker-zoom-label').textContent = `${pct}%`;
      },
      onDeskTap(group, block, num, desk) {
        editDraft.circleSeat = { group, block, num };
        editDraft.circlePin = deskToPercent(group, desk);
        const inferredHall = inferHallFromDesk(group, desk);
        $('c-hall').value = inferredHall;
        // 配置スペースが空、または末尾の a/b を維持してスペース番号を自動反映
        const curSpace = $('c-space').value.trim();
        const suffixMatch = curSpace.match(/([ab]+)$/i);
        const suffix = suffixMatch ? suffixMatch[1].toLowerCase() : 'a';
        $('c-space').value = `${formatSpaceNum(block, num)}${suffix}`;
        renderPickerMap();
        showToast(`${inferredHall} ${formatSpaceNum(block, num)} を選択しました`, 1600);
      }
    });

    // 空席 / 未登録企業ブースバーのボタン
    $('btn-desk-add-circle').addEventListener('click', () => {
      const d = state.selectedEmptyDesk;
      $('map-desk-bar').classList.add('hidden');
      if (!d) return;
      if (d.isCorporate) openCorpModal(null, d);
      else openCircleModal(null, d);
    });
    $('btn-desk-bar-close').addEventListener('click', () => {
      $('map-desk-bar').classList.add('hidden');
      state.selectedEmptyDesk = null;
    });

    // タブ切り替え
    document.querySelectorAll('.bottom-nav .nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab;
        state.activeTab = tab;
        document.querySelectorAll('.bottom-nav .nav-btn').forEach((b) => b.classList.toggle('active', b === btn));
        document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tab}`));
        if (tab === 'checklist') renderChecklistTab();
        if (tab === 'map') renderMapTab();
        if (tab === 'budget') renderBudgetTab();
        if (tab === 'data') renderDataTab();
      });
    });

    // チェックリストタブ操作
    $('cl-source-seg').addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      state.checklistFilters.source = btn.dataset.source;
      renderChecklistTab();
    });
    $('cl-only-unpurchased').addEventListener('change', (e) => {
      state.checklistFilters.onlyUnpurchased = e.target.checked;
      renderChecklistTab();
    });
    $('cl-filter-day').addEventListener('change', (e) => {
      state.checklistFilters.day = e.target.value;
      renderChecklistTab();
    });
    $('cl-filter-hall').addEventListener('change', (e) => {
      state.checklistFilters.hall = e.target.value;
      renderChecklistTab();
    });
    $('cl-filter-prio').addEventListener('change', (e) => {
      state.checklistFilters.prio = e.target.value;
      renderChecklistTab();
    });

    // PDF出力・共有モーダル
    $('btn-print-pdf').addEventListener('click', handlePrintPDF);
    $('btn-open-share').addEventListener('click', openShareModal);
    $('sh-group').addEventListener('change', refreshShareModalPreview);
    $('sh-day').addEventListener('change', refreshShareModalPreview);
    $('sh-only-unpurchased').addEventListener('change', refreshShareModalPreview);
    $('btn-share-html').addEventListener('click', handleShareHtmlFile);
    $('btn-share-url').addEventListener('click', handleCopyShareUrl);
    $('btn-share-url-preview').addEventListener('click', async () => {
      const sel = getShareSelection();
      if (!sel.entries.length) return;
      const url = await buildCompactShareUrl(sel);
      const hash = url.slice(url.indexOf('#'));
      const decoded = await decodeCompactShareHash(hash);
      $('modal-share').classList.add('hidden');
      if (decoded) openSharedViewModal(decoded);
    });
    $('btn-share-partial-json').addEventListener('click', handleExportPartialJSON);
    window.addEventListener('hashchange', checkIncomingShareHash);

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

    // マップエリア切替＆日程切替＆ズーム＆画像差替
    $('map-day-tabs').addEventListener('click', (e) => {
      const btn = e.target.closest('.day-pill');
      if (!btn) return;
      state.filters.day = btn.dataset.day;
      $('filter-day').value = state.filters.day;
      state.focusedSeatKey = null;
      renderCirclesTab();
      renderMapTab();
    });

    $('map-area-tabs').addEventListener('click', (e) => {
      const btn = e.target.closest('.area-pill');
      if (!btn) return;
      state.activeMapGroup = btn.dataset.group;
      state.focusedSeatKey = null;
      state.imgMapZoom = 1;
      $('map-desk-bar').classList.add('hidden');
      renderMapTab({ resetCamera: true });
    });

    $('btn-map-zoom-in').addEventListener('click', () => {
      if (isUsingDataMap(state.activeMapGroup)) mainMapViewer.zoomBy(1.45);
      else { state.imgMapZoom = Math.min(4, +(state.imgMapZoom + 0.5).toFixed(2)); renderMapTab(); }
    });
    $('btn-map-zoom-out').addEventListener('click', () => {
      if (isUsingDataMap(state.activeMapGroup)) mainMapViewer.zoomBy(1 / 1.45);
      else { state.imgMapZoom = Math.max(1, +(state.imgMapZoom - 0.5).toFixed(2)); renderMapTab(); }
    });
    $('btn-map-zoom-reset').addEventListener('click', () => {
      state.focusedSeatKey = null;
      if (isUsingDataMap(state.activeMapGroup)) {
        state.activeZoneId = 'all';
        mainMapViewer.resetView();
        renderMapTab();
      } else {
        state.imgMapZoom = 1;
        renderMapTab();
      }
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
        renderMapTab({ resetCamera: true });
        renderDataTab();
        showToast(`${state.activeMapGroup} のマップ画像を登録しました`);
      } catch (err) {
        alert(`マップ画像の保存に失敗しました: ${err.message}`);
      }
    });

    $('btn-map-reset-default').addEventListener('click', async () => {
      const group = state.activeMapGroup;
      if (!confirm(`${group} のカスタム画像を解除し、C109データ表示（席色塗り）に戻しますか？`)) return;
      delete state.maps[group];
      await dbDelete('maps', group);
      renderMapTab({ resetCamera: true });
      renderDataTab();
      showToast(`${group} をデータ表示に戻しました`);
    });

    // グローバルイベント委譲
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
      } else if (action === 'edit-circle-from-detail') {
        $('modal-pin-detail').classList.add('hidden');
        openCircleModal(actionEl.dataset.circleId);
      } else if (action === 'edit-corp') {
        openCorpModal(actionEl.dataset.corpId);
      } else if (action === 'edit-corp-from-detail') {
        $('modal-pin-detail').classList.add('hidden');
        openCorpModal(actionEl.dataset.corpId);
      } else if (action === 'jump-corp-map') {
        const cp = state.corporate.find((x) => x.id === actionEl.dataset.corpId);
        const resolved = cp && resolveCorpBooth(cp);
        if (resolved) {
          state.activeMapGroup = resolved.group;
          state.activeTab = 'map';
          state.focusedSeatKey = `企:${resolved.num}`;
          document.querySelectorAll('.bottom-nav .nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === 'map'));
          document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === 'tab-map'));
          renderMapTab({ resetCamera: false });
          requestAnimationFrame(() => mainMapViewer.focusOnDesks([resolved.desk], 0.45));
        }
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
        const c = state.circles.find((x) => x.id === actionEl.dataset.circleId);
        if (c) openSeatDetailModal([{ circle: c, num: Number(actionEl.dataset.seqNum) }]);
      } else if (action === 'focus-seat') {
        const seatKey = actionEl.dataset.seatKey;
        const group = state.activeMapGroup;
        const desk = seatIndex[group] && seatIndex[group][seatKey];
        if (desk) {
          state.focusedSeatKey = seatKey;
          state.activeZoneId = '';
          renderMapTab();
          mainMapViewer.focusOnDesks([desk], 0.45);
        }
      } else if (action === 'jump-map') {
        const c = state.circles.find((x) => x.id === actionEl.dataset.circleId);
        if (!c) return;
        const resolved = resolveCircleSeat(c);
        const targetGroup = (resolved && resolved.group) || (c.pin && c.pin.group) || HALL_TO_GROUP[c.hall];
        if (targetGroup) {
          if (state.filters.day !== 'all' && c.day && state.filters.day !== c.day) {
            state.filters.day = c.day;
            $('filter-day').value = c.day;
            renderCirclesTab();
          }
          state.activeMapGroup = targetGroup;
          state.activeTab = 'map';
          state.focusedSeatKey = resolved ? `${resolved.block}:${resolved.num}` : null;
          document.querySelectorAll('.bottom-nav .nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === 'map'));
          document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === 'tab-map'));
          renderMapTab({ resetCamera: !resolved });
          if (resolved && resolved.desk && isUsingDataMap(targetGroup)) {
            requestAnimationFrame(() => mainMapViewer.focusOnDesks([resolved.desk], 0.45));
          }
        }
      } else if (action === 'delete-group-map') {
        const g = actionEl.dataset.group;
        if (!confirm(`${g} のカスタムマップ画像を解除してデータ表示に戻しますか？`)) return;
        delete state.maps[g];
        await dbDelete('maps', g);
        renderMapTab({ resetCamera: true });
        renderDataTab();
        showToast(`${g} をデータ表示に戻しました`);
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
          renderMapTab({ resetCamera: true });
          renderDataTab();
          showToast(`${g} のマップ画像を保存しました`);
        } catch (err) {
          alert(`保存失敗: ${err.message}`);
        }
      }
    });

    document.querySelectorAll('.modal-backdrop').forEach((bd) => {
      bd.addEventListener('click', (e) => {
        if (e.target === bd) bd.classList.add('hidden');
      });
    });

    /* ----- サークル編集フォーム内イベント ----- */
    $('c-hall').addEventListener('change', () => {
      const inferred = HALL_TO_GROUP[$('c-hall').value];
      if (inferred && $('c-pin-group').value !== inferred) {
        $('c-pin-group').value = inferred;
        renderPickerMap({ resetCamera: true });
      }
    });

    $('c-prio').addEventListener('change', () => renderPickerMap());

    $('c-pin-group').addEventListener('change', () => renderPickerMap({ resetCamera: true }));

    // 配置スペース入力時にリアルタイムで席＆ホールを自動ハイライト（ハイフンなし入力OK）
    let spaceInputTimer = null;
    $('c-space').addEventListener('input', () => {
      clearTimeout(spaceInputTimer);
      spaceInputTimer = setTimeout(() => {
        const space = $('c-space').value.trim();
        const found = lookupC109Seat(space, $('c-pin-group').value);
        if (found) {
          editDraft.circleSeat = { group: found.group, block: found.block, num: found.num };
          editDraft.circlePin = found.pin;
          const changedGroup = $('c-pin-group').value !== found.group;
          $('c-pin-group').value = found.group;
          if (found.hall) $('c-hall').value = found.hall;
          pickerActiveZoneId = '';
          renderPickerMap({ resetCamera: changedGroup, focusSelected: true });
        }
      }, 220);
    });

    $('btn-picker-zoom-in').addEventListener('click', () => pickerMapViewer.zoomBy(1.5));
    $('btn-picker-zoom-out').addEventListener('click', () => pickerMapViewer.zoomBy(1 / 1.5));
    $('btn-picker-zoom-reset').addEventListener('click', () => {
      pickerActiveZoneId = 'all';
      pickerMapViewer.resetView();
      renderPickerMap();
    });

    // カスタム画像フォールバック時のタップ
    $('picker-map-wrap').addEventListener('click', (e) => {
      const img = $('picker-map-img');
      const rect = img.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const x = Math.max(0, Math.min(100, Math.round(((e.clientX - rect.left) / rect.width) * 1000) / 10));
      const y = Math.max(0, Math.min(100, Math.round(((e.clientY - rect.top) / rect.height) * 1000) / 10));
      editDraft.circlePin = { group: $('c-pin-group').value, x, y };
      editDraft.circleSeat = null;
      renderPickerMap();
    });

    $('btn-auto-pin').addEventListener('click', () => {
      const space = $('c-space').value.trim();
      if (!space) {
        showToast('先に配置スペース（例: ア-01a）を入力してください');
        return;
      }
      const found = lookupC109Seat(space, $('c-pin-group').value);
      if (!found) {
        showToast('該当スペースが見つかりませんでした（マップ上の席を直接タップして選択できます）');
        return;
      }
      editDraft.circleSeat = { group: found.group, block: found.block, num: found.num };
      editDraft.circlePin = found.pin;
      $('c-pin-group').value = found.group;
      $('c-hall').value = inferHallFromDesk(found.group, found.desk);
      renderPickerMap({ resetCamera: false, focusSelected: true });
      showToast(`${found.group} ${formatSpaceNum(found.block, found.num)} の席を選択しました`);
    });

    $('btn-clear-pin').addEventListener('click', () => {
      editDraft.circleSeat = null;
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
      for (const f of files) {
        try { editDraft.circleMenus.push(await compressImageFile(f, 1400, 0.82)); }
        catch (err) { console.error(err); }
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
      let hall = $('c-hall').value;
      const inferredGroup = HALL_TO_GROUP[hall] || '東1-3';

      let seat = editDraft.circleSeat ? { ...editDraft.circleSeat } : null;
      let pin = editDraft.circlePin ? { ...editDraft.circlePin } : null;

      // ハイフンなし入力（例: ア01a, W40a, あ12b）でも即座に席・ホールを自動解決
      const auto = !state.maps[inferredGroup] ? lookupC109Seat(space, inferredGroup) : null;
      if (auto && (!seat || (seat.block !== auto.block || seat.num !== auto.num))) {
        seat = { group: auto.group, block: auto.block, num: auto.num };
        pin = auto.pin;
        if (auto.hall) {
          hall = auto.hall;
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
        seat,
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
    populateCorpDatalist();
    $('cp-boothNo').addEventListener('input', (e) => {
      updateCorpBoothHint(e.target.value, true);
    });
    $('cp-menus-input').addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      e.target.value = '';
      for (const f of files) {
        try { editDraft.corpMenus.push(await compressImageFile(f, 1400, 0.82)); }
        catch (err) { console.error(err); }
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
    $('lightbox-img').addEventListener('click', (e) => e.target.classList.toggle('zoomed'));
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
      const hadController = Boolean(navigator.serviceWorker.controller);
      let reloaded = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (hadController && !reloaded) {
          reloaded = true;
          location.reload();
        }
      });
      navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then((reg) => {
        reg.update().catch(() => {});
      }).catch((err) => {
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
    checkIncomingShareHash();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
