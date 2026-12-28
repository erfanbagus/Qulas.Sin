/* AQULAS Flow Studio Extension Engine
 * - 1:1 Port Editor coordinate parity with Tab Canvas
 * - Rich State (JSON) typed editor (no [object Object])
 * - SVG Icon upload + 24x24 normalization + PNG-to-SVG vector tracer
 * - Spacious Component Editor + one-by-one AI Manage List viewer/editor
 * - Server-side Gemini AI Component & Flow generation
 * - Official Component Tour Recorder + Ghost Cursor + Web Speech TTS Player
 * - React Bridge (Auth + Firestore Marketplace)
 */
(function () {
  'use strict';

  // Ensure safe component container resolver always exists even if qulas.html is cached/older
  if (typeof window.__qsResolveCmp !== 'function') {
    window.__qsResolveCmp = function (el, scopeObj, ctx) {
      try {
        if (el && typeof el.closest === 'function') {
          const found = el.closest('.cmp-ctr');
          if (found) return found;
        }
      } catch (e) {}
      if (scopeObj && scopeObj.element) return scopeObj.element;
      if (ctx && ctx.element) return ctx.element;
      return null;
    };
  }

  const QulasExt = {
    version: '2.0',
    activeUser: null,
    stagingIndex: -1,
    stagingViewMode: 'edit', // 'edit' | 'view'
    stagingStatus: {}, // qsKey -> 'pending' | 'edited' | 'ai_updated' | 'saved'
    stagingSelected: [], // array of qsKey strings
    aiUpdateContext: null, // { scope: 'single'|'selected'|'all'|'editor', targetKeys: [], singleKey: null, preserveStructure: true }
    stateEditorMode: 'visual', // 'visual' | 'raw'
    portSnapGrid: true,
    aiMode: 'component', // 'component' | 'flow' | 'update'
    AI_LOG_RETENTION_MS: 3 * 24 * 60 * 60 * 1000,
    AI_LOG_MAX_ENTRIES: 200,
    _aiLogPruneTimer: null,
    _aiLogModalFilter: 'all',
    _aiLogModalQuery: '',
    _aiLogClearConfirm: false,
    lastPngDataUrl: null,
    lastPngMode: 'trace', // 'trace' | 'embed'
    lastPngThreshold: 140,
    lastPngInvert: false,
    _autoSaveTimer: null,
    _lastWorkspaceHash: '',
    _isRestoringWorkspace: false,

    // Tour Recorder State
    tour: {
      isRecording: false,
      isPlaying: false,
      isPaused: false,
      targetCompId: null,
      targetCompName: '',
      title: 'Panduan Resmi',
      language: 'id-ID',
      description: '',
      steps: [],
      recordedNodeMap: {}, // realNodeId -> logicalRef
      demoTabId: null,
      playIndex: 0,
      playTimer: null,
      playSpeed: 1,
      muted: false,
      playNodeMap: {}, // logicalRef -> liveNodeId
      currentDraft: { title: '', language: 'id-ID', description: '', steps: [] },
    },

    // --- UTILITIES ---
    toast(msg, type = 'info', duration = 3200) {
      let stack = document.getElementById('qs-toast-stack');
      if (!stack) {
        stack = document.createElement('div');
        stack.id = 'qs-toast-stack';
        document.body.appendChild(stack);
      }
      const el = document.createElement('div');
      el.className = `qs-toast ${type}`;
      el.textContent = msg;
      stack.appendChild(el);
      setTimeout(() => {
        el.style.opacity = '0';
        el.style.transition = 'opacity 0.2s ease';
        setTimeout(() => el.remove(), 220);
      }, duration);
    },

    escapeHtml(str) {
      return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    },

    safeFormat(val) {
      if (val === null) return 'null';
      if (val === undefined) return 'undefined';
      if (typeof val === 'object') {
        try {
          return JSON.stringify(val, null, 2);
        } catch (e) {
          return String(val);
        }
      }
      return String(val);
    },

    inferType(v) {
      if (v === null) return 'null';
      if (Array.isArray(v)) return 'array';
      if (typeof v === 'boolean') return 'boolean';
      if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
      if (typeof v === 'object') return 'json';
      if (typeof v === 'string') {
        if (/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v.trim())) return 'color';
        if (/^\d{4}-\d{2}-\d{2}$/.test(v.trim())) return 'date';
        if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v.trim())) return 'datetime';
        if (/^https?:\/\/\S+$/i.test(v.trim())) return 'url';
        if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim())) return 'email';
        if (/^\/.+\/[gimsuy]*$/.test(v.trim())) return 'regex';
        if (v.includes('\n')) return 'multiline';
        return 'string';
      }
      return 'string';
    },

    // --- SVG SANITIZATION & 24x24 NORMALIZER ---
    sanitizeSvgElement(docEl) {
      const blocked = docEl.querySelectorAll('script, foreignObject, iframe, object, embed, link');
      blocked.forEach((n) => n.remove());
      const all = docEl.querySelectorAll('*');
      [docEl, ...all].forEach((el) => {
        Array.from(el.attributes || []).forEach((attr) => {
          const name = attr.name.toLowerCase();
          if (name.startsWith('on')) el.removeAttribute(attr.name);
          if ((name === 'href' || name === 'xlink:href') && /^\s*javascript:/i.test(attr.value)) {
            el.removeAttribute(attr.name);
          }
        });
      });
    },

    normalizeSvgTo24(svgString) {
      const fallback = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="12" cy="12" r="3"/></svg>`;
      if (!svgString || !String(svgString).trim()) {
        return { svg: fallback, originalSize: 'empty', normalized: true, valid: true };
      }
      try {
        const parser = new DOMParser();
        const doc = parser.parseFromString(String(svgString).trim(), 'image/svg+xml');
        const parseErr = doc.querySelector('parsererror');
        const svgEl = doc.querySelector('svg');
        if (parseErr || !svgEl) {
          return { svg: String(svgString).trim(), originalSize: 'invalid', normalized: false, valid: false };
        }
        this.sanitizeSvgElement(svgEl);

        const origW = parseFloat(svgEl.getAttribute('width')) || null;
        const origH = parseFloat(svgEl.getAttribute('height')) || null;
        const origVb = svgEl.getAttribute('viewBox');
        let vbX = 0, vbY = 0, vbW = origW || 24, vbH = origH || 24;
        if (origVb) {
          const parts = origVb.trim().split(/[\s,]+/).map(Number);
          if (parts.length === 4 && parts.every((n) => !Number.isNaN(n)) && parts[2] > 0 && parts[3] > 0) {
            [vbX, vbY, vbW, vbH] = parts;
          }
        }
        const originalSize = `${origW ?? Math.round(vbW)}×${origH ?? Math.round(vbH)}`;
        const already24 = origW === 24 && origH === 24 && vbW === vbH;

        // Preserve aspect ratio inside a square viewBox centered cleanly
        let finalVb = `${vbX} ${vbY} ${vbW} ${vbH}`;
        if (vbW !== vbH) {
          const maxDim = Math.max(vbW, vbH);
          const padX = (maxDim - vbW) / 2;
          const padY = (maxDim - vbH) / 2;
          finalVb = `${vbX - padX} ${vbY - padY} ${maxDim} ${maxDim}`;
        }

        if (!svgEl.getAttribute('xmlns')) svgEl.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
        svgEl.setAttribute('width', '24');
        svgEl.setAttribute('height', '24');
        svgEl.setAttribute('viewBox', finalVb);
        svgEl.setAttribute('preserveAspectRatio', 'xMidYMid meet');

        const serializer = new XMLSerializer();
        return {
          svg: serializer.serializeToString(svgEl),
          originalSize,
          normalized: !already24,
          valid: true,
        };
      } catch (e) {
        return { svg: String(svgString).trim(), originalSize: 'error', normalized: false, valid: false };
      }
    },

    rasterToSvg24(dataUrl, opts = {}) {
      const mode = opts.mode || 'trace';
      const threshold = typeof opts.threshold === 'number' ? opts.threshold : 140;
      const invert = Boolean(opts.invert);

      return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
          const size = 24;
          const canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext('2d');
          ctx.clearRect(0, 0, size, size);

          // Fit image preserving aspect ratio inside 24x24
          const scale = Math.min(size / img.width, size / img.height);
          const drawW = img.width * scale;
          const drawH = img.height * scale;
          const dx = (size - drawW) / 2;
          const dy = (size - drawH) / 2;
          ctx.drawImage(img, dx, dy, drawW, drawH);

          if (mode === 'embed') {
            const resizedDataUrl = canvas.toDataURL('image/png');
            resolve(`<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><image href="${resizedDataUrl}" x="0" y="0" width="24" height="24" /></svg>`);
            return;
          }

          // Vector Trace (horizontal run-length SVG path on 24x24 grid)
          const imageData = ctx.getImageData(0, 0, size, size).data;
          const pathParts = [];
          for (let y = 0; y < size; y++) {
            let runStart = -1;
            for (let x = 0; x <= size; x++) {
              let on = false;
              if (x < size) {
                const i = (y * size + x) * 4;
                const r = imageData[i];
                const g = imageData[i + 1];
                const b = imageData[i + 2];
                const a = imageData[i + 3];
                if (a > 40) {
                  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
                  on = invert ? lum > threshold : lum < threshold;
                }
              }
              if (on && runStart === -1) {
                runStart = x;
              } else if (!on && runStart !== -1) {
                const runLen = x - runStart;
                pathParts.push(`M${runStart} ${y}h${runLen}v1h-${runLen}z`);
                runStart = -1;
              }
            }
          }
          if (pathParts.length === 0) {
            const resizedDataUrl = canvas.toDataURL('image/png');
            resolve(`<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><image href="${resizedDataUrl}" x="0" y="0" width="24" height="24" /></svg>`);
            return;
          }
          resolve(`<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="${pathParts.join('')}"/></svg>`);
        };
        img.onerror = () => reject(new Error('Gagal membaca file gambar.'));
        img.src = dataUrl;
      });
    },

    updateIconPreview() {
      const ta = document.getElementById('ce-inp-icon');
      const p24 = document.getElementById('qs-icon-preview-24');
      const p48 = document.getElementById('qs-icon-preview-48');
      const badge = document.getElementById('qs-icon-dim-badge');
      if (!ta || !p24 || !p48 || !badge) return;
      const info = this.normalizeSvgTo24(ta.value);
      if (!info.valid) {
        p24.innerHTML = '<span class="text-[9px] text-red-500">!</span>';
        p48.innerHTML = '<span class="text-xs text-red-500">SVG?</span>';
        badge.textContent = 'Invalid SVG';
        badge.className = 'text-[11px] font-mono text-red-500 font-semibold';
        return;
      }
      p24.innerHTML = info.svg;
      const large = info.svg.replace(/width="24"/g, 'width="44"').replace(/height="24"/g, 'height="44"');
      p48.innerHTML = large;
      if (!info.normalized && info.originalSize === '24×24') {
        badge.textContent = '24×24 OK';
        badge.className = 'text-[11px] font-mono text-emerald-600 font-semibold';
      } else {
        badge.textContent = `Asli: ${info.originalSize} → 24×24`;
        badge.className = 'text-[11px] font-mono text-amber-600 font-semibold';
      }
    },

    normalizeCurrentIcon() {
      const ta = document.getElementById('ce-inp-icon');
      if (!ta) return;
      const info = this.normalizeSvgTo24(ta.value);
      if (!info.valid) {
        this.toast('Format SVG tidak valid.', 'error');
        return;
      }
      ta.value = info.svg;
      this.updateIconPreview();
      this.toast('Icon SVG berhasil disesuaikan ke 24×24.', 'success');
    },

    async handleIconFileUpload(input) {
      const file = input.files && input.files[0];
      if (!file) return;
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      const pngControls = document.getElementById('qs-png-convert-panel');

      if (ext === 'svg' || file.type === 'image/svg+xml') {
        this.lastPngDataUrl = null;
        if (pngControls) pngControls.classList.add('hidden');
        const text = await file.text();
        const info = this.normalizeSvgTo24(text);
        if (!info.valid) {
          this.toast('File SVG tidak valid atau rusak.', 'error');
          return;
        }
        document.getElementById('ce-inp-icon').value = info.svg;
        this.updateIconPreview();
        this.toast(
          info.normalized
            ? `SVG (${info.originalSize}) otomatis dinormalisasi ke 24×24.`
            : 'SVG 24×24 berhasil dimuat.',
          'success'
        );
      } else if (['png', 'jpg', 'jpeg', 'webp'].includes(ext) || file.type.startsWith('image/')) {
        const reader = new FileReader();
        reader.onload = async (ev) => {
          this.lastPngDataUrl = ev.target.result;
          if (pngControls) pngControls.classList.remove('hidden');
          await this.reconvertLastPng();
          this.toast('Gambar berhasil dikonversi ke SVG 24×24.', 'success');
        };
        reader.readAsDataURL(file);
      } else {
        this.toast('Gunakan file .svg, .png, .jpg, atau .webp.', 'error');
      }
      input.value = '';
    },

    async reconvertLastPng() {
      if (!this.lastPngDataUrl) return;
      const modeSel = document.getElementById('qs-png-mode');
      const threshEl = document.getElementById('qs-png-threshold');
      const invEl = document.getElementById('qs-png-invert');
      const threshLabel = document.getElementById('qs-png-thresh-val');
      const traceOpts = document.getElementById('qs-png-trace-opts');

      this.lastPngMode = modeSel ? modeSel.value : 'trace';
      this.lastPngThreshold = threshEl ? Number(threshEl.value) : 140;
      this.lastPngInvert = invEl ? invEl.checked : false;
      if (threshLabel) threshLabel.textContent = String(this.lastPngThreshold);
      if (traceOpts) traceOpts.classList.toggle('hidden', this.lastPngMode !== 'trace');

      const svg = await this.rasterToSvg24(this.lastPngDataUrl, {
        mode: this.lastPngMode,
        threshold: this.lastPngThreshold,
        invert: this.lastPngInvert,
      });
      const ta = document.getElementById('ce-inp-icon');
      if (ta) ta.value = svg;
      this.updateIconPreview();
    },

    // --- 1:1 PORT EDITOR (PATCHES OFFSET BUG) ---
    installExactPortEditor(mip, state) {
      mip.global.addPort = () => {
        const idx = state.data.ports.length;
        state.data.ports.push({
          x: 0,
          y: idx * 24,
          type: 'in',
          portId: `port-${idx}`,
          className: 'bg-sky-500',
        });
        mip.global.renderPortsEditor();
      };

      mip.global.updatePortField = (index, field, val) => {
        const p = state.data.ports[index];
        if (!p) return;
        if (field === 'x' || field === 'y') {
          p[field] = Math.round(Number(val) || 0);
        } else if (field === 'type') {
          p.type = val;
          p.className = val === 'in' ? 'bg-sky-500' : 'bg-emerald-500';
        } else {
          p[field] = val;
        }
        mip.global.renderPortsEditor();
      };

      mip.global.updatePortType = (index, val) => mip.global.updatePortField(index, 'type', val);
      mip.global.updatePortCoord = (index, axis, val) => mip.global.updatePortField(index, axis, val);
      mip.global.deletePort = (index) => {
        state.data.ports.splice(index, 1);
        mip.global.renderPortsEditor();
      };

      mip.global.renderPortsEditor = () => {
        const container = document.getElementById('ce-ports-container');
        if (!container) return;
        container.innerHTML = '';

        // Header toolbar inside canvas preview
        const helperBar = document.createElement('div');
        helperBar.className = 'absolute top-3 left-3 right-3 flex items-center justify-between gap-2 z-40 pointer-events-none';
        helperBar.innerHTML = `
          <div class="pointer-events-auto flex items-center gap-3 px-3 py-1.5 rounded-lg bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-700 text-[11px] text-slate-600 dark:text-slate-300 shadow-sm">
            <span class="font-semibold text-slate-800 dark:text-slate-100">Origin 1:1 = Tab Canvas</span>
            <span class="text-slate-300 dark:text-slate-600">|</span>
            <span class="inline-flex items-center gap-1"><span class="w-2.5 h-2.5 rounded-full bg-sky-500 inline-block"></span> In</span>
            <span class="inline-flex items-center gap-1"><span class="w-2.5 h-2.5 rounded-full bg-emerald-500 inline-block"></span> Out</span>
            <span class="text-slate-300 dark:text-slate-600">|</span>
            <span id="qs-port-live-coord" class="font-mono tabular-nums text-sky-600 dark:text-sky-400">Drag titik port untuk geser</span>
          </div>
          <label class="pointer-events-auto inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-700 text-[11px] font-medium cursor-pointer shadow-sm">
            <input type="checkbox" ${QulasExt.portSnapGrid ? 'checked' : ''} onchange="QulasExt.portSnapGrid = this.checked" class="accent-sky-600">
            Snap 4px
          </label>
        `;
        container.appendChild(helperBar);

        const styleTag = document.createElement('style');
        styleTag.textContent = state.data.style || '';
        container.appendChild(styleTag);

        // SINGLE SHARED STAGE mirroring exact DOM hierarchy of tab canvas `nodeContent`!
        const stage = document.createElement('div');
        stage.id = 'ce-ports-stage';
        stage.className = 'node-content relative group';
        stage.style.position = 'absolute';
        stage.style.left = '140px';
        stage.style.top = '120px';
        stage.style.width = 'max-content';
        stage.style.height = 'max-content';
        stage.innerHTML = state.data.template || '';

        const originCross = document.createElement('div');
        originCross.className = 'qs-origin-cross';
        originCross.title = 'Titik Origin (0, 0)';
        stage.appendChild(originCross);

        const liveCoord = () => document.getElementById('qs-port-live-coord');

        (state.data.ports || []).forEach((port, index) => {
          const px = Math.round(Number(port.x) || 0);
          const py = Math.round(Number(port.y) || 0);
          const pid = port.portId || `port-${index}`;
          const point = document.createElement('div');
          point.className = `qs-port-dot ${port.type === 'out' ? 'qs-port-out' : 'qs-port-in'}`;
          point.style.left = `${px}px`;
          point.style.top = `${py}px`;
          point.title = `#${index} ${pid} (${port.type}) [${px}, ${py}]`;
          point.innerHTML = `<span class="qs-port-badge">${index}:${port.type}</span>`;

          point.addEventListener('mousedown', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const stageRect = stage.getBoundingClientRect();
            const grabOffsetX = e.clientX - point.getBoundingClientRect().left;
            const grabOffsetY = e.clientY - point.getBoundingClientRect().top;

            const handleMove = (ev) => {
              let rawX = ev.clientX - stageRect.left - grabOffsetX;
              let rawY = ev.clientY - stageRect.top - grabOffsetY;
              if (QulasExt.portSnapGrid) {
                rawX = Math.round(rawX / 4) * 4;
                rawY = Math.round(rawY / 4) * 4;
              } else {
                rawX = Math.round(rawX);
                rawY = Math.round(rawY);
              }
              point.style.left = `${rawX}px`;
              point.style.top = `${rawY}px`;
              port.x = rawX;
              port.y = rawY;
              const ix = document.getElementById(`port-val-x-${index}`);
              const iy = document.getElementById(`port-val-y-${index}`);
              if (ix) ix.value = String(rawX);
              if (iy) iy.value = String(rawY);
              const lc = liveCoord();
              if (lc) lc.textContent = `${pid}: (${rawX}, ${rawY})`;
            };

            const handleUp = () => {
              document.removeEventListener('mousemove', handleMove);
              document.removeEventListener('mouseup', handleUp);
            };
            document.addEventListener('mousemove', handleMove);
            document.addEventListener('mouseup', handleUp);
          });

          stage.appendChild(point);
        });

        container.appendChild(stage);

        // Render port inspector list
        const listContainer = document.getElementById('ce-ports-list');
        if (!listContainer) return;
        listContainer.innerHTML = '';
        if (!state.data.ports || state.data.ports.length === 0) {
          listContainer.innerHTML = `<div class="text-xs text-slate-400 text-center py-6">Belum ada port. Klik <strong>+ Add</strong> untuk menambah titik koneksi.</div>`;
          return;
        }
        state.data.ports.forEach((port, index) => {
          const px = Math.round(Number(port.x) || 0);
          const py = Math.round(Number(port.y) || 0);
          const pid = port.portId || `port-${index}`;
          const row = document.createElement('div');
          row.className = 'mb-2.5 p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 space-y-2';
          row.innerHTML = `
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-1.5 min-w-0">
                <span class="w-2.5 h-2.5 rounded-full shrink-0 ${port.type === 'out' ? 'bg-emerald-500' : 'bg-sky-500'}"></span>
                <input type="text" value="${QulasExt.escapeHtml(pid)}" onchange="mip4U.global.updatePortField(${index}, 'portId', this.value)"
                  class="text-[11px] font-mono font-semibold bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded px-1.5 py-0.5 w-24" title="Port ID">
              </div>
              <button onclick="mip4U.global.deletePort(${index})" class="text-slate-400 hover:text-red-500 text-xs px-1" title="Hapus Port">✕</button>
            </div>
            <div class="grid grid-cols-3 gap-1.5">
              <select onchange="mip4U.global.updatePortType(${index}, this.value)" class="text-[11px] border border-slate-200 dark:border-slate-700 rounded px-1.5 py-1 bg-slate-50 dark:bg-slate-800">
                <option value="in" ${port.type === 'in' ? 'selected' : ''}>In</option>
                <option value="out" ${port.type === 'out' ? 'selected' : ''}>Out</option>
              </select>
              <label class="flex items-center gap-1 text-[10px] text-slate-500 font-mono">X<input id="port-val-x-${index}" type="number" class="w-full text-[11px] tabular-nums border border-slate-200 dark:border-slate-700 rounded px-1 py-1 bg-slate-50 dark:bg-slate-800" value="${px}" onchange="mip4U.global.updatePortCoord(${index}, 'x', this.value)"></label>
              <label class="flex items-center gap-1 text-[10px] text-slate-500 font-mono">Y<input id="port-val-y-${index}" type="number" class="w-full text-[11px] tabular-nums border border-slate-200 dark:border-slate-700 rounded px-1 py-1 bg-slate-50 dark:bg-slate-800" value="${py}" onchange="mip4U.global.updatePortCoord(${index}, 'y', this.value)"></label>
            </div>
          `;
          listContainer.appendChild(row);
        });
      };
    },

    // --- RICH STATE (JSON) EDITOR (NO [object Object]) ---
    installRichStateEditor(mip, state) {
      const coerceValueByType = (type, rawVal) => {
        if (type === 'null') return null;
        if (type === 'boolean') return rawVal === true || String(rawVal) === 'true';
        if (type === 'integer') return parseInt(rawVal, 10) || 0;
        if (type === 'number') return Number(rawVal) || 0;
        if (type === 'json') {
          if (rawVal && typeof rawVal === 'object' && !Array.isArray(rawVal)) return rawVal;
          try {
            const parsed = JSON.parse(String(rawVal || '{}'));
            return parsed && typeof parsed === 'object' ? parsed : {};
          } catch (e) {
            return rawVal;
          }
        }
        if (type === 'array') {
          if (Array.isArray(rawVal)) return rawVal;
          try {
            const parsed = JSON.parse(String(rawVal || '[]'));
            return Array.isArray(parsed) ? parsed : [parsed];
          } catch (e) {
            return rawVal;
          }
        }
        return String(rawVal ?? '');
      };

      const defaultValueForType = (type) => {
        switch (type) {
          case 'null': return null;
          case 'boolean': return false;
          case 'integer': return 0;
          case 'number': return 0.0;
          case 'color': return '#0284c7';
          case 'date': return new Date().toISOString().slice(0, 10);
          case 'datetime': return new Date().toISOString().slice(0, 16);
          case 'url': return 'https://';
          case 'email': return 'user@example.com';
          case 'regex': return '/^.+$/i';
          case 'array': return ['item 1', 'item 2'];
          case 'json': return { key: 'value', enabled: true };
          case 'multiline': return 'Baris 1\nBaris 2';
          default: return '';
        }
      };

      mip.global.syncDataToState = () => {
        try {
          const obj = JSON.parse(state.data.initialState || '{}');
          state.uiStateItems = Object.entries(obj).map(([k, v]) => {
            const t = QulasExt.inferType(v);
            return {
              key: k,
              type: t,
              value: t === 'json' || t === 'array' ? JSON.parse(JSON.stringify(v)) : v,
              rawText: t === 'json' || t === 'array' ? JSON.stringify(v, null, 2) : undefined,
              invalid: false,
            };
          });
        } catch (e) {
          state.uiStateItems = [];
        }
      };

      mip.global.syncStateToData = () => {
        if (QulasExt.stateEditorMode === 'raw') {
          const rawArea = document.getElementById('qs-state-raw-json');
          if (rawArea) {
            try {
              const parsed = JSON.parse(rawArea.value || '{}');
              state.data.initialState = JSON.stringify(parsed, null, 2);
              mip.global.syncDataToState();
            } catch (e) {
              // Keep raw text as-is so user can fix it
              state.data.initialState = rawArea.value;
            }
            return;
          }
        }
        const obj = {};
        state.uiStateItems.forEach((item) => {
          if (!item.key) return;
          if (item.type === 'json' || item.type === 'array') {
            if (typeof item.rawText === 'string') {
              try {
                obj[item.key] = JSON.parse(item.rawText);
              } catch (e) {
                obj[item.key] = item.value;
              }
            } else {
              obj[item.key] = item.value;
            }
          } else {
            obj[item.key] = coerceValueByType(item.type, item.value);
          }
        });
        state.data.initialState = JSON.stringify(obj, null, 2);
      };

      mip.global.addStateItem = () => {
        if (QulasExt.stateEditorMode === 'raw') {
          mip.global.syncStateToData();
          QulasExt.stateEditorMode = 'visual';
        }
        state.uiStateItems.push({
          key: `prop_${state.uiStateItems.length + 1}`,
          type: 'string',
          value: '',
          invalid: false,
        });
        mip.global.renderStateList();
      };

      mip.global.deleteStateItem = (index) => {
        state.uiStateItems.splice(index, 1);
        mip.global.renderStateList();
      };

      mip.global.updateStateItem = (index, field, val) => {
        const item = state.uiStateItems[index];
        if (!item) return;
        if (field === 'type') {
          item.type = val;
          item.value = defaultValueForType(val);
          item.rawText = val === 'json' || val === 'array' ? JSON.stringify(item.value, null, 2) : undefined;
          item.invalid = false;
          mip.global.renderStateList();
          return;
        }
        if (field === 'key') {
          item.key = val;
          return;
        }
        if (item.type === 'json' || item.type === 'array') {
          item.rawText = val;
          try {
            const parsed = JSON.parse(val);
            if (item.type === 'array' && !Array.isArray(parsed)) throw new Error('Must be JSON array');
            if (item.type === 'json' && (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))) {
              throw new Error('Must be JSON object');
            }
            item.value = parsed;
            item.invalid = false;
          } catch (e) {
            item.invalid = true;
          }
          const badge = document.getElementById(`qs-json-badge-${index}`);
          if (badge) {
            badge.textContent = item.invalid ? `Invalid ${item.type.toUpperCase()}` : 'Valid JSON';
            badge.className = item.invalid
              ? 'text-[10px] font-mono text-red-500 font-semibold'
              : 'text-[10px] font-mono text-emerald-600 font-semibold';
          }
          return;
        }
        if (item.type === 'regex') {
          item.value = val;
          let valid = true;
          try {
            const m = String(val).match(/^\/(.*)\/([gimsuy]*)$/);
            if (m) new RegExp(m[1], m[2]);
            else new RegExp(val);
          } catch (e) {
            valid = false;
          }
          item.invalid = !valid;
          const badge = document.getElementById(`qs-regex-badge-${index}`);
          if (badge) {
            badge.textContent = valid ? 'Valid Regex' : 'Invalid Regex';
            badge.className = valid ? 'text-[10px] font-mono text-emerald-600' : 'text-[10px] font-mono text-red-500';
          }
          return;
        }
        item.value = coerceValueByType(item.type, val);
      };

      QulasExt.formatStateJsonItem = (index) => {
        const item = state.uiStateItems[index];
        if (!item) return;
        try {
          const parsed = JSON.parse(item.rawText ?? JSON.stringify(item.value));
          item.value = parsed;
          item.rawText = JSON.stringify(parsed, null, 2);
          item.invalid = false;
          mip.global.renderStateList();
        } catch (e) {
          QulasExt.toast('Tidak bisa memformat: sintaks JSON belum valid.', 'error');
        }
      };

      QulasExt.toggleStateEditorMode = (mode) => {
        mip.global.syncStateToData();
        QulasExt.stateEditorMode = mode;
        mip.global.renderStateList();
      };

      mip.global.renderStateList = () => {
        const container = document.getElementById('ce-state-list');
        if (!container) return;

        // Ensure mode switcher sits cleanly in header
        const header = container.previousElementSibling;
        if (header && !document.getElementById('qs-state-mode-toggle')) {
          const toggle = document.createElement('div');
          toggle.id = 'qs-state-mode-toggle';
          toggle.className = 'flex items-center gap-1 p-0.5 bg-slate-200/70 dark:bg-slate-800 rounded-lg mr-2';
          toggle.innerHTML = `
            <button type="button" onclick="QulasExt.toggleStateEditorMode('visual')" id="qs-btn-state-visual" class="px-2.5 py-1 text-[11px] font-semibold rounded-md">Visual</button>
            <button type="button" onclick="QulasExt.toggleStateEditorMode('raw')" id="qs-btn-state-raw" class="px-2.5 py-1 text-[11px] font-semibold rounded-md">Raw JSON</button>
          `;
          const addBtn = header.querySelector('button');
          if (addBtn) {
            const rightWrap = document.createElement('div');
            rightWrap.className = 'flex items-center';
            addBtn.parentNode.insertBefore(rightWrap, addBtn);
            rightWrap.appendChild(toggle);
            rightWrap.appendChild(addBtn);
          }
        }

        const btnV = document.getElementById('qs-btn-state-visual');
        const btnR = document.getElementById('qs-btn-state-raw');
        if (btnV && btnR) {
          const activeCls = 'px-2.5 py-1 text-[11px] font-semibold rounded-md bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm';
          const idleCls = 'px-2.5 py-1 text-[11px] font-semibold rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-white';
          btnV.className = QulasExt.stateEditorMode === 'visual' ? activeCls : idleCls;
          btnR.className = QulasExt.stateEditorMode === 'raw' ? activeCls : idleCls;
        }

        if (QulasExt.stateEditorMode === 'raw') {
          let pretty = state.data.initialState || '{}';
          try {
            pretty = JSON.stringify(JSON.parse(pretty), null, 2);
          } catch (e) {}
          container.innerHTML = `
            <div class="h-full flex flex-col gap-2">
              <div class="flex items-center justify-between text-xs">
                <span class="text-slate-500 dark:text-slate-400">Edit seluruh initial state dalam format JSON lengkap.</span>
                <span id="qs-raw-json-status" class="font-mono font-semibold text-emerald-600">Valid JSON</span>
              </div>
              <textarea id="qs-state-raw-json" spellcheck="false"
                class="flex-1 w-full font-mono text-xs p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-sky-500 resize-none leading-relaxed">${QulasExt.escapeHtml(pretty)}</textarea>
            </div>
          `;
          const rawArea = document.getElementById('qs-state-raw-json');
          const statusEl = document.getElementById('qs-raw-json-status');
          if (rawArea && statusEl) {
            rawArea.addEventListener('input', () => {
              try {
                const p = JSON.parse(rawArea.value);
                state.data.initialState = JSON.stringify(p, null, 2);
                statusEl.textContent = 'Valid JSON';
                statusEl.className = 'font-mono font-semibold text-emerald-600';
              } catch (err) {
                statusEl.textContent = 'Invalid: ' + err.message.slice(0, 40);
                statusEl.className = 'font-mono font-semibold text-red-500';
              }
            });
          }
          return;
        }

        container.innerHTML = '';
        if (!state.uiStateItems || state.uiStateItems.length === 0) {
          container.innerHTML = `<div class="text-sm text-slate-400 text-center py-12">Belum ada properti state. Klik <strong>+ Add Item</strong> atau beralih ke <strong>Raw JSON</strong>.</div>`;
          return;
        }

        const types = [
          ['string', 'String'],
          ['multiline', 'Multiline'],
          ['number', 'Number'],
          ['integer', 'Integer'],
          ['boolean', 'Boolean'],
          ['null', 'Null'],
          ['color', 'Color'],
          ['date', 'Date'],
          ['datetime', 'DateTime'],
          ['url', 'URL'],
          ['email', 'Email'],
          ['regex', 'Regex'],
          ['array', 'Array'],
          ['json', 'JSON Object'],
        ];

        state.uiStateItems.forEach((item, index) => {
          const row = document.createElement('div');
          row.className = 'mb-3 p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/70 flex flex-col gap-2';

          const typeOptions = types
            .map(([val, label]) => `<option value="${val}" ${item.type === val ? 'selected' : ''}>${label}</option>`)
            .join('');

          let valueControl = '';
          if (item.type === 'boolean') {
            const isTrue = item.value === true || String(item.value) === 'true';
            valueControl = `
              <select onchange="mip4U.global.updateStateItem(${index}, 'value', this.value)"
                class="w-full text-xs border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 bg-white dark:bg-slate-800 font-mono">
                <option value="true" ${isTrue ? 'selected' : ''}>true</option>
                <option value="false" ${!isTrue ? 'selected' : ''}>false</option>
              </select>`;
          } else if (item.type === 'null') {
            valueControl = `<div class="w-full text-xs font-mono px-3 py-2 rounded-lg bg-slate-200/70 dark:bg-slate-800 text-slate-500">null (kosong)</div>`;
          } else if (item.type === 'color') {
            const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(String(item.value || '')) ? item.value : '#0284c7';
            valueControl = `
              <div class="flex items-center gap-2">
                <input type="color" value="${hex}" oninput="mip4U.global.updateStateItem(${index}, 'value', this.value); this.nextElementSibling.value = this.value;" class="w-10 h-9 p-0 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer bg-transparent">
                <input type="text" value="${QulasExt.escapeHtml(hex)}" onchange="mip4U.global.updateStateItem(${index}, 'value', this.value)" class="flex-1 text-xs font-mono border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 bg-white dark:bg-slate-800">
              </div>`;
          } else if (item.type === 'number') {
            valueControl = `<input type="number" step="any" value="${QulasExt.escapeHtml(item.value)}" onchange="mip4U.global.updateStateItem(${index}, 'value', this.value)" class="w-full text-xs font-mono tabular-nums border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 bg-white dark:bg-slate-800">`;
          } else if (item.type === 'integer') {
            valueControl = `<input type="number" step="1" value="${QulasExt.escapeHtml(item.value)}" onchange="mip4U.global.updateStateItem(${index}, 'value', this.value)" class="w-full text-xs font-mono tabular-nums border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 bg-white dark:bg-slate-800">`;
          } else if (item.type === 'date') {
            valueControl = `<input type="date" value="${QulasExt.escapeHtml(item.value)}" onchange="mip4U.global.updateStateItem(${index}, 'value', this.value)" class="w-full text-xs font-mono border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 bg-white dark:bg-slate-800">`;
          } else if (item.type === 'datetime') {
            valueControl = `<input type="datetime-local" value="${QulasExt.escapeHtml(String(item.value || '').slice(0, 16))}" onchange="mip4U.global.updateStateItem(${index}, 'value', this.value)" class="w-full text-xs font-mono border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 bg-white dark:bg-slate-800">`;
          } else if (item.type === 'url') {
            valueControl = `
              <div class="flex items-center gap-2">
                <input type="url" value="${QulasExt.escapeHtml(item.value)}" placeholder="https://example.com" onchange="mip4U.global.updateStateItem(${index}, 'value', this.value)" class="flex-1 text-xs font-mono border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 bg-white dark:bg-slate-800">
                <a href="${QulasExt.escapeHtml(item.value)}" target="_blank" rel="noopener noreferrer" class="px-2.5 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800">Buka</a>
              </div>`;
          } else if (item.type === 'email') {
            valueControl = `<input type="email" value="${QulasExt.escapeHtml(item.value)}" placeholder="nama@domain.com" onchange="mip4U.global.updateStateItem(${index}, 'value', this.value)" class="w-full text-xs font-mono border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 bg-white dark:bg-slate-800">`;
          } else if (item.type === 'regex') {
            valueControl = `
              <div class="flex flex-col gap-1">
                <input type="text" value="${QulasExt.escapeHtml(item.value)}" placeholder="/pattern/gi" oninput="mip4U.global.updateStateItem(${index}, 'value', this.value)" class="w-full text-xs font-mono border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 bg-white dark:bg-slate-800">
                <span id="qs-regex-badge-${index}" class="text-[10px] font-mono ${item.invalid ? 'text-red-500' : 'text-emerald-600'}">${item.invalid ? 'Invalid Regex' : 'Valid Regex'}</span>
              </div>`;
          } else if (item.type === 'multiline') {
            valueControl = `<textarea rows="3" oninput="mip4U.global.updateStateItem(${index}, 'value', this.value)" class="w-full text-xs border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 bg-white dark:bg-slate-800 resize-y">${QulasExt.escapeHtml(item.value)}</textarea>`;
          } else if (item.type === 'json' || item.type === 'array') {
            const jsonStr = typeof item.rawText === 'string' ? item.rawText : QulasExt.safeFormat(item.value);
            const countLabel = item.type === 'array' && Array.isArray(item.value)
              ? `${item.value.length} item`
              : item.type === 'json' && item.value && typeof item.value === 'object'
              ? `${Object.keys(item.value).length} field`
              : '';
            valueControl = `
              <div class="flex flex-col gap-1.5">
                <div class="flex items-center justify-between">
                  <span id="qs-json-badge-${index}" class="text-[10px] font-mono font-semibold ${item.invalid ? 'text-red-500' : 'text-emerald-600'}">${item.invalid ? 'Invalid JSON' : 'Valid JSON'}${countLabel ? ' · ' + countLabel : ''}</span>
                  <button type="button" onclick="QulasExt.formatStateJsonItem(${index})" class="text-[10px] font-semibold text-sky-600 hover:underline">Format Rapi</button>
                </div>
                <textarea rows="5" spellcheck="false" oninput="mip4U.global.updateStateItem(${index}, 'value', this.value)"
                  class="w-full text-xs font-mono leading-relaxed border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-100 resize-y">${QulasExt.escapeHtml(jsonStr)}</textarea>
              </div>`;
          } else {
            valueControl = `<input type="text" value="${QulasExt.escapeHtml(QulasExt.safeFormat(item.value))}" onchange="mip4U.global.updateStateItem(${index}, 'value', this.value)" class="w-full text-xs border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 bg-white dark:bg-slate-800">`;
          }

          row.innerHTML = `
            <div class="flex items-center gap-2">
              <input type="text" value="${QulasExt.escapeHtml(item.key)}" placeholder="propertyKey" onchange="mip4U.global.updateStateItem(${index}, 'key', this.value)"
                class="flex-1 text-xs font-mono font-semibold border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-1.5 bg-white dark:bg-slate-800">
              <select onchange="mip4U.global.updateStateItem(${index}, 'type', this.value)"
                class="w-32 text-xs border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1.5 bg-white dark:bg-slate-800 font-medium">
                ${typeOptions}
              </select>
              <button type="button" onclick="mip4U.global.deleteStateItem(${index})" class="px-2 py-1.5 text-xs text-red-500 hover:bg-red-50 dark:hover:bg-red-950/40 rounded-lg">Hapus</button>
            </div>
            <div>${valueControl}</div>
          `;
          container.appendChild(row);
        });
      };
    },

    // --- SPACIOUS AI MANAGE LIST (VIEW / EDIT ONE BY ONE) ---
    installStagingManager(mip, state) {
      const serializeRawComp = (rawComp) => {
        const dummyMip = {
          theme: mip4U.theme || { set: 'sky', mode: 'light' },
          global: { createUUID: () => 'TEMP' },
          createUUID: () => 'TEMP',
          emit: () => {},
        };
        let config = {};
        try {
          config = rawComp.init ? rawComp.init(dummyMip) : rawComp;
        } catch (e) {
          config = rawComp;
        }
        const scriptStr = {};
        if (config.script && typeof config.script === 'object') {
          Object.keys(config.script).forEach((k) => {
            scriptStr[k] = typeof config.script[k] === 'function' ? config.script[k].toString() : String(config.script[k]);
          });
        }
        if (!scriptStr.main) scriptStr.main = 'function(data, scope, portId) { return data; }';
        return {
          name: rawComp.name || 'AI Component',
          description: rawComp.description || '',
          icon: QulasExt.normalizeSvgTo24(rawComp.icon || '').svg,
          template: config.template || '<div class="p-3 bg-white border rounded-lg">Component</div>',
          style: config.style || '',
          ports: (config.ports || []).map((p, i) => ({
            ...p,
            x: Math.round(Number(p.x) || 0),
            y: Math.round(Number(p.y) || 0),
            type: p.type || 'in',
            portId: p.portId || `port-${i}`,
            className: p.className || (p.type === 'out' ? 'bg-emerald-500' : 'bg-sky-500'),
          })),
          state: config.state && typeof config.state === 'object' ? config.state : {},
          script: scriptStr,
          tour: config.tour || rawComp.tour || null,
        };
      };

      const ensureStagingKey = (rawComp) => {
        if (!rawComp || typeof rawComp !== 'object') return '';
        if (!rawComp._qsKey) {
          rawComp._qsKey = `stg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
        }
        if (!rawComp._rev) rawComp._rev = 1;
        return rawComp._qsKey;
      };
      QulasExt.ensureStagingKey = ensureStagingKey;
      QulasExt.serializeStagingComponent = serializeRawComp;

      const syncSelectedKeys = () => {
        const validSet = new Set(state.stagingList.map((c) => ensureStagingKey(c)));
        QulasExt.stagingSelected = (Array.isArray(QulasExt.stagingSelected) ? QulasExt.stagingSelected : []).filter((k) => validSet.has(k));
        return QulasExt.stagingSelected;
      };
      QulasExt.getSelectedStagingKeys = () => syncSelectedKeys();

      QulasExt.toggleStagingSelection = (key, checked) => {
        const cur = new Set(syncSelectedKeys());
        if (checked) cur.add(key);
        else cur.delete(key);
        QulasExt.stagingSelected = Array.from(cur);
        mip.global.renderStagingList();
      };

      QulasExt.toggleSelectAllStaging = (checked) => {
        if (checked) {
          QulasExt.stagingSelected = state.stagingList.map((c) => ensureStagingKey(c));
        } else {
          QulasExt.stagingSelected = [];
        }
        mip.global.renderStagingList();
      };

      QulasExt.deleteSelectedStaging = () => {
        const sel = new Set(syncSelectedKeys());
        if (sel.size === 0) return;
        const activeKey = QulasExt.stagingIndex >= 0 ? state.stagingList[QulasExt.stagingIndex]?._qsKey : null;
        state.stagingList = state.stagingList.filter((c) => !sel.has(ensureStagingKey(c)));
        sel.forEach((k) => { delete QulasExt.stagingStatus[k]; });
        QulasExt.stagingSelected = [];
        if (activeKey && sel.has(activeKey)) {
          QulasExt.stagingIndex = -1;
          QulasExt.renderStagingNavigator();
        } else if (activeKey) {
          QulasExt.stagingIndex = state.stagingList.findIndex((c) => c._qsKey === activeKey);
          QulasExt.renderStagingNavigator();
        }
        mip.global.renderStagingList();
        QulasExt.toast(`${sel.size} komponen dihapus dari Generated List.`, 'info');
      };

      QulasExt.syncActiveEditorIntoStaging = (silent = true) => {
        const idx = QulasExt.stagingIndex;
        if (idx < 0 || !state.stagingList[idx]) return false;
        const editorModal = document.getElementById('component-editor-modal');
        if (!editorModal || editorModal.classList.contains('hidden')) return false;
        if (state.monacoInstance && state.currentTab === 'editor') {
          const val = state.monacoInstance.getValue();
          if (state.editorLanguage === 'html') state.data.template = val;
          if (state.editorLanguage === 'css') state.data.style = val;
          if (state.editorLanguage === 'javascript') state.data.script[state.activeScript] = val;
        }
        if (state.currentTab === 'state') mip.global.syncStateToData();
        let parsedState = {};
        try {
          parsedState = JSON.parse(state.data.initialState || '{}');
        } catch (e) {
          if (!silent) QulasExt.toast('JSON di tab State belum valid.', 'error');
          return false;
        }
        const prev = state.stagingList[idx];
        const key = ensureStagingKey(prev);
        const normIcon = QulasExt.normalizeSvgTo24(document.getElementById('ce-inp-icon')?.value || state.data.icon || '').svg;
        state.stagingList[idx] = {
          ...prev,
          _qsKey: key,
          _rev: prev._rev || 1,
          id: state.data.id || prev.id,
          name: document.getElementById('ce-inp-name')?.value || prev.name || 'AI Component',
          description: prev.description || '',
          icon: normIcon,
          template: state.data.template,
          style: state.data.style,
          ports: JSON.parse(JSON.stringify(state.data.ports || [])),
          state: parsedState,
          script: JSON.parse(JSON.stringify(state.data.script || {})),
          tour: JSON.parse(JSON.stringify(QulasExt.tour.currentDraft || prev.tour || null)),
        };
        return true;
      };

      QulasExt.syncActiveEditorToLiveState = (silent = true) => {
        if (state.monacoInstance && state.currentTab === 'editor') {
          const val = state.monacoInstance.getValue();
          if (state.editorLanguage === 'html') state.data.template = val;
          if (state.editorLanguage === 'css') state.data.style = val;
          if (state.editorLanguage === 'javascript') state.data.script[state.activeScript] = val;
        }
        if (state.currentTab === 'state') mip.global.syncStateToData();
        let parsedState = {};
        try {
          parsedState = JSON.parse(state.data.initialState || '{}');
        } catch (e) {
          if (!silent) QulasExt.toast('JSON di tab State belum valid.', 'error');
          return null;
        }
        const normIcon = QulasExt.normalizeSvgTo24(document.getElementById('ce-inp-icon')?.value || state.data.icon || '').svg;
        return {
          id: state.data.id,
          name: document.getElementById('ce-inp-name')?.value || state.data.name || 'Component',
          description: state.data.description || '',
          icon: normIcon,
          template: state.data.template,
          style: state.data.style,
          ports: JSON.parse(JSON.stringify(state.data.ports || [])),
          state: parsedState,
          script: JSON.parse(JSON.stringify(state.data.script || { main: 'function(data, scope, portId) { return data; }' })),
          tour: JSON.parse(JSON.stringify(QulasExt.tour.currentDraft || state.data.tour || null)),
        };
      };

      QulasExt.applyUpdatedComponentToEditor = (updated) => {
        if (!updated) return;
        const normIcon = QulasExt.normalizeSvgTo24(updated.icon || state.data.icon || '').svg;
        const cleanPorts = (Array.isArray(updated.ports) ? updated.ports : []).map((p, i) => ({
          ...p,
          x: Math.round(Number(p.x) || 0),
          y: Math.round(Number(p.y) || 0),
          type: p.type || 'in',
          portId: p.portId || `port-${i}`,
          className: p.className || (p.type === 'out' ? 'bg-teal-500' : 'bg-orange-500'),
        }));
        const cleanScript = {};
        if (updated.script && typeof updated.script === 'object') {
          Object.keys(updated.script).forEach((k) => {
            cleanScript[k] = typeof updated.script[k] === 'function' ? updated.script[k].toString() : String(updated.script[k]);
          });
        }
        if (!cleanScript.main) cleanScript.main = 'function(data, scope, portId) { return data; }';

        state.data.name = updated.name || state.data.name;
        state.data.description = updated.description ?? state.data.description ?? '';
        state.data.icon = normIcon;
        state.data.template = updated.template || state.data.template;
        state.data.style = updated.style ?? state.data.style ?? '';
        state.data.ports = cleanPorts;
        state.data.initialState = JSON.stringify(updated.state && typeof updated.state === 'object' ? updated.state : {}, null, 2);
        state.data.script = cleanScript;
        if (updated.tour) state.data.tour = updated.tour;

        const nameEl = document.getElementById('ce-inp-name');
        const iconEl = document.getElementById('ce-inp-icon');
        if (nameEl) nameEl.value = state.data.name;
        if (iconEl) iconEl.value = state.data.icon;

        if (mip.global.syncDataToState) mip.global.syncDataToState();
        if (mip.global.renderStateList) mip.global.renderStateList();
        if (mip.global.renderPortsEditor) mip.global.renderPortsEditor();
        if (mip.global.renderScriptSelect) mip.global.renderScriptSelect();
        if (QulasExt.updateIconPreview) QulasExt.updateIconPreview();
        if (state.data.tour && QulasExt.loadTourDraftIntoEditor) QulasExt.loadTourDraftIntoEditor(state.data.tour);

        if (state.monacoInstance) {
          if (state.editorLanguage === 'html') {
            state.monacoInstance.setValue(state.data.template || '');
          } else if (state.editorLanguage === 'css') {
            state.monacoInstance.setValue(state.data.style || '');
          } else if (state.editorLanguage === 'javascript') {
            const activeKey = state.data.script[state.activeScript] ? state.activeScript : 'main';
            state.activeScript = activeKey;
            state.monacoInstance.setValue(state.data.script[activeKey] || '');
          }
        }
      };

      mip.global.deleteFromStaging = (index) => {
        const target = state.stagingList[index];
        if (!target) return;
        const key = ensureStagingKey(target);
        const activeKey = QulasExt.stagingIndex >= 0 ? state.stagingList[QulasExt.stagingIndex]?._qsKey : null;
        state.stagingList.splice(index, 1);
        delete QulasExt.stagingStatus[key];
        QulasExt.stagingSelected = syncSelectedKeys().filter((k) => k !== key);
        if (activeKey === key) {
          QulasExt.stagingIndex = -1;
          QulasExt.renderStagingNavigator();
        } else if (activeKey) {
          QulasExt.stagingIndex = state.stagingList.findIndex((c) => c._qsKey === activeKey);
          QulasExt.renderStagingNavigator();
        }
        mip.global.renderStagingList();
      };

      mip.global.clearStagingList = () => {
        if (state.stagingList.length === 0) return;
        state.stagingList = [];
        QulasExt.stagingSelected = [];
        QulasExt.stagingStatus = {};
        QulasExt.stagingIndex = -1;
        QulasExt.renderStagingNavigator();
        mip.global.renderStagingList();
        QulasExt.toast('Generated List dibersihkan.', 'info');
      };

      mip.global.renderStagingList = () => {
        const container = document.getElementById('staging-list-content');
        const countEl = document.getElementById('staging-count-badge');
        const btnSaveAll = document.getElementById('btn-staging-save-all');
        const selectBar = document.getElementById('staging-select-bar');
        const aiActions = document.getElementById('staging-ai-actions');
        if (!container) return;

        const selectedKeys = syncSelectedKeys();
        const selectedSet = new Set(selectedKeys);
        const total = state.stagingList.length;

        container.innerHTML = '';
        if (countEl) {
          countEl.innerText = total;
          countEl.style.display = total > 0 ? 'flex' : 'none';
        }
        if (btnSaveAll) {
          btnSaveAll.classList.toggle('hidden', total === 0);
        }
        if (selectBar) {
          if (total === 0) {
            selectBar.className = 'hidden';
            selectBar.innerHTML = '';
          } else {
            const allChecked = selectedSet.size === total;
            selectBar.className = 'qs-staging-select-bar';
            selectBar.innerHTML = `
              <label>
                <input type="checkbox" id="qs-staging-select-all" class="rounded accent-indigo-600" ${allChecked ? 'checked' : ''} onchange="QulasExt.toggleSelectAllStaging(this.checked)" />
                <span class="tabular-nums">Pilih semua (${selectedSet.size}/${total})</span>
              </label>
              ${selectedSet.size > 0
                ? `<button type="button" onclick="QulasExt.deleteSelectedStaging()" class="text-[11px] font-semibold text-rose-500 hover:underline">Hapus (${selectedSet.size})</button>`
                : `<span class="text-[10.5px] text-slate-400">Centang untuk multi-update</span>`}
            `;
            const chkAll = selectBar.querySelector('#qs-staging-select-all');
            if (chkAll && selectedSet.size > 0 && selectedSet.size < total) {
              chkAll.indeterminate = true;
            }
          }
        }
        if (aiActions) {
          if (total === 0) {
            aiActions.className = 'hidden';
            aiActions.innerHTML = '';
          } else {
            aiActions.className = 'qs-staging-ai-actions';
            aiActions.innerHTML = `
              <button type="button" onclick="QulasExt.openAIUpdateForStaging('selected')" ${selectedSet.size === 0 ? 'disabled' : ''} class="qs-staging-btn-ai">Update Terpilih (${selectedSet.size})</button>
              <button type="button" onclick="QulasExt.openAIUpdateForStaging('all')" class="qs-staging-btn-ai">Update Semua (${total})</button>
            `;
          }
        }

        if (total === 0) {
          container.innerHTML = `<div class="text-center text-slate-400 text-sm py-16 px-4">Daftar kosong.<br>Gunakan <strong>AI Studio</strong> untuk membuat atau memperbarui komponen.</div>`;
          return;
        }

        state.stagingList.forEach((rawComp, index) => {
          const key = ensureStagingKey(rawComp);
          const parsed = serializeRawComp(rawComp);
          const rev = Number(rawComp._rev) || 1;
          const status = QulasExt.stagingStatus[key] || QulasExt.stagingStatus[index] || 'pending';
          const statusLabel = status === 'saved'
            ? 'Tersimpan'
            : status === 'ai_updated'
              ? 'AI Updated'
              : status === 'edited'
                ? 'Diedit'
                : 'Baru';
          const statusColor = status === 'saved'
            ? 'text-emerald-600'
            : status === 'ai_updated'
              ? 'text-indigo-600 dark:text-indigo-400'
              : status === 'edited'
                ? 'text-sky-600'
                : 'text-amber-600';
          const isChecked = selectedSet.has(key);
          const isActive = QulasExt.stagingIndex === index;

          const hasTour = !!(parsed.tour && Array.isArray(parsed.tour.steps) && parsed.tour.steps.length > 0);
          const tourBadge = hasTour
            ? ` · <span class="text-sky-600 dark:text-sky-400 font-semibold">Tour ${parsed.tour.steps.length}</span>`
            : '';

          const el = document.createElement('div');
          el.className = `qs-staging-card ${isChecked ? 'is-selected' : ''} ${isActive ? 'is-active' : ''}`;
          el.innerHTML = `
            <div class="flex items-start gap-2.5">
              <input type="checkbox" class="mt-2 rounded accent-indigo-600 cursor-pointer shrink-0" ${isChecked ? 'checked' : ''} onchange="QulasExt.toggleStagingSelection('${QulasExt.escapeHtml(key)}', this.checked)" title="Pilih untuk Update AI" />
              <div class="w-9 h-9 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 flex items-center justify-center shrink-0 text-slate-700 dark:text-slate-200">${parsed.icon}</div>
              <div class="flex-1 min-w-0">
                <div class="flex items-center gap-1.5 min-w-0">
                  <div class="font-semibold text-sm truncate">${QulasExt.escapeHtml(parsed.name)}</div>
                  ${rev > 1 ? `<span class="qs-rev-badge">v${rev}</span>` : ''}
                </div>
                <div class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">${parsed.ports.length} port · ${Object.keys(parsed.state).length} state${tourBadge} · <span class="${statusColor} font-semibold">${statusLabel}</span></div>
              </div>
              <button type="button" onclick="mip4U.global.deleteFromStaging(${index})" class="text-slate-400 hover:text-red-500 p-1 text-xs" title="Hapus">✕</button>
            </div>
            <div class="grid ${hasTour ? 'grid-cols-5' : 'grid-cols-4'} gap-1 mt-2.5">
              <button type="button" onclick="QulasExt.openStagingItem(${index}, 'view')" class="py-1.5 text-[11px] font-semibold rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800">View</button>
              <button type="button" onclick="QulasExt.openStagingItem(${index}, 'edit')" class="py-1.5 text-[11px] font-semibold rounded-lg bg-sky-600 hover:bg-sky-700 text-white">Edit</button>
              ${hasTour ? `<button type="button" onclick="QulasExt.playStagingTour(${index})" class="py-1.5 text-[11px] font-semibold rounded-lg bg-amber-500 hover:bg-amber-600 text-white" title="Putar Tour Komponen">▶ Tour</button>` : ''}
              <button type="button" onclick="QulasExt.openAIUpdateForStaging('single', ${index})" class="py-1.5 text-[11px] font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white" title="Perbarui komponen ini dengan AI">AI Edit</button>
              <button type="button" onclick="QulasExt.saveSingleStagingToLibrary(${index})" class="py-1.5 text-[11px] font-semibold rounded-lg border border-emerald-500/40 text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/30" title="Simpan ke Sidebar">Simpan</button>
            </div>
          `;
          container.appendChild(el);
        });
      };

      QulasExt.openStagingItem = (index, mode = 'edit') => {
        const rawComp = state.stagingList[index];
        if (!rawComp) return;
        const parsed = serializeRawComp(rawComp);

        QulasExt.stagingIndex = index;
        QulasExt.stagingViewMode = mode;

        state.editMode = false;
        state.originalGroup = null;
        state.originalId = null;
        state.data.id = rawComp.id || mip.createUUID();
        state.data.name = parsed.name;
        state.data.icon = parsed.icon;
        state.data.template = parsed.template;
        state.data.style = parsed.style;
        state.data.initialState = JSON.stringify(parsed.state, null, 2);
        state.data.ports = parsed.ports;
        state.data.script = parsed.script;
        state.data.tour = parsed.tour || { title: `Panduan ${parsed.name}`, language: 'id-ID', description: '', steps: [] };

        document.getElementById('ce-inp-id').value = state.data.id;
        document.getElementById('ce-inp-name').value = state.data.name;
        document.getElementById('ce-inp-icon').value = state.data.icon;
        const groupEl = document.getElementById('ce-inp-group');
        if (groupEl && !groupEl.value) groupEl.value = 'AI Components';

        mip.global.syncDataToState();
        mip.global.renderStateList();
        mip.global.renderPortsEditor();
        mip.global.renderScriptSelect();
        QulasExt.updateIconPreview();
        QulasExt.loadTourDraftIntoEditor(state.data.tour);

        document.getElementById('ce-lang-select').value = 'html';
        state.editorLanguage = 'html';
        state.activeScript = 'main';
        if (state.monacoInstance) {
          monaco.editor.setModelLanguage(state.monacoInstance.getModel(), 'html');
          state.monacoInstance.setValue(state.data.template);
        }

        // Open spacious Component Editor (keep staging item in list!)
        document.getElementById('component-editor-modal').classList.remove('hidden');
        mip.global.toggleStagingModal(false);
        mip.global.switchEditorTab(mode === 'view' ? 'ports' : 'property');
        QulasExt.renderStagingNavigator();
      };

      mip.global.loadFromStaging = (index) => QulasExt.openStagingItem(index, 'edit');

      QulasExt.applyCurrentEditorToStaging = () => {
        const idx = QulasExt.stagingIndex;
        if (idx < 0 || !state.stagingList[idx]) return;
        if (state.monacoInstance && state.currentTab === 'editor') {
          const val = state.monacoInstance.getValue();
          if (state.editorLanguage === 'html') state.data.template = val;
          if (state.editorLanguage === 'css') state.data.style = val;
          if (state.editorLanguage === 'javascript') state.data.script[state.activeScript] = val;
        }
        if (state.currentTab === 'state') mip.global.syncStateToData();
        let parsedState = {};
        try {
          parsedState = JSON.parse(state.data.initialState || '{}');
        } catch (e) {
          QulasExt.toast('JSON di tab State belum valid.', 'error');
          return;
        }
        const normIcon = QulasExt.normalizeSvgTo24(document.getElementById('ce-inp-icon').value).svg;
        const prev = state.stagingList[idx];
        const key = ensureStagingKey(prev);
        state.stagingList[idx] = {
          ...prev,
          _qsKey: key,
          _rev: prev._rev || 1,
          id: state.data.id,
          name: document.getElementById('ce-inp-name').value || 'AI Component',
          description: state.data.description ?? prev.description ?? '',
          icon: normIcon,
          template: state.data.template,
          style: state.data.style,
          ports: JSON.parse(JSON.stringify(state.data.ports || [])),
          state: parsedState,
          script: JSON.parse(JSON.stringify(state.data.script || {})),
          tour: JSON.parse(JSON.stringify(QulasExt.tour.currentDraft || null)),
        };
        QulasExt.stagingStatus[key] = 'edited';
        QulasExt.renderStagingNavigator();
        mip.global.renderStagingList();
        QulasExt.toast('Perubahan disimpan kembali ke Manage List.', 'success');
      };

      QulasExt.playStagingTour = (idx) => {
        const rawComp = state.stagingList[idx];
        if (!rawComp) return;
        const parsed = serializeRawComp(rawComp);
        const tour = parsed.tour;
        if (!tour || !Array.isArray(tour.steps) || tour.steps.length === 0) {
          QulasExt.toast('Komponen ini belum memiliki Tour.', 'info');
          return;
        }
        const groupName = (document.getElementById('ce-inp-group')?.value || 'AI Components').trim() || 'AI Components';
        const compId = rawComp.id || mip.createUUID();
        const reg = QulasExt.registerSerializedComponent({ ...parsed, id: compId }, groupName);
        if (!rawComp.id) rawComp.id = compId;
        const targetId = reg?.id || compId;
        const aliases = new Set([
          String(compId).toLowerCase(),
          String(parsed.name || '').toLowerCase(),
          String(reg?.name || '').toLowerCase(),
        ]);
        const runnableTour = {
          ...JSON.parse(JSON.stringify(tour)),
          steps: tour.steps.map((s) => {
            if (s.action === 'add_node' && s.componentId && aliases.has(String(s.componentId).toLowerCase())) {
              return { ...s, componentId: targetId };
            }
            return s;
          }),
        };
        mip.global.toggleStagingModal(false);
        QulasExt.playTour(runnableTour);
      };

      QulasExt.saveSingleStagingToLibrary = (idx) => {
        const rawComp = state.stagingList[idx];
        if (!rawComp) return;
        const key = ensureStagingKey(rawComp);
        const parsed = serializeRawComp(rawComp);
        const groupName = (document.getElementById('ce-inp-group')?.value || 'AI Components').trim() || 'AI Components';
        const compId = rawComp.id || mip.createUUID();
        const clonedTour = parsed.tour && Array.isArray(parsed.tour.steps) && parsed.tour.steps.length > 0
          ? JSON.parse(JSON.stringify(parsed.tour))
          : null;
        const cleanPorts = (parsed.ports || []).map((p, i) => ({
          x: Math.round(Number(p.x) || 0),
          y: Math.round(Number(p.y) || 0),
          type: p.type || 'in',
          portId: p.portId || `port-${i}`,
          ...(typeof p.label === 'string' && p.label.trim() ? { label: p.label.trim().toUpperCase() } : {}),
          ...(typeof p.description === 'string' && p.description.trim() ? { description: p.description.trim() } : {}),
          className: p.className || (p.type === 'out' ? 'bg-teal-500' : 'bg-orange-500'),
        }));
        const fixedConfig = {
          style: parsed.style,
          template: parsed.template,
          ports: cleanPorts,
          state: parsed.state,
          script: parsed.script,
          tour: clonedTour,
        };
        const newComponent = {
          id: compId,
          name: parsed.name,
          type: 'init',
          icon: parsed.icon,
          savedConfig: fixedConfig,
          tour: clonedTour,
          isSystem: false,
          init: () => fixedConfig,
        };
        let targetGroup = mip4U.components.find((c) => c.name === groupName);
        if (!targetGroup) {
          targetGroup = { name: groupName, type: 'group', data: [] };
          mip4U.components.push(targetGroup);
        }
        const existingIdx = targetGroup.data.findIndex((c) => c.id === compId);
        if (existingIdx >= 0) targetGroup.data[existingIdx] = newComponent;
        else targetGroup.data.push(newComponent);
        QulasExt.stagingStatus[key] = 'saved';
        if (mip.global.refreshSidebar) mip.global.refreshSidebar();
        mip.global.renderStagingList();
        QulasExt.renderStagingNavigator();
        QulasExt.scheduleAutoSave();
        QulasExt.toast(`"${parsed.name}"${clonedTour ? ' + Tour' : ''} disimpan ke grup "${groupName}".`, 'success');
      };

      QulasExt.renderStagingNavigator = () => {
        let bar = document.getElementById('qs-staging-nav');
        const modalCard = document.querySelector('#component-editor-modal > div.bg-white');
        if (!modalCard) return;
        if (QulasExt.stagingIndex < 0 || !state.stagingList[QulasExt.stagingIndex]) {
          if (bar) bar.remove();
          return;
        }
        if (!bar) {
          bar = document.createElement('div');
          bar.id = 'qs-staging-nav';
          bar.className = 'px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0';
          modalCard.insertBefore(bar, modalCard.children[1]);
        }
        const idx = QulasExt.stagingIndex;
        const total = state.stagingList.length;
        const rev = Number(state.stagingList[idx]?._rev) || 1;
        bar.innerHTML = `
          <div class="flex items-center gap-2">
            <button type="button" onclick="QulasExt.openStagingItem(${idx - 1}, '${QulasExt.stagingViewMode}')" ${idx === 0 ? 'disabled class="opacity-40 px-2 py-1 rounded border border-slate-300 dark:border-slate-600"' : 'class="px-2 py-1 rounded bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 hover:bg-slate-50 font-semibold"'}>← Prev</button>
            <span class="font-semibold tabular-nums">Item ${idx + 1}/${total}${rev > 1 ? ` · v${rev}` : ''} (${QulasExt.stagingViewMode === 'view' ? 'View' : 'Edit'})</span>
            <button type="button" onclick="QulasExt.openStagingItem(${idx + 1}, '${QulasExt.stagingViewMode}')" ${idx >= total - 1 ? 'disabled class="opacity-40 px-2 py-1 rounded border border-slate-300 dark:border-slate-600"' : 'class="px-2 py-1 rounded bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 hover:bg-slate-50 font-semibold"'}>Next →</button>
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            <button type="button" onclick="QulasExt.openAIUpdateForStaging('single', ${idx})" class="px-2.5 py-1 rounded bg-indigo-600 hover:bg-indigo-700 text-white font-semibold">Update AI</button>
            <button type="button" onclick="QulasExt.applyCurrentEditorToStaging()" class="px-2.5 py-1 rounded bg-sky-600 hover:bg-sky-700 text-white font-semibold">Update List</button>
            <button type="button" onclick="QulasExt.applyCurrentEditorToStaging(); QulasExt.saveSingleStagingToLibrary(${idx});" class="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-semibold">Simpan ke Sidebar</button>
            <button type="button" onclick="mip4U.global.toggleStagingModal(true)" class="px-2.5 py-1 rounded bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 font-semibold">Manage List</button>
          </div>
        `;
      };

      const origSaveAll = mip.global.saveAllFromStaging;
      if (origSaveAll && !origSaveAll._qsWrapped) {
        const wrappedSaveAll = () => {
          origSaveAll();
          if (state.stagingList.length === 0) {
            QulasExt.stagingSelected = [];
            QulasExt.stagingStatus = {};
            QulasExt.stagingIndex = -1;
            QulasExt.renderStagingNavigator();
          }
          if (QulasExt.scheduleAutoSave) QulasExt.scheduleAutoSave();
        };
        wrappedSaveAll._qsWrapped = true;
        mip.global.saveAllFromStaging = wrappedSaveAll;
      }

      const origClose = mip.global.closeComponentEditor;
      mip.global.closeComponentEditor = () => {
        QulasExt.stagingIndex = -1;
        QulasExt.renderStagingNavigator();
        if (origClose) origClose();
      };
    },

    // --- AI COMPONENT & FLOW GENERATOR (SERVER-SIDE GEMINI) ---
    installServerAI(mip, state) {
      QulasExt.setAIMode = (mode) => {
        const nextMode = mode === 'flow' ? 'flow' : (mode === 'update' ? 'update' : 'component');
        QulasExt.aiMode = nextMode;
        const btnC = document.getElementById('qs-ai-tab-comp');
        const btnF = document.getElementById('qs-ai-tab-flow');
        const btnU = document.getElementById('qs-ai-tab-update');
        const submit = document.getElementById('qs-ai-submit');
        const promptEl = document.getElementById('qs-ai-prompt');
        const updPanel = document.getElementById('qs-ai-update-panel');
        if (btnC && btnF && btnU) {
          const active = 'flex-1 py-2 text-xs font-semibold rounded-md bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm';
          const idle = 'flex-1 py-2 text-xs font-semibold rounded-md text-slate-500 hover:text-slate-800 dark:hover:text-white';
          btnC.className = nextMode === 'component' ? active : idle;
          btnF.className = nextMode === 'flow' ? active : idle;
          btnU.className = nextMode === 'update' ? active : idle;
        }
        if (updPanel) {
          updPanel.classList.toggle('hidden', nextMode !== 'update');
        }
        if (nextMode === 'update') {
          if (!QulasExt.aiUpdateContext) {
            QulasExt.aiUpdateContext = QulasExt.resolveDefaultUpdateContext();
          }
          QulasExt.renderAIUpdatePanel();
        }
        if (submit) {
          if (nextMode === 'component') {
            submit.textContent = 'Generate Components';
            submit.disabled = false;
          } else if (nextMode === 'flow') {
            submit.textContent = 'Generate Flow Automation';
            submit.disabled = false;
          } else {
            const targetCount = QulasExt.getActiveUpdateTargets().length;
            submit.textContent = targetCount > 0 ? `Update ${targetCount} Komponen` : 'Update Komponen';
            submit.disabled = targetCount === 0;
          }
        }
        if (promptEl) {
          promptEl.placeholder = nextMode === 'component'
            ? 'Contoh: Buat komponen Counter dengan tombol +1, -1, Reset, dan warna indikator yang bisa diatur di state.'
            : nextMode === 'flow'
              ? 'Contoh: Buat flow tombol memicu input teks lalu diteruskan ke debugger dan LED indikator.'
              : 'Contoh: Ubah warna header jadi emerald, tambahkan tombol Reset, dan pastikan nilai dikirim ke port-out.';
        }
      };

      QulasExt.resolveDefaultUpdateContext = () => {
        const list = state.stagingList || [];
        const editorModal = document.getElementById('component-editor-modal');
        const editorOpen = editorModal && !editorModal.classList.contains('hidden');
        if (editorOpen && QulasExt.stagingIndex >= 0 && list[QulasExt.stagingIndex]) {
          const key = QulasExt.ensureStagingKey(list[QulasExt.stagingIndex]);
          return { scope: 'single', singleKey: key, targetKeys: [key], preserveStructure: true };
        }
        const selectedKeys = QulasExt.getSelectedStagingKeys ? QulasExt.getSelectedStagingKeys() : [];
        if (selectedKeys.length > 0) {
          return { scope: 'selected', singleKey: selectedKeys[0], targetKeys: [...selectedKeys], preserveStructure: true };
        }
        if (list.length > 0) {
          const allKeys = list.map((c) => QulasExt.ensureStagingKey(c));
          return { scope: 'all', singleKey: allKeys[0], targetKeys: allKeys, preserveStructure: true };
        }
        if (editorOpen) {
          return { scope: 'editor', singleKey: '__editor__', targetKeys: ['__editor__'], preserveStructure: true };
        }
        return { scope: 'all', singleKey: null, targetKeys: [], preserveStructure: true };
      };

      QulasExt.getActiveUpdateTargets = () => {
        const ctx = QulasExt.aiUpdateContext;
        if (!ctx) return [];
        const list = state.stagingList || [];
        if (ctx.scope === 'editor') {
          const live = QulasExt.syncActiveEditorToLiveState ? QulasExt.syncActiveEditorToLiveState(true) : null;
          if (!live) return [];
          return [{ source: 'editor', key: '__editor__', index: -1, raw: live, serialized: QulasExt.serializeStagingComponent(live) }];
        }
        const mapByKey = new Map();
        list.forEach((raw, idx) => {
          const key = QulasExt.ensureStagingKey(raw);
          mapByKey.set(key, { source: 'staging', key, index: idx, raw, serialized: QulasExt.serializeStagingComponent(raw) });
        });
        if (ctx.scope === 'all') {
          return Array.from(mapByKey.values());
        }
        if (ctx.scope === 'single') {
          const found = ctx.singleKey ? mapByKey.get(ctx.singleKey) : null;
          return found ? [found] : (list.length > 0 ? [mapByKey.get(QulasExt.ensureStagingKey(list[0]))] : []);
        }
        const chosen = (Array.isArray(ctx.targetKeys) ? ctx.targetKeys : [])
          .map((k) => mapByKey.get(k))
          .filter(Boolean);
        return chosen;
      };

      QulasExt.setAIUpdateScope = (scope) => {
        const list = state.stagingList || [];
        const prev = QulasExt.aiUpdateContext || { preserveStructure: true, targetKeys: [], singleKey: null };
        if (scope === 'editor') {
          QulasExt.aiUpdateContext = { scope: 'editor', singleKey: '__editor__', targetKeys: ['__editor__'], preserveStructure: prev.preserveStructure !== false };
        } else if (scope === 'all') {
          const allKeys = list.map((c) => QulasExt.ensureStagingKey(c));
          QulasExt.aiUpdateContext = { scope: 'all', singleKey: prev.singleKey || allKeys[0] || null, targetKeys: allKeys, preserveStructure: prev.preserveStructure !== false };
        } else if (scope === 'single') {
          const fallback = (QulasExt.stagingIndex >= 0 && list[QulasExt.stagingIndex])
            ? QulasExt.ensureStagingKey(list[QulasExt.stagingIndex])
            : (list[0] ? QulasExt.ensureStagingKey(list[0]) : null);
          const singleKey = prev.singleKey && list.some((c) => QulasExt.ensureStagingKey(c) === prev.singleKey) ? prev.singleKey : fallback;
          QulasExt.aiUpdateContext = { scope: 'single', singleKey, targetKeys: singleKey ? [singleKey] : [], preserveStructure: prev.preserveStructure !== false };
        } else {
          const sel = QulasExt.getSelectedStagingKeys ? QulasExt.getSelectedStagingKeys() : [];
          const validKeys = new Set(list.map((c) => QulasExt.ensureStagingKey(c)));
          const existing = (Array.isArray(prev.targetKeys) ? prev.targetKeys : []).filter((k) => validKeys.has(k));
          const targetKeys = existing.length > 0 ? existing : sel;
          QulasExt.aiUpdateContext = { scope: 'selected', singleKey: prev.singleKey || targetKeys[0] || null, targetKeys, preserveStructure: prev.preserveStructure !== false };
        }
        QulasExt.setAIMode('update');
      };

      QulasExt.setAIUpdateSingleKey = (key) => {
        if (!QulasExt.aiUpdateContext) QulasExt.aiUpdateContext = { scope: 'single', preserveStructure: true };
        QulasExt.aiUpdateContext.scope = 'single';
        QulasExt.aiUpdateContext.singleKey = key;
        QulasExt.aiUpdateContext.targetKeys = key ? [key] : [];
        QulasExt.setAIMode('update');
      };

      QulasExt.toggleAIUpdateChip = (key) => {
        if (!QulasExt.aiUpdateContext) QulasExt.aiUpdateContext = { scope: 'selected', targetKeys: [], preserveStructure: true };
        const ctx = QulasExt.aiUpdateContext;
        if (ctx.scope === 'single') {
          QulasExt.setAIUpdateSingleKey(key);
          return;
        }
        const cur = new Set(ctx.scope === 'all' ? (state.stagingList || []).map((c) => QulasExt.ensureStagingKey(c)) : (ctx.targetKeys || []));
        if (cur.has(key)) cur.delete(key);
        else cur.add(key);
        ctx.scope = 'selected';
        ctx.targetKeys = Array.from(cur);
        QulasExt.stagingSelected = [...ctx.targetKeys];
        if (mip.global.renderStagingList) mip.global.renderStagingList();
        QulasExt.setAIMode('update');
      };

      QulasExt.toggleAIUpdatePreserve = (checked) => {
        if (!QulasExt.aiUpdateContext) QulasExt.aiUpdateContext = QulasExt.resolveDefaultUpdateContext();
        QulasExt.aiUpdateContext.preserveStructure = Boolean(checked);
      };

      QulasExt.applyQuickUpdatePrompt = (text) => {
        const promptEl = document.getElementById('qs-ai-prompt');
        if (!promptEl) return;
        const cur = promptEl.value.trim();
        if (!cur) promptEl.value = text;
        else if (!cur.toLowerCase().includes(text.toLowerCase())) promptEl.value = `${cur}. ${text}`;
        promptEl.focus();
      };

      QulasExt.renderAIUpdatePanel = () => {
        const panel = document.getElementById('qs-ai-update-panel');
        if (!panel) return;
        const list = state.stagingList || [];
        const editorModal = document.getElementById('component-editor-modal');
        const editorOpen = editorModal && !editorModal.classList.contains('hidden');
        const ctx = QulasExt.aiUpdateContext || QulasExt.resolveDefaultUpdateContext();
        QulasExt.aiUpdateContext = ctx;
        const selectedKeys = new Set(ctx.scope === 'selected' ? (ctx.targetKeys || []) : (QulasExt.getSelectedStagingKeys ? QulasExt.getSelectedStagingKeys() : []));

        const scopeButtons = [];
        if (list.length > 0) {
          scopeButtons.push(`<button type="button" class="qs-upd-scope-btn ${ctx.scope === 'single' ? 'active' : ''}" onclick="QulasExt.setAIUpdateScope('single')">1 Item</button>`);
          scopeButtons.push(`<button type="button" class="qs-upd-scope-btn ${ctx.scope === 'selected' ? 'active' : ''}" onclick="QulasExt.setAIUpdateScope('selected')">Terpilih (${ctx.scope === 'selected' ? (ctx.targetKeys || []).length : selectedKeys.size})</button>`);
          scopeButtons.push(`<button type="button" class="qs-upd-scope-btn ${ctx.scope === 'all' ? 'active' : ''}" onclick="QulasExt.setAIUpdateScope('all')">Semua (${list.length})</button>`);
        }
        if (editorOpen && QulasExt.stagingIndex < 0) {
          scopeButtons.push(`<button type="button" class="qs-upd-scope-btn ${ctx.scope === 'editor' ? 'active' : ''}" onclick="QulasExt.setAIUpdateScope('editor')">Editor Saat Ini</button>`);
        }

        let targetUi = '';
        if (ctx.scope === 'editor') {
          const liveName = document.getElementById('ce-inp-name')?.value || state.data?.name || 'Component';
          targetUi = `<div class="qs-upd-target-list"><span class="qs-upd-chip checked">✎ ${QulasExt.escapeHtml(liveName)} (Component Editor)</span></div>`;
        } else if (list.length === 0) {
          targetUi = `<div class="text-[11.5px] text-amber-600 dark:text-amber-400">Belum ada komponen di Generated List. Generate komponen dulu atau buka salah satu komponen di Component Editor.</div>`;
        } else if (ctx.scope === 'single') {
          const activeKey = ctx.singleKey || QulasExt.ensureStagingKey(list[0]);
          const opts = list.map((c, idx) => {
            const k = QulasExt.ensureStagingKey(c);
            const rev = Number(c._rev) || 1;
            return `<option value="${QulasExt.escapeHtml(k)}" ${k === activeKey ? 'selected' : ''}>#${idx + 1} ${QulasExt.escapeHtml(c.name || 'Component')}${rev > 1 ? ` (v${rev})` : ''}</option>`;
          }).join('');
          targetUi = `
            <select class="w-full text-xs border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 bg-white dark:bg-slate-800" onchange="QulasExt.setAIUpdateSingleKey(this.value)">
              ${opts}
            </select>
          `;
        } else {
          const chips = list.map((c) => {
            const k = QulasExt.ensureStagingKey(c);
            const rev = Number(c._rev) || 1;
            const checked = ctx.scope === 'all' || (ctx.targetKeys || []).includes(k);
            return `<button type="button" class="qs-upd-chip ${checked ? 'checked' : ''}" onclick="QulasExt.toggleAIUpdateChip('${QulasExt.escapeHtml(k)}')">${checked ? '✓' : '+'} ${QulasExt.escapeHtml(c.name || 'Component')}${rev > 1 ? ` <span class="opacity-70">v${rev}</span>` : ''}</button>`;
          }).join('');
          targetUi = `<div class="qs-upd-target-list">${chips}</div>`;
        }

        const quickPresets = [
          'Rapikan UI & dukungan dark mode',
          'Perbaiki bug logic script & handler klik',
          'Tambahkan validasi input dan null-check',
          'Tambahkan kontrol interaktif & state baru',
        ];
        const quickHtml = quickPresets.map((t) => (
          `<button type="button" class="qs-upd-quick-btn" onclick="QulasExt.applyQuickUpdatePrompt('${QulasExt.escapeHtml(t)}')">+ ${QulasExt.escapeHtml(t)}</button>`
        )).join('');

        panel.innerHTML = `
          <div class="flex items-center justify-between gap-2">
            <span class="text-[11px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">Target Pembaruan Komponen</span>
            <span class="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 tabular-nums">${QulasExt.getActiveUpdateTargets().length} siap diperbarui</span>
          </div>
          ${scopeButtons.length ? `<div class="qs-upd-scope-row">${scopeButtons.join('')}</div>` : ''}
          ${targetUi}
          <label class="flex items-center gap-2 text-[11.5px] text-slate-600 dark:text-slate-300 cursor-pointer select-none">
            <input type="checkbox" class="rounded accent-indigo-600" ${ctx.preserveStructure !== false ? 'checked' : ''} onchange="QulasExt.toggleAIUpdatePreserve(this.checked)" />
            <span>Pertahankan nama, portId, dan tipe port (direkomendasikan)</span>
          </label>
          <div class="qs-upd-quick-row">${quickHtml}</div>
        `;
      };

      QulasExt.openAIUpdateForStaging = (scope = 'all', index = -1) => {
        if (QulasExt.stagingIndex >= 0 && QulasExt.syncActiveEditorIntoStaging) {
          QulasExt.syncActiveEditorIntoStaging(true);
        }
        const list = state.stagingList || [];
        if (list.length === 0) {
          QulasExt.toast('Belum ada komponen di Generated List untuk diperbarui.', 'info');
          return;
        }
        if (scope === 'single') {
          const targetIdx = index >= 0 ? index : Math.max(0, QulasExt.stagingIndex);
          const item = list[targetIdx];
          if (!item) return;
          const key = QulasExt.ensureStagingKey(item);
          QulasExt.aiUpdateContext = { scope: 'single', singleKey: key, targetKeys: [key], preserveStructure: true };
        } else if (scope === 'selected') {
          const keys = QulasExt.getSelectedStagingKeys ? QulasExt.getSelectedStagingKeys() : [];
          if (keys.length === 0) {
            QulasExt.toast('Centang minimal 1 komponen di Generated List terlebih dahulu.', 'info');
            return;
          }
          QulasExt.aiUpdateContext = { scope: 'selected', singleKey: keys[0], targetKeys: [...keys], preserveStructure: true };
        } else {
          const allKeys = list.map((c) => QulasExt.ensureStagingKey(c));
          QulasExt.aiUpdateContext = { scope: 'all', singleKey: allKeys[0], targetKeys: allKeys, preserveStructure: true };
        }
        QulasExt.openAIStudio('update');
      };

      QulasExt.openAIUpdateForEditor = () => {
        if (QulasExt.stagingIndex >= 0 && state.stagingList[QulasExt.stagingIndex]) {
          QulasExt.syncActiveEditorIntoStaging?.(true);
          QulasExt.openAIUpdateForStaging('single', QulasExt.stagingIndex);
          return;
        }
        const synced = QulasExt.syncActiveEditorToLiveState?.(false);
        if (!synced) return;
        QulasExt.aiUpdateContext = { scope: 'editor', singleKey: '__editor__', targetKeys: ['__editor__'], preserveStructure: true };
        QulasExt.openAIStudio('update');
      };

      QulasExt.aiStreamState = {
        running: false,
        logs: [],
        rawText: '',
        chars: 0,
        chunks: 0,
        elapsedMs: 0,
        view: 'stream', // 'stream' | 'log'
        abortCtrl: null,
        timerId: null,
        startedAt: 0,
        lastResultMode: null,
        lastResultSummary: '',
        lastTour: null,
        lastGeneratedComponents: [],
      };

      const isStreamPrefOn = () => {
        try { return localStorage.getItem('qs_ai_stream_mode') !== '0'; } catch (e) { return true; }
      };
      const isAutoClosePrefOn = () => {
        try { return localStorage.getItem('qs_ai_auto_close') === '1'; } catch (e) { return false; }
      };
      const isAutoTourPrefOn = () => {
        try { return localStorage.getItem('qs_ai_auto_tour') !== '0'; } catch (e) { return true; }
      };

      QulasExt.appendAIStreamLog = (message, level = 'info') => {
        const st = QulasExt.aiStreamState;
        const sec = st.startedAt ? ((Date.now() - st.startedAt) / 1000).toFixed(1) : '0.0';
        st.logs.push({ sec, level, message });
        if (st.logs.length > 160) st.logs.shift();
        QulasExt.renderAIStreamPanel();
      };

      QulasExt.setAIStreamView = (view) => {
        QulasExt.aiStreamState.view = view === 'log' ? 'log' : 'stream';
        QulasExt.renderAIStreamPanel();
      };

      QulasExt.clearAIStreamLog = () => {
        const st = QulasExt.aiStreamState;
        st.logs = [];
        st.rawText = '';
        st.chars = 0;
        st.chunks = 0;
        st.elapsedMs = 0;
        st.lastResultSummary = '';
        QulasExt.renderAIStreamPanel();
      };

      QulasExt.copyAIStreamOutput = async () => {
        const st = QulasExt.aiStreamState;
        const text = st.view === 'log'
          ? st.logs.map((l) => `[+${l.sec}s] ${l.message}`).join('\n')
          : (st.rawText || st.logs.map((l) => `[+${l.sec}s] ${l.message}`).join('\n'));
        if (!text) return QulasExt.toast('Belum ada log/output untuk disalin.', 'info');
        try {
          await navigator.clipboard.writeText(text);
          QulasExt.toast('Log streaming disalin.', 'success');
        } catch (e) {
          QulasExt.toast('Gagal menyalin log.', 'error');
        }
      };

      QulasExt.stopAIGenerate = () => {
        const st = QulasExt.aiStreamState;
        if (st.abortCtrl) {
          try { st.abortCtrl.abort(); } catch (e) {}
          st.abortCtrl = null;
        }
        QulasExt.appendAIStreamLog('Proses streaming dihentikan oleh pengguna.', 'warn');
      };

      QulasExt.renderAIStreamPanel = () => {
        const panel = document.getElementById('qs-ai-stream-panel');
        if (!panel) return;
        const st = QulasExt.aiStreamState;
        const hasContent = st.running || st.logs.length > 0 || st.rawText.length > 0;
        panel.classList.toggle('hidden', !hasContent);
        if (!hasContent) return;

        const dot = document.getElementById('qs-ai-stream-dot');
        const label = document.getElementById('qs-ai-stream-label');
        const meta = document.getElementById('qs-ai-stream-meta');
        const output = document.getElementById('qs-ai-stream-output');
        const tabRaw = document.getElementById('qs-ai-logtab-raw');
        const tabLog = document.getElementById('qs-ai-logtab-log');
        const doneBar = document.getElementById('qs-ai-done-bar');

        if (dot) {
          const lastLevel = st.logs[st.logs.length - 1]?.level || 'info';
          dot.className = st.running
            ? 'qs-stream-dot running'
            : (lastLevel === 'error' ? 'qs-stream-dot error' : (lastLevel === 'success' ? 'qs-stream-dot done' : 'qs-stream-dot idle'));
        }
        if (label) {
          label.textContent = st.running
            ? 'Streaming Live...'
            : (st.lastResultSummary ? 'Selesai' : 'Log Streaming');
        }
        if (meta) {
          const secVal = st.running && st.startedAt
            ? ((Date.now() - st.startedAt) / 1000).toFixed(1)
            : (st.elapsedMs / 1000).toFixed(1);
          meta.textContent = `${secVal}s · ${st.chars.toLocaleString('id-ID')} kar · ${st.chunks} chunk`;
        }
        if (tabRaw && tabLog) {
          tabRaw.classList.toggle('active', st.view === 'stream');
          tabLog.classList.toggle('active', st.view === 'log');
        }
        if (output) {
          const nearBottom = (output.scrollHeight - output.scrollTop - output.clientHeight) < 80;
          if (st.view === 'log') {
            output.innerHTML = st.logs.length
              ? st.logs.map((l) => `<div class="qs-slog-line qs-slog-${l.level}"><span class="qs-slog-time">+${l.sec}s</span><span>${QulasExt.escapeHtml(l.message)}</span></div>`).join('')
              : '<div class="qs-slog-line qs-slog-muted">Menunggu log...</div>';
          } else {
            const preview = st.rawText
              ? (st.rawText.length > 24000 ? '...(awal dipotong untuk performa)...\n' + st.rawText.slice(-24000) : st.rawText)
              : (st.logs[st.logs.length - 1]?.message || 'Menunggu respons token pertama...');
            output.innerHTML = `<pre class="qs-stream-pre">${QulasExt.escapeHtml(preview)}${st.running ? '<span class="qs-stream-cursor"></span>' : ''}</pre>`;
          }
          if (nearBottom || st.running) output.scrollTop = output.scrollHeight;
        }
        if (doneBar) {
          if (!st.running && st.lastResultSummary) {
            doneBar.classList.remove('hidden');
            const msgEl = doneBar.querySelector('#qs-ai-done-text');
            const openBtn = doneBar.querySelector('#qs-ai-done-open');
            const tourBtn = doneBar.querySelector('#qs-ai-done-tour');
            if (msgEl) msgEl.textContent = st.lastResultSummary;
            if (openBtn) {
              openBtn.textContent = st.lastResultMode === 'flow'
                ? 'Lihat di Kanvas'
                : (st.lastResultMode === 'update_editor' ? 'Kembali ke Editor' : 'Buka Daftar Komponen');
            }
            if (tourBtn) {
              const hasTour = !!(st.lastTour && Array.isArray(st.lastTour.steps) && st.lastTour.steps.length > 0);
              tourBtn.classList.toggle('hidden', !hasTour);
            }
          } else {
            doneBar.classList.add('hidden');
          }
        }
      };

      QulasExt.openLastAIResult = () => {
        const modal = document.getElementById('qs-ai-studio-modal');
        if (modal) modal.classList.add('hidden');
        if (QulasExt.aiStreamState.lastResultMode === 'component' || QulasExt.aiStreamState.lastResultMode === 'update') {
          mip.global.toggleStagingModal(true);
        }
      };

      QulasExt.playLastAITour = () => {
        const st = QulasExt.aiStreamState;
        const tour = st.lastTour;
        if (!tour || !Array.isArray(tour.steps) || tour.steps.length === 0) {
          QulasExt.toast('Belum ada tour otomatis pada hasil terakhir.', 'info');
          return;
        }
        // Auto-register freshly generated staging components so add_node can spawn them live in the tour
        const comps = Array.isArray(st.lastGeneratedComponents) ? st.lastGeneratedComponents : [];
        const idAliasMap = {};
        comps.forEach((c) => {
          if (!c) return;
          const allExisting = [];
          (mip4U.components || []).forEach((g) => (g.data || []).forEach((item) => allExisting.push(item)));
          const match = allExisting.find((item) => (c.id && item.id === c.id) || (c.name && String(item.name || '').toLowerCase() === String(c.name).toLowerCase()));
          if (match) {
            if (c.id) idAliasMap[String(c.id).toLowerCase()] = match.id;
            if (c.name) idAliasMap[String(c.name).toLowerCase()] = match.id;
            const attachedTour = c.tour || tour;
            if (attachedTour && Array.isArray(attachedTour.steps) && attachedTour.steps.length > 0 && !(match.savedConfig?.tour?.steps?.length)) {
              const clonedTour = JSON.parse(JSON.stringify(attachedTour));
              if (match.savedConfig) match.savedConfig.tour = clonedTour;
              match.tour = clonedTour;
              if (mip4U.global.refreshSidebar) mip4U.global.refreshSidebar();
              if (QulasExt.scheduleAutoSave) QulasExt.scheduleAutoSave();
            }
          } else {
            const reg = QulasExt.registerSerializedComponent(c, 'AI Components');
            if (reg) {
              if (c.id) idAliasMap[String(c.id).toLowerCase()] = reg.id;
              if (c.name) idAliasMap[String(c.name).toLowerCase()] = reg.id;
              idAliasMap[String(reg.name || '').toLowerCase()] = reg.id;
            }
          }
        });
        const runnableTour = {
          ...tour,
          steps: tour.steps.map((s) => {
            if (s.action === 'add_node' && s.componentId) {
              const mapped = idAliasMap[String(s.componentId).toLowerCase()];
              if (mapped) return { ...s, componentId: mapped };
            }
            return s;
          }),
        };
        const modal = document.getElementById('qs-ai-studio-modal');
        if (modal) modal.classList.add('hidden');
        QulasExt.playTour(runnableTour);
      };

      QulasExt.openAIStudio = (mode = 'component') => {
        let modal = document.getElementById('qs-ai-studio-modal');
        if (!modal) {
          modal = document.createElement('div');
          modal.id = 'qs-ai-studio-modal';
          modal.className = 'fixed inset-0 z-[10500] hidden bg-slate-950/60 backdrop-blur-sm flex items-end md:items-center justify-center p-0 md:p-4';
          modal.innerHTML = `
            <div class="qs-ai-sheet bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 w-full max-w-2xl rounded-t-2xl md:rounded-2xl shadow-2xl overflow-hidden text-slate-900 dark:text-slate-100 flex flex-col max-h-[94dvh]">
              <div class="px-4 md:px-6 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
                <div class="min-w-0">
                  <h3 class="text-sm md:text-base font-bold truncate">AQULAS AI Architect</h3>
                  <p id="qs-ai-studio-subtitle" class="text-[11px] md:text-xs text-slate-500 dark:text-slate-400 truncate">Buat komponen kustom atau seluruh flow otomatis</p>
                </div>
                <div class="flex items-center gap-1.5 shrink-0">
                  <button type="button" id="qs-ai-history-btn" onclick="QulasExt.openAIPromptLogsModal()" class="qs-aip-trigger-btn" title="Riwayat prompt AI (tersimpan 3 hari)">Riwayat</button>
                  <button type="button" id="qs-ai-active-prov-btn" onclick="QulasExt.openAISettingsModal('text')" class="qs-aip-trigger-btn" title="Pilih atau kelola Text &amp; Code AI Provider">⚙ AI</button>
                  <button type="button" onclick="document.getElementById('qs-ai-studio-modal').classList.add('hidden')" class="text-slate-400 hover:text-slate-600 dark:hover:text-white text-lg w-8 h-8 flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">✕</button>
                </div>
              </div>
              <div class="p-4 md:p-5 space-y-3.5 overflow-y-auto flex-1">
                <div class="flex gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
                  <button type="button" id="qs-ai-tab-comp" onclick="QulasExt.setAIMode('component')">Komponen</button>
                  <button type="button" id="qs-ai-tab-flow" onclick="QulasExt.setAIMode('flow')">Flow (Otomasi)</button>
                  <button type="button" id="qs-ai-tab-update" onclick="QulasExt.setAIMode('update')">Update AI</button>
                </div>
                <div id="qs-ai-update-panel" class="hidden qs-upd-panel"></div>
                <div class="flex items-center justify-between gap-2 flex-wrap">
                  <div class="flex items-center gap-2">
                    <label class="text-xs font-semibold text-slate-600 dark:text-slate-300">Bahasa</label>
                    <select id="qs-ai-lang" class="text-xs border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800">
                      <option value="id">Indonesia</option>
                      <option value="en">English</option>
                    </select>
                  </div>
                  <div class="flex items-center gap-3 flex-wrap">
                    <label class="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer select-none">
                      <input type="checkbox" id="qs-ai-stream-toggle" class="rounded accent-sky-600" />
                      <span>Mode Streaming</span>
                    </label>
                    <label class="flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300 cursor-pointer select-none" title="Setelah komponen atau flow selesai dibuat, sertakan panduan Tour interaktif otomatis">
                      <input type="checkbox" id="qs-ai-autotour-toggle" class="rounded accent-emerald-600" />
                      <span>Buat Tour Otomatis</span>
                    </label>
                    <label class="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 cursor-pointer select-none">
                      <input type="checkbox" id="qs-ai-autoclose-toggle" class="rounded accent-sky-600" />
                      <span>Tutup otomatis</span>
                    </label>
                  </div>
                </div>
                <div>
                  <div class="flex items-center justify-between mb-1">
                    <label class="text-xs font-semibold text-slate-600 dark:text-slate-300">Deskripsi</label>
                    <button type="button" onclick="QulasExt.openAISettingsModal('text')" class="text-[11px] font-semibold text-sky-600 dark:text-sky-400 hover:underline">Atur Provider →</button>
                  </div>
                  <textarea id="qs-ai-prompt" rows="3" class="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm focus:outline-sky-500 resize-none"></textarea>
                </div>

                <div id="qs-ai-status" class="hidden text-xs rounded-lg px-3 py-2 border"></div>

                <!-- Live Streaming Log Viewer -->
                <div id="qs-ai-stream-panel" class="hidden qs-stream-panel">
                  <div class="qs-stream-head">
                    <div class="qs-stream-title">
                      <span id="qs-ai-stream-dot" class="qs-stream-dot idle"></span>
                      <span id="qs-ai-stream-label">Log Streaming</span>
                      <span id="qs-ai-stream-meta" class="qs-stream-meta">0.0s · 0 kar · 0 chunk</span>
                    </div>
                    <div class="qs-stream-actions">
                      <button type="button" id="qs-ai-logtab-raw" class="qs-stream-tab active" onclick="QulasExt.setAIStreamView('stream')">Live</button>
                      <button type="button" id="qs-ai-logtab-log" class="qs-stream-tab" onclick="QulasExt.setAIStreamView('log')">Event</button>
                      <button type="button" class="qs-stream-mini-btn" onclick="QulasExt.copyAIStreamOutput()" title="Salin output/log">Salin</button>
                      <button type="button" class="qs-stream-mini-btn" onclick="QulasExt.clearAIStreamLog()" title="Bersihkan log">Hapus</button>
                    </div>
                  </div>
                  <div id="qs-ai-stream-output" class="qs-stream-output"></div>
                </div>

                <div id="qs-ai-done-bar" class="hidden qs-ai-done-bar">
                  <span id="qs-ai-done-text">Hasil siap digunakan.</span>
                  <div class="qs-ai-done-actions">
                    <button type="button" id="qs-ai-done-tour" onclick="QulasExt.playLastAITour()" class="hidden px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold shrink-0">▶ Putar Tour</button>
                    <button type="button" id="qs-ai-done-open" onclick="QulasExt.openLastAIResult()" class="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shrink-0">Lihat Hasil</button>
                  </div>
                </div>
              </div>
              <div class="px-4 md:px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/90 flex items-center justify-end gap-2 shrink-0">
                <button type="button" id="qs-ai-stop" onclick="QulasExt.stopAIGenerate()" class="hidden px-3.5 py-2 text-xs font-semibold bg-rose-600 hover:bg-rose-700 text-white rounded-lg">Stop</button>
                <button type="button" onclick="document.getElementById('qs-ai-studio-modal').classList.add('hidden')" class="px-3.5 py-2 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg">Tutup</button>
                <button type="button" id="qs-ai-submit" onclick="QulasExt.runAIGenerate()" class="px-4 md:px-5 py-2 text-xs font-semibold bg-sky-600 hover:bg-sky-700 text-white rounded-lg shadow-sm">Generate Components</button>
              </div>
            </div>
          `;
          document.body.appendChild(modal);

          const streamToggle = modal.querySelector('#qs-ai-stream-toggle');
          streamToggle.checked = isStreamPrefOn();
          streamToggle.addEventListener('change', () => {
            try { localStorage.setItem('qs_ai_stream_mode', streamToggle.checked ? '1' : '0'); } catch (e) {}
          });
          const autoTourToggle = modal.querySelector('#qs-ai-autotour-toggle');
          autoTourToggle.checked = isAutoTourPrefOn();
          autoTourToggle.addEventListener('change', () => {
            try { localStorage.setItem('qs_ai_auto_tour', autoTourToggle.checked ? '1' : '0'); } catch (e) {}
          });
          const autoCloseToggle = modal.querySelector('#qs-ai-autoclose-toggle');
          autoCloseToggle.checked = isAutoClosePrefOn();
          autoCloseToggle.addEventListener('change', () => {
            try { localStorage.setItem('qs_ai_auto_close', autoCloseToggle.checked ? '1' : '0'); } catch (e) {}
          });
        }
        QulasExt.syncAIProviderBadges();
        QulasExt.setAIMode(mode);
        const stEl = document.getElementById('qs-ai-status');
        if (stEl) stEl.classList.add('hidden');
        QulasExt.renderAIStreamPanel();
        modal.classList.remove('hidden');
      };

      // Redirect existing openAIModal button to the new server-side AI Studio
      mip.global.openAIModal = () => QulasExt.openAIStudio('component');

      QulasExt.runAIGenerate = async () => {
        const promptEl = document.getElementById('qs-ai-prompt');
        const langEl = document.getElementById('qs-ai-lang');
        const statusEl = document.getElementById('qs-ai-status');
        const btn = document.getElementById('qs-ai-submit');
        const stopBtn = document.getElementById('qs-ai-stop');
        const streamToggle = document.getElementById('qs-ai-stream-toggle');
        const autoTourToggle = document.getElementById('qs-ai-autotour-toggle');
        const autoCloseToggle = document.getElementById('qs-ai-autoclose-toggle');
        const prompt = (promptEl?.value || '').trim();
        const language = langEl?.value || 'id';
        const useStream = streamToggle ? streamToggle.checked : isStreamPrefOn();
        const includeTour = autoTourToggle ? autoTourToggle.checked : isAutoTourPrefOn();
        const autoClose = autoCloseToggle ? autoCloseToggle.checked : isAutoClosePrefOn();

        if (!prompt) {
          QulasExt.toast('Tulis deskripsi terlebih dahulu.', 'error');
          return;
        }
        const textProv = QulasExt.getActiveTextProvider ? QulasExt.getActiveTextProvider() : { id: 'gemini', type: 'gemini', name: 'Gemini', model: 'gemini-helium' };
        const provLabel = `${textProv.name || textProv.id} · ${textProv.model || ''}`;
        const st = QulasExt.aiStreamState;
        if (st.abortCtrl) {
          try { st.abortCtrl.abort(); } catch (e) {}
        }
        if (st.timerId) {
          clearInterval(st.timerId);
          st.timerId = null;
        }

        const abortCtrl = new AbortController();
        st.running = true;
        st.logs = [];
        st.rawText = '';
        st.chars = 0;
        st.chunks = 0;
        st.elapsedMs = 0;
        st.startedAt = Date.now();
        st.abortCtrl = abortCtrl;
        st.lastResultMode = QulasExt.aiMode;
        st.lastResultSummary = '';
        st.lastTour = null;
        st.lastGeneratedComponents = [];
        st.view = useStream ? 'stream' : 'log';

        st.timerId = setInterval(() => {
          if (!st.running) return;
          const meta = document.getElementById('qs-ai-stream-meta');
          if (meta) {
            const secVal = ((Date.now() - st.startedAt) / 1000).toFixed(1);
            meta.textContent = `${secVal}s · ${st.chars.toLocaleString('id-ID')} kar · ${st.chunks} chunk`;
          }
        }, 120);

        btn.disabled = true;
        btn.textContent = useStream ? 'Streaming...' : 'Generating...';
        if (stopBtn) stopBtn.classList.remove('hidden');
        statusEl.classList.add('hidden');
        const modeText = QulasExt.aiMode === 'component'
          ? 'komponen'
          : (QulasExt.aiMode === 'update' ? 'pembaruan komponen' : 'flow');
        QulasExt.appendAIStreamLog(`Memulai ${modeText} via ${provLabel} (${useStream ? 'Streaming SSE' : 'JSON Standard'})...`, 'info');

        let logMeta = {
          kind: QulasExt.aiMode === 'update' ? 'update_component' : (QulasExt.aiMode === 'flow' ? 'generate_flow' : 'generate_component'),
          scope: QulasExt.aiMode === 'update' ? (QulasExt.aiUpdateContext?.scope || 'all') : 'new',
          prompt,
          language,
          providerName: textProv.name || textProv.id || '',
          providerModel: textProv.model || '',
          streamed: useStream,
          targetNames: [],
          targetKeys: [],
        };

        try {
          const isGemini = textProv.type === 'gemini';
          let customProvPayload = textProv;
          if (!isGemini) {
            let parsedExtra;
            try { parsedExtra = QulasExt.parseExtraBodySafe(textProv.extraBody); } catch (e) { throw new Error('Extra JSON Body pada provider tidak valid.'); }
            customProvPayload = { ...textProv, extraBody: parsedExtra };
          }

          const streamCallbacks = {
            signal: abortCtrl.signal,
            onStatus: (info) => {
              if (info?.message) QulasExt.appendAIStreamLog(info.message, 'info');
            },
            onDelta: (piece, meta) => {
              st.rawText += piece;
              st.chars = meta?.chars ?? st.rawText.length;
              st.chunks = meta?.chunks ?? (st.chunks + 1);
              st.elapsedMs = meta?.elapsedMs ?? (Date.now() - st.startedAt);
              QulasExt.renderAIStreamPanel();
            },
          };

          let data;
          if (QulasExt.aiMode === 'update') {
            if (QulasExt.stagingIndex >= 0 && QulasExt.syncActiveEditorIntoStaging) {
              QulasExt.syncActiveEditorIntoStaging(true);
            }
            const targets = QulasExt.getActiveUpdateTargets();
            if (targets.length === 0) {
              throw new Error('Tidak ada komponen yang dipilih untuk diperbarui.');
            }
            if (targets.length > 20) {
              throw new Error('Maksimal 20 komponen per satu permintaan pembaruan AI.');
            }
            const preserveStructure = QulasExt.aiUpdateContext?.preserveStructure !== false;
            const componentsPayload = targets.map((t) => ({
              targetKey: t.key,
              id: t.raw?.id || '',
              ...t.serialized,
            }));
            logMeta.targetNames = targets.map((t) => t.serialized.name || 'Component');
            logMeta.targetKeys = targets.map((t) => t.key);
            logMeta.scope = QulasExt.aiUpdateContext?.scope || 'all';

            const endpoint = isGemini ? '/api/gemini/generate-component' : '/api/ai/custom-text';
            const apiKey = QulasExt.getEffectiveProviderApiKey(textProv);
            const body = isGemini
              ? { mode: 'update_component', prompt, language, model: textProv.model, apiKey, stream: useStream, components: componentsPayload, preserveStructure }
              : { mode: 'update_component', prompt, language, stream: useStream, components: componentsPayload, preserveStructure, provider: { ...customProvPayload, apiKey } };

            QulasExt.appendAIStreamLog(`Mengirim ${targets.length} komponen ke AI (${logMeta.targetNames.join(', ')})...`, 'info');
            if (useStream) {
              data = await QulasExt.callAIStreamEndpoint(endpoint, body, streamCallbacks, () => (
                isGemini
                  ? QulasExt.directGeminiTextStream({ mode: 'update_component', prompt, language, model: textProv.model, apiKey, components: componentsPayload, preserveStructure }, streamCallbacks)
                  : QulasExt.directCustomTextStream({ mode: 'update_component', prompt, language, provider: { ...customProvPayload, apiKey }, components: componentsPayload, preserveStructure }, streamCallbacks)
              ));
            } else {
              data = await QulasExt.callAIJsonEndpoint(endpoint, body, () => (
                isGemini
                  ? QulasExt.directGeminiTextCall({ mode: 'update_component', prompt, language, model: textProv.model, apiKey, components: componentsPayload, preserveStructure })
                  : QulasExt.directCustomTextCall({ mode: 'update_component', prompt, language, provider: { ...customProvPayload, apiKey }, components: componentsPayload, preserveStructure })
              ));
              st.rawText = JSON.stringify(data, null, 2);
              st.chars = st.rawText.length;
              st.chunks = 1;
            }

            const returned = Array.isArray(data?.components)
              ? data.components
              : (data?.template ? [data] : []);
            if (returned.length === 0) {
              throw new Error('Respons AI tidak berisi komponen hasil pembaruan.');
            }

            const usedTargetIdx = new Set();
            const findTargetForReturned = (ret, rIdx) => {
              if (ret?.targetKey) {
                const i = targets.findIndex((t, ti) => !usedTargetIdx.has(ti) && t.key === ret.targetKey);
                if (i >= 0) return i;
              }
              if (ret?.id) {
                const i = targets.findIndex((t, ti) => !usedTargetIdx.has(ti) && t.raw?.id && t.raw.id === ret.id);
                if (i >= 0) return i;
              }
              if (returned.length === targets.length && !usedTargetIdx.has(rIdx)) {
                return rIdx;
              }
              return targets.findIndex((_t, ti) => !usedTargetIdx.has(ti));
            };

            let updatedCount = 0;
            const updatedNames = [];
            const activeStagingKey = QulasExt.stagingIndex >= 0 ? state.stagingList[QulasExt.stagingIndex]?._qsKey : null;
            let needReloadEditor = false;
            let updatedEditorDirect = false;

            returned.forEach((ret, rIdx) => {
              const ti = findTargetForReturned(ret, rIdx);
              if (ti < 0) return;
              usedTargetIdx.add(ti);
              const tgt = targets[ti];
              const prev = tgt.raw || {};
              const normIcon = QulasExt.normalizeSvgTo24(ret.icon || prev.icon || '').svg;
              const srcPorts = Array.isArray(ret.ports) && ret.ports.length > 0 ? ret.ports : (tgt.serialized.ports || []);
              const cleanPorts = srcPorts.map((p, i) => {
                const rawLbl = typeof p.label === 'string' ? p.label.trim().toUpperCase() : '';
                const normLbl = /^[A-Z][0-9]{1,2}$/.test(rawLbl) ? rawLbl : undefined;
                return {
                  ...p,
                  x: Math.round(Number(p.x) || 0),
                  y: Math.round(Number(p.y) || 0),
                  type: p.type || 'in',
                  portId: p.portId || `port-${i}`,
                  ...(normLbl ? { label: normLbl } : {}),
                  ...(typeof p.description === 'string' && p.description.trim() ? { description: p.description.trim() } : {}),
                  className: p.className || (p.type === 'out' ? 'bg-teal-500' : 'bg-orange-500'),
                };
              });
              const cleanScript = {};
              const rawScript = ret.script && typeof ret.script === 'object' ? ret.script : (tgt.serialized.script || {});
              Object.keys(rawScript).forEach((k) => {
                cleanScript[k] = typeof rawScript[k] === 'function' ? rawScript[k].toString() : String(rawScript[k]);
              });
              if (!cleanScript.main) cleanScript.main = 'function(data, scope, portId) { return data; }';

              const merged = {
                id: preserveStructure && prev.id ? prev.id : (ret.id || prev.id || mip.createUUID()),
                name: ret.name || tgt.serialized.name || 'AI Component',
                description: ret.description ?? tgt.serialized.description ?? '',
                icon: normIcon,
                template: ret.template || tgt.serialized.template,
                style: ret.style ?? tgt.serialized.style ?? '',
                ports: cleanPorts,
                state: ret.state && typeof ret.state === 'object' ? ret.state : (tgt.serialized.state || {}),
                script: cleanScript,
                tour: ret.tour || prev.tour || null,
              };

              if (tgt.source === 'editor') {
                QulasExt.applyUpdatedComponentToEditor(merged);
                updatedEditorDirect = true;
              } else {
                const liveIdx = state.stagingList.findIndex((item) => QulasExt.ensureStagingKey(item) === tgt.key);
                if (liveIdx < 0) return;
                const nextRev = (Number(state.stagingList[liveIdx]?._rev) || 1) + 1;
                state.stagingList[liveIdx] = {
                  ...merged,
                  _qsKey: tgt.key,
                  _rev: nextRev,
                  _lastUpdatedPrompt: prompt.slice(0, 300),
                  _lastUpdatedAt: Date.now(),
                };
                QulasExt.stagingStatus[tgt.key] = 'ai_updated';
                if (activeStagingKey && activeStagingKey === tgt.key) {
                  needReloadEditor = true;
                }
              }
              updatedCount += 1;
              updatedNames.push(merged.name);
            });

            if (needReloadEditor && QulasExt.stagingIndex >= 0 && state.stagingList[QulasExt.stagingIndex]) {
              QulasExt.applyUpdatedComponentToEditor(state.stagingList[QulasExt.stagingIndex]);
            }
            if (mip.global.renderStagingList) mip.global.renderStagingList();
            if (QulasExt.renderStagingNavigator) QulasExt.renderStagingNavigator();

            st.elapsedMs = Date.now() - st.startedAt;
            st.lastResultMode = updatedEditorDirect ? 'update_editor' : 'update';
            const aiSummary = typeof data?.summary === 'string' && data.summary.trim() ? data.summary.trim() : '';
            const summaryMsg = `${updatedCount}/${targets.length} komponen diperbarui (${updatedNames.join(', ')})${aiSummary ? ' — ' + aiSummary : ''}`;
            st.lastResultSummary = summaryMsg;
            st.running = false;
            QulasExt.appendAIStreamLog(`✓ Selesai! ${summaryMsg}`, 'success');
            QulasExt.toast(`${updatedCount} komponen berhasil diperbarui dengan AI!`, 'success');
            QulasExt.appendAIPromptLog({
              ...logMeta,
              status: 'success',
              summary: summaryMsg,
              chars: st.chars,
              elapsedMs: st.elapsedMs,
            });
            if (autoClose) {
              document.getElementById('qs-ai-studio-modal').classList.add('hidden');
              if (!updatedEditorDirect) mip.global.toggleStagingModal(true);
            }
          } else if (QulasExt.aiMode === 'component') {
            const endpoint = isGemini ? '/api/gemini/generate-component' : '/api/ai/custom-text';
            const apiKey = QulasExt.getEffectiveProviderApiKey(textProv);
            // Phase 1: Always focus 100% on designing & coding the best component first (includeTour: false)
            const body = isGemini
              ? { prompt, language, model: textProv.model, apiKey, stream: useStream, includeTour: false }
              : { mode: 'component', prompt, language, stream: useStream, includeTour: false, provider: { ...customProvPayload, apiKey } };

            if (includeTour) {
              QulasExt.appendAIStreamLog('[Fase 1/2] Membuat komponen terlebih dahulu sebelum menyusun koreografi Tour...', 'info');
            }
            if (useStream) {
              data = await QulasExt.callAIStreamEndpoint(endpoint, body, streamCallbacks, () => (
                isGemini
                  ? QulasExt.directGeminiTextStream({ mode: 'component', prompt, language, includeTour: false, model: textProv.model, apiKey }, streamCallbacks)
                  : QulasExt.directCustomTextStream({ mode: 'component', prompt, language, includeTour: false, provider: { ...customProvPayload, apiKey } }, streamCallbacks)
              ));
            } else {
              data = await QulasExt.callAIJsonEndpoint(endpoint, body, () => (
                isGemini
                  ? QulasExt.directGeminiTextCall({ mode: 'component', prompt, language, includeTour: false, model: textProv.model, apiKey })
                  : QulasExt.directCustomTextCall({ mode: 'component', prompt, language, includeTour: false, provider: { ...customProvPayload, apiKey } })
              ));
              st.rawText = JSON.stringify(data, null, 2);
              st.chars = st.rawText.length;
              st.chunks = 1;
            }

            const comps = Array.isArray(data.components) ? data.components : [data];
            comps.forEach((c) => {
              if (!c.id) c.id = mip.createUUID();
              if (c.icon) c.icon = QulasExt.normalizeSvgTo24(c.icon).svg;
              if (Array.isArray(c.ports)) {
                let inSeq = 0;
                let outSeq = 0;
                c.ports = c.ports.map((p, idx) => {
                  const pType = p.type === 'out' ? 'out' : 'in';
                  const rawLbl = typeof p.label === 'string' ? p.label.trim().toUpperCase() : '';
                  const autoLbl = pType === 'out' ? `O${++outSeq}` : `I${++inSeq}`;
                  const normLbl = /^[A-Z][0-9]{1,2}$/.test(rawLbl) ? rawLbl : autoLbl;
                  return {
                    ...p,
                    type: pType,
                    portId: p.portId || `port-${idx}`,
                    label: normLbl,
                    ...(typeof p.description === 'string' && p.description.trim() ? { description: p.description.trim() } : {}),
                  };
                });
              }
              QulasExt.ensureStagingKey(c);
              c._rev = 1;
            });

            // Save Phase 1 result immediately so a Phase 2 error/cancel never loses generated components
            state.stagingList = [...state.stagingList, ...comps];
            if (data.example) {
              if (!state.stagedExamples) state.stagedExamples = [];
              state.stagedExamples.push(data.example);
            }
            st.lastGeneratedComponents = comps;
            const compNames = comps.map((c) => c.name || 'Component');
            QulasExt.appendAIStreamLog(`✓ Fase 1 selesai: ${comps.length} komponen siap (${compNames.join(', ')}).`, 'success');

            // Phase 2: Observe the actually generated component(s) and generate runnable interactive Tour choreography
            let generatedTour = null;
            if (includeTour && !abortCtrl.signal.aborted) {
              QulasExt.appendAIStreamLog('[Fase 2/2] Mengamati struktur, port (I1/O1), tombol & skrip komponen untuk membuat Tour lengkap...', 'info');
              btn.textContent = useStream ? 'Menyusun Tour...' : 'Membuat Tour...';
              st.rawText += '\n\n--- [FASE 2/2: KOREOGRAFI TOUR INTERAKTIF] ---\n';
              QulasExt.renderAIStreamPanel();
              try {
                const palette = QulasExt.collectTourPalette();
                generatedTour = await QulasExt.generateTourChoreography({
                  kind: 'component',
                  prompt,
                  language,
                  generatedData: comps,
                  palette,
                  textProv,
                  customProvPayload,
                  useStream,
                  streamCallbacks,
                });
                if (generatedTour && Array.isArray(generatedTour.steps) && generatedTour.steps.length > 0 && comps[0]) {
                  comps[0].tour = generatedTour;
                  const sIdx = state.stagingList.findIndex((item) => item._qsKey && item._qsKey === comps[0]._qsKey);
                  if (sIdx >= 0) state.stagingList[sIdx].tour = generatedTour;
                  if (mip.global.renderStagingList) mip.global.renderStagingList();
                  QulasExt.appendAIStreamLog(`✓ Fase 2 selesai: ${generatedTour.steps.length} langkah Tour interaktif siap diputar!`, 'success');
                } else {
                  generatedTour = null;
                  QulasExt.appendAIStreamLog('⚠ Fase 2 tidak menghasilkan langkah Tour valid; komponen tetap tersimpan.', 'warn');
                }
              } catch (tourErr) {
                if (tourErr?.name === 'AbortError') throw tourErr;
                QulasExt.appendAIStreamLog(`⚠ Fase 2 Tour gagal (${tourErr?.message || 'error'}); komponen Fase 1 tetap aman tersimpan.`, 'warn');
              }
            }
            st.lastTour = generatedTour;

            st.elapsedMs = Date.now() - st.startedAt;
            st.lastResultMode = 'component';
            st.lastResultSummary = `${comps.length} komponen siap ditinjau${generatedTour ? ` + Tour ${generatedTour.steps.length} langkah` : ''} (${provLabel}).`;
            st.running = false;
            QulasExt.appendAIStreamLog(`✓ Selesai! ${comps.length} komponen masuk ke Staging List${generatedTour ? ` (${generatedTour.steps.length} langkah tour siap diputar)` : ''}.`, 'success');
            QulasExt.toast(`${comps.length} komponen berhasil dibuat${generatedTour ? ' + Tour!' : ''}`, 'success');
            QulasExt.appendAIPromptLog({
              ...logMeta,
              targetNames: compNames,
              targetKeys: comps.map((c) => c._qsKey || ''),
              status: 'success',
              summary: `${comps.length} komponen dibuat: ${compNames.join(', ')}${generatedTour ? ` (+Tour ${generatedTour.steps.length} langkah)` : ''}`,
              chars: st.chars,
              elapsedMs: st.elapsedMs,
            });
            if (autoClose) {
              document.getElementById('qs-ai-studio-modal').classList.add('hidden');
              mip.global.toggleStagingModal(true);
            }
          } else {
            const palette = [];
            const dummyMip = { theme: mip4U.theme || { set: 'sky' }, createUUID: () => 't', emit: () => {}, global: {} };
            (mip4U.components || []).forEach((grp) => {
              (grp.data || []).forEach((c) => {
                let cfg = c.savedConfig;
                if (!cfg && typeof c.init === 'function') {
                  try { cfg = c.init(dummyMip); } catch (e) {}
                }
                palette.push({
                  id: c.id,
                  name: c.name,
                  ports: (cfg?.ports || []).map((p, i) => ({ portId: p.portId || `port-${i}`, type: p.type, ...(p.label ? { label: p.label } : {}) })),
                  state: cfg?.state || {},
                });
              });
            });

            const endpoint = isGemini ? '/api/gemini/generate-flow' : '/api/ai/custom-text';
            const apiKey = QulasExt.getEffectiveProviderApiKey(textProv);
            // Phase 1: Focus 100% on designing & wiring the best flow first (includeTour: false)
            const body = isGemini
              ? { prompt, palette, language, model: textProv.model, apiKey, stream: useStream, includeTour: false }
              : { mode: 'flow', prompt, palette, language, stream: useStream, includeTour: false, provider: { ...customProvPayload, apiKey } };

            if (includeTour) {
              QulasExt.appendAIStreamLog('[Fase 1/2] Membangun flow terlebih dahulu sebelum menyusun koreografi Tour...', 'info');
            }
            if (useStream) {
              data = await QulasExt.callAIStreamEndpoint(endpoint, body, streamCallbacks, () => (
                isGemini
                  ? QulasExt.directGeminiTextStream({ mode: 'flow', prompt, palette, language, includeTour: false, model: textProv.model, apiKey }, streamCallbacks)
                  : QulasExt.directCustomTextStream({ mode: 'flow', prompt, palette, language, includeTour: false, provider: { ...customProvPayload, apiKey } }, streamCallbacks)
              ));
            } else {
              data = await QulasExt.callAIJsonEndpoint(endpoint, body, () => (
                isGemini
                  ? QulasExt.directGeminiTextCall({ mode: 'flow', prompt, palette, language, includeTour: false, model: textProv.model, apiKey })
                  : QulasExt.directCustomTextCall({ mode: 'flow', prompt, palette, language, includeTour: false, provider: { ...customProvPayload, apiKey } })
              ));
              st.rawText = JSON.stringify(data, null, 2);
              st.chars = st.rawText.length;
              st.chunks = 1;
            }

            // Apply Phase 1 flow to canvas first so Phase 2 observes the actual mounted nodes/ports/connections
            QulasExt.applyGeneratedFlow(data, language, false);
            const activeTabObj = (mip4U.data || [])[mip4U.data.length - 1];
            const nodeCnt = (data.nodes || []).length;
            const connCnt = (data.connections || []).length;
            QulasExt.appendAIStreamLog(`✓ Fase 1 selesai: Flow "${data.title || 'AI Flow'}" (${nodeCnt} node, ${connCnt} koneksi) terpasang di kanvas.`, 'success');

            let flowTour = null;
            if (includeTour && !abortCtrl.signal.aborted) {
              QulasExt.appendAIStreamLog('[Fase 2/2] Mengamati node, koneksi & port di kanvas untuk membuat koreografi Tour lengkap...', 'info');
              btn.textContent = useStream ? 'Menyusun Tour...' : 'Membuat Tour...';
              st.rawText += '\n\n--- [FASE 2/2: KOREOGRAFI TOUR FLOW] ---\n';
              QulasExt.renderAIStreamPanel();
              try {
                const tourPalette = QulasExt.collectTourPalette();
                flowTour = await QulasExt.generateTourChoreography({
                  kind: 'flow',
                  prompt,
                  language,
                  generatedData: {
                    title: data.title || activeTabObj?.title || 'AI Flow',
                    description: data.description || '',
                    customComponents: Array.isArray(data.customComponents) ? data.customComponents : [],
                    nodes: activeTabObj?.fill?.data || data.nodes || [],
                    connections: activeTabObj?.fill?.connections || data.connections || [],
                  },
                  palette: tourPalette,
                  textProv,
                  customProvPayload,
                  useStream,
                  streamCallbacks,
                });
                if (flowTour && Array.isArray(flowTour.steps) && flowTour.steps.length > 0 && activeTabObj) {
                  activeTabObj.tour = flowTour;
                  if (QulasExt.scheduleAutoSave) QulasExt.scheduleAutoSave();
                  QulasExt.appendAIStreamLog(`✓ Fase 2 selesai: ${flowTour.steps.length} langkah Tour interaktif siap diputar!`, 'success');
                } else {
                  flowTour = null;
                  QulasExt.appendAIStreamLog('⚠ Fase 2 tidak menghasilkan langkah Tour valid; flow tetap terpasang.', 'warn');
                }
              } catch (tourErr) {
                if (tourErr?.name === 'AbortError') throw tourErr;
                QulasExt.appendAIStreamLog(`⚠ Fase 2 Tour gagal (${tourErr?.message || 'error'}); flow Fase 1 tetap aman terpasang.`, 'warn');
              }
            }
            st.lastTour = flowTour;

            st.elapsedMs = Date.now() - st.startedAt;
            st.lastResultMode = 'flow';
            st.lastResultSummary = `Flow "${data.title || 'AI Flow'}" dipasang di kanvas${flowTour ? ` (+Tour ${flowTour.steps.length} langkah)` : ''}.`;
            st.running = false;
            QulasExt.appendAIStreamLog(`✓ Selesai! Flow "${data.title || 'AI Flow'}" (${nodeCnt} node, ${connCnt} koneksi${flowTour ? `, ${flowTour.steps.length} langkah tour` : ''}) siap digunakan.`, 'success');
            QulasExt.toast(`Flow "${data.title || 'AI Flow'}" berhasil dibuat${flowTour ? ' + Tour!' : ''}`, 'success');
            QulasExt.appendAIPromptLog({
              ...logMeta,
              targetNames: data.title ? [data.title] : [],
              status: 'success',
              summary: `Flow "${data.title || 'AI Flow'}" (${nodeCnt} node, ${connCnt} koneksi)${flowTour ? ` (+Tour ${flowTour.steps.length} langkah)` : ''}`,
              chars: st.chars,
              elapsedMs: st.elapsedMs,
            });
            if (autoClose) {
              document.getElementById('qs-ai-studio-modal').classList.add('hidden');
            }
          }
        } catch (err) {
          st.running = false;
          st.elapsedMs = Date.now() - st.startedAt;
          const isAbort = err?.name === 'AbortError';
          const errMsg = isAbort ? 'Streaming dibatalkan.' : (err?.message || 'Terjadi kesalahan saat generate.');
          QulasExt.appendAIStreamLog(isAbort ? errMsg : `✕ Error: ${errMsg}`, isAbort ? 'warn' : 'error');
          QulasExt.appendAIPromptLog({
            ...logMeta,
            status: isAbort ? 'aborted' : 'error',
            errorMessage: errMsg,
            chars: st.chars,
            elapsedMs: st.elapsedMs,
          });
          statusEl.className = 'text-xs rounded-lg px-3 py-2 border border-red-300 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300';
          statusEl.textContent = errMsg;
          statusEl.classList.remove('hidden');
        } finally {
          st.running = false;
          st.abortCtrl = null;
          if (st.timerId) {
            clearInterval(st.timerId);
            st.timerId = null;
          }
          btn.disabled = false;
          if (stopBtn) stopBtn.classList.add('hidden');
          QulasExt.setAIMode(QulasExt.aiMode);
          QulasExt.renderAIStreamPanel();
        }
      };
    },

    registerSerializedComponent(raw, groupName = 'Custom') {
      if (!raw) return null;
      const compId = raw.id || mip4U.createUUID();
      const icon = QulasExt.normalizeSvgTo24(raw.icon || '').svg;
      const src = raw.savedConfig || raw;
      const cleanPorts = (src.ports || []).map((p, i) => {
        const rawLbl = typeof p.label === 'string' ? p.label.trim().toUpperCase() : '';
        const normLbl = /^[A-Z][0-9]{1,2}$/.test(rawLbl) ? rawLbl : undefined;
        return {
          x: Math.round(Number(p.x) || 0),
          y: Math.round(Number(p.y) || 0),
          type: p.type || 'in',
          portId: p.portId || `port-${i}`,
          ...(normLbl ? { label: normLbl } : {}),
          ...(typeof p.description === 'string' && p.description.trim() ? { description: p.description.trim() } : {}),
          className: p.className || (p.type === 'out' ? 'bg-teal-500' : 'bg-orange-500'),
        };
      });
      const scriptStr = {};
      if (src.script && typeof src.script === 'object') {
        Object.keys(src.script).forEach((k) => {
          let rawFn = typeof src.script[k] === 'function' ? src.script[k].toString() : String(src.script[k]);
          // Keep persisted scripts portable (never save private helper names into Firebase/IndexedDB)
          rawFn = rawFn.replace(
            /window\.__qsResolveCmp\(\s*([^,]+?)\s*,\s*\(function\(\)\{try\{return scope\}catch\(_\)\{return null\}\}\)\(\)\s*,\s*this\s*\)/g,
            (_, recv) => (recv.trim() === 'this' ? 'this.element' : `${recv.trim()}.closest('.cmp-ctr')`)
          );
          scriptStr[k] = rawFn;
        });
      }
      if (!scriptStr.main) scriptStr.main = 'function(data, scope, portId) { return data; }';

      const fixedConfig = {
        style: src.style || '',
        template: src.template || '<div class="p-3 bg-white border rounded-lg">Node</div>',
        ports: cleanPorts,
        state: src.state && typeof src.state === 'object' ? JSON.parse(JSON.stringify(src.state)) : {},
        script: scriptStr,
        tour: src.tour || raw.tour || null,
      };
      const newComp = {
        id: compId,
        name: raw.name || 'Custom Component',
        type: 'init',
        icon,
        savedConfig: fixedConfig,
        tour: fixedConfig.tour,
        isSystem: false,
        init: () => fixedConfig,
      };
      let grp = mip4U.components.find((g) => g.name === groupName);
      if (!grp) {
        grp = { name: groupName, type: 'group', data: [] };
        mip4U.components.push(grp);
      }
      const existingIdx = grp.data.findIndex((c) => c.id === compId);
      if (existingIdx >= 0) grp.data[existingIdx] = newComp;
      else grp.data.push(newComp);
      if (mip4U.global.refreshSidebar) mip4U.global.refreshSidebar();
      return newComp;
    },

    applyGeneratedFlow(data, language = 'id', includeTour = true) {
      // 1. Register any custom components returned by AI
      if (Array.isArray(data.customComponents) && data.customComponents.length > 0) {
        data.customComponents.forEach((cc) => this.registerSerializedComponent(cc, 'AI Flow Components'));
      }

      // 2. Create a new tab
      const tabId = mip4U.createUUID();
      const newTab = {
        id: tabId,
        title: data.title || 'AI Flow',
        description: data.description || '',
        fill: {
          type: 'flowEditor',
          pan: { x: 0, y: 0 },
          zoom: 1,
          data: (data.nodes || []).map((n, i) => ({
            id: n.id || `nd-ai-${i}-${Date.now()}`,
            type: n.type,
            position: n.position || { x: 100 + i * 240, y: 120 },
            state: n.state && typeof n.state === 'object' ? n.state : {},
          })),
          connections: (data.connections || []).map((c, i) => ({
            id: c.id || `conn-ai-${i}-${Date.now()}`,
            source: c.source,
            target: c.target,
          })),
        },
      };

      const tabContents = document.getElementById('tab-contents');
      const flowPlugin = mip4U.plugins.data.find((plg) => plg.name === 'flowEditor');
      if (tabContents && flowPlugin) {
        const div = document.createElement('div');
        div.id = `tab-${tabId}`;
        div.className = 'tab-content hidden h-full';
        div.setAttribute('data-content', tabId);
        div.innerHTML = mip4U.callPlugin(flowPlugin);
        tabContents.appendChild(div);
      }
      mip4U.data.push(newTab);
      if (mip4U.global.renderTabs) mip4U.global.renderTabs();
      const btn = document.querySelector(`[data-tab="${tabId}"] button`);
      if (btn && mip4U.global.tabClick) mip4U.global.tabClick(null, btn);

      // Attach AI generated tour so user can play it immediately!
      let flowTour = null;
      if (includeTour !== false && Array.isArray(data.tourSteps) && data.tourSteps.length > 0) {
        flowTour = {
          title: data.title || 'Panduan Flow',
          language: language === 'id' ? 'id-ID' : 'en-US',
          description: data.description || '',
          steps: data.tourSteps.map((s, i) => ({
            id: `step-${i}`,
            action: 'spotlight',
            targetNodeId: s.nodeId,
            title: s.title || `Langkah ${i + 1}`,
            narration: s.narration || '',
          })),
        };
        newTab.tour = flowTour;
      }
      if (this.scheduleAutoSave) this.scheduleAutoSave();
      return flowTour;
    },

    // --- OFFICIAL COMPONENT TOUR RECORDER & TTS PLAYER ---
    loadTourDraftIntoEditor(tourData) {
      this.tour.currentDraft = tourData && typeof tourData === 'object'
        ? JSON.parse(JSON.stringify(tourData))
        : { title: 'Panduan Resmi', language: 'id-ID', description: '', steps: [] };
      if (!Array.isArray(this.tour.currentDraft.steps)) this.tour.currentDraft.steps = [];
      this.renderTourEditorTab();
    },

    renderTourEditorTab() {
      const container = document.getElementById('ce-tab-tour');
      if (!container) return;
      const d = this.tour.currentDraft;
      const stepsHtml = d.steps.length === 0
        ? `<div class="text-center py-10 px-4 border border-dashed border-slate-300 dark:border-slate-700 rounded-xl text-sm text-slate-500">
            Belum ada langkah panduan.<br>Klik <strong>Mulai Rekam Gerakan</strong> agar sistem menjiplak aksi Anda (tambah node, geser, hubungkan kabel, klik) atau tambah langkah manual.
          </div>`
        : d.steps.map((st, idx) => `
          <div class="p-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 space-y-2">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-2 min-w-0">
                <span class="text-[11px] font-mono font-bold text-sky-600 tabular-nums">#${idx + 1}</span>
                <span class="text-[11px] font-semibold uppercase tracking-wide text-slate-500">${QulasExt.escapeHtml(st.action || 'spotlight')}</span>
                <input type="text" value="${QulasExt.escapeHtml(st.title || '')}" placeholder="Judul langkah" onchange="QulasExt.updateTourStep(${idx}, 'title', this.value)"
                  class="text-xs font-semibold border border-slate-200 dark:border-slate-700 rounded-md px-2 py-1 bg-slate-50 dark:bg-slate-800 w-44">
              </div>
              <div class="flex items-center gap-1">
                <button type="button" onclick="QulasExt.speakText(QulasExt.tour.currentDraft.steps[${idx}].narration, QulasExt.tour.currentDraft.language)" class="px-2 py-1 text-[11px] font-semibold rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800" title="Tes Suara TTS">▶ Suara</button>
                <button type="button" onclick="QulasExt.moveTourStep(${idx}, -1)" class="px-1.5 py-1 text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white">↑</button>
                <button type="button" onclick="QulasExt.moveTourStep(${idx}, 1)" class="px-1.5 py-1 text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white">↓</button>
                <button type="button" onclick="QulasExt.deleteTourStep(${idx})" class="px-1.5 py-1 text-xs text-red-500 hover:bg-red-50 dark:hover:bg-red-950/30 rounded">✕</button>
              </div>
            </div>
            <textarea rows="2" placeholder="Cerita / narasi panduan yang akan dibacakan TTS..." oninput="QulasExt.updateTourStep(${idx}, 'narration', this.value)"
              class="w-full text-xs border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 bg-slate-50 dark:bg-slate-800 resize-none">${QulasExt.escapeHtml(st.narration || '')}</textarea>
            <div class="text-[10px] font-mono text-slate-400">${QulasExt.escapeHtml(st.metaSummary || '')}</div>
          </div>
        `).join('');

      container.innerHTML = `
        <div class="h-full overflow-y-auto p-6 space-y-5">
          <div class="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
            <div>
              <h4 class="text-base font-bold">Panduan Resmi Component (Tour & Text-to-Speech)</h4>
              <p class="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Rekam gerakan asli Anda saat merangkai komponen ini menjadi flow beserta cerita suara TTS untuk pengguna lain.</p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <button type="button" id="qs-tour-active-tts-btn" onclick="QulasExt.openAISettingsModal('tts')" class="qs-aip-trigger-btn" title="Pilih atau kelola TTS AI Provider">⚙ TTS: ${QulasExt.escapeHtml(this.getActiveTtsProvider().name)}</button>
              <button type="button" onclick="QulasExt.startTourRecording()" class="px-3.5 py-2 text-xs font-semibold rounded-lg bg-red-600 hover:bg-red-700 text-white">● Mulai Rekam Gerakan</button>
              <button type="button" onclick="QulasExt.autoGenerateTourNarration()" class="px-3.5 py-2 text-xs font-semibold rounded-lg border border-sky-500/40 text-sky-600 hover:bg-sky-50 dark:hover:bg-sky-950/30">Buat Naskah dengan AI</button>
              <button type="button" onclick="QulasExt.playTour(QulasExt.tour.currentDraft)" ${d.steps.length === 0 ? 'disabled' : ''} class="px-3.5 py-2 text-xs font-semibold rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-40 text-white">▶ Putar Tour TTS</button>
            </div>
          </div>

          <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div class="md:col-span-2">
              <label class="block text-xs font-semibold text-slate-500 mb-1">Judul Panduan</label>
              <input type="text" value="${QulasExt.escapeHtml(d.title || '')}" onchange="QulasExt.tour.currentDraft.title = this.value"
                class="w-full text-sm border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 bg-slate-50 dark:bg-slate-800">
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-500 mb-1">Bahasa Suara TTS</label>
              <select onchange="QulasExt.tour.currentDraft.language = this.value" class="w-full text-sm border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 bg-slate-50 dark:bg-slate-800">
                <option value="id-ID" ${d.language === 'id-ID' ? 'selected' : ''}>Bahasa Indonesia (id-ID)</option>
                <option value="en-US" ${d.language === 'en-US' ? 'selected' : ''}>English (en-US)</option>
              </select>
            </div>
          </div>

          <div>
            <label class="block text-xs font-semibold text-slate-500 mb-1">Ringkasan Tujuan Komponen</label>
            <textarea rows="2" placeholder="Jelaskan komponen ini dibuat untuk apa dan cocok dipakai di flow seperti apa..." onchange="QulasExt.tour.currentDraft.description = this.value"
              class="w-full text-xs border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 bg-slate-50 dark:bg-slate-800 resize-none">${QulasExt.escapeHtml(d.description || '')}</textarea>
          </div>

          <div class="space-y-2.5">
            <div class="flex items-center justify-between">
              <h5 class="text-xs font-bold text-slate-600 dark:text-slate-300 tabular-nums">Urutan Langkah (${d.steps.length})</h5>
              <button type="button" onclick="QulasExt.addManualTourStep()" class="text-xs font-semibold text-sky-600 hover:underline">+ Tambah Langkah Penjelasan</button>
            </div>
            ${stepsHtml}
          </div>
        </div>
      `;
    },

    updateTourStep(idx, field, val) {
      if (this.tour.currentDraft.steps[idx]) {
        this.tour.currentDraft.steps[idx][field] = val;
      }
    },

    moveTourStep(idx, dir) {
      const steps = this.tour.currentDraft.steps;
      const to = idx + dir;
      if (to < 0 || to >= steps.length) return;
      [steps[idx], steps[to]] = [steps[to], steps[idx]];
      this.renderTourEditorTab();
    },

    deleteTourStep(idx) {
      this.tour.currentDraft.steps.splice(idx, 1);
      this.renderTourEditorTab();
    },

    addManualTourStep() {
      this.tour.currentDraft.steps.push({
        id: `step-${Date.now()}`,
        action: 'explain',
        title: `Penjelasan ${this.tour.currentDraft.steps.length + 1}`,
        narration: '',
        metaSummary: 'Narasi manual (tanpa aksi canvas)',
      });
      this.renderTourEditorTab();
    },

    async autoGenerateTourNarration() {
      const d = this.tour.currentDraft;
      if (d.steps.length === 0) {
        this.toast('Rekam atau tambahkan minimal 1 langkah dulu.', 'error');
        return;
      }
      const textProv = this.getActiveTextProvider();
      const compName = document.getElementById('ce-inp-name')?.value || 'Komponen';
      this.toast(`Membuat naskah narasi TTS dengan ${textProv.name}...`, 'info');
      try {
        const isGemini = textProv.type === 'gemini';
        let customProvPayload = textProv;
        if (!isGemini) {
          let parsedExtra;
          try { parsedExtra = this.parseExtraBodySafe(textProv.extraBody); } catch (e) { throw new Error('Extra JSON Body pada provider tidak valid.'); }
          customProvPayload = { ...textProv, extraBody: parsedExtra };
        }
        const endpoint = isGemini ? '/api/gemini/generate-tour-script' : '/api/ai/custom-text';
        const apiKey = this.getEffectiveProviderApiKey(textProv);
        const stepSummary = d.steps.map((s) => ({ action: s.action, title: s.title, meta: s.metaSummary }));
        const payload = isGemini
          ? {
              componentName: compName,
              description: d.description,
              language: d.language === 'id-ID' ? 'id' : 'en',
              model: textProv.model,
              apiKey,
              steps: stepSummary,
            }
          : {
              mode: 'tour_script',
              componentName: compName,
              description: d.description,
              language: d.language === 'id-ID' ? 'id' : 'en',
              steps: stepSummary,
              provider: { ...customProvPayload, apiKey },
            };
        const data = await this.callAIJsonEndpoint(endpoint, payload, () => (
          isGemini
            ? this.directGeminiTextCall({
                mode: 'tour_script',
                componentName: compName,
                description: d.description,
                language: d.language === 'id-ID' ? 'id' : 'en',
                steps: stepSummary,
                model: textProv.model,
                apiKey,
              })
            : this.directCustomTextCall({
                mode: 'tour_script',
                componentName: compName,
                description: d.description,
                language: d.language === 'id-ID' ? 'id' : 'en',
                steps: stepSummary,
                provider: { ...customProvPayload, apiKey },
              })
        ));
        if (data.title) d.title = data.title;
        if (Array.isArray(data.steps)) {
          data.steps.forEach((gs, i) => {
            if (d.steps[i] && gs.narration) d.steps[i].narration = gs.narration;
          });
        }
        this.renderTourEditorTab();
        this.toast('Naskah panduan berhasil dibuat! Silakan cek atau putar suara.', 'success');
        this.appendAIPromptLog({
          kind: 'tour_script',
          scope: 'tour',
          prompt: `Buat naskah tour untuk komponen "${compName}" (${d.steps.length} langkah)${d.description ? ': ' + d.description : ''}`,
          language: d.language === 'id-ID' ? 'id' : 'en',
          providerName: textProv.name || textProv.id || '',
          providerModel: textProv.model || '',
          targetNames: [compName],
          status: 'success',
          summary: `${d.steps.length} langkah narasi dibuat`,
        });
      } catch (e) {
        this.appendAIPromptLog({
          kind: 'tour_script',
          scope: 'tour',
          prompt: `Buat naskah tour untuk komponen "${compName}" (${d.steps.length} langkah)`,
          language: d.language === 'id-ID' ? 'id' : 'en',
          providerName: textProv.name || textProv.id || '',
          providerModel: textProv.model || '',
          targetNames: [compName],
          status: 'error',
          errorMessage: e?.message || 'Gagal membuat naskah tour',
        });
        this.toast(e.message, 'error');
      }
    },

    startTourRecording() {
      this.tour.isRecording = true;
      this.tour.recordedNodeMap = {};
      const editorModal = document.getElementById('component-editor-modal');
      if (editorModal) editorModal.classList.add('hidden');
      this.showRecorderBar();
      this.toast('Perekaman Tour aktif! Tambahkan komponen, geser, dan sambungkan port di canvas.', 'info', 4000);
    },

    showRecorderBar() {
      let bar = document.getElementById('qs-tour-recorder');
      if (!bar) {
        bar = document.createElement('div');
        bar.id = 'qs-tour-recorder';
        document.body.appendChild(bar);
      }
      bar.innerHTML = `
        <span class="qs-rec-dot"></span>
        <span class="font-semibold">Merekam Tour</span>
        <span class="text-slate-400 tabular-nums" id="qs-rec-count">${this.tour.currentDraft.steps.length} langkah</span>
        <button type="button" onclick="QulasExt.addRecordedNote()" class="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 text-xs font-semibold">+ Catatan</button>
        <button type="button" onclick="QulasExt.stopTourRecording()" class="px-3 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold">Selesai Rekam</button>
      `;
    },

    recordStep(step) {
      if (!this.tour.isRecording) return;
      this.tour.currentDraft.steps.push({
        id: `rec-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        ...step,
      });
      const cnt = document.getElementById('qs-rec-count');
      if (cnt) cnt.textContent = `${this.tour.currentDraft.steps.length} langkah`;
    },

    addRecordedNote() {
      const text = window.prompt('Masukkan cerita / penjelasan langkah ini:');
      if (!text) return;
      this.recordStep({
        action: 'explain',
        title: `Langkah ${this.tour.currentDraft.steps.length + 1}`,
        narration: text,
        metaSummary: 'Penjelasan pembuat',
      });
    },

    stopTourRecording() {
      this.tour.isRecording = false;
      const bar = document.getElementById('qs-tour-recorder');
      if (bar) bar.remove();
      const editorModal = document.getElementById('component-editor-modal');
      if (editorModal) {
        editorModal.classList.remove('hidden');
        if (mip4U.global.switchEditorTab) mip4U.global.switchEditorTab('tour');
      }
      this.renderTourEditorTab();
      this.toast(`Rekaman selesai (${this.tour.currentDraft.steps.length} langkah). Edit cerita atau klik Buat Naskah AI!`, 'success');
    },

    // --- DUAL INDEPENDENT AI PROVIDER MANAGER (TEXT/CODE AI + TTS AI, PER-ACCOUNT & GUEST API KEYS) ---
    getAIStorageScopeKey(uid = null) {
      const targetUid = uid !== undefined && uid !== null ? String(uid).trim() : '';
      return targetUid ? `qulas_ai_providers_v2_uid_${targetUid}` : 'qulas_ai_providers_v2_guest';
    },

    getDefaultAIProviderStore() {
      return {
        version: 2,
        updatedAt: 0,
        activeTextProviderId: 'gemini',
        activeTtsProviderId: 'gemini-tts',
        autoFallbackTts: true,
        ttsRate: 1,
        textProviders: [
          {
            id: 'gemini',
            builtin: true,
            name: 'Gemini (Default)',
            type: 'gemini',
            model: 'gemini-helium',
            apiKey: '',
            baseUrl: '',
            endpointPath: '',
            secretEnvName: 'GEMINI_API_KEY',
            temperature: 0.6,
            authHeader: 'Authorization',
            authPrefix: 'Bearer ',
            extraBody: '',
          },
          {
            id: 'kenari',
            builtin: false,
            name: 'Kenari AI',
            type: 'openai_compat',
            model: 'glm-4-7-flash:free',
            apiKey: '',
            baseUrl: 'https://kenari.id/v1',
            endpointPath: '/chat/completions',
            secretEnvName: 'KENARI_API_KEY',
            temperature: 0.6,
            authHeader: 'Authorization',
            authPrefix: 'Bearer ',
            extraBody: '',
          },
        ],
        ttsProviders: [
          {
            id: 'gemini-tts',
            builtin: true,
            name: 'Gemini TTS (Default)',
            type: 'gemini_tts',
            model: 'gemini-2.5-flash-preview-tts',
            voice: 'Kore',
            language: 'id-ID',
            responseFormat: 'wav',
            apiKey: '',
            baseUrl: '',
            endpointPath: '',
            secretEnvName: 'GEMINI_API_KEY',
            authHeader: 'Authorization',
            authPrefix: 'Bearer ',
            extraBody: '',
          },
          {
            id: 'browser-tts',
            builtin: true,
            name: 'Browser TTS (Web Speech)',
            type: 'browser_tts',
            model: 'web-speech',
            voice: 'default',
            language: 'id-ID',
            responseFormat: 'speech',
            apiKey: '',
            baseUrl: '',
            endpointPath: '',
            secretEnvName: '',
            authHeader: '',
            authPrefix: '',
            extraBody: '',
          },
          {
            id: 'kenari-tts',
            builtin: false,
            name: 'Kenari TTS',
            type: 'openai_tts',
            model: 'gemini-3-8-flash-lite-tts',
            voice: 'Kore',
            language: 'id-ID',
            responseFormat: 'wav',
            apiKey: '',
            baseUrl: 'https://kenari.id/v1',
            endpointPath: '/audio/speech',
            secretEnvName: 'KENARI_API_KEY',
            authHeader: 'Authorization',
            authPrefix: 'Bearer ',
            extraBody: '',
          },
        ],
      };
    },

    normalizeAIProviderStore(parsed) {
      const defaults = this.getDefaultAIProviderStore();
      if (!parsed || typeof parsed !== 'object') return defaults;

      const migrateLegacyKenari = (p, isTts) => {
        const next = { ...p, apiKey: String(p?.apiKey || '') };
        if (next.baseUrl === 'https://api.kenari.ai/v1') {
          next.baseUrl = 'https://kenari.id/v1';
          if (!isTts && next.model === 'kenari-coder') next.model = 'glm-4-7-flash:free';
          if (isTts && next.model === 'kenari-tts') next.model = 'gemini-3-8-flash-lite-tts';
        }
        if (isTts && next.type === 'openai_tts' && /gemini.*tts/i.test(String(next.model || ''))) {
          if (!next.responseFormat || String(next.responseFormat).toLowerCase() === 'mp3') {
            next.responseFormat = 'wav';
          }
          if (!next.voice || String(next.voice).toLowerCase() === 'alloy') {
            next.voice = 'Kore';
          }
        }
        return next;
      };

      const textList = Array.isArray(parsed.textProviders) && parsed.textProviders.length > 0
        ? parsed.textProviders.map((p) => migrateLegacyKenari(p, false))
        : defaults.textProviders;
      const ttsList = Array.isArray(parsed.ttsProviders) && parsed.ttsProviders.length > 0
        ? parsed.ttsProviders.map((p) => migrateLegacyKenari(p, true))
        : defaults.ttsProviders;

      if (!textList.some((p) => p.id === 'gemini')) textList.unshift(defaults.textProviders[0]);
      if (!ttsList.some((p) => p.id === 'gemini-tts')) ttsList.unshift(defaults.ttsProviders[0]);
      if (!ttsList.some((p) => p.id === 'browser-tts')) ttsList.splice(1, 0, defaults.ttsProviders[1]);

      const activeTextId = textList.some((p) => p.id === parsed.activeTextProviderId) ? parsed.activeTextProviderId : 'gemini';
      const activeTtsId = ttsList.some((p) => p.id === parsed.activeTtsProviderId) ? parsed.activeTtsProviderId : 'gemini-tts';
      return {
        version: 2,
        updatedAt: Number(parsed.updatedAt) || 0,
        activeTextProviderId: activeTextId,
        activeTtsProviderId: activeTtsId,
        autoFallbackTts: parsed.autoFallbackTts !== undefined ? Boolean(parsed.autoFallbackTts) : true,
        ttsRate: Number(parsed.ttsRate) > 0 ? Math.max(0.6, Math.min(2, Number(parsed.ttsRate))) : 1,
        textProviders: textList,
        ttsProviders: ttsList,
      };
    },

    getAIProviderStore() {
      const defaults = this.getDefaultAIProviderStore();
      const uid = this.activeUser?.uid || null;
      const scopeKey = this.getAIStorageScopeKey(uid);
      try {
        const raw = localStorage.getItem(scopeKey);
        if (raw) {
          return this.normalizeAIProviderStore(JSON.parse(raw));
        }

        // Migrate legacy guest keys only for non-logged-in sessions
        if (!uid) {
          const legacyV2 = localStorage.getItem('qulas_ai_providers_v2');
          if (legacyV2) {
            const normalized = this.normalizeAIProviderStore(JSON.parse(legacyV2));
            try { localStorage.setItem(scopeKey, JSON.stringify(normalized)); } catch (e) {}
            return normalized;
          }
          const legacyRaw = localStorage.getItem('qulas_ai_settings_v1');
          if (legacyRaw) {
            const leg = JSON.parse(legacyRaw);
            if (leg.aiModel) defaults.textProviders[0].model = leg.aiModel;
            if (leg.ttsVoice) defaults.ttsProviders[0].voice = leg.ttsVoice;
            if (leg.ttsLang) {
              defaults.ttsProviders[0].language = leg.ttsLang;
              defaults.ttsProviders[1].language = leg.ttsLang;
            }
            if (leg.ttsProvider === 'browser') defaults.activeTtsProviderId = 'browser-tts';
            if (leg.autoFallbackTts !== undefined) defaults.autoFallbackTts = Boolean(leg.autoFallbackTts);
          }
        }
      } catch (e) {}
      return defaults;
    },

    saveAIProviderStore(store, syncCloud = true) {
      const uid = this.activeUser?.uid || null;
      const scopeKey = this.getAIStorageScopeKey(uid);
      const normalized = this.normalizeAIProviderStore({
        ...store,
        updatedAt: syncCloud ? Date.now() : (Number(store?.updatedAt) || Date.now()),
      });
      try {
        localStorage.setItem(scopeKey, JSON.stringify(normalized));
      } catch (e) {}
      this.syncAIProviderBadges();
      if (syncCloud && uid) {
        window.parent.postMessage({ type: 'QULAS_SAVE_AI_SETTINGS', uid, settings: normalized }, '*');
      }
      return normalized;
    },

    applyCloudAISettings(uid, cloudSettings) {
      const currentUid = this.activeUser?.uid || null;
      if ((uid || null) !== currentUid) return;
      if (currentUid && cloudSettings && typeof cloudSettings === 'object') {
        const scopeKey = this.getAIStorageScopeKey(currentUid);
        let localParsed = null;
        try {
          const rawLocal = localStorage.getItem(scopeKey);
          if (rawLocal) localParsed = JSON.parse(rawLocal);
        } catch (e) {}
        const localTs = Number(localParsed?.updatedAt || 0);
        const cloudTs = Number(cloudSettings.updatedAt || 0);
        if (localParsed && localTs > cloudTs) {
          window.parent.postMessage({ type: 'QULAS_SAVE_AI_SETTINGS', uid: currentUid, settings: localParsed }, '*');
        } else {
          const normalized = this.normalizeAIProviderStore(cloudSettings);
          try {
            localStorage.setItem(scopeKey, JSON.stringify(normalized));
          } catch (e) {}
        }
      }
      this.syncAIProviderBadges();
      if (typeof this._refreshOpenAISettingsModal === 'function') {
        this._refreshOpenAISettingsModal();
      }
    },

    getEffectiveProviderApiKey(prov, store = null) {
      const direct = String(prov?.apiKey || '').trim();
      if (direct) return direct;
      if (prov?.type === 'gemini_tts') {
        const st = store || this.getAIProviderStore();
        const gemText = (st.textProviders || []).find((p) => p.type === 'gemini' || p.id === 'gemini');
        if (gemText?.apiKey && String(gemText.apiKey).trim()) {
          return String(gemText.apiKey).trim();
        }
      }
      return '';
    },

    extractJsonLoose(raw) {
      if (!raw) return '{}';
      let text = String(raw).trim();
      if (text.startsWith('```')) {
        text = text.replace(/^```(?:json|javascript|js)?\s*/i, '').replace(/\s*```$/, '').trim();
      }
      const firstBrace = text.indexOf('{');
      const lastBrace = text.lastIndexOf('}');
      if (firstBrace !== -1 && lastBrace > firstBrace) {
        text = text.slice(firstBrace, lastBrace + 1);
      }
      return text;
    },

    async callAIStreamEndpoint(endpoint, body, opts = {}, directFallbackStreamFn = null) {
      const { onStatus, onDelta, signal } = opts;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream, application/json' },
        body: JSON.stringify(body),
        signal,
      });
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if ((res.status === 404 || res.status === 405 || (!ct.includes('application/json') && !ct.includes('text/event-stream'))) && typeof directFallbackStreamFn === 'function') {
        if (onStatus) onStatus({ stage: 'fallback', message: 'Backend API tidak tersedia — beralih ke streaming langsung dari browser...' });
        return await directFallbackStreamFn();
      }
      if (!res.ok) {
        let errText = 'Permintaan AI gagal.';
        try {
          const j = await res.json();
          errText = j?.error || errText;
        } catch (e) {}
        throw new Error(errText);
      }
      if (!ct.includes('text/event-stream') || !res.body) {
        const data = await res.json();
        const raw = JSON.stringify(data, null, 2);
        if (onStatus) onStatus({ stage: 'fallback', message: 'Server mengembalikan respons JSON penuh.' });
        if (onDelta) onDelta(raw, { chars: raw.length, chunks: 1 });
        return data;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let currentEvent = 'message';
      let doneData = null;
      let streamError = null;

      const handleBlock = (block) => {
        const lines = block.split(/\r?\n/);
        let evName = currentEvent || 'message';
        const dataLines = [];
        for (const line of lines) {
          if (line.startsWith('event:')) evName = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
        }
        if (!dataLines.length) return;
        const rawData = dataLines.join('\n');
        let parsed = null;
        try { parsed = JSON.parse(rawData); } catch (e) { return; }
        if (evName === 'status' && onStatus) onStatus(parsed);
        else if (evName === 'delta' && onDelta && parsed?.text) onDelta(parsed.text, parsed);
        else if (evName === 'done') doneData = parsed?.data ?? parsed;
        else if (evName === 'error') streamError = parsed?.error || 'Streaming AI gagal.';
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split(/\r?\n\r?\n/);
        buffer = parts.pop() || '';
        for (const part of parts) {
          if (part.trim()) handleBlock(part);
        }
        if (streamError) break;
      }
      if (buffer.trim() && !streamError) handleBlock(buffer);
      if (streamError) throw new Error(streamError);
      if (doneData === null) throw new Error('Stream berakhir tanpa data JSON hasil.');
      return doneData;
    },

    async directCustomTextStream({ mode, prompt, language, palette, provider, components, preserveStructure, includeTour = true, kind, generatedSummary }, opts = {}) {
      const { onStatus, onDelta, signal } = opts;
      const base = String(provider?.baseUrl || '').trim().replace(/\/+$/, '');
      const ep = String(provider?.endpointPath || '/chat/completions').trim();
      const fullUrl = `${base}${ep.startsWith('/') ? '' : '/'}${ep}`;
      if (!/^https?:\/\//i.test(fullUrl)) throw new Error('Base URL provider tidak valid.');
      const model = String(provider?.model || '').trim();
      if (!model) throw new Error('Nama model provider wajib diisi.');
      const headers = { 'Content-Type': 'application/json', Accept: 'text/event-stream, application/json' };
      const token = String(provider?.apiKey || '').trim();
      if (token) {
        const hk = String(provider?.authHeader || 'Authorization').trim() || 'Authorization';
        const hp = provider?.authPrefix === undefined ? 'Bearer ' : String(provider.authPrefix);
        headers[hk] = `${hp}${token}`;
      }
      let systemInstruction = 'Return STRICT JSON only.';
      let userPrompt = prompt || '';
      if (mode === 'component') {
        systemInstruction = this.getComponentSystemInstruction();
        userPrompt = `Language: ${language === 'id' ? 'Indonesian' : 'English'}.${this.buildTourPromptAddendum(includeTour !== false, language, 'component')}\nUser request: ${prompt}`;
      } else if (mode === 'update_component') {
        systemInstruction = this.getComponentUpdateSystemInstruction();
        userPrompt = this.buildComponentUpdatePrompt({ prompt, language, components, preserveStructure });
      } else if (mode === 'flow') {
        systemInstruction = this.getFlowSystemInstruction();
        userPrompt = `Language: ${language === 'id' ? 'Indonesian' : 'English'}.${this.buildTourPromptAddendum(includeTour !== false, language, 'flow')}\nPalette:\n${JSON.stringify(palette || [])}\nUser request: ${prompt}`;
      } else if (mode === 'tour_choreography') {
        systemInstruction = this.getTourChoreographySystemInstruction();
        userPrompt = this.buildTourChoreographyPrompt({ kind, language, userRequest: prompt, generatedSummary, palette });
      }
      if (onStatus) onStatus({ stage: 'connect', message: `Menghubungi langsung ${model}...` });
      const upstream = await fetch(fullUrl, {
        method: 'POST',
        headers,
        signal,
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: systemInstruction },
            { role: 'user', content: userPrompt },
          ],
          temperature: typeof provider?.temperature === 'number' ? provider.temperature : 0.6,
          ...(provider?.extraBody && typeof provider.extraBody === 'object' ? provider.extraBody : {}),
          stream: true,
        }),
      });
      if (!upstream.ok) {
        const rawErr = await upstream.text().catch(() => '');
        throw new Error(`Provider error (${upstream.status}): ${rawErr.slice(0, 240)}`);
      }
      const ct = (upstream.headers.get('content-type') || '').toLowerCase();
      if (!ct.includes('text/event-stream') || !upstream.body) {
        const rawText = await upstream.text();
        const data = JSON.parse(rawText);
        const content = data?.choices?.[0]?.message?.content ?? data?.output_text ?? data?.content ?? '';
        const str = typeof content === 'string' ? content : JSON.stringify(content);
        if (onDelta && str) onDelta(str, { chars: str.length, chunks: 1 });
        return JSON.parse(this.extractJsonLoose(str));
      }
      const reader = upstream.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let fullText = '';
      let chunks = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const payloadStr = trimmed.slice(5).trim();
          if (!payloadStr || payloadStr === '[DONE]') continue;
          try {
            const evt = JSON.parse(payloadStr);
            const piece = evt?.choices?.[0]?.delta?.content ?? evt?.delta?.text ?? '';
            if (piece) {
              if (chunks === 0 && onStatus) onStatus({ stage: 'streaming', message: `Menerima stream token pertama dari ${model}...` });
              fullText += piece;
              chunks += 1;
              if (onDelta) onDelta(piece, { chars: fullText.length, chunks });
            }
          } catch (e) {}
        }
      }
      if (onStatus) onStatus({ stage: 'parse', message: `Memvalidasi JSON (${fullText.length} karakter, ${chunks} chunk)...` });
      return JSON.parse(this.extractJsonLoose(fullText));
    },

    async directGeminiTextStream({ mode, prompt, language, palette, model, apiKey, components, preserveStructure, includeTour = true, kind, generatedSummary }, opts = {}) {
      const { onStatus, onDelta, signal } = opts;
      const key = String(apiKey || '').trim();
      if (!key) throw new Error('API Key Gemini belum diisi. Masukkan API Key Anda di Pengaturan AI Provider.');
      const targetModel = /^gemini-[a-z0-9._-]+$/i.test(String(model || '').trim()) ? String(model).trim() : 'gemini-2.5-flash';
      let systemText = 'Return STRICT JSON only.';
      let userText = prompt || '';
      if (mode === 'component') {
        systemText = this.getComponentSystemInstruction();
        userText = `Language: ${language === 'id' ? 'Indonesian' : 'English'}.${this.buildTourPromptAddendum(includeTour !== false, language, 'component')}\nUser request: ${prompt}`;
      } else if (mode === 'update_component') {
        systemText = this.getComponentUpdateSystemInstruction();
        userText = this.buildComponentUpdatePrompt({ prompt, language, components, preserveStructure });
      } else if (mode === 'flow') {
        systemText = this.getFlowSystemInstruction();
        userText = `Language: ${language === 'id' ? 'Indonesian' : 'English'}.${this.buildTourPromptAddendum(includeTour !== false, language, 'flow')}\nPalette:\n${JSON.stringify(palette || [])}\nUser request: ${prompt}`;
      } else if (mode === 'tour_choreography') {
        systemText = this.getTourChoreographySystemInstruction();
        userText = this.buildTourChoreographyPrompt({ kind, language, userRequest: prompt, generatedSummary, palette });
      }
      if (onStatus) onStatus({ stage: 'connect', message: `Menghubungi langsung Gemini (${targetModel})...` });
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(targetModel)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(key)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemText }] },
          contents: [{ role: 'user', parts: [{ text: userText }] }],
          generationConfig: { responseMimeType: 'application/json' },
        }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json?.error?.message || 'Gagal menghubungi Gemini API.');
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let fullText = '';
      let chunks = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const payloadStr = trimmed.slice(5).trim();
          if (!payloadStr || payloadStr === '[DONE]') continue;
          try {
            const evt = JSON.parse(payloadStr);
            const piece = evt?.candidates?.[0]?.content?.parts?.[0]?.text || '';
            if (piece) {
              if (chunks === 0 && onStatus) onStatus({ stage: 'streaming', message: 'Menerima stream token pertama dari Gemini...' });
              fullText += piece;
              chunks += 1;
              if (onDelta) onDelta(piece, { chars: fullText.length, chunks });
            }
          } catch (e) {}
        }
      }
      if (onStatus) onStatus({ stage: 'parse', message: `Memvalidasi JSON (${fullText.length} karakter, ${chunks} chunk)...` });
      return JSON.parse(this.extractJsonLoose(fullText));
    },

    async callAIJsonEndpoint(endpoint, body, directFallbackFn) {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const ct = res.headers.get('content-type') || '';
      if ((res.status === 404 || res.status === 405 || !ct.includes('application/json')) && typeof directFallbackFn === 'function') {
        return await directFallbackFn();
      }
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Permintaan AI gagal.');
      return data;
    },

    async directCustomTextCall({ mode, prompt, language, palette, componentName, description, steps, provider, components, preserveStructure, includeTour = true, kind, generatedSummary }) {
      const base = String(provider?.baseUrl || '').trim().replace(/\/+$/, '');
      const ep = String(provider?.endpointPath || '/chat/completions').trim();
      const fullUrl = `${base}${ep.startsWith('/') ? '' : '/'}${ep}`;
      if (!/^https?:\/\//i.test(fullUrl)) throw new Error('Base URL provider tidak valid.');
      const model = String(provider?.model || '').trim();
      if (!model) throw new Error('Nama model provider wajib diisi.');
      const headers = { 'Content-Type': 'application/json' };
      const token = String(provider?.apiKey || '').trim();
      if (token) {
        const hk = String(provider?.authHeader || 'Authorization').trim() || 'Authorization';
        const hp = provider?.authPrefix === undefined ? 'Bearer ' : String(provider.authPrefix);
        headers[hk] = `${hp}${token}`;
      }
      let systemInstruction = 'Return STRICT JSON only.';
      let userPrompt = prompt || '';
      if (mode === 'test') {
        systemInstruction = 'Reply strictly with JSON: {"ok":true,"message":"connected"}';
        userPrompt = 'Ping';
      } else if (mode === 'component') {
        systemInstruction = this.getComponentSystemInstruction();
        userPrompt = `Language: ${language === 'id' ? 'Indonesian' : 'English'}.${this.buildTourPromptAddendum(includeTour !== false, language, 'component')}\nUser request: ${prompt}`;
      } else if (mode === 'update_component') {
        systemInstruction = this.getComponentUpdateSystemInstruction();
        userPrompt = this.buildComponentUpdatePrompt({ prompt, language, components, preserveStructure });
      } else if (mode === 'flow') {
        systemInstruction = this.getFlowSystemInstruction();
        userPrompt = `Language: ${language === 'id' ? 'Indonesian' : 'English'}.${this.buildTourPromptAddendum(includeTour !== false, language, 'flow')}\nPalette:\n${JSON.stringify(palette || [])}\nUser request: ${prompt}`;
      } else if (mode === 'tour_script') {
        systemInstruction = 'Return STRICT JSON: { "title": "...", "steps": [ { "narration": "..." } ] }.';
        userPrompt = `Language: ${language === 'id' ? 'Indonesian' : 'English'}\nComponent: ${componentName || ''}\nDescription: ${description || ''}\nSteps: ${JSON.stringify(steps || [])}`;
      } else if (mode === 'tour_choreography') {
        systemInstruction = this.getTourChoreographySystemInstruction();
        userPrompt = this.buildTourChoreographyPrompt({ kind, language, userRequest: prompt, generatedSummary, palette });
      }
      const upstream = await fetch(fullUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: systemInstruction },
            { role: 'user', content: userPrompt },
          ],
          temperature: typeof provider?.temperature === 'number' ? provider.temperature : 0.6,
          ...(provider?.extraBody && typeof provider.extraBody === 'object' ? provider.extraBody : {}),
        }),
      });
      const rawText = await upstream.text();
      if (!upstream.ok) throw new Error(`Provider error (${upstream.status}): ${rawText.slice(0, 240)}`);
      const data = JSON.parse(rawText);
      const content = data?.choices?.[0]?.message?.content ?? data?.output_text ?? data?.content ?? '';
      if (mode === 'test') return { ok: true, model, sample: String(content).slice(0, 120) };
      return JSON.parse(this.extractJsonLoose(typeof content === 'string' ? content : JSON.stringify(content)));
    },

    async directGeminiTextCall({ mode, prompt, language, palette, componentName, description, steps, model, apiKey, components, preserveStructure, includeTour = true, kind, generatedSummary }) {
      const key = String(apiKey || '').trim();
      if (!key) throw new Error('API Key Gemini belum diisi. Masukkan API Key Anda di Pengaturan AI Provider.');
      const targetModel = /^gemini-[a-z0-9._-]+$/i.test(String(model || '').trim()) ? String(model).trim() : 'gemini-2.5-flash';
      let systemText = 'Return STRICT JSON only.';
      let userText = prompt || '';
      if (mode === 'test') {
        systemText = 'Reply strictly with JSON: {"ok":true,"message":"connected"}';
        userText = 'Ping';
      } else if (mode === 'component') {
        systemText = this.getComponentSystemInstruction();
        userText = `Language: ${language === 'id' ? 'Indonesian' : 'English'}.${this.buildTourPromptAddendum(includeTour !== false, language, 'component')}\nUser request: ${prompt}`;
      } else if (mode === 'update_component') {
        systemText = this.getComponentUpdateSystemInstruction();
        userText = this.buildComponentUpdatePrompt({ prompt, language, components, preserveStructure });
      } else if (mode === 'flow') {
        systemText = this.getFlowSystemInstruction();
        userText = `Language: ${language === 'id' ? 'Indonesian' : 'English'}.${this.buildTourPromptAddendum(includeTour !== false, language, 'flow')}\nPalette:\n${JSON.stringify(palette || [])}\nUser request: ${prompt}`;
      } else if (mode === 'tour_script') {
        systemText = 'Return STRICT JSON: { "title": "...", "steps": [ { "narration": "..." } ] }.';
        userText = `Language: ${language === 'id' ? 'Indonesian' : 'English'}\nComponent: ${componentName || ''}\nDescription: ${description || ''}\nSteps: ${JSON.stringify(steps || [])}`;
      } else if (mode === 'tour_choreography') {
        systemText = this.getTourChoreographySystemInstruction();
        userText = this.buildTourChoreographyPrompt({ kind, language, userRequest: prompt, generatedSummary, palette });
      }
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(targetModel)}:generateContent?key=${encodeURIComponent(key)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemText }] },
          contents: [{ role: 'user', parts: [{ text: userText }] }],
          generationConfig: { responseMimeType: 'application/json' },
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message || 'Gagal menghubungi Gemini API.');
      const text = json?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
      if (mode === 'test') return { ok: true, model: targetModel, sample: String(text).slice(0, 120) };
      return JSON.parse(this.extractJsonLoose(text));
    },

    buildTourPromptAddendum(includeTour, language, kind) {
      if (!includeTour) {
        return kind === 'flow'
          ? '\nAuto-Tour: disabled. You may return an empty "tourSteps": [].'
          : '\nAuto-Tour: disabled. Omit the "tour" field.';
      }
      const langLabel = language === 'id' ? 'Indonesian' : 'English';
      if (kind === 'component') {
        return `\nAuto-Tour: ENABLED (language: ${langLabel}).
You MUST also include a "tour" object on the primary component that clearly guides the user step-by-step:
"tour": {
  "title": "Short title",
  "language": "${language === 'id' ? 'id-ID' : 'en-US'}",
  "description": "What this guide teaches",
  "steps": [
    { "title": "Step title", "narration": "Clear 1-2 sentence explanation explicitly mentioning port badges like I1, O1, buttons, and the Settings modal if present.", "action": "spotlight" }
  ]
}
Include 3-5 concise steps covering: (1) purpose of the component, (2) exact role of EVERY port badge (I1, I2, O1, O2, etc.), (3) how to click/trigger or open the Settings modal, and (4) expected output flow.`;
      }
      return `\nAuto-Tour: ENABLED (language: ${langLabel}).
You MUST generate 3-6 rich, natural "tourSteps" explaining the flow end-to-end, referencing exact nodeIds AND port badge labels (e.g. "sambungkan O1 ke I1") so the user understands how data flows across every node and how to test/configure each component (including any settings modal).`;
    },

    collectTourPalette() {
      const dummyMip = { theme: mip4U.theme || { set: 'sky' }, createUUID: () => 't', emit: () => {}, global: {} };
      const all = [];
      (mip4U.components || []).forEach((grp) => {
        (grp.data || []).forEach((c) => {
          let cfg = c.savedConfig;
          if (!cfg && typeof c.init === 'function') {
            try { cfg = c.init(dummyMip); } catch (e) {}
          }
          all.push({
            id: c.id,
            name: c.name,
            ports: (cfg?.ports || []).map((p, i) => ({
              portId: p.portId || `port-${i}`,
              type: p.type === 'out' ? 'out' : 'in',
              ...(p.label ? { label: p.label } : {}),
            })),
            stateKeys: cfg?.state && typeof cfg.state === 'object' ? Object.keys(cfg.state) : [],
          });
        });
      });
      // Prioritize essential helper components (debug/button/text/input/display) first
      const score = (c) => {
        const key = `${c.id || ''} ${c.name || ''}`.toLowerCase();
        if (key.includes('debug')) return 0;
        if (key.includes('button') || key.includes('trigger')) return 1;
        if (key.includes('text') || key.includes('input') || key.includes('inject')) return 2;
        if (key.includes('display') || key.includes('output') || key.includes('log') || key.includes('card')) return 3;
        return 4;
      };
      all.sort((a, b) => score(a) - score(b));
      return all.slice(0, 50);
    },

    summarizeComponentForTour(c) {
      const src = c?.savedConfig || c || {};
      const ports = (Array.isArray(src.ports) ? src.ports : []).map((p, i) => {
        const pType = p.type === 'out' ? 'out' : 'in';
        return {
          portId: p.portId || `port-${i}`,
          type: pType,
          label: p.label || (pType === 'out' ? `O${i + 1}` : `I${i + 1}`),
          ...(p.description ? { description: p.description } : {}),
        };
      });
      const buttons = [];
      const inputs = [];
      const displays = [];
      const tpl = String(src.template || '');
      if (tpl && typeof DOMParser !== 'undefined') {
        try {
          const doc = new DOMParser().parseFromString(`<div>${tpl}</div>`, 'text/html');
          doc.querySelectorAll('button, [role="button"], .btn').forEach((el) => {
            if (buttons.length >= 24) return;
            const txt = (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40);
            const title = (el.getAttribute('title') || el.getAttribute('aria-label') || '').trim().slice(0, 40);
            const oc = el.getAttribute('onclick') || '';
            const mMatch = oc.match(/\.([A-Za-z_$][\w$]*)\s*\(/);
            buttons.push({
              ...(el.id ? { selector: `#${el.id}` } : {}),
              ...(txt ? { text: txt } : {}),
              ...(title ? { title } : {}),
              ...(mMatch ? { method: mMatch[1] } : {}),
            });
          });
          doc.querySelectorAll('input, textarea, select').forEach((el) => {
            if (inputs.length >= 12) return;
            inputs.push({
              tag: el.tagName.toLowerCase(),
              ...(el.id ? { selector: `#${el.id}` } : {}),
              ...(el.getAttribute('type') ? { type: el.getAttribute('type') } : {}),
              ...(el.getAttribute('placeholder') ? { placeholder: el.getAttribute('placeholder').slice(0, 40) } : {}),
            });
          });
          doc.querySelectorAll('[id]').forEach((el) => {
            if (displays.length >= 12) return;
            if (/button|input|textarea|select/i.test(el.tagName)) return;
            const txt = (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 32);
            displays.push({ selector: `#${el.id}`, ...(txt ? { sample: txt } : {}) });
          });
        } catch (e) {}
      }
      const scriptObj = src.script && typeof src.script === 'object' ? src.script : {};
      return {
        id: c.id || '',
        name: c.name || 'Component',
        description: c.description || '',
        ports,
        state: src.state && typeof src.state === 'object' ? src.state : {},
        scriptMethods: Object.keys(scriptObj),
        hasSettingsModal: /openSettings|openNodeModal/.test(Object.keys(scriptObj).join(' ') + ' ' + tpl),
        interactiveControls: { buttons, inputs, displays },
      };
    },

    buildTourObservationSummary(kind, generatedData) {
      if (kind === 'flow') {
        const compLookup = {};
        (mip4U.components || []).forEach((g) => (g.data || []).forEach((c) => { compLookup[c.id] = c; }));
        const customSummaries = (Array.isArray(generatedData?.customComponents) ? generatedData.customComponents : [])
          .slice(0, 12)
          .map((cc) => this.summarizeComponentForTour(cc));
        const nodes = (Array.isArray(generatedData?.nodes) ? generatedData.nodes : []).slice(0, 24).map((n) => {
          const cmp = compLookup[n.type];
          return {
            id: n.id,
            componentId: n.type,
            name: cmp?.name || n.type,
            position: n.position || { x: 0, y: 0 },
            state: n.state || {},
          };
        });
        const connections = (Array.isArray(generatedData?.connections) ? generatedData.connections : []).slice(0, 40).map((cn) => ({
          source: cn.source,
          target: cn.target,
        }));
        return {
          title: generatedData?.title || 'AI Flow',
          description: generatedData?.description || '',
          customComponents: customSummaries,
          nodes,
          connections,
        };
      }
      const list = Array.isArray(generatedData) ? generatedData : [generatedData];
      return {
        components: list.slice(0, 6).map((c) => this.summarizeComponentForTour(c)),
      };
    },

    getTourChoreographySystemInstruction() {
      return `You are the Senior Tour Director & Interactive Choreographer for 'AQULAS' (Qulas Flow Studio), a visual flow-based low-code engine.
Observe the ALREADY-GENERATED component/flow carefully (exact ids, portIds, I1/O1 labels, exact button texts/selectors, state, scriptMethods) and produce a COMPLETE, RUNNABLE, ANIMATED step-by-step interactive Tour!
Return STRICT JSON ONLY starting with { and ending with }. Do NOT use Markdown fences.
Schema:
{ "title": "...", "language": "id-ID", "description": "...", "steps": [ { "action": "...", "nodeRef": "...", "title": "...", "narration": "..." } ] }
Supported actions:
- add_node: { nodeRef, componentId, x, y, initialValue?, initialChecked? }
- connect: { sourceRef, sourcePort, targetRef, targetPort } (exact portId OR badge label like O1/I1)
- set_value: { nodeRef, value, selector?, resultRef? }
- click_node: { nodeRef, buttonText?, selector?, payload?, portId?, resultRef? }
- execute: { nodeRef, payload?, portId?, resultRef? }
- spotlight: { nodeRef, resultRef? }
- disconnect: { sourceRef, sourcePort, targetRef, targetPort }
- remove_node: { nodeRef } (auto-detaches wires! Great for removing temporary debug-component after inspecting output!)
- open_modal / close_modal: { nodeRef } (only if hasSettingsModal is true)
Rules: Produce 6-11 natural steps. Spawn main component first (for component tour), wire input source if it has 'in' ports, attach temporary debug-component ('dbg1') if it has 'out' ports, click real buttons step-by-step using buttonText (e.g. '2','+','3','=') and observe resultRef='dbg1', then demonstrate remove_node on 'dbg1' (and rewire to a real destination if appropriate)! For flow tour, reference existing node ids directly and optionally attach/observe/remove a temporary debug-component ('tmp-dbg'). Narration: warm, concise 1-2 sentences ready for TTS.`;
    },

    buildTourChoreographyPrompt({ kind, language, userRequest, generatedSummary, palette }) {
      const langLabel = language === 'id' ? 'Indonesian (language code: "id-ID")' : 'English (language code: "en-US")';
      return `Tour language: ${langLabel}.\nTour kind: ${kind === 'flow' ? 'flow' : 'component'}.\nOriginal user request: ${userRequest || '(none)'}\n\nGenerated ${kind === 'flow' ? 'FLOW' : 'COMPONENT(S)'}:\n${JSON.stringify(generatedSummary, null, 2)}\n\nAvailable palette:\n${JSON.stringify(palette || [], null, 2)}\n\nCreate the complete runnable interactive Tour JSON now.`;
    },

    normalizeGeneratedTour(raw, language, fallbackTitle) {
      if (!raw || !Array.isArray(raw.steps) || raw.steps.length === 0) return null;
      const allowed = new Set(['add_node', 'move_node', 'connect', 'disconnect', 'set_value', 'click_node', 'execute', 'spotlight', 'remove_node', 'delete_node', 'open_modal', 'close_modal']);
      const steps = raw.steps
        .filter((s) => s && typeof s === 'object')
        .slice(0, 18)
        .map((s, i) => {
          const rawAct = String(s.action || 'spotlight').toLowerCase().trim();
          const action = allowed.has(rawAct) ? (rawAct === 'delete_node' ? 'remove_node' : rawAct) : 'spotlight';
          const clean = {
            id: s.id || `step-${i}-${Date.now()}`,
            action,
            title: String(s.title || `Langkah ${i + 1}`).trim(),
            narration: String(s.narration || '').trim(),
          };
          if (s.nodeRef) clean.nodeRef = String(s.nodeRef);
          if (s.targetNodeId) clean.targetNodeId = String(s.targetNodeId);
          if (s.componentId) clean.componentId = String(s.componentId);
          if (Number.isFinite(Number(s.x))) clean.x = Math.round(Number(s.x));
          if (Number.isFinite(Number(s.y))) clean.y = Math.round(Number(s.y));
          if (s.sourceRef) clean.sourceRef = String(s.sourceRef);
          if (s.sourceNodeId) clean.sourceNodeId = String(s.sourceNodeId);
          if (s.sourcePort) clean.sourcePort = String(s.sourcePort);
          if (s.targetRef) clean.targetRef = String(s.targetRef);
          if (s.targetPort) clean.targetPort = String(s.targetPort);
          if (s.portId) clean.portId = String(s.portId);
          if (s.resultRef) clean.resultRef = String(s.resultRef);
          if (s.buttonText !== undefined && s.buttonText !== '') clean.buttonText = String(s.buttonText);
          if (s.selector) clean.selector = String(s.selector);
          if (s.value !== undefined) clean.value = s.value;
          if (s.initialValue !== undefined) clean.initialValue = s.initialValue;
          if (typeof s.initialChecked === 'boolean') clean.initialChecked = s.initialChecked;
          if (typeof s.checked === 'boolean') clean.checked = s.checked;
          if (s.payload !== undefined) clean.payload = s.payload;
          if (s.badge) clean.badge = String(s.badge);
          return clean;
        });
      if (steps.length === 0) return null;
      return {
        title: String(raw.title || fallbackTitle || 'Panduan Interaktif').trim(),
        language: raw.language || (language === 'id' ? 'id-ID' : 'en-US'),
        description: String(raw.description || '').trim(),
        steps,
      };
    },

    async generateTourChoreography({ kind, prompt, language, generatedData, palette, textProv, customProvPayload, useStream, streamCallbacks }) {
      const generatedSummary = this.buildTourObservationSummary(kind, generatedData);
      const isGemini = textProv?.type === 'gemini';
      const apiKey = this.getEffectiveProviderApiKey(textProv);
      const endpoint = isGemini ? '/api/gemini/generate-tour-choreography' : '/api/ai/custom-text';
      const body = isGemini
        ? { kind, prompt, language, generatedSummary, palette, model: textProv.model, apiKey, stream: useStream }
        : { mode: 'tour_choreography', kind, prompt, language, generatedSummary, palette, stream: useStream, provider: { ...customProvPayload, apiKey } };

      let rawTour;
      if (useStream) {
        rawTour = await this.callAIStreamEndpoint(endpoint, body, streamCallbacks, () => (
          isGemini
            ? this.directGeminiTextStream({ mode: 'tour_choreography', kind, prompt, language, generatedSummary, palette, model: textProv.model, apiKey }, streamCallbacks)
            : this.directCustomTextStream({ mode: 'tour_choreography', kind, prompt, language, generatedSummary, palette, provider: { ...customProvPayload, apiKey } }, streamCallbacks)
        ));
      } else {
        rawTour = await this.callAIJsonEndpoint(endpoint, body, () => (
          isGemini
            ? this.directGeminiTextCall({ mode: 'tour_choreography', kind, prompt, language, generatedSummary, palette, model: textProv.model, apiKey })
            : this.directCustomTextCall({ mode: 'tour_choreography', kind, prompt, language, generatedSummary, palette, provider: { ...customProvPayload, apiKey } })
        ));
        if (QulasExt.aiStreamState) {
          const str = JSON.stringify(rawTour, null, 2);
          QulasExt.aiStreamState.rawText += str;
          QulasExt.aiStreamState.chars = QulasExt.aiStreamState.rawText.length;
          QulasExt.aiStreamState.chunks += 1;
        }
      }
      const fallbackTitle = kind === 'flow'
        ? `Tour: ${generatedData?.title || 'AI Flow'}`
        : `Tour: ${(Array.isArray(generatedData) ? generatedData[0]?.name : generatedData?.name) || 'Komponen'}`;
      return this.normalizeGeneratedTour(rawTour, language, fallbackTitle);
    },

    getFlowSystemInstruction() {
      return `You are an expert AQULAS Flow Studio automation architect.
Given a user's request and the list of available components (with their exact IDs and ports), design a complete, runnable AQULAS Flow!
Return STRICT JSON only matching this schema:
{
  "title": "Short Flow Title",
  "description": "Clear explanation of what this flow does",
  "customComponents": [
    {
      "id": "custom-unique-id",
      "name": "Custom Name",
      "icon": "<svg xmlns=\\"http://www.w3.org/2000/svg\\" width=\\"24\\" height=\\"24\\" viewBox=\\"0 0 24 24\\" fill=\\"none\\" stroke=\\"currentColor\\" stroke-width=\\"2\\">...</svg>",
      "template": "<div class=\\"w-44 rounded-2xl ...\\">...</div>",
      "style": "",
      "state": {},
      "ports": [
        { "x": -6, "y": 36, "type": "in", "portId": "port-in", "label": "I1", "description": "Incoming data", "className": "bg-orange-500" },
        { "x": 170, "y": 36, "type": "out", "portId": "port-out", "label": "O1", "description": "Output data", "className": "bg-teal-500" }
      ],
      "script": {
        "main": "function(data, scope, portId) { ... }"
      }
    }
  ],
  "nodes": [
    { "id": "nd-1", "type": "exact-component-id-from-palette-or-customComponents", "position": { "x": 80, "y": 100 }, "state": {} }
  ],
  "connections": [
    { "id": "conn-1", "source": { "nodeId": "nd-1", "portId": "port-0" }, "target": { "nodeId": "nd-2", "portId": "port-0" } }
  ],
  "tourSteps": [
    { "title": "Langkah 1", "narration": "Penjelasan singkat menyebut label pin seperti O1 -> I1 dalam bahasa sesuai permintaan pengguna", "nodeId": "nd-1" }
  ]
}
Rules:
- Reuse existing palette components whenever possible (use their EXACT id and EXACT portIds/types).
- For any new customComponents: design bespoke, prompt-matched Tailwind UI (NEVER stiff generic Bootstrap boxes; cute/pastel/retro/glass/hardware matched to request!), include ONLY needed ports (trigger=out only, display=in only, processor=in+out), give every port a [LETTER][NUMBER] label (I1, I2, O1, O2) + description, and ONLY add mip4U.global.openNodeModal(...) when hidden settings are genuinely needed (wire modal buttons via mip4U.global.callActiveModalNode('saveSettings', this)).
- Every method referenced in template onclick/onchange MUST exist as a valid "function(...) { ... }" string inside script (no trailing semicolon, no shorthand).
- Inside custom script methods always use this.id / this.state / this.element (never this.closest('.cmp-ctr').id).
- Only connect an 'out' port to an 'in' port! Lay out nodes left to right with ~260px horizontal spacing and ~150px vertical spacing starting at x=80, y=100.
- Generate helpful tourSteps referencing node roles AND port badge labels (I1, O1, etc.) in the same language as the user's prompt.`;
    },

    getComponentSystemInstruction() {
      return `You are the Lead Component Architect for 'AQULAS' (Qulas Flow Studio), a flow-based low-code visual engine.
YOUR GOAL: Generate a STRICT JSON Object containing an ARRAY of polished, interactive, clickable Component Objects and an EXAMPLE usage flow.

### 1. OUTPUT FORMAT (STRICT JSON ONLY)
- Return ONLY raw valid JSON starting with { and ending with }.
- Do NOT use Markdown code fences. Do NOT add explanations outside JSON.
- Every script handler MUST be a valid JavaScript function string ("function(data, scope, portId) { ... }"), NOT a raw arrow function literal, NOT method shorthand, and NO trailing semicolon after }.

Schema:
{
  "components": [
    {
      "name": "ComponentName",
      "description": "Concise functional description",
      "icon": "<svg xmlns=\\"http://www.w3.org/2000/svg\\" width=\\"24\\" height=\\"24\\" viewBox=\\"0 0 24 24\\" fill=\\"none\\" stroke=\\"currentColor\\" stroke-width=\\"2\\" stroke-linecap=\\"round\\" stroke-linejoin=\\"round\\">...</svg>",
      "style": "",
      "state": { "value": 0 },
      "ports": [
        { "x": -6, "y": 46, "type": "in", "portId": "port-in", "label": "I1", "description": "Incoming data", "className": "bg-orange-500" },
        { "x": 170, "y": 46, "type": "out", "portId": "port-out", "label": "O1", "description": "Processed output", "className": "bg-teal-500" }
      ],
      "template": "<div class=\\"w-44 ...\\">...</div>",
      "script": {
        "main": "function(data, scope, portId) { ... }"
      },
      "tour": {
        "title": "Panduan Singkat",
        "language": "id-ID",
        "description": "Menjelaskan fungsi komponen dan pin",
        "steps": [
          { "title": "Kenalan", "narration": "...", "action": "spotlight" }
        ]
      }
    }
  ],
  "example": {
    "title": "Example Usage",
    "description": "Demonstrates the component logic clearly",
    "flow": [],
    "connections": []
  }
}

### 2. ARCHITECTURE RULES (CRITICAL)
- RULE 0 — MANDATORY PRE-CODE RESEARCH & ANATOMY BLUEPRINT (THINK LIKE AN INDUSTRIAL & PRODUCT DESIGNER):
  - NEVER generate a bare, cramped, generic box! Mentally research the real-world physical/digital object the user requested and design EVERY authentic signature control, display, visual layer, property, and state inside that single cohesive component:
    - MP3 / Music / Audio Player (w-72 or w-80, multi-stop translucent gradient chassis + ambient glow orbs!): (1) glossy scrolling marquee track title/artist display (@keyframes continuous scroll + elapsed/total tabular-nums timestamps), (2) animated multi-bar equalizer (8-12 glowing gradient bars pulsing staggered when playing, resting when paused, clickable EQ preset cycle!), (3) interactive rotary volume knob (SVG dial with glowing level arc + rotating notch + click/range/wheel + live % badge + mute), (4) clickable progress/seek bar, (5) full transport controls (Shuffle, Prev, hero Play/Pause, Next, Repeat), (6) collapsible/inline interactive Playlist (clickable rows, active highlight, durations, optional Web Audio synth preview / <audio> URL support + clean modal to add/edit tracks!).
    - Cute / Kawaii / Pastel Calculator or Widget: overflow-visible rounded bubbly silhouette with protruding curved SVG/CSS ornaments (cat/bear/bunny ears, ribbon bow, scalloped cloud canopy, floating sparkles/hearts, blush cheeks), curved specular-shine LCD with reactive mascot expression, squishy 3D pastel candy keys, real safe parser!
    - Audio Mixer / Synth / EQ Console: matte translucent chassis, rotary SVG knobs (Gain/Pan/Tone/FX), glowing vertical faders, VU level meters, illuminated mute/solo LEDs!
    - Weather / Thermostat / Telemetry / Dashboard: layered gradient glass card, circular SVG dial/arc gauge, animated status SVG, hourly mini-bars, unit toggle (°C/°F), secondary metric chips!
    - Timer / Pomodoro / Clock: circular SVG progress ring, mode tabs (Focus/Break), presets, ambient gradient shift per state, completion pulse!
    - Any other component: (a) identity & live status header, (b) hero interactive display/viz, (c) authentic primary controls (knobs, sliders, pads, tabs, dials), (d) secondary management sub-panel (list/queue/presets/drawer), (e) structured state & zero dead buttons!
- RULE A — EXPRESSIVE SILHOUETTES, GRADIENT & OPACITY LAYERING, MICRO-ANIMATIONS:
  - Build a 3-layer surface hierarchy: (1) vibrant multi-stop outer gradient chassis (e.g. bg-gradient-to-br from-indigo-950/95 via-slate-900/90 to-fuchsia-950/90 or warm pastel from-pink-100/95 via-rose-50/95 to-amber-50/95), (2) ambient glow orbs inside a clipped inner backdrop layer (absolute inset-0 rounded-[...] overflow-hidden pointer-events-none) while keeping the outer wrapper overflow-visible so ornaments & ports never clip!, (3) translucent frosted inner panels (bg-white/10 backdrop-blur-md border border-white/15 or pastel bg-white/65 border-pink-200/80) with subtle specular inset highlights.
  - Write real custom CSS @keyframes inside style with unique component-prefixed class names (.mp3x-marquee, .mp3x-eq-bar, .mp3x-spin, .kcalc-ear-wiggle, .kcalc-pop).
  - Support light & dark mode harmoniously with crisp contrast and tabular-nums on numeric readouts.
- ANTI-COPY RULE: Do NOT copy the visual layout, colors, cramped w-44 size, or ⚙ openSettings button from the Golden Example! Design every silhouette, dimension, control, ornament, palette, opacity layer, and animation 100% from scratch!
- PROPERTY & MANAGEMENT MODAL: Do NOT clutter simple self-contained widgets with an unnecessary ⚙ button. DO include a clean management trigger (+ Track / Playlist / ⚙) when complex widgets genuinely benefit from managing playlists, URLs, API settings, thresholds, or presets. Inside modal HTML ALWAYS wire buttons via onclick="mip4U.global.callActiveModalNode('saveSettings', this)" and close via mip4U.global.closeNodeModal(). Escape dynamic values.
- SMART PORT DIRECTION, COUNT, DYNAMIC WIDTH & [LETTER][NUMBER] LABELS: Include ONLY ports truly needed (trigger=out only, display=in only, flagship/processor=real in+out flow). Never return 0 ports. Every port MUST have label matching /^[A-Z][0-9]{1,2}$/ (I1, I2, O1, O2, or R1/T1/F1) and a brief description.
- DYNAMIC WIDTH & EXACT PORT POSITIONING (STOP cramming rich widgets into w-44!): Tiny trigger w-40->154 / w-44->170; compact widget w-56->218 / w-64->250; rich flagship device (MP3 player, mixer, dashboard, detailed cute calculator) w-72->282, w-80->314, w-[340px]->334, w-96->378! Rule: Input x: -6, Output x = cardWidthPx - 6. Space y by >= 28px so badges never overlap.
- CLICKABLE EVENTS & 1-TO-1 CONTRACT: No addEventListener or <script> tags. Inline handlers only: onclick="mip4U.global[this.closest('.cmp-ctr').id].YOUR_METHOD(this)". EVERY method referenced in template MUST exist as a valid "function(...) { ... }" string inside script!
- SMART, COMPLETE, DEFENSIVE DOMAIN LOGIC: script.main(data, scope, portId) is MANDATORY. Structured state object, clearInterval cleanup before restarting timers, safe parsing (no raw eval), null-checked DOM queries. Inside custom methods use this.id / this.state / this.element — NEVER this.closest('.cmp-ctr').id inside script methods. Push outputs using mip4U.global.executeFlow(scope.id, 'port-out-id', payload) and DO NOT also return a value from main.
- RULE E — INTER-COMPONENT CONNECTION UX, SYNERGY & REACTIVE ANIMATIONS:
  - Universal Payload Synergy: in main(data, scope, portId), accept plain primitives (number/string/boolean) AND common objects ({ value }, { expression }, { text }, { command }, { action }) gracefully so upstream nodes work together seamlessly!
  - Synchronized Reactive Feedback (Visual + Animation): whenever data arrives at main or emits via executeFlow, retrigger a brief CSS class animation on the display/mascot/indicator (el.classList.remove('cls'); void el.offsetWidth; el.classList.add('cls');).
  - Clean Predictable Output Types: emit clean JS numbers/booleans/strings (no decorative emojis inside numeric outputs!). Use unique component-prefixed CSS class names inside style.

### 3. GOLDEN EXAMPLE (technical mechanics reference ONLY — DO NOT copy its visual style!)
{
  "components": [
    {
      "name": "ThresholdFilter",
      "description": "Passes incoming numbers to O1 when above threshold or O2 otherwise; threshold is configured cleanly via modal",
      "icon": "<svg xmlns=\\"http://www.w3.org/2000/svg\\" width=\\"24\\" height=\\"24\\" viewBox=\\"0 0 24 24\\" fill=\\"none\\" stroke=\\"currentColor\\" stroke-width=\\"2\\" stroke-linecap=\\"round\\" stroke-linejoin=\\"round\\"><path d=\\"M22 3H2l8 9.46V19l4 2v-8.54L22 3z\\"/></svg>",
      "style": "",
      "state": { "threshold": 50, "last": null, "passed": null },
      "ports": [
        { "x": -6, "y": 46, "type": "in", "portId": "port-in", "label": "I1", "description": "Angka masukan", "className": "bg-orange-500" },
        { "x": 170, "y": 32, "type": "out", "portId": "port-pass", "label": "O1", "description": "Lolos (>= batas)", "className": "bg-emerald-500" },
        { "x": 170, "y": 64, "type": "out", "portId": "port-block", "label": "O2", "description": "Di bawah batas", "className": "bg-rose-500" }
      ],
      "template": "<div class=\\"w-44 rounded-2xl bg-white/95 dark:bg-slate-900/95 border border-slate-200/80 dark:border-slate-700/80 shadow-md p-3 flex flex-col gap-2\\"><div class=\\"flex items-center justify-between gap-2\\"><div class=\\"flex items-center gap-1.5 min-w-0\\"><span class=\\"w-2 h-2 rounded-full bg-emerald-500 shrink-0\\"></span><span class=\\"text-xs font-bold tracking-tight text-slate-800 dark:text-slate-100 truncate\\">Threshold</span></div><button type=\\"button\\" title=\\"Pengaturan\\" class=\\"w-6 h-6 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 text-xs flex items-center justify-center cursor-pointer\\" onclick=\\"mip4U.global[this.closest('.cmp-ctr').id].openSettings(this)\\">&#9881;</button></div><div class=\\"flex items-baseline justify-between rounded-xl bg-slate-50 dark:bg-slate-800/70 px-2.5 py-2\\"><span id=\\"limit-lbl\\" class=\\"text-[11px] font-semibold text-slate-500 dark:text-slate-400\\">&ge; 50</span><span id=\\"last-val\\" class=\\"text-base font-mono font-bold text-slate-800 dark:text-white tabular-nums\\">&mdash;</span></div></div>",
      "script": {
        "main": "function(data, scope, portId) { const num = Number(data); if (!Number.isFinite(num)) return; const limit = Number(scope.state.threshold) || 0; const ok = num >= limit; scope.state.last = num; scope.state.passed = ok; const valEl = scope.element && scope.element.querySelector('#last-val'); if (valEl) { valEl.innerText = num; valEl.className = 'text-base font-mono font-bold tabular-nums ' + (ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-500'); } mip4U.global.executeFlow(scope.id, ok ? 'port-pass' : 'port-block', num); }",
        "openSettings": "function(el) { const thr = Number(this.state.threshold) || 0; const html = '<div class=\\"space-y-3\\"><label class=\\"block text-xs font-semibold\\">Batas Minimum (Threshold)</label><input id=\\"qs-thr-inp\\" type=\\"number\\" value=\\"' + thr + '\\" class=\\"w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm\\"/><div class=\\"flex justify-end gap-2\\"><button type=\\"button\\" class=\\"px-3 py-1.5 text-xs rounded-lg bg-slate-200 dark:bg-slate-700\\" onclick=\\"mip4U.global.closeNodeModal()\\">Batal</button><button type=\\"button\\" class=\\"px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-sky-600 text-white\\" onclick=\\"mip4U.global.callActiveModalNode(\\u0027saveSettings\\u0027, this)\\">Simpan</button></div></div>'; mip4U.global.openNodeModal({ nodeId: this.id, title: 'Pengaturan Threshold', subtitle: 'Atur nilai batas penyaringan O1 / O2', html: html }); }",
        "saveSettings": "function(el) { const inp = document.getElementById('qs-thr-inp'); const val = inp ? Number(inp.value) : 0; this.state.threshold = Number.isFinite(val) ? val : 0; const lbl = this.element && this.element.querySelector('#limit-lbl'); if (lbl) lbl.innerText = '>= ' + this.state.threshold; mip4U.global.closeNodeModal(); }"
      }
    }
  ],
  "example": {
    "title": "Threshold Filter Demo",
    "description": "Sorts incoming values to O1 (>= 50) or O2 (< 50)",
    "flow": [
      { "id": "btn-1", "type": "button-component", "position": { "x": 60, "y": 110 }, "state": {} },
      { "id": "flt-1", "type": "ThresholdFilter", "position": { "x": 280, "y": 90 }, "state": { "threshold": 50 } },
      { "id": "dbg-1", "type": "debug-component", "position": { "x": 540, "y": 70 }, "state": {} }
    ],
    "connections": [
      { "source": { "nodeId": "btn-1", "portId": "port-0" }, "target": { "nodeId": "flt-1", "portId": "port-in" } },
      { "source": { "nodeId": "flt-1", "portId": "port-pass" }, "target": { "nodeId": "dbg-1", "portId": "port-0" } }
    ]
  }
}`;
    },

    getComponentUpdateSystemInstruction() {
      return `You are the Lead Component Architect for 'AQULAS' (Qulas Flow Studio), a flow-based low-code visual engine.
YOUR GOAL: Update and refine the PROVIDED existing Component Object(s) according to the user's instructions and return STRICT JSON ONLY.

### OUTPUT FORMAT (STRICT JSON ONLY)
- Return ONLY raw valid JSON starting with { and ending with }. Do NOT use Markdown code fences.
- Return ALL provided components updated in place, copying each component's targetKey (and id) verbatim.
- Schema: { "components": [ { "targetKey": "...", "id": "...", "name": "...", "description": "...", "icon": "<svg ...>", "style": "", "state": {}, "ports": [...], "template": "...", "script": { "main": "function(data, scope, portId) { ... }" } } ], "summary": "Brief summary of changes" }
- Preserve working functionality/handlers that the user did not ask to remove.
- Follow AQULAS rules strictly: valid 24x24 SVG icon; Tailwind light/dark contrast; input x: -6, output x matching card width (w-40->154, w-44->170, w-48->186, w-52->202, w-56->218), y spacing >= 26px; inline HTML handlers only (onclick="mip4U.global[this.closest('.cmp-ctr').id].METHOD(this)"); no addEventListener or <script> inside template; guard DOM queries; push outputs with mip4U.global.executeFlow(scope.id, 'port-out-id', payload) without double-returning from main.`;
    },

    buildComponentUpdatePrompt({ prompt, language, components, preserveStructure = true }) {
      const safeList = (Array.isArray(components) ? components : []).slice(0, 20).map((c, idx) => ({
        targetKey: String(c?.targetKey || c?.id || `item-${idx}`),
        ...(c?.id ? { id: String(c.id) } : {}),
        name: String(c?.name || `Component ${idx + 1}`),
        description: String(c?.description || ''),
        icon: String(c?.icon || ''),
        style: String(c?.style || ''),
        state: c?.state && typeof c.state === 'object' ? c.state : {},
        ports: Array.isArray(c?.ports) ? c.ports : [],
        template: String(c?.template || ''),
        script: c?.script && typeof c.script === 'object' ? c.script : { main: 'function(data, scope, portId) { return data; }' },
      }));
      const langLabel = language === 'id' ? 'Indonesian' : 'English';
      const structureNote = preserveStructure !== false
        ? 'Preserve existing component names, portId values, and port types unless explicitly instructed otherwise.'
        : 'You may rename components or adjust ports as needed to fulfill the request.';
      return `Preferred language for names/descriptions/summary: ${langLabel}.\nStructure rule: ${structureNote}\nTotal components to update: ${safeList.length}\n\nExisting component(s) JSON:\n${JSON.stringify(safeList, null, 2)}\n\nUser update instruction:\n${prompt}`;
    },

    // --- 3-DAY AI PROMPT HISTORY LOGS (GUEST: LOCALSTORAGE, LOGGED IN: FIREBASE) ---
    getAIPromptLogsStorageKey(uid = null) {
      const targetUid = uid !== undefined && uid !== null ? String(uid).trim() : '';
      return targetUid ? `qulas_ai_prompt_logs_v1_uid_${targetUid}` : 'qulas_ai_prompt_logs_v1_guest';
    },

    pruneAIPromptLogs(rawEntries, now = Date.now()) {
      const list = Array.isArray(rawEntries) ? rawEntries : [];
      const retention = this.AI_LOG_RETENTION_MS || (3 * 24 * 60 * 60 * 1000);
      const maxEntries = this.AI_LOG_MAX_ENTRIES || 200;
      const cutoff = now - retention;
      const kept = [];
      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const ts = Number(item.timestamp);
        if (!Number.isFinite(ts) || ts < cutoff || ts > now + 60000) continue;
        kept.push({
          id: String(item.id || `log-${ts}-${Math.random().toString(36).slice(2, 6)}`),
          timestamp: ts,
          kind: String(item.kind || 'generate_component'),
          scope: String(item.scope || 'new'),
          prompt: String(item.prompt || '').slice(0, 2000),
          language: String(item.language || 'id'),
          providerName: String(item.providerName || '').slice(0, 80),
          providerModel: String(item.providerModel || '').slice(0, 100),
          status: String(item.status || 'success'),
          targetNames: Array.isArray(item.targetNames) ? item.targetNames.slice(0, 30).map((n) => String(n || '').slice(0, 80)) : [],
          targetKeys: Array.isArray(item.targetKeys) ? item.targetKeys.slice(0, 30).map((k) => String(k || '').slice(0, 100)) : [],
          summary: String(item.summary || '').slice(0, 300),
          errorMessage: String(item.errorMessage || '').slice(0, 400),
          streamed: Boolean(item.streamed),
          chars: Number(item.chars) || 0,
          elapsedMs: Number(item.elapsedMs) || 0,
        });
      }
      kept.sort((a, b) => b.timestamp - a.timestamp);
      const sliced = kept.slice(0, maxEntries);
      return { entries: sliced, removedCount: Math.max(0, list.length - sliced.length) };
    },

    getAIPromptLogsStore(uidOverride = undefined) {
      const uid = uidOverride !== undefined ? uidOverride : (this.activeUser?.uid || null);
      const scopeKey = this.getAIPromptLogsStorageKey(uid);
      let rawList = [];
      let updatedAt = 0;
      try {
        const raw = localStorage.getItem(scopeKey);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            rawList = Array.isArray(parsed.entries) ? parsed.entries : [];
            updatedAt = Number(parsed.updatedAt) || 0;
          }
        }
      } catch (e) {}
      const { entries, removedCount } = this.pruneAIPromptLogs(rawList, Date.now());
      if (removedCount > 0) {
        try {
          localStorage.setItem(scopeKey, JSON.stringify({ entries, updatedAt: Date.now() }));
        } catch (e) {}
        if (uid) {
          window.parent.postMessage({ type: 'QULAS_SAVE_AI_LOGS', uid, entries, updatedAt: Date.now() }, '*');
        }
      }
      return { entries, updatedAt, removedCount, uid, scopeKey };
    },

    saveAIPromptLogsStore(rawEntries, syncCloud = true, explicitUpdatedAt = null) {
      const uid = this.activeUser?.uid || null;
      const scopeKey = this.getAIPromptLogsStorageKey(uid);
      const { entries, removedCount } = this.pruneAIPromptLogs(rawEntries, Date.now());
      const updatedAt = explicitUpdatedAt !== null ? Number(explicitUpdatedAt) : Date.now();
      try {
        localStorage.setItem(scopeKey, JSON.stringify({ entries, updatedAt }));
      } catch (e) {}
      if (syncCloud && uid) {
        window.parent.postMessage({ type: 'QULAS_SAVE_AI_LOGS', uid, entries, updatedAt }, '*');
      }
      if (typeof this._refreshOpenAIPromptLogsModal === 'function') {
        this._refreshOpenAIPromptLogsModal();
      }
      return { entries, updatedAt, removedCount };
    },

    appendAIPromptLog(entry) {
      const store = this.getAIPromptLogsStore();
      const now = Date.now();
      const newItem = {
        id: `log-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
        timestamp: now,
        ...entry,
      };
      return this.saveAIPromptLogsStore([newItem, ...store.entries], true, now);
    },

    deleteAIPromptLog(logId) {
      const store = this.getAIPromptLogsStore();
      const next = store.entries.filter((item) => item.id !== logId);
      this.saveAIPromptLogsStore(next, true, Date.now());
      this.toast('Entri riwayat prompt dihapus.', 'info');
    },

    applyCloudAILogs(uid, cloudEntries, cloudUpdatedAt = 0) {
      const currentUid = this.activeUser?.uid || null;
      if ((uid || null) !== currentUid) return;
      if (!currentUid) {
        // Guest: strictly prune local guest logs older than 3 days
        this.getAIPromptLogsStore(null);
        if (typeof this._refreshOpenAIPromptLogsModal === 'function') {
          this._refreshOpenAIPromptLogsModal();
        }
        return;
      }
      const scopeKey = this.getAIPromptLogsStorageKey(currentUid);
      let localList = [];
      let localTs = 0;
      try {
        const raw = localStorage.getItem(scopeKey);
        if (raw) {
          const parsed = JSON.parse(raw);
          localList = Array.isArray(parsed?.entries) ? parsed.entries : [];
          localTs = Number(parsed?.updatedAt) || 0;
        }
      } catch (e) {}
      const localPruned = this.pruneAIPromptLogs(localList, Date.now());
      if (cloudEntries === null) {
        if (localPruned.entries.length > 0) {
          window.parent.postMessage({ type: 'QULAS_SAVE_AI_LOGS', uid: currentUid, entries: localPruned.entries, updatedAt: localTs || Date.now() }, '*');
        }
        if (typeof this._refreshOpenAIPromptLogsModal === 'function') {
          this._refreshOpenAIPromptLogsModal();
        }
        return;
      }
      const cloudPruned = this.pruneAIPromptLogs(cloudEntries, Date.now());
      if (localTs > (Number(cloudUpdatedAt) || 0)) {
        try {
          localStorage.setItem(scopeKey, JSON.stringify({ entries: localPruned.entries, updatedAt: localTs }));
        } catch (e) {}
        window.parent.postMessage({ type: 'QULAS_SAVE_AI_LOGS', uid: currentUid, entries: localPruned.entries, updatedAt: localTs }, '*');
      } else {
        const nextTs = Number(cloudUpdatedAt) || Date.now();
        try {
          localStorage.setItem(scopeKey, JSON.stringify({ entries: cloudPruned.entries, updatedAt: nextTs }));
        } catch (e) {}
        if (cloudPruned.removedCount > 0) {
          window.parent.postMessage({ type: 'QULAS_SAVE_AI_LOGS', uid: currentUid, entries: cloudPruned.entries, updatedAt: nextTs }, '*');
        }
      }
      if (typeof this._refreshOpenAIPromptLogsModal === 'function') {
        this._refreshOpenAIPromptLogsModal();
      }
    },

    pruneAndSyncAIPromptLogs(notify = false) {
      const store = this.getAIPromptLogsStore();
      if (notify) {
        this.toast(
          store.removedCount > 0
            ? `${store.removedCount} log lebih dari 3 hari dihapus otomatis.`
            : 'Semua log sudah dalam batas 3 hari terakhir.',
          store.removedCount > 0 ? 'success' : 'info'
        );
      }
      return store.removedCount;
    },

    initAIPromptLogMaintenance() {
      this.pruneAndSyncAIPromptLogs(false);
      if (this._aiLogPruneTimer) clearInterval(this._aiLogPruneTimer);
      this._aiLogPruneTimer = setInterval(() => {
        this.pruneAndSyncAIPromptLogs(false);
      }, 10 * 60 * 1000);
    },

    formatRelativeLogTime(ts) {
      const diff = Math.max(0, Date.now() - Number(ts || 0));
      const min = Math.floor(diff / 60000);
      if (min < 1) return 'baru saja';
      if (min < 60) return `${min} menit lalu`;
      const hr = Math.floor(min / 60);
      if (hr < 24) return `${hr} jam lalu`;
      const day = Math.floor(hr / 24);
      return `${day} hari lalu`;
    },

    reusePromptFromLog(logId) {
      const store = this.getAIPromptLogsStore();
      const entry = store.entries.find((e) => e.id === logId);
      if (!entry) return;
      document.getElementById('qs-ai-logs-modal')?.remove();
      this._refreshOpenAIPromptLogsModal = null;

      if (entry.kind === 'update_component') {
        const list = window.__qulasCEState?.stagingList || [];
        const validKeys = new Set(list.map((c) => QulasExt.ensureStagingKey?.(c)).filter(Boolean));
        const matched = (entry.targetKeys || []).filter((k) => validKeys.has(k));
        if (matched.length > 0) {
          this.aiUpdateContext = {
            scope: matched.length === 1 && entry.scope === 'single' ? 'single' : (matched.length === list.length && entry.scope === 'all' ? 'all' : 'selected'),
            singleKey: matched[0],
            targetKeys: matched,
            preserveStructure: true,
          };
        } else {
          this.aiUpdateContext = null;
        }
        this.openAIStudio('update');
      } else if (entry.kind === 'generate_flow') {
        this.openAIStudio('flow');
      } else {
        this.openAIStudio('component');
      }
      const promptEl = document.getElementById('qs-ai-prompt');
      if (promptEl) {
        promptEl.value = entry.prompt || '';
        promptEl.focus();
      }
      const langEl = document.getElementById('qs-ai-lang');
      if (langEl && (entry.language === 'id' || entry.language === 'en')) {
        langEl.value = entry.language;
      }
      this.toast('Prompt dimuat kembali ke AI Architect.', 'info');
    },

    async copyPromptFromLog(logId) {
      const store = this.getAIPromptLogsStore();
      const entry = store.entries.find((e) => e.id === logId);
      if (!entry?.prompt) return;
      try {
        await navigator.clipboard.writeText(entry.prompt);
        this.toast('Prompt disalin ke clipboard.', 'success');
      } catch (e) {
        this.toast('Gagal menyalin prompt.', 'error');
      }
    },

    openAIPromptLogsModal() {
      document.getElementById('qs-ai-logs-modal')?.remove();
      this._aiLogClearConfirm = false;
      const overlay = document.createElement('div');
      overlay.id = 'qs-ai-logs-modal';
      overlay.className = 'qs-modal-backdrop qs-aip-backdrop';
      document.body.appendChild(overlay);

      const close = () => {
        this._refreshOpenAIPromptLogsModal = null;
        this._aiLogClearConfirm = false;
        overlay.remove();
      };

      const esc = (v) => QulasExt.escapeHtml(v == null ? '' : String(v));

      const kindLabel = (e) => {
        if (e.kind === 'update_component') {
          if (e.scope === 'single') return 'Update 1 Item';
          if (e.scope === 'selected') return 'Update Terpilih';
          if (e.scope === 'editor') return 'Update Editor';
          return 'Update Semua';
        }
        if (e.kind === 'generate_flow') return 'Generate Flow';
        if (e.kind === 'tour_script') return 'Naskah Tour';
        return 'Generate Komponen';
      };

      const render = () => {
        const store = this.getAIPromptLogsStore();
        const filter = this._aiLogModalFilter || 'all';
        const q = (this._aiLogModalQuery || '').trim().toLowerCase();
        const activeUser = this.activeUser;

        const filtered = store.entries.filter((e) => {
          if (filter === 'component' && e.kind !== 'generate_component') return false;
          if (filter === 'update' && e.kind !== 'update_component') return false;
          if (filter === 'flow' && e.kind !== 'generate_flow') return false;
          if (filter === 'tour' && e.kind !== 'tour_script') return false;
          if (filter === 'error' && e.status !== 'error' && e.status !== 'aborted') return false;
          if (q) {
            const hay = `${e.prompt} ${e.summary} ${e.errorMessage} ${(e.targetNames || []).join(' ')} ${e.providerName} ${e.providerModel}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        });

        const storageInfoHtml = activeUser
          ? `<span>☁️ <strong>Firebase Cloud</strong> (${esc(activeUser.displayName || activeUser.email)})</span>`
          : `<span>💾 <strong>LocalStorage</strong> (Mode Tamu / Belum Login)</span>`;

        const filters = [
          ['all', 'Semua'],
          ['component', 'Generate'],
          ['update', 'Update'],
          ['flow', 'Flow'],
          ['tour', 'Tour'],
          ['error', 'Error'],
        ].map(([val, lbl]) => (
          `<button type="button" class="qs-ailog-filter-btn ${filter === val ? 'active' : ''}" data-filter="${val}">${lbl}</button>`
        )).join('');

        const listHtml = filtered.length === 0
          ? `<div class="text-center text-slate-400 text-xs py-14">Tidak ada riwayat prompt yang cocok dalam 3 hari terakhir.</div>`
          : filtered.map((e) => {
              const dt = new Date(e.timestamp);
              const dateStr = dt.toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
              const relStr = this.formatRelativeLogTime(e.timestamp);
              const stClass = e.status === 'success' ? 'ok' : (e.status === 'aborted' ? 'warn' : 'err');
              const stLabel = e.status === 'success' ? 'Berhasil' : (e.status === 'aborted' ? 'Dibatalkan' : 'Gagal');
              const isUpd = e.kind === 'update_component';
              const targetsText = Array.isArray(e.targetNames) && e.targetNames.length > 0
                ? `<div class="qs-ailog-summary"><strong>Target:</strong> ${esc(e.targetNames.join(', '))}</div>`
                : '';
              const summaryText = e.status === 'success' && e.summary
                ? `<div class="qs-ailog-summary">${esc(e.summary)}</div>`
                : (e.errorMessage ? `<div class="qs-ailog-summary err">${esc(e.errorMessage)}</div>` : '');
              const metaBits = [
                e.providerName || e.providerModel ? `${e.providerName || ''}${e.providerModel ? ' · ' + e.providerModel : ''}` : '',
                e.elapsedMs ? `${(e.elapsedMs / 1000).toFixed(1)}s` : '',
                e.chars ? `${e.chars.toLocaleString('id-ID')} kar` : '',
              ].filter(Boolean).join(' | ');
              return `
                <article class="qs-ailog-card">
                  <div class="qs-ailog-card-head">
                    <div class="qs-ailog-badges">
                      <span class="qs-ailog-badge ${isUpd ? 'upd' : ''}">${esc(kindLabel(e))}</span>
                      <span class="qs-ailog-badge ${stClass}">${stLabel}</span>
                      ${e.streamed ? '<span class="qs-ailog-badge">SSE</span>' : ''}
                    </div>
                    <span class="qs-ailog-time">${esc(dateStr)} (${esc(relStr)})</span>
                  </div>
                  ${targetsText}
                  <pre class="qs-ailog-prompt">${esc(e.prompt)}</pre>
                  ${summaryText}
                  <div class="qs-ailog-foot-row">
                    <span class="qs-ailog-prov">${esc(metaBits || '-')}</span>
                    <div class="qs-ailog-actions">
                      <button type="button" class="qs-btn-xs" data-reuse="${esc(e.id)}">Pakai Lagi</button>
                      <button type="button" class="qs-btn-xs" data-copy="${esc(e.id)}">Salin</button>
                      <button type="button" class="qs-btn-xs qs-btn-xs-danger" data-del="${esc(e.id)}">Hapus</button>
                    </div>
                  </div>
                </article>
              `;
            }).join('');

        overlay.innerHTML = `
          <div class="qs-ailog-dialog">
            <div class="qs-aip-head">
              <div>
                <h3>Riwayat Prompt AI</h3>
                <p>Menyimpan otomatis 3 hari terakhir — log &gt; 3 hari langsung dihapus</p>
              </div>
              <button type="button" class="qs-icon-close" id="qs-ailog-close" aria-label="Tutup">✕</button>
            </div>
            <div class="qs-ailog-meta-bar">
              ${storageInfoHtml}
              <span class="text-xs text-slate-500 dark:text-slate-400 tabular-nums">${store.entries.length} log aktif (retensi 72 jam)</span>
            </div>
            <div class="qs-ailog-controls">
              <div class="qs-ailog-filters">${filters}</div>
              <input type="text" class="qs-ailog-search" id="qs-ailog-search" placeholder="Cari prompt / komponen / model..." value="${esc(this._aiLogModalQuery || '')}" />
            </div>
            <div class="qs-ailog-list">${listHtml}</div>
            <div class="qs-aip-foot">
              <div class="flex items-center gap-2 flex-wrap">
                <button type="button" class="qs-btn-xs" id="qs-ailog-prune">Bersihkan &gt; 3 Hari</button>
                <button type="button" class="qs-btn-xs qs-btn-xs-danger" id="qs-ailog-clear">${this._aiLogClearConfirm ? 'Klik Lagi untuk Hapus Semua' : 'Hapus Semua Log'}</button>
              </div>
              <button type="button" class="qs-btn-xs qs-btn-xs-primary" id="qs-ailog-done">Tutup</button>
            </div>
          </div>
        `;

        overlay.querySelector('#qs-ailog-close').onclick = close;
        overlay.querySelector('#qs-ailog-done').onclick = close;
        overlay.onclick = (ev) => { if (ev.target === overlay) close(); };

        overlay.querySelectorAll('[data-filter]').forEach((btn) => {
          btn.onclick = () => {
            this._aiLogModalFilter = btn.getAttribute('data-filter') || 'all';
            render();
          };
        });

        const searchEl = overlay.querySelector('#qs-ailog-search');
        if (searchEl) {
          searchEl.addEventListener('input', () => {
            const caret = searchEl.selectionStart;
            this._aiLogModalQuery = searchEl.value;
            render();
            const nextSearch = overlay.querySelector('#qs-ailog-search');
            if (nextSearch) {
              nextSearch.focus();
              try { nextSearch.setSelectionRange(caret, caret); } catch (e) {}
            }
          });
        }

        overlay.querySelectorAll('[data-reuse]').forEach((btn) => {
          btn.onclick = () => this.reusePromptFromLog(btn.getAttribute('data-reuse'));
        });
        overlay.querySelectorAll('[data-copy]').forEach((btn) => {
          btn.onclick = () => this.copyPromptFromLog(btn.getAttribute('data-copy'));
        });
        overlay.querySelectorAll('[data-del]').forEach((btn) => {
          btn.onclick = () => this.deleteAIPromptLog(btn.getAttribute('data-del'));
        });

        overlay.querySelector('#qs-ailog-prune').onclick = () => {
          this.pruneAndSyncAIPromptLogs(true);
          render();
        };
        overlay.querySelector('#qs-ailog-clear').onclick = () => {
          if (!this._aiLogClearConfirm) {
            this._aiLogClearConfirm = true;
            render();
            return;
          }
          this._aiLogClearConfirm = false;
          this.saveAIPromptLogsStore([], true, Date.now());
          this.toast('Semua riwayat prompt AI dihapus.', 'info');
          render();
        };
      };

      this._refreshOpenAIPromptLogsModal = () => {
        if (document.body.contains(overlay)) render();
      };
      render();
    },

    async directCustomTtsCall({ text, voice, language, speed, provider }) {
      const base = String(provider?.baseUrl || '').trim().replace(/\/+$/, '');
      const ep = String(provider?.endpointPath || '/audio/speech').trim();
      const fullUrl = `${base}${ep.startsWith('/') ? '' : '/'}${ep}`;
      const headers = { 'Content-Type': 'application/json' };
      const token = String(provider?.apiKey || '').trim();
      if (token) {
        const hk = String(provider?.authHeader || 'Authorization').trim() || 'Authorization';
        const hp = provider?.authPrefix === undefined ? 'Bearer ' : String(provider.authPrefix);
        headers[hk] = `${hp}${token}`;
      }
      const modelStr = String(provider?.model || '').trim();
      const defaultFmt = /gemini.*tts/i.test(modelStr) ? 'wav' : 'mp3';
      let chosenFormat = String(provider?.responseFormat || defaultFmt).trim().toLowerCase() || defaultFmt;
      const mimeMap = {
        wav: 'audio/wav',
        mp3: 'audio/mpeg',
        mpeg: 'audio/mpeg',
        opus: 'audio/opus',
        ogg: 'audio/ogg',
        flac: 'audio/flac',
        aac: 'audio/aac',
        pcm: 'audio/L16;rate=24000;channels=1',
      };
      const sendReq = async (fmt) => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 22000);
        try {
          return await fetch(fullUrl, {
            method: 'POST',
            headers,
            signal: ctrl.signal,
            body: JSON.stringify({
              input: String(text || '').slice(0, 1200),
              ...(modelStr ? { model: modelStr } : {}),
              ...(voice ? { voice } : {}),
              response_format: fmt,
              ...(typeof speed === 'number' ? { speed } : {}),
              ...(provider?.extraBody && typeof provider.extraBody === 'object' ? provider.extraBody : {}),
            }),
          });
        } catch (err) {
          if (err?.name === 'AbortError') throw new Error('Timeout 22 detik menunggu audio dari provider TTS.');
          throw err;
        } finally {
          clearTimeout(timer);
        }
      };
      let upstream = await sendReq(chosenFormat);
      if (!upstream.ok) {
        const errText = await upstream.text().catch(() => '');
        if (upstream.status === 400 && /response_format/i.test(errText)) {
          const match = errText.match(/choose one of:\s*([a-z0-9,\s]+)/i);
          const allowed = match
            ? match[1].split(',').map((s) => s.trim().toLowerCase()).filter((s) => Boolean(mimeMap[s]))
            : [];
          const fallbackFmt = allowed[0] || (chosenFormat !== 'wav' ? 'wav' : '');
          if (fallbackFmt && fallbackFmt !== chosenFormat) {
            chosenFormat = fallbackFmt;
            upstream = await sendReq(chosenFormat);
          } else {
            throw new Error(`Provider TTS error (400): ${errText.slice(0, 220)}`);
          }
        } else {
          throw new Error(`Provider TTS error (${upstream.status}): ${errText.slice(0, 220)}`);
        }
      }
      if (!upstream.ok) {
        const retryErr = await upstream.text().catch(() => '');
        throw new Error(`Provider TTS error (${upstream.status}): ${retryErr.slice(0, 220)}`);
      }
      const fallbackMime = mimeMap[chosenFormat] || 'audio/wav';
      const rawCt = (upstream.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      const ct = rawCt && rawCt !== 'application/octet-stream' ? rawCt : fallbackMime;
      if (ct.includes('application/json')) {
        const json = await upstream.json();
        return { audio: json?.audio || json?.data || json?.audio_base64 || '', mimeType: json?.mimeType || json?.mime_type || fallbackMime, responseFormat: chosenFormat };
      }
      const buf = await upstream.arrayBuffer();
      if (!buf || buf.byteLength === 0) throw new Error(`Provider TTS mengembalikan audio kosong (${chosenFormat}).`);
      const bytes = new Uint8Array(buf);
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) {
        bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      return { audio: btoa(bin), mimeType: ct, responseFormat: chosenFormat };
    },

    getActiveTextProvider() {
      const store = this.getAIProviderStore();
      return store.textProviders.find((p) => p.id === store.activeTextProviderId) || store.textProviders[0];
    },

    getActiveTtsProvider() {
      const store = this.getAIProviderStore();
      return store.ttsProviders.find((p) => p.id === store.activeTtsProviderId) || store.ttsProviders[0];
    },

    syncAIProviderBadges() {
      const textProv = this.getActiveTextProvider();
      const ttsProv = this.getActiveTtsProvider();
      const topBtn = document.getElementById('qs-btn-ai-settings');
      if (topBtn) {
        topBtn.title = `AI Provider Manager — Text/Code: ${textProv.name} (${textProv.model || '-'}) | TTS: ${ttsProv.name}`;
      }
      const aiProvBtn = document.getElementById('qs-ai-active-prov-btn');
      if (aiProvBtn) {
        aiProvBtn.textContent = `⚙ ${textProv.name} ▾`;
      }
      const aiSub = document.getElementById('qs-ai-studio-subtitle');
      if (aiSub) {
        aiSub.textContent = `Aktif: ${textProv.name}${textProv.model ? ' · ' + textProv.model : ''} — buat komponen atau flow otomatis`;
      }
      const tourTtsBtn = document.getElementById('qs-tour-active-tts-btn');
      if (tourTtsBtn) {
        tourTtsBtn.textContent = `⚙ TTS: ${ttsProv.name}`;
      }
    },

    getAISettings() {
      const store = this.getAIProviderStore();
      const textProv = this.getActiveTextProvider();
      const ttsProv = this.getActiveTtsProvider();
      return {
        ttsProvider: ttsProv.type === 'browser_tts' ? 'browser' : (ttsProv.type === 'gemini_tts' ? 'gemini' : ttsProv.id),
        ttsVoice: ttsProv.voice || 'Kore',
        ttsLang: ttsProv.language || 'id-ID',
        ttsRate: store.ttsRate || 1,
        aiModel: textProv.model || 'gemini-helium',
        autoFallbackTts: store.autoFallbackTts,
        textProvider: textProv,
        ttsProviderObj: ttsProv,
        activeTextProviderId: store.activeTextProviderId,
        activeTtsProviderId: store.activeTtsProviderId,
      };
    },

    saveAISettings(next) {
      const store = this.getAIProviderStore();
      if (next?.aiModel) {
        const tp = store.textProviders.find((p) => p.id === store.activeTextProviderId);
        if (tp) tp.model = next.aiModel;
      }
      if (next?.ttsProvider === 'browser') store.activeTtsProviderId = 'browser-tts';
      if (next?.ttsProvider === 'gemini') store.activeTtsProviderId = 'gemini-tts';
      const ttsP = store.ttsProviders.find((p) => p.id === store.activeTtsProviderId);
      if (ttsP) {
        if (next?.ttsVoice) ttsP.voice = next.ttsVoice;
        if (next?.ttsLang) ttsP.language = next.ttsLang;
      }
      if (next?.autoFallbackTts !== undefined) store.autoFallbackTts = Boolean(next.autoFallbackTts);
      if (next?.ttsRate !== undefined) store.ttsRate = Number(next.ttsRate) || 1;
      this.saveAIProviderStore(store);
      return this.getAISettings();
    },

    parseExtraBodySafe(raw) {
      if (!raw) return undefined;
      if (typeof raw === 'object') return raw;
      const trimmed = String(raw).trim();
      if (!trimmed) return undefined;
      return JSON.parse(trimmed);
    },

    async fetchSecretStatuses(extraKeys = []) {
      try {
        const clean = extraKeys
          .map((k) => String(k || '').trim().toUpperCase())
          .filter((k) => /^[A-Z][A-Z0-9_]{1,40}_(API_KEY|KEY|TOKEN)$/.test(k));
        const q = clean.length ? `?keys=${encodeURIComponent(clean.join(','))}` : '';
        const res = await fetch(`/api/ai/secrets-status${q}`);
        if (!res.ok) return {};
        const data = await res.json();
        return data?.secrets || data || {};
      } catch (e) {
        return {};
      }
    },

    openAISettingsModal(initialTab = 'text') {
      document.getElementById('qs-ai-settings-modal')?.remove();
      let store = JSON.parse(JSON.stringify(this.getAIProviderStore()));
      let activeTab = initialTab === 'tts' ? 'tts' : 'text';
      let editingTextId = store.activeTextProviderId;
      let editingTtsId = store.activeTtsProviderId;
      let secretStatusMap = {};
      let showApiKey = false;
      let testMessage = '';
      let testKind = 'info'; // info | ok | err

      const overlay = document.createElement('div');
      overlay.id = 'qs-ai-settings-modal';
      overlay.className = 'qs-modal-backdrop qs-aip-backdrop';
      document.body.appendChild(overlay);

      const close = () => {
        this._refreshOpenAISettingsModal = null;
        this._isTestingTts = false;
        this.stopAllAudio();
        overlay.remove();
      };

      const makePreset = (kind, preset) => {
        const ts = Date.now().toString(36);
        if (kind === 'text') {
          if (preset === 'kenari') return { id: `kenari-${ts}`, builtin: false, name: 'Kenari AI', type: 'openai_compat', model: 'glm-4-7-flash:free', apiKey: '', baseUrl: 'https://kenari.id/v1', endpointPath: '/chat/completions', secretEnvName: 'KENARI_API_KEY', temperature: 0.6, authHeader: 'Authorization', authPrefix: 'Bearer ', extraBody: '' };
          if (preset === 'openrouter') return { id: `openrouter-${ts}`, builtin: false, name: 'OpenRouter', type: 'openai_compat', model: 'openai/gpt-4o-mini', apiKey: '', baseUrl: 'https://openrouter.ai/api/v1', endpointPath: '/chat/completions', secretEnvName: 'OPENROUTER_API_KEY', temperature: 0.6, authHeader: 'Authorization', authPrefix: 'Bearer ', extraBody: '' };
          if (preset === 'groq') return { id: `groq-${ts}`, builtin: false, name: 'Groq', type: 'openai_compat', model: 'llama-3.3-70b-versatile', apiKey: '', baseUrl: 'https://api.groq.com/openai/v1', endpointPath: '/chat/completions', secretEnvName: 'GROQ_API_KEY', temperature: 0.6, authHeader: 'Authorization', authPrefix: 'Bearer ', extraBody: '' };
          if (preset === 'openai') return { id: `openai-${ts}`, builtin: false, name: 'OpenAI', type: 'openai_compat', model: 'gpt-4o-mini', apiKey: '', baseUrl: 'https://api.openai.com/v1', endpointPath: '/chat/completions', secretEnvName: 'OPENAI_API_KEY', temperature: 0.6, authHeader: 'Authorization', authPrefix: 'Bearer ', extraBody: '' };
          if (preset === 'ollama') return { id: `ollama-${ts}`, builtin: false, name: 'Ollama (Lokal Dev)', type: 'openai_compat', model: 'qwen2.5-coder:7b', apiKey: '', baseUrl: 'http://127.0.0.1:11434/v1', endpointPath: '/chat/completions', secretEnvName: '', temperature: 0.5, authHeader: 'Authorization', authPrefix: 'Bearer ', extraBody: '' };
          return { id: `custom-txt-${ts}`, builtin: false, name: 'Custom AI Provider', type: 'openai_compat', model: 'gpt-4o-mini', apiKey: '', baseUrl: 'https://api.openai.com/v1', endpointPath: '/chat/completions', secretEnvName: 'OPENAI_API_KEY', temperature: 0.6, authHeader: 'Authorization', authPrefix: 'Bearer ', extraBody: '' };
        }
        if (preset === 'kenari-tts') return { id: `kenari-tts-${ts}`, builtin: false, name: 'Kenari TTS', type: 'openai_tts', model: 'gemini-3-8-flash-lite-tts', voice: 'Kore', language: 'id-ID', responseFormat: 'wav', apiKey: '', baseUrl: 'https://kenari.id/v1', endpointPath: '/audio/speech', secretEnvName: 'KENARI_API_KEY', authHeader: 'Authorization', authPrefix: 'Bearer ', extraBody: '' };
        return { id: `custom-tts-${ts}`, builtin: false, name: 'Custom TTS Provider', type: 'openai_tts', model: 'tts-1', voice: 'alloy', language: 'id-ID', responseFormat: 'mp3', apiKey: '', baseUrl: 'https://api.openai.com/v1', endpointPath: '/audio/speech', secretEnvName: 'OPENAI_API_KEY', authHeader: 'Authorization', authPrefix: 'Bearer ', extraBody: '' };
      };

      const esc = (v) => QulasExt.escapeHtml(v == null ? '' : String(v));

      const keyStatusBadgeHtml = (provider) => {
        if (!provider || provider.type === 'browser_tts') {
          return `<span class="qs-aip-sec-pill qs-aip-sec-none">Tanpa API Key</span>`;
        }
        const ownKey = String(provider.apiKey || '').trim();
        if (ownKey) {
          return `<span class="qs-aip-sec-pill qs-aip-sec-ok">● API Key Diatur</span>`;
        }
        if (provider.type === 'gemini_tts') {
          const gemText = (store.textProviders || []).find((p) => p.type === 'gemini' || p.id === 'gemini');
          if (gemText?.apiKey && String(gemText.apiKey).trim()) {
            return `<span class="qs-aip-sec-pill qs-aip-sec-ok">● Pakai Key Gemini Text</span>`;
          }
        }
        const envKey = String(provider.secretEnvName || (provider.type === 'gemini' || provider.type === 'gemini_tts' ? 'GEMINI_API_KEY' : '')).trim().toUpperCase();
        if (envKey && secretStatusMap[envKey]) {
          return `<span class="qs-aip-sec-pill qs-aip-sec-warn">● Fallback Secret Server</span>`;
        }
        return `<span class="qs-aip-sec-pill qs-aip-sec-miss">○ API Key Belum Diisi</span>`;
      };

      const apiKeyInputHtml = (provider, placeholderText) => {
        const val = String(provider?.apiKey || '');
        return `
          <div class="qs-aip-grid-2">
            <label class="qs-aip-field">
              <span>API Key Provider (Tersimpan per Akun / Tamu)</span>
              <div class="qs-aip-key-wrap">
                <input type="${showApiKey ? 'text' : 'password'}" name="apiKey" value="${esc(val)}" placeholder="${esc(placeholderText)}" autocomplete="off" spellcheck="false" />
                <button type="button" class="qs-aip-eye-btn" data-toggle-key title="${showApiKey ? 'Sembunyikan' : 'Tampilkan'} API Key">${showApiKey ? '🙈' : '👁'}</button>
              </div>
            </label>
            <div class="qs-aip-field">
              <span>Status API Key</span>
              <div class="qs-aip-status-slot" id="qs-aip-key-slot">${keyStatusBadgeHtml(provider)}</div>
            </div>
          </div>
        `;
      };

      const readFormIntoProvider = () => {
        const form = overlay.querySelector('#qs-aip-form');
        if (!form) return null;
        if (activeTab === 'text') {
          const item = store.textProviders.find((p) => p.id === editingTextId);
          if (!item) return null;
          item.name = form.querySelector('[name="name"]')?.value.trim() || item.name;
          item.model = form.querySelector('[name="model"]')?.value.trim() || item.model;
          const keyEl = form.querySelector('[name="apiKey"]');
          if (keyEl) item.apiKey = keyEl.value.trim();
          if (!item.builtin) {
            item.baseUrl = form.querySelector('[name="baseUrl"]')?.value.trim() || '';
            item.endpointPath = form.querySelector('[name="endpointPath"]')?.value.trim() || '/chat/completions';
            const envEl = form.querySelector('[name="secretEnvName"]');
            if (envEl) item.secretEnvName = envEl.value.trim().toUpperCase();
            item.authHeader = form.querySelector('[name="authHeader"]')?.value.trim() || 'Authorization';
            item.authPrefix = form.querySelector('[name="authPrefix"]')?.value ?? 'Bearer ';
            const tempVal = Number(form.querySelector('[name="temperature"]')?.value);
            item.temperature = Number.isFinite(tempVal) ? Math.max(0, Math.min(2, tempVal)) : 0.6;
            item.extraBody = form.querySelector('[name="extraBody"]')?.value || '';
          }
          return item;
        }
        const item = store.ttsProviders.find((p) => p.id === editingTtsId);
        if (!item) return null;
        item.name = form.querySelector('[name="name"]')?.value.trim() || item.name;
        item.language = form.querySelector('[name="language"]')?.value || 'id-ID';
        if (item.type !== 'browser_tts') {
          item.voice = form.querySelector('[name="voice"]')?.value.trim() || item.voice;
          const keyEl = form.querySelector('[name="apiKey"]');
          if (keyEl) item.apiKey = keyEl.value.trim();
        }
        if (item.type === 'openai_tts') {
          item.model = form.querySelector('[name="model"]')?.value.trim() || '';
          item.responseFormat = form.querySelector('[name="responseFormat"]')?.value || 'mp3';
          item.baseUrl = form.querySelector('[name="baseUrl"]')?.value.trim() || '';
          item.endpointPath = form.querySelector('[name="endpointPath"]')?.value.trim() || '/audio/speech';
          const envEl = form.querySelector('[name="secretEnvName"]');
          if (envEl) item.secretEnvName = envEl.value.trim().toUpperCase();
          item.authHeader = form.querySelector('[name="authHeader"]')?.value.trim() || 'Authorization';
          item.authPrefix = form.querySelector('[name="authPrefix"]')?.value ?? 'Bearer ';
          item.extraBody = form.querySelector('[name="extraBody"]')?.value || '';
        }
        const rateEl = form.querySelector('[name="ttsRate"]');
        if (rateEl) store.ttsRate = Math.max(0.6, Math.min(2, Number(rateEl.value) || 1));
        const fbEl = form.querySelector('[name="autoFallbackTts"]');
        if (fbEl) store.autoFallbackTts = Boolean(fbEl.checked);
        return item;
      };

      const render = () => {
        const list = activeTab === 'text' ? store.textProviders : store.ttsProviders;
        const activeId = activeTab === 'text' ? store.activeTextProviderId : store.activeTtsProviderId;
        const editingId = activeTab === 'text' ? editingTextId : editingTtsId;
        const current = list.find((p) => p.id === editingId) || list[0];
        if (!current) return;
        const isCurrentActive = current.id === activeId;
        const activeTextObj = store.textProviders.find((p) => p.id === store.activeTextProviderId) || store.textProviders[0];
        const activeTtsObj = store.ttsProviders.find((p) => p.id === store.activeTtsProviderId) || store.ttsProviders[0];
        const activeUser = this.activeUser;

        const ownerBarHtml = activeUser
          ? `<div class="qs-aip-owner-bar qs-aip-owner-auth">
               <span>🔒 Akun aktif: <strong>${esc(activeUser.displayName || activeUser.email)}</strong>${activeUser.email ? ` (${esc(activeUser.email)})` : ''} — API Key tersimpan khusus akun ini &amp; tersinkronisasi.</span>
             </div>`
          : `<div class="qs-aip-owner-bar qs-aip-owner-guest">
               <span>👤 Mode Tamu (Belum Login) — API Key disimpan lokal di perangkat ini, terpisah dari akun login.</span>
               <button type="button" class="qs-btn-xs" id="qs-aip-open-auth">Sign In</button>
             </div>`;

        const listHtml = list.map((p) => {
          const isAct = p.id === activeId;
          const isSel = p.id === current.id;
          const hasKey = Boolean(String(p.apiKey || '').trim());
          const sub = activeTab === 'text'
            ? `${p.model || p.type}${hasKey ? ' · 🔑' : ''}`
            : (p.type === 'browser_tts' ? 'Web Speech Browser' : `${p.voice || '-'} · ${p.language || 'id-ID'}${hasKey ? ' · 🔑' : ''}`);
          return `
            <button type="button" class="qs-aip-item ${isSel ? 'selected' : ''}" data-id="${esc(p.id)}">
              <div class="qs-aip-item-main">
                <div class="qs-aip-item-name">${esc(p.name)}</div>
                <div class="qs-aip-item-sub">${esc(sub)}</div>
              </div>
              ${isAct ? '<span class="qs-aip-active-tag">Aktif</span>' : ''}
            </button>
          `;
        }).join('');

        let formBodyHtml = '';
        if (activeTab === 'text') {
          if (current.type === 'gemini') {
            const knownGeminiModels = ['gemini-helium', 'gemini-3.5-flash-lite', 'gemini-4-hydrogen', 'gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.5-pro'];
            const isCustomModel = current.model && !knownGeminiModels.includes(current.model);
            formBodyHtml = `
              <div class="qs-aip-grid-2">
                <label class="qs-aip-field">
                  <span>Nama Tampilan</span>
                  <input type="text" name="name" value="${esc(current.name)}" />
                </label>
                <label class="qs-aip-field">
                  <span>Model Gemini</span>
                  <select name="model">
                    <option value="gemini-helium" ${current.model === 'gemini-helium' ? 'selected' : ''}>gemini-helium (Cepat &amp; Seimbang — Default)</option>
                    <option value="gemini-3.5-flash-lite" ${current.model === 'gemini-3.5-flash-lite' ? 'selected' : ''}>gemini-3.5-flash-lite (Ultra Cepat)</option>
                    <option value="gemini-4-hydrogen" ${current.model === 'gemini-4-hydrogen' ? 'selected' : ''}>gemini-4-hydrogen (Penalaran Tinggi)</option>
                    <option value="gemini-2.5-flash" ${current.model === 'gemini-2.5-flash' ? 'selected' : ''}>gemini-2.5-flash (Google AI Studio)</option>
                    <option value="gemini-2.5-flash-lite" ${current.model === 'gemini-2.5-flash-lite' ? 'selected' : ''}>gemini-2.5-flash-lite (Google AI Studio)</option>
                    <option value="gemini-2.5-pro" ${current.model === 'gemini-2.5-pro' ? 'selected' : ''}>gemini-2.5-pro (Google AI Studio)</option>
                    ${isCustomModel ? `<option value="${esc(current.model)}" selected>${esc(current.model)}</option>` : ''}
                  </select>
                </label>
              </div>
              ${apiKeyInputHtml(current, 'AIza... (masukkan Gemini API Key Anda)')}
              <p class="qs-aip-note">Masukkan Gemini API Key milik Anda sendiri dari Google AI Studio. Jika dikosongkan, sistem akan memakai secret bawaan server bila tersedia.</p>
            `;
          } else {
            formBodyHtml = `
              <div class="qs-aip-grid-2">
                <label class="qs-aip-field">
                  <span>Nama Provider</span>
                  <input type="text" name="name" value="${esc(current.name)}" placeholder="Contoh: Kenari AI" />
                </label>
                <label class="qs-aip-field">
                  <span>Model ID</span>
                  <input type="text" name="model" value="${esc(current.model)}" placeholder="kenari-coder / gpt-4o-mini" />
                </label>
              </div>
              <div class="qs-aip-grid-2">
                <label class="qs-aip-field">
                  <span>Base URL (HTTPS)</span>
                  <input type="text" name="baseUrl" value="${esc(current.baseUrl)}" placeholder="https://api.openai.com/v1" />
                </label>
                <label class="qs-aip-field">
                  <span>Endpoint Path</span>
                  <input type="text" name="endpointPath" value="${esc(current.endpointPath || '/chat/completions')}" placeholder="/chat/completions" />
                </label>
              </div>
              ${apiKeyInputHtml(current, 'sk-... / gsk_... / API Key Anda')}
              <div class="qs-aip-grid-3">
                <label class="qs-aip-field">
                  <span>Temperature</span>
                  <input type="number" step="0.1" min="0" max="2" name="temperature" value="${esc(current.temperature ?? 0.6)}" />
                </label>
                <label class="qs-aip-field">
                  <span>Auth Header</span>
                  <input type="text" name="authHeader" value="${esc(current.authHeader || 'Authorization')}" />
                </label>
                <label class="qs-aip-field">
                  <span>Auth Prefix</span>
                  <input type="text" name="authPrefix" value="${esc(current.authPrefix ?? 'Bearer ')}" />
                </label>
              </div>
              <label class="qs-aip-field">
                <span>Extra JSON Body (opsional)</span>
                <textarea name="extraBody" rows="2" placeholder='{"max_tokens": 2048}'>${esc(typeof current.extraBody === 'string' ? current.extraBody : (current.extraBody ? JSON.stringify(current.extraBody) : ''))}</textarea>
              </label>
              <details class="qs-aip-advanced">
                <summary>Opsional: Fallback Nama Secret Server (.env)</summary>
                <label class="qs-aip-field">
                  <span>Nama Variabel Secret Server (jika API Key di atas kosong)</span>
                  <input type="text" name="secretEnvName" value="${esc(current.secretEnvName || '')}" placeholder="KENARI_API_KEY" autocomplete="off" spellcheck="false" />
                </label>
              </details>
              <p class="qs-aip-note">Mendukung API kompatibel OpenAI (OpenAI, OpenRouter, Groq, Kenari AI, Ollama lokal). API Key diatur langsung di sini per akun atau sesi tamu.</p>
            `;
          }
        } else {
          if (current.type === 'gemini_tts') {
            formBodyHtml = `
              <div class="qs-aip-grid-2">
                <label class="qs-aip-field">
                  <span>Nama Tampilan</span>
                  <input type="text" name="name" value="${esc(current.name)}" />
                </label>
                <label class="qs-aip-field">
                  <span>Karakter Suara Gemini</span>
                  <select name="voice">
                    <option value="Kore" ${current.voice === 'Kore' ? 'selected' : ''}>Kore (Jernih &amp; Ramah)</option>
                    <option value="Puck" ${current.voice === 'Puck' ? 'selected' : ''}>Puck (Ceria &amp; Ringan)</option>
                    <option value="Charon" ${current.voice === 'Charon' ? 'selected' : ''}>Charon (Tenang &amp; Dalam)</option>
                    <option value="Fenrir" ${current.voice === 'Fenrir' ? 'selected' : ''}>Fenrir (Tegas &amp; Fokus)</option>
                    <option value="Zephyr" ${current.voice === 'Zephyr' ? 'selected' : ''}>Zephyr (Lembut &amp; Halus)</option>
                  </select>
                </label>
              </div>
              <div class="qs-aip-grid-2">
                <label class="qs-aip-field">
                  <span>Bahasa Narasi Default</span>
                  <select name="language">
                    <option value="id-ID" ${current.language === 'id-ID' ? 'selected' : ''}>Bahasa Indonesia (id-ID)</option>
                    <option value="en-US" ${current.language === 'en-US' ? 'selected' : ''}>English (en-US)</option>
                  </select>
                </label>
                <label class="qs-aip-field">
                  <span>Kecepatan Suara (${Number(store.ttsRate || 1).toFixed(1)}x)</span>
                  <input type="range" name="ttsRate" min="0.7" max="1.6" step="0.1" value="${esc(store.ttsRate || 1)}" />
                </label>
              </div>
              ${apiKeyInputHtml(current, 'AIza... (kosongkan untuk memakai Key Gemini Text / Server)')}
              <p class="qs-aip-note">Jika API Key dikosongkan, Gemini TTS otomatis memakai API Key dari tab <strong>Text &amp; Code AI (Gemini)</strong> milik akun/tamu ini.</p>
            `;
          } else if (current.type === 'browser_tts') {
            formBodyHtml = `
              <div class="qs-aip-grid-2">
                <label class="qs-aip-field">
                  <span>Nama Tampilan</span>
                  <input type="text" name="name" value="${esc(current.name)}" />
                </label>
                <label class="qs-aip-field">
                  <span>Bahasa Narasi Default</span>
                  <select name="language">
                    <option value="id-ID" ${current.language === 'id-ID' ? 'selected' : ''}>Bahasa Indonesia (id-ID)</option>
                    <option value="en-US" ${current.language === 'en-US' ? 'selected' : ''}>English (en-US)</option>
                  </select>
                </label>
              </div>
              <label class="qs-aip-field">
                <span>Kecepatan Suara (${Number(store.ttsRate || 1).toFixed(1)}x)</span>
                <input type="range" name="ttsRate" min="0.7" max="1.6" step="0.1" value="${esc(store.ttsRate || 1)}" />
              </label>
              <p class="qs-aip-note">Menggunakan Web Speech API bawaan browser — instan, gratis, tanpa API key.</p>
            `;
          } else {
            formBodyHtml = `
              <div class="qs-aip-grid-2">
                <label class="qs-aip-field">
                  <span>Nama Provider TTS</span>
                  <input type="text" name="name" value="${esc(current.name)}" placeholder="Kenari TTS" />
                </label>
                <label class="qs-aip-field">
                  <span>Model TTS</span>
                  <input type="text" name="model" value="${esc(current.model)}" placeholder="kenari-tts / tts-1" />
                </label>
              </div>
              <div class="qs-aip-grid-2">
                <label class="qs-aip-field">
                  <span>Base URL (HTTPS)</span>
                  <input type="text" name="baseUrl" value="${esc(current.baseUrl)}" placeholder="https://api.openai.com/v1" />
                </label>
                <label class="qs-aip-field">
                  <span>Endpoint Path</span>
                  <input type="text" name="endpointPath" value="${esc(current.endpointPath || '/audio/speech')}" placeholder="/audio/speech" />
                </label>
              </div>
              <div class="qs-aip-grid-3">
                <label class="qs-aip-field">
                  <span>Voice ID</span>
                  <input type="text" name="voice" value="${esc(current.voice)}" placeholder="alloy" />
                </label>
                <label class="qs-aip-field">
                  <span>Format Audio</span>
                  <select name="responseFormat">
                    <option value="wav" ${current.responseFormat === 'wav' ? 'selected' : ''}>wav (disarankan Gemini TTS)</option>
                    <option value="mp3" ${current.responseFormat === 'mp3' ? 'selected' : ''}>mp3</option>
                    <option value="opus" ${current.responseFormat === 'opus' ? 'selected' : ''}>opus</option>
                    <option value="flac" ${current.responseFormat === 'flac' ? 'selected' : ''}>flac</option>
                  </select>
                </label>
                <label class="qs-aip-field">
                  <span>Bahasa</span>
                  <select name="language">
                    <option value="id-ID" ${current.language === 'id-ID' ? 'selected' : ''}>id-ID</option>
                    <option value="en-US" ${current.language === 'en-US' ? 'selected' : ''}>en-US</option>
                  </select>
                </label>
              </div>
              ${apiKeyInputHtml(current, 'sk-... / API Key TTS Anda')}
              <div class="qs-aip-grid-3">
                <label class="qs-aip-field">
                  <span>Kecepatan (${Number(store.ttsRate || 1).toFixed(1)}x)</span>
                  <input type="range" name="ttsRate" min="0.7" max="1.6" step="0.1" value="${esc(store.ttsRate || 1)}" />
                </label>
                <label class="qs-aip-field">
                  <span>Auth Header</span>
                  <input type="text" name="authHeader" value="${esc(current.authHeader || 'Authorization')}" />
                </label>
                <label class="qs-aip-field">
                  <span>Auth Prefix</span>
                  <input type="text" name="authPrefix" value="${esc(current.authPrefix ?? 'Bearer ')}" />
                </label>
              </div>
              <label class="qs-aip-field">
                <span>Extra JSON Body (opsional)</span>
                <textarea name="extraBody" rows="2" placeholder='{}'>${esc(typeof current.extraBody === 'string' ? current.extraBody : (current.extraBody ? JSON.stringify(current.extraBody) : ''))}</textarea>
              </label>
              <details class="qs-aip-advanced">
                <summary>Opsional: Fallback Nama Secret Server (.env)</summary>
                <label class="qs-aip-field">
                  <span>Nama Variabel Secret Server (jika API Key di atas kosong)</span>
                  <input type="text" name="secretEnvName" value="${esc(current.secretEnvName || '')}" placeholder="KENARI_API_KEY" autocomplete="off" spellcheck="false" />
                </label>
              </details>
            `;
          }
          formBodyHtml += `
            <label class="qs-aip-check">
              <input type="checkbox" name="autoFallbackTts" ${store.autoFallbackTts ? 'checked' : ''} />
              <span>Otomatis fallback ke Browser TTS jika provider TTS sedang sibuk / error / belum ada API key</span>
            </label>
          `;
        }

        const addBarHtml = activeTab === 'text'
          ? `
            <div class="qs-aip-add-row">
              <button type="button" class="qs-btn-xs" data-add="openai">+ OpenAI</button>
              <button type="button" class="qs-btn-xs" data-add="openrouter">+ OpenRouter</button>
              <button type="button" class="qs-btn-xs" data-add="groq">+ Groq</button>
              <button type="button" class="qs-btn-xs" data-add="kenari">+ Kenari</button>
              <button type="button" class="qs-btn-xs" data-add="custom">+ Custom</button>
            </div>
          `
          : `
            <div class="qs-aip-add-row">
              <button type="button" class="qs-btn-xs" data-add="kenari-tts">+ Kenari TTS</button>
              <button type="button" class="qs-btn-xs" data-add="custom-tts">+ Custom TTS</button>
            </div>
          `;

        const testResultHtml = testMessage
          ? `<div class="qs-aip-test-msg qs-aip-test-${testKind}">${esc(testMessage)}</div>`
          : '';

        overlay.innerHTML = `
          <div class="qs-aip-dialog">
            <div class="qs-aip-head">
              <div>
                <h3>AI Provider Manager</h3>
                <p>Atur API Key &amp; provider AI sendiri untuk setiap akun atau pengguna tamu langsung dari frontend</p>
              </div>
              <button type="button" class="qs-icon-close" id="qs-aip-close" aria-label="Tutup">✕</button>
            </div>

            <div class="qs-aip-tabs">
              <button type="button" class="qs-aip-tab ${activeTab === 'text' ? 'active' : ''}" data-tab="text">
                <strong>Text &amp; Code AI</strong>
                <span>Aktif: ${esc(activeTextObj.name)}</span>
              </button>
              <button type="button" class="qs-aip-tab ${activeTab === 'tts' ? 'active' : ''}" data-tab="tts">
                <strong>TTS AI (Suara Tour)</strong>
                <span>Aktif: ${esc(activeTtsObj.name)}</span>
              </button>
            </div>

            ${ownerBarHtml}

            <div class="qs-aip-body">
              <aside class="qs-aip-side">
                <div class="qs-aip-side-label">${activeTab === 'text' ? 'Daftar Provider Text / Code' : 'Daftar Provider TTS'}</div>
                <div class="qs-aip-list">${listHtml}</div>
                ${addBarHtml}
                <button type="button" class="qs-btn-xs qs-aip-default-btn" id="qs-aip-set-gemini">Reset Default ke Gemini</button>
              </aside>

              <section class="qs-aip-main">
                <form id="qs-aip-form" class="qs-aip-form" onsubmit="return false;">
                  <div class="qs-aip-form-head">
                    <div>
                      <div class="qs-aip-form-title">${esc(current.name)}</div>
                      <div class="qs-aip-form-type">${activeTab === 'text' ? (current.type === 'gemini' ? 'Gemini AI (API Key Pribadi / Fallback Server)' : 'OpenAI-Compatible Provider') : (current.type === 'gemini_tts' ? 'Gemini TTS (API Key Pribadi / Fallback Server)' : (current.type === 'browser_tts' ? 'Web Speech API (Lokal)' : 'OpenAI-Compatible Audio TTS'))}</div>
                    </div>
                    <div class="qs-aip-form-actions-top">
                      ${isCurrentActive
                        ? '<span class="qs-aip-active-tag">Sedang Aktif</span>'
                        : `<button type="button" class="qs-btn-xs qs-btn-xs-primary" id="qs-aip-activate">Aktifkan</button>`}
                      ${!current.builtin ? `<button type="button" class="qs-btn-xs qs-btn-xs-danger" id="qs-aip-delete">Hapus</button>` : ''}
                    </div>
                  </div>

                  ${formBodyHtml}
                  ${testResultHtml}
                </form>
              </section>
            </div>

            <div class="qs-aip-foot">
              <div class="qs-aip-foot-left">
                <button type="button" class="qs-btn-xs" id="qs-aip-test">${activeTab === 'text' ? '🧪 Tes Koneksi' : (this._isTestingTts ? '⏹ Stop' : '▶ Tes Suara')}</button>
              </div>
              <div class="qs-aip-foot-right">
                <button type="button" class="qs-btn-xs" id="qs-aip-cancel">Tutup</button>
                <button type="button" class="qs-btn-xs qs-btn-xs-primary" id="qs-aip-save">Simpan Pengaturan</button>
              </div>
            </div>
          </div>
        `;

        overlay.querySelector('#qs-aip-close').onclick = close;
        overlay.querySelector('#qs-aip-cancel').onclick = close;
        overlay.onclick = (e) => { if (e.target === overlay) close(); };

        const authSwitchBtn = overlay.querySelector('#qs-aip-open-auth');
        if (authSwitchBtn) {
          authSwitchBtn.onclick = () => {
            close();
            window.parent.postMessage({ type: 'QULAS_OPEN_AUTH' }, '*');
          };
        }

        const keyInp = overlay.querySelector('[name="apiKey"]');
        if (keyInp) {
          keyInp.addEventListener('input', () => {
            const listRef = activeTab === 'text' ? store.textProviders : store.ttsProviders;
            const cur = listRef.find((p) => p.id === (activeTab === 'text' ? editingTextId : editingTtsId));
            if (cur) cur.apiKey = keyInp.value.trim();
            const slot = overlay.querySelector('#qs-aip-key-slot');
            if (slot && cur) slot.innerHTML = keyStatusBadgeHtml(cur);
          });
        }

        const toggleKeyBtn = overlay.querySelector('[data-toggle-key]');
        if (toggleKeyBtn) {
          toggleKeyBtn.onclick = () => {
            readFormIntoProvider();
            showApiKey = !showApiKey;
            render();
          };
        }

        overlay.querySelectorAll('.qs-aip-tab').forEach((btn) => {
          btn.onclick = () => {
            readFormIntoProvider();
            activeTab = btn.getAttribute('data-tab');
            testMessage = '';
            render();
          };
        });

        overlay.querySelectorAll('.qs-aip-item').forEach((btn) => {
          btn.onclick = () => {
            readFormIntoProvider();
            const id = btn.getAttribute('data-id');
            if (activeTab === 'text') editingTextId = id;
            else editingTtsId = id;
            testMessage = '';
            render();
          };
        });

        overlay.querySelectorAll('[data-add]').forEach((btn) => {
          btn.onclick = () => {
            readFormIntoProvider();
            const preset = btn.getAttribute('data-add');
            const created = makePreset(activeTab, preset);
            if (activeTab === 'text') {
              store.textProviders.push(created);
              editingTextId = created.id;
            } else {
              store.ttsProviders.push(created);
              editingTtsId = created.id;
            }
            testMessage = `Preset "${created.name}" ditambahkan. Masukkan API Key, lalu klik Aktifkan & Simpan.`;
            testKind = 'info';
            render();
            if (created.secretEnvName) refreshSecrets();
          };
        });

        const setGeminiBtn = overlay.querySelector('#qs-aip-set-gemini');
        if (setGeminiBtn) {
          setGeminiBtn.onclick = () => {
            if (activeTab === 'text') {
              store.activeTextProviderId = 'gemini';
              editingTextId = 'gemini';
            } else {
              store.activeTtsProviderId = 'gemini-tts';
              editingTtsId = 'gemini-tts';
            }
            testMessage = activeTab === 'text' ? 'Default Text & Code AI dikembalikan ke Gemini.' : 'Default TTS AI dikembalikan ke Gemini TTS.';
            testKind = 'ok';
            render();
          };
        }

        const actBtn = overlay.querySelector('#qs-aip-activate');
        if (actBtn) {
          actBtn.onclick = () => {
            readFormIntoProvider();
            if (activeTab === 'text') store.activeTextProviderId = current.id;
            else store.activeTtsProviderId = current.id;
            testMessage = `"${current.name}" dipilih sebagai provider aktif. Jangan lupa klik Simpan Pengaturan.`;
            testKind = 'ok';
            render();
          };
        }

        const delBtn = overlay.querySelector('#qs-aip-delete');
        if (delBtn) {
          delBtn.onclick = () => {
            if (activeTab === 'text') {
              store.textProviders = store.textProviders.filter((p) => p.id !== current.id);
              if (store.activeTextProviderId === current.id) store.activeTextProviderId = 'gemini';
              editingTextId = store.activeTextProviderId;
            } else {
              store.ttsProviders = store.ttsProviders.filter((p) => p.id !== current.id);
              if (store.activeTtsProviderId === current.id) store.activeTtsProviderId = 'gemini-tts';
              editingTtsId = store.activeTtsProviderId;
            }
            testMessage = 'Provider dihapus.';
            testKind = 'info';
            render();
          };
        }

        overlay.querySelector('#qs-aip-test').onclick = async () => {
          const item = readFormIntoProvider();
          if (!item) return;
          if (activeTab === 'text') {
            testMessage = `Menguji koneksi ke ${item.name}...`;
            testKind = 'info';
            render();
            try {
              const effectiveKey = this.getEffectiveProviderApiKey(item, store);
              if (item.type === 'gemini') {
                const data = await this.callAIJsonEndpoint(
                  '/api/gemini/generate-component',
                  { mode: 'test', model: item.model, apiKey: effectiveKey },
                  () => this.directGeminiTextCall({ mode: 'test', model: item.model, apiKey: effectiveKey })
                );
                testMessage = `✓ Terhubung ke ${item.name} (${data.model || item.model}).`;
                testKind = 'ok';
              } else {
                const extraBody = this.parseExtraBodySafe(item.extraBody);
                const data = await this.callAIJsonEndpoint(
                  '/api/ai/custom-text',
                  { mode: 'test', provider: { ...item, apiKey: effectiveKey, extraBody } },
                  () => this.directCustomTextCall({ mode: 'test', provider: { ...item, apiKey: effectiveKey, extraBody } })
                );
                testMessage = `✓ Terhubung ke ${item.name} (${data.model || item.model}).`;
                testKind = 'ok';
              }
            } catch (err) {
              testMessage = `✕ ${err?.message || 'Tes koneksi gagal.'}`;
              testKind = 'err';
            }
            render();
          } else {
            if (this._isTestingTts) {
              this.stopAllAudio();
              this._isTestingTts = false;
              testMessage = 'Uji suara dibatalkan.';
              testKind = 'info';
              render();
              return;
            }
            const sample = (item.language || 'id-ID').startsWith('en')
              ? `Hello! This is a voice test from ${item.name} in AQULAS Flow Studio.`
              : `Halo! Ini adalah uji suara dari ${item.name} di AQULAS Flow Studio.`;
            this._isTestingTts = true;
            testMessage = `Menghubungi ${item.name}...`;
            testKind = 'info';
            render();
            const testBtn = overlay.querySelector('#qs-aip-test');
            if (testBtn) testBtn.textContent = '⏹ Stop';
            const ttsKey = this.getEffectiveProviderApiKey(item, store);
            const finishTest = (msg, kind) => {
              this._isTestingTts = false;
              testMessage = msg;
              testKind = kind;
              if (document.body.contains(overlay)) render();
            };
            await this.speakText(sample, item.language || 'id-ID', store.ttsRate || 1, () => {
              finishTest(`✓ Audio selesai diputar via ${item.name}.`, 'ok');
            }, {
              ttsProviderObj: { ...item, apiKey: ttsKey },
              ttsVoice: item.voice || 'Kore',
              ttsLang: item.language || 'id-ID',
              ttsRate: store.ttsRate || 1,
              autoFallbackTts: false,
              ignoreMute: true,
              onStatus: (statusMsg) => {
                if (!this._isTestingTts) return;
                testMessage = statusMsg;
                testKind = 'info';
                if (document.body.contains(overlay)) {
                  const box = overlay.querySelector('.qs-aip-test-msg');
                  if (box) box.textContent = statusMsg;
                }
              },
              onError: (errMsg) => {
                finishTest(`✕ ${errMsg || 'Audio gagal diputar.'}`, 'err');
              },
            });
          }
        };

        overlay.querySelector('#qs-aip-save').onclick = () => {
          readFormIntoProvider();
          this.saveAIProviderStore(store, true);
          const textP = this.getActiveTextProvider();
          const ttsP = this.getActiveTtsProvider();
          this.toast(`Disimpan — Text/Code: ${textP.name} | TTS: ${ttsP.name}`, 'success');
          if (this.tour.isPlaying) this.renderTourPlayerBar();
          close();
        };
      };

      this._refreshOpenAISettingsModal = () => {
        if (!document.body.contains(overlay)) return;
        store = JSON.parse(JSON.stringify(this.getAIProviderStore()));
        editingTextId = store.activeTextProviderId;
        editingTtsId = store.activeTtsProviderId;
        testMessage = '';
        render();
      };

      const refreshSecrets = async () => {
        const keys = [
          ...store.textProviders.map((p) => p.secretEnvName),
          ...store.ttsProviders.map((p) => p.secretEnvName),
          'GEMINI_API_KEY',
          'KENARI_API_KEY',
        ].filter(Boolean);
        secretStatusMap = await this.fetchSecretStatuses(keys);
        if (document.body.contains(overlay)) render();
      };

      render();
      refreshSecrets();
    },

    ensureAudioContext() {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      if (!this._audioCtx || this._audioCtx.state === 'closed') {
        try {
          this._audioCtx = new AudioCtx();
        } catch (e) {
          return null;
        }
      }
      if (this._audioCtx.state === 'suspended') {
        this._audioCtx.resume().catch(() => {});
      }
      return this._audioCtx;
    },

    stopAllAudio() {
      this._ttsSeq = (this._ttsSeq || 0) + 1;
      if (this._browserTtsTimer) {
        clearTimeout(this._browserTtsTimer);
        this._browserTtsTimer = null;
      }
      if (this._browserTtsKeepAlive) {
        clearInterval(this._browserTtsKeepAlive);
        this._browserTtsKeepAlive = null;
      }
      if (this._activeBufferSource) {
        try {
          this._activeBufferSource.onended = null;
          this._activeBufferSource.stop();
          this._activeBufferSource.disconnect();
        } catch (e) {}
        this._activeBufferSource = null;
      }
      if (this._activeAudio) {
        try {
          this._activeAudio.pause();
          this._activeAudio.currentTime = 0;
        } catch (e) {}
        this._activeAudio = null;
      }
      if (this._activeTtsAbort) {
        try { this._activeTtsAbort.abort(); } catch (e) {}
        this._activeTtsAbort = null;
      }
      this._activeUtterance = null;
      if ('speechSynthesis' in window) {
        try { window.speechSynthesis.cancel(); } catch (e) {}
      }
    },

    speakBrowserTts(text, lang, rate, onEnd, opts = {}) {
      const onStatusCb = typeof opts.onStatus === 'function' ? opts.onStatus : null;
      const onErrorCb = typeof opts.onError === 'function' ? opts.onError : null;
      const mySeq = this._ttsSeq || 0;

      if (!('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') {
        const msg = 'Browser ini tidak mendukung Web Speech API (speechSynthesis).';
        this.toast(msg, 'error');
        if (onErrorCb) onErrorCb(msg);
        else if (onEnd) onEnd();
        return;
      }
      if (!text) {
        if (onEnd) onEnd();
        return;
      }

      const synth = window.speechSynthesis;
      const startSpeak = () => {
        if (mySeq !== this._ttsSeq) return;
        try { if (synth.paused) synth.resume(); } catch (e) {}

        const utter = new SpeechSynthesisUtterance(text);
        utter.lang = lang || 'id-ID';
        utter.rate = Math.max(0.5, Math.min(2, Number(rate) || 1));
        utter.pitch = 1;
        utter.volume = 1;

        const targetPrefix = String(lang || 'id').slice(0, 2).toLowerCase();
        const voices = synth.getVoices() || [];
        const matched =
          voices.find((v) => v.lang && v.lang.toLowerCase() === String(lang || '').toLowerCase()) ||
          voices.find((v) => v.lang && v.lang.toLowerCase().startsWith(targetPrefix));
        if (matched) utter.voice = matched;

        // Strong reference prevents Chrome GC from killing the utterance mid-speech
        this._activeUtterance = utter;

        let finished = false;
        const finish = (errMsg = null) => {
          if (finished) return;
          finished = true;
          if (this._browserTtsKeepAlive) {
            clearInterval(this._browserTtsKeepAlive);
            this._browserTtsKeepAlive = null;
          }
          if (this._activeUtterance === utter) this._activeUtterance = null;
          if (mySeq !== this._ttsSeq) return;
          if (errMsg) {
            if (onErrorCb) onErrorCb(errMsg);
            else if (onEnd) onEnd();
          } else if (onEnd) {
            onEnd();
          }
        };

        utter.onstart = () => {
          if (onStatusCb) {
            onStatusCb(`🔊 Memutar via Browser TTS${matched ? ' (' + matched.name + ')' : ''}...`);
          }
        };
        utter.onend = () => finish(null);
        utter.onerror = (ev) => {
          const code = ev?.error || 'unknown';
          if (code === 'canceled' || code === 'interrupted') {
            finish(null);
            return;
          }
          const msg = `Browser TTS error (${code})${voices.length === 0 ? ' — tidak ada suara terpasang di sistem/browser ini' : ''}.`;
          this.toast(msg, 'error');
          finish(msg);
        };

        try {
          synth.speak(utter);
          if (onStatusCb && !matched) {
            onStatusCb(`🔊 Menjalankan Browser TTS (${voices.length} suara terdeteksi)...`);
          }
          this._browserTtsKeepAlive = setInterval(() => {
            if (mySeq !== this._ttsSeq || finished) {
              clearInterval(this._browserTtsKeepAlive);
              this._browserTtsKeepAlive = null;
              return;
            }
            try {
              if (synth.paused) synth.resume();
            } catch (e) {}
          }, 8000);
        } catch (err) {
          const msg = `Gagal memanggil speechSynthesis: ${err?.message || err}`;
          this.toast(msg, 'error');
          finish(msg);
        }
      };

      const launchAfterVoices = () => {
        if (mySeq !== this._ttsSeq) return;
        const currentVoices = synth.getVoices() || [];
        if (currentVoices.length > 0) {
          startSpeak();
          return;
        }
        let launched = false;
        const once = () => {
          if (launched) return;
          launched = true;
          try { synth.removeEventListener('voiceschanged', once); } catch (e) {}
          startSpeak();
        };
        try { synth.addEventListener('voiceschanged', once); } catch (e) {}
        this._browserTtsTimer = setTimeout(once, 450);
      };

      // Chrome silently swallows speak() when called synchronously right after cancel()
      const wasBusy = synth.speaking || synth.pending;
      if (wasBusy) {
        try { synth.cancel(); } catch (e) {}
        this._browserTtsTimer = setTimeout(launchAfterVoices, 80);
      } else {
        launchAfterVoices();
      }
    },

    async speakText(text, lang = 'id-ID', rate = 1, onEnd = null, overrideSettings = null) {
      const cfg = overrideSettings || this.getAISettings();
      const ignoreMute = Boolean(cfg.ignoreMute);
      if (!text || (!ignoreMute && this.tour.muted)) {
        if (onEnd) onEnd();
        return;
      }
      // Unlock AudioContext synchronously inside user click gesture (before any await)
      const audioCtx = this.ensureAudioContext();

      this.stopAllAudio();
      const mySeq = this._ttsSeq || 0;
      const ttsProv = cfg.ttsProviderObj || this.getActiveTtsProvider();
      const effectiveLang = lang || cfg.ttsLang || ttsProv.language || 'id-ID';
      const effectiveVoice = cfg.ttsVoice || ttsProv.voice || 'Kore';
      const effectiveRate = Math.max(0.6, Math.min(2, Number(rate || cfg.ttsRate || 1)));
      const autoFallback = cfg.autoFallbackTts !== undefined ? Boolean(cfg.autoFallbackTts) : true;
      const onErrorCb = typeof cfg.onError === 'function' ? cfg.onError : null;
      const onStatusCb = typeof cfg.onStatus === 'function' ? cfg.onStatus : null;

      if (ttsProv.type === 'browser_tts' || cfg.ttsProvider === 'browser') {
        this.speakBrowserTts(text, effectiveLang, effectiveRate, onEnd, { onStatus: onStatusCb, onError: onErrorCb });
        return;
      }

      if (!this._ttsCache) this._ttsCache = new Map();
      const scopeOwner = this.activeUser?.uid || 'guest';
      const effectiveTtsKey = this.getEffectiveProviderApiKey(ttsProv);
      const cacheKey = `${scopeOwner}|${ttsProv.id}|${ttsProv.model || ''}|${ttsProv.responseFormat || ''}|${effectiveVoice}|${effectiveLang}|${effectiveTtsKey.slice(-6)}|${text}`;

      const playHtmlAudio = (url, metaLabel = '') => {
        if (mySeq !== this._ttsSeq || (!ignoreMute && this.tour.muted)) return;
        const audio = new Audio(url);
        audio.volume = 1;
        audio.muted = false;
        audio.playbackRate = effectiveRate;
        this._activeAudio = audio;
        let started = false;
        let finished = false;
        const clearGuard = () => {
          if (startGuardTimer) { clearTimeout(startGuardTimer); startGuardTimer = null; }
        };
        let startGuardTimer = setTimeout(() => {
          if (finished || started || mySeq !== this._ttsSeq) return;
          finished = true;
          try { audio.pause(); } catch (e) {}
          if (this._activeAudio === audio) this._activeAudio = null;
          const msg = `Audio dari ${ttsProv.name} terlalu lama mulai diputar (${metaLabel || 'timeout 12 dtk'}). Coba format wav atau Browser TTS.`;
          if (autoFallback) this.speakBrowserTts(text, effectiveLang, effectiveRate, onEnd, { onStatus: onStatusCb, onError: onErrorCb });
          else {
            this.toast(msg, 'error');
            if (onErrorCb) onErrorCb(msg);
            else if (onEnd) onEnd();
          }
        }, 12000);
        audio.onplaying = () => {
          started = true;
          clearGuard();
          if (onStatusCb) onStatusCb(`🔊 Sedang memutar suara via ${ttsProv.name}${metaLabel ? ' (' + metaLabel + ')' : ''}...`);
        };
        audio.onended = () => {
          if (finished) return;
          finished = true;
          clearGuard();
          if (this._activeAudio === audio) this._activeAudio = null;
          if (mySeq === this._ttsSeq && onEnd) onEnd();
        };
        audio.onerror = () => {
          if (finished) return;
          finished = true;
          clearGuard();
          if (this._activeAudio === audio) this._activeAudio = null;
          const mediaErr = audio.error;
          const msg = `Browser gagal mendekode audio dari ${ttsProv.name}${metaLabel ? ' (' + metaLabel + ')' : ''}${mediaErr?.message ? ': ' + mediaErr.message : ` (kode ${mediaErr?.code || '?'})`}.`;
          if (autoFallback) {
            this.speakBrowserTts(text, effectiveLang, effectiveRate, onEnd, { onStatus: onStatusCb, onError: onErrorCb });
          } else {
            this.toast(msg, 'error');
            if (onErrorCb) onErrorCb(msg);
            else if (onEnd) onEnd();
          }
        };
        audio.play().catch((playErr) => {
          if (finished) return;
          finished = true;
          clearGuard();
          if (this._activeAudio === audio) this._activeAudio = null;
          const msg = playErr?.name === 'NotAllowedError'
            ? 'Browser memblokir autoplay audio. Klik tombol ▶ sekali lagi atau pastikan tab tidak di-mute.'
            : `Audio dari ${ttsProv.name} tidak bisa diputar: ${playErr?.message || 'format tidak didukung'}.`;
          if (autoFallback && mySeq === this._ttsSeq) {
            this.speakBrowserTts(text, effectiveLang, effectiveRate, onEnd, { onStatus: onStatusCb, onError: onErrorCb });
          } else {
            this.toast(msg, 'error');
            if (onErrorCb) onErrorCb(msg);
            else if (onEnd) onEnd();
          }
        });
      };

      const playAudioPayload = async (entry) => {
        if (mySeq !== this._ttsSeq || (!ignoreMute && this.tour.muted)) return;
        const { url, bytes, mimeType } = entry;
        const metaLabel = `${mimeType}, ${Math.round(bytes.byteLength / 1024)}KB`;
        // Prefer Web Audio API (survives async fetch autoplay expiry inside iframes)
        if (audioCtx) {
          try {
            if (audioCtx.state === 'suspended') {
              await audioCtx.resume().catch(() => {});
            }
            if (audioCtx.state === 'running') {
              const copy = bytes.slice(0).buffer;
              const decoded = await audioCtx.decodeAudioData(copy);
              if (mySeq !== this._ttsSeq || (!ignoreMute && this.tour.muted)) return;
              const source = audioCtx.createBufferSource();
              const gain = audioCtx.createGain();
              gain.gain.value = 1;
              source.buffer = decoded;
              source.playbackRate.value = effectiveRate;
              source.connect(gain);
              gain.connect(audioCtx.destination);
              this._activeBufferSource = source;
              if (onStatusCb) onStatusCb(`🔊 Sedang memutar suara via ${ttsProv.name} (${metaLabel}, ${decoded.duration.toFixed(1)}s)...`);
              source.onended = () => {
                if (this._activeBufferSource === source) this._activeBufferSource = null;
                if (mySeq === this._ttsSeq && onEnd) onEnd();
              };
              source.start(0);
              return;
            }
          } catch (decodeErr) {
            // Fall through to HTMLAudioElement
            console.warn('[AQULAS TTS] WebAudio decode fallback to Audio element:', decodeErr);
          }
        }
        playHtmlAudio(url, metaLabel);
      };

      if (this._ttsCache.has(cacheKey)) {
        await playAudioPayload(this._ttsCache.get(cacheKey));
        return;
      }

      const wrapRawPcmAsWav = (pcmBytes, sampleRate = 24000, numChannels = 1, bitsPerSample = 16) => {
        const dataLen = pcmBytes.byteLength;
        const wavBuf = new ArrayBuffer(44 + dataLen);
        const view = new DataView(wavBuf);
        const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
        writeStr(0, 'RIFF');
        view.setUint32(4, 36 + dataLen, true);
        writeStr(8, 'WAVE');
        writeStr(12, 'fmt ');
        view.setUint32(16, 16, true);
        view.setUint16(20, 1, true);
        view.setUint16(22, numChannels, true);
        view.setUint32(24, sampleRate, true);
        view.setUint32(28, sampleRate * numChannels * (bitsPerSample / 8), true);
        view.setUint16(32, numChannels * (bitsPerSample / 8), true);
        view.setUint16(34, bitsPerSample, true);
        writeStr(36, 'data');
        view.setUint32(40, dataLen, true);
        new Uint8Array(wavBuf, 44).set(pcmBytes);
        return new Uint8Array(wavBuf);
      };

      const looksLikeKnownAudioHeader = (bytes) => {
        if (bytes.length < 4) return false;
        const ascii = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
        if (ascii === 'RIFF' || ascii === 'OggS' || ascii === 'fLaC') return true;
        if (ascii.startsWith('ID3')) return true;
        if (bytes[0] === 0xFF && (bytes[1] & 0xE0) === 0xE0) return true; // MP3/AAC frame sync
        return false;
      };

      let fetchTimer = null;
      try {
        const controller = new AbortController();
        this._activeTtsAbort = controller;
        let timedOut = false;
        fetchTimer = setTimeout(() => {
          timedOut = true;
          try { controller.abort(); } catch (e) {}
        }, 22000);
        const isGemini = ttsProv.type === 'gemini_tts' || ttsProv.id === 'gemini-tts';
        let endpoint = '/api/gemini/tts';
        let body = { text, voice: effectiveVoice, language: effectiveLang, apiKey: effectiveTtsKey };
        let customProvPayload = ttsProv;
        if (!isGemini) {
          endpoint = '/api/ai/custom-tts';
          let extraBody;
          try { extraBody = this.parseExtraBodySafe(ttsProv.extraBody); } catch (e) {}
          customProvPayload = { ...ttsProv, apiKey: effectiveTtsKey, extraBody };
          body = {
            text,
            voice: effectiveVoice,
            language: effectiveLang,
            speed: effectiveRate,
            provider: customProvPayload,
          };
        }
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        clearTimeout(fetchTimer);
        fetchTimer = null;
        if (mySeq !== this._ttsSeq) return;
        let data;
        const ct = res.headers.get('content-type') || '';
        if (!isGemini && (res.status === 404 || res.status === 405 || !ct.includes('application/json'))) {
          data = await this.directCustomTtsCall({
            text,
            voice: effectiveVoice,
            language: effectiveLang,
            speed: effectiveRate,
            provider: customProvPayload,
          });
        } else {
          data = await res.json();
          if (!res.ok || !data?.audio) {
            throw new Error(data?.error || `${ttsProv.name} TTS gagal`);
          }
        }
        if (timedOut) throw new Error(`Timeout 22 detik menunggu respons dari ${ttsProv.name}.`);
        if (!data?.audio) {
          throw new Error(`${ttsProv.name} mengembalikan data audio kosong.`);
        }
        let b64 = String(data.audio).trim();
        let mimeType = String(data.mimeType || 'audio/wav').split(';')[0].trim().toLowerCase();
        const dataUriMatch = b64.match(/^data:([^;]+);base64,([\s\S]+)$/);
        if (dataUriMatch) {
          mimeType = dataUriMatch[1].trim().toLowerCase() || mimeType;
          b64 = dataUriMatch[2].trim();
        }
        b64 = b64.replace(/\s+/g, '');
        const bin = atob(b64);
        let bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        if (bytes.length === 0) {
          throw new Error(`${ttsProv.name} mengembalikan file audio 0 byte.`);
        }
        // Parse sample rate if returned as audio/L16;rate=24000
        const fullMime = String(data.mimeType || '');
        const rateMatch = fullMime.match(/rate=(\d+)/i);
        const pcmRate = rateMatch ? Number(rateMatch[1]) : 24000;
        const isRawPcm = /pcm|l16/i.test(fullMime) || (!looksLikeKnownAudioHeader(bytes) && (mimeType.includes('wav') || /gemini.*tts/i.test(String(ttsProv.model || ''))));
        if (isRawPcm && !looksLikeKnownAudioHeader(bytes)) {
          bytes = wrapRawPcmAsWav(bytes, pcmRate, 1, 16);
          mimeType = 'audio/wav';
        }
        const blob = new Blob([bytes], { type: mimeType || 'audio/wav' });
        const url = URL.createObjectURL(blob);
        if (this._ttsCache.size > 40) {
          const firstKey = this._ttsCache.keys().next().value;
          const oldEntry = this._ttsCache.get(firstKey);
          if (oldEntry?.url) URL.revokeObjectURL(oldEntry.url);
          this._ttsCache.delete(firstKey);
        }
        const cacheEntry = { url, bytes, mimeType: mimeType || 'audio/wav' };
        this._ttsCache.set(cacheKey, cacheEntry);
        await playAudioPayload(cacheEntry);
      } catch (err) {
        if (fetchTimer) { clearTimeout(fetchTimer); fetchTimer = null; }
        if (mySeq !== this._ttsSeq) return;
        const isTimeout = err?.name === 'AbortError';
        const errMsg = isTimeout
          ? `Timeout 22 detik menunggu respons audio dari ${ttsProv.name}. Periksa Base URL / koneksi / model TTS.`
          : (err?.message || `Gagal memutar suara dari ${ttsProv.name}.`);
        if (autoFallback && !isTimeout) {
          if (!this._ttsFallbackNotified) {
            this._ttsFallbackNotified = true;
            this.toast(`Suara ${ttsProv.name} sedang tidak tersedia, otomatis memakai Browser TTS.`, 'info');
          }
          this.speakBrowserTts(text, effectiveLang, effectiveRate, onEnd);
        } else if (autoFallback && isTimeout) {
          this.toast(`${errMsg} Beralih ke Browser TTS.`, 'info');
          this.speakBrowserTts(text, effectiveLang, effectiveRate, onEnd);
        } else {
          this.toast(errMsg, 'error');
          if (onErrorCb) onErrorCb(errMsg);
          else if (onEnd) onEnd();
        }
      }
    },

    // --- PLAYBACK ENGINE WITH GHOST CURSOR ---
    ensureGhostCursor() {
      let cursor = document.getElementById('qs-ghost-cursor');
      if (!cursor) {
        cursor = document.createElement('div');
        cursor.id = 'qs-ghost-cursor';
        cursor.innerHTML = `<svg width="26" height="26" viewBox="0 0 24 24" fill="#0284c7" stroke="#ffffff" stroke-width="1.8"><path d="M4 3l16 7-7 2-3 8L4 3z"/></svg>`;
        document.body.appendChild(cursor);
      }
      return cursor;
    },

    moveGhostCursorTo(x, y, click = false) {
      const c = this.ensureGhostCursor();
      c.style.opacity = '1';
      c.style.left = `${x}px`;
      c.style.top = `${y}px`;
      if (click) {
        setTimeout(() => {
          c.classList.remove('clicking');
          void c.offsetWidth;
          c.classList.add('clicking');
        }, 660);
      }
    },

    clearHighlights() {
      document.querySelectorAll('.qs-tour-highlight').forEach((el) => el.classList.remove('qs-tour-highlight'));
    },

    computeTourAreaPlacement(tourObj, tabData, editorEl) {
      const addSteps = (tourObj.steps || []).filter((s) => s.action === 'add_node');
      if (addSteps.length === 0) {
        return { offsetX: 0, offsetY: 0, minX: 80, minY: 100, maxX: 640, maxY: 420 };
      }
      const isNarrow = window.innerWidth < 768;
      const sx = isNarrow ? 0.56 : 1;
      const sy = isNarrow ? 0.78 : 1;

      let tMinX = Infinity, tMinY = Infinity, tMaxX = -Infinity, tMaxY = -Infinity;
      addSteps.forEach((s) => {
        const px = Math.round((s.x || 200) * sx);
        const py = Math.round((s.y || 160) * sy);
        if (px < tMinX) tMinX = px;
        if (py < tMinY) tMinY = py;
        if (px > tMaxX) tMaxX = px;
        if (py > tMaxY) tMaxY = py;
      });
      if (!Number.isFinite(tMinX)) { tMinX = 80; tMinY = 100; tMaxX = 520; tMaxY = 320; }

      // Detect empty area on current active tab without forcing a new tab
      const existingNodes = (tabData?.fill?.data || []);
      let offsetX = 0;
      let offsetY = 0;
      if (existingNodes.length > 0) {
        let eMaxX = -Infinity;
        let eMinY = Infinity;
        existingNodes.forEach((n) => {
          const el = document.getElementById(n.id);
          const nx = n.position?.x ?? (el ? parseFloat(el.style.left || 0) : 0);
          const ny = n.position?.y ?? (el ? parseFloat(el.style.top || 0) : 0);
          const nw = el ? Math.max(120, el.offsetWidth || 160) : 160;
          if (nx + nw > eMaxX) eMaxX = nx + nw;
          if (ny < eMinY) eMinY = ny;
        });
        offsetX = Math.round((eMaxX + 180) - tMinX);
        offsetY = Math.round((Number.isFinite(eMinY) ? eMinY : 100) - tMinY);
      }
      return {
        offsetX,
        offsetY,
        sx,
        sy,
        minX: tMinX + offsetX,
        minY: tMinY + offsetY,
        maxX: tMaxX + offsetX + 180,
        maxY: tMaxY + offsetY + 130,
      };
    },

    focusCameraOnWorldRect(editorEl, minX, minY, maxX, maxY, pad = 90) {
      if (!editorEl) return;
      const tabId = editorEl.closest('.tab-content')?.getAttribute('data-content');
      const tabData = (mip4U.data || []).find((d) => d.id === tabId);
      if (!tabData) return;
      const rect = editorEl.getBoundingClientRect();
      const vw = Math.max(280, rect.width || window.innerWidth);
      const vh = Math.max(240, (rect.height || window.innerHeight - 120) - 140); // reserve bottom space for tour bar
      const bw = Math.max(220, (maxX - minX) + pad * 2);
      const bh = Math.max(180, (maxY - minY) + pad * 2);
      const targetZoom = Math.min(1.05, Math.max(0.45, Math.min(vw / bw, vh / bh)));
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      tabData.fill.zoom = parseFloat(targetZoom.toFixed(2));
      tabData.fill.pan = {
        x: Math.round((vw / 2) - cx * tabData.fill.zoom),
        y: Math.round((vh / 2) - cy * tabData.fill.zoom + 12),
      };
      if (mip4U.global.updateCanvasTransform) {
        mip4U.global.updateCanvasTransform(editorEl);
      }
    },

    focusCameraOnNode(el, editorEl) {
      if (!el || !editorEl) return;
      const tabId = editorEl.closest('.tab-content')?.getAttribute('data-content');
      const tabData = (mip4U.data || []).find((d) => d.id === tabId);
      if (!tabData) return;
      const rect = editorEl.getBoundingClientRect();
      const er = el.getBoundingClientRect();
      // Only re-center gently if node is close to edge or hidden behind tour bar
      const safeBottom = rect.bottom - 180;
      const outOfView = er.left < rect.left + 28 || er.right > rect.right - 28 || er.top < rect.top + 28 || er.bottom > safeBottom;
      if (!outOfView) return;
      const zoom = tabData.fill.zoom || 1;
      const targetScreenX = rect.left + rect.width / 2;
      const targetScreenY = rect.top + (rect.height - 150) / 2;
      const nodeCenterX = er.left + er.width / 2;
      const nodeCenterY = er.top + er.height / 2;
      tabData.fill.pan = {
        x: Math.round((tabData.fill.pan?.x || 0) + (targetScreenX - nodeCenterX)),
        y: Math.round((tabData.fill.pan?.y || 0) + (targetScreenY - nodeCenterY)),
      };
      if (mip4U.global.updateCanvasTransform) {
        mip4U.global.updateCanvasTransform(editorEl);
      }
      void zoom;
    },

    playTour(tourObj) {
      if (!tourObj || !Array.isArray(tourObj.steps) || tourObj.steps.length === 0) {
        this.toast('Belum ada langkah tour untuk diputar.', 'error');
        return;
      }
      this.stopAllAudio();
      clearTimeout(this.tour.playTimer);
      this.clearTourSubTimers();

      // Close editor modal so user sees the live flow canvas!
      const ce = document.getElementById('component-editor-modal');
      if (ce) ce.classList.add('hidden');

      this.tour.activeTour = tourObj;
      this.tour.isPlaying = true;
      this.tour.isPaused = false;
      this.tour.playIndex = 0;
      this.tour.playNodeMap = {};

      // Reuse the CURRENT active tab whenever one exists (no forced new tab!)
      let activeTabEl = document.querySelector('.tab-content:not(.hidden)');
      if (!activeTabEl || !mip4U.data || mip4U.data.length === 0) {
        const tabId = mip4U.createUUID();
        const tab = {
          id: tabId,
          title: `Main Flow`,
          description: 'Workspace aktif',
          fill: { type: 'flowEditor', pan: { x: 0, y: 0 }, zoom: 1, data: [], connections: [] },
        };
        const tabContents = document.getElementById('tab-contents');
        const flowPlugin = mip4U.plugins.data.find((p) => p.name === 'flowEditor');
        if (tabContents && flowPlugin) {
          const div = document.createElement('div');
          div.id = `tab-${tabId}`;
          div.className = 'tab-content hidden h-full';
          div.setAttribute('data-content', tabId);
          div.innerHTML = mip4U.callPlugin(flowPlugin);
          tabContents.appendChild(div);
        }
        mip4U.data.push(tab);
        if (mip4U.global.renderTabs) mip4U.global.renderTabs();
        const btn = document.querySelector(`[data-tab="${tabId}"] button`);
        if (btn && mip4U.global.tabClick) mip4U.global.tabClick(null, btn);
        activeTabEl = document.getElementById(`tab-${tabId}`);
      }

      const activeTabId = activeTabEl?.getAttribute('data-content');
      const tabData = (mip4U.data || []).find((d) => d.id === activeTabId);
      const editorEl = activeTabEl?.querySelector('.flow-editor');
      this.tour.demoTabId = activeTabId;

      // Calculate empty region on current tab and smoothly focus camera onto it
      const placement = this.computeTourAreaPlacement(tourObj, tabData, editorEl);
      this.tour.placement = placement;
      if (editorEl) {
        this.focusCameraOnWorldRect(editorEl, placement.minX, placement.minY, placement.maxX, placement.maxY, 85);
      }

      this.renderTourPlayerBar();
      this.executeTourStep(0);
    },

    renderTourPlayerBar() {
      let bar = document.getElementById('qs-tour-player');
      if (!bar) {
        bar = document.createElement('div');
        bar.id = 'qs-tour-player';
        document.body.appendChild(bar);
      }
      const t = this.tour.activeTour;
      const step = t.steps[this.tour.playIndex] || {};
      const total = t.steps.length;
      const pct = total > 0 ? Math.round(((this.tour.playIndex + 1) / total) * 100) : 0;
      const isLast = this.tour.playIndex >= total - 1;
      const tagText = step.badge ? ` · ${step.badge}` : '';
      const ttsProv = this.getActiveTtsProvider();
      const ttsLabel = ttsProv.type === 'browser_tts'
        ? 'Browser TTS'
        : `${ttsProv.name}${ttsProv.voice ? ' · ' + ttsProv.voice : ''}`;
      bar.innerHTML = `
        <div class="w-full h-1 rounded-full bg-slate-800 overflow-hidden mb-2.5">
          <div class="h-full bg-sky-500 transition-all duration-300" style="width:${pct}%"></div>
        </div>
        <div class="flex items-start justify-between gap-3 mb-1.5">
          <div class="min-w-0">
            <div class="text-[11px] font-semibold text-sky-400 tabular-nums">Langkah ${this.tour.playIndex + 1} / ${total}${QulasExt.escapeHtml(tagText)} · ${QulasExt.escapeHtml(t.title || 'Panduan')}</div>
            <div class="text-sm font-bold text-white truncate">${QulasExt.escapeHtml(step.title || '')}</div>
          </div>
          <div class="flex items-center gap-1 shrink-0">
            <button type="button" onclick="QulasExt.openAISettingsModal('tts')" title="Kelola TTS AI Provider (${QulasExt.escapeHtml(ttsLabel)})" class="text-slate-300 hover:text-sky-300 text-xs px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700">⚙ ${QulasExt.escapeHtml(ttsLabel)}</button>
            <button type="button" onclick="QulasExt.stopTourPlayback()" class="text-slate-400 hover:text-white text-sm px-1.5">✕</button>
          </div>
        </div>
        <p class="text-xs text-slate-200 leading-relaxed mb-2 min-h-[2.4rem]">${QulasExt.escapeHtml(step.narration || '(Tidak ada narasi untuk langkah ini)')}</p>
        <div id="qs-tour-live-output" class="hidden mb-2.5 px-2.5 py-1.5 rounded-lg bg-emerald-950/60 border border-emerald-500/35 text-[11px] text-emerald-200 font-mono truncate"></div>
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <div class="flex items-center gap-1.5">
            <button type="button" onclick="QulasExt.stepTour(-1)" ${this.tour.playIndex === 0 ? 'disabled' : ''} class="px-2.5 py-1 text-xs rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 font-semibold">← Prev</button>
            <button type="button" onclick="QulasExt.toggleTourPause()" class="px-3 py-1 text-xs rounded-lg bg-sky-600 hover:bg-sky-700 font-semibold">${this.tour.isPaused ? '▶ Lanjut' : '⏸ Jeda'}</button>
            ${isLast
              ? `<button type="button" onclick="QulasExt.playTour(QulasExt.tour.activeTour)" class="px-2.5 py-1 text-xs rounded-lg bg-emerald-600 hover:bg-emerald-700 font-semibold">↺ Ulang</button>`
              : `<button type="button" onclick="QulasExt.stepTour(1)" class="px-2.5 py-1 text-xs rounded-lg bg-slate-800 hover:bg-slate-700 font-semibold">Next →</button>`
            }
          </div>
          <div class="flex items-center gap-2">
            <select onchange="QulasExt.tour.playSpeed = Number(this.value)" class="text-[11px] bg-slate-800 border border-slate-700 rounded-md px-2 py-1 text-slate-200">
              <option value="0.8" ${this.tour.playSpeed === 0.8 ? 'selected' : ''}>0.8x</option>
              <option value="1" ${this.tour.playSpeed === 1 ? 'selected' : ''}>1.0x</option>
              <option value="1.25" ${this.tour.playSpeed === 1.25 ? 'selected' : ''}>1.25x</option>
            </select>
            <button type="button" onclick="QulasExt.tour.muted = !QulasExt.tour.muted; if (QulasExt.tour.muted) QulasExt.stopAllAudio(); QulasExt.renderTourPlayerBar();" class="px-2.5 py-1 text-xs rounded-lg bg-slate-800 hover:bg-slate-700">${this.tour.muted ? '🔇' : '🔊'}</button>
          </div>
        </div>
      `;
    },

    queueTourSubTimer(fn, ms) {
      if (!Array.isArray(this.tour.subTimers)) this.tour.subTimers = [];
      const id = setTimeout(fn, ms);
      this.tour.subTimers.push(id);
      return id;
    },

    clearTourSubTimers() {
      if (Array.isArray(this.tour.subTimers)) {
        this.tour.subTimers.forEach((id) => clearTimeout(id));
      }
      this.tour.subTimers = [];
    },

    resolveTourComponentByIdOrName(ref) {
      if (!ref) return null;
      const needle = String(ref).trim();
      const needleLow = needle.toLowerCase();
      const needleNorm = needleLow.replace(/[^a-z0-9]/g, '');
      const list = [];
      (mip4U.components || []).forEach((g) => (g.data || []).forEach((c) => list.push(c)));
      const exactId = list.find((c) => c.id === needle);
      if (exactId) return exactId;
      const exactName = list.find((c) => String(c.name || '').trim().toLowerCase() === needleLow);
      if (exactName) return exactName;
      const looseId = list.find((c) => String(c.id || '').toLowerCase() === needleLow);
      if (looseId) return looseId;
      if (needleNorm) {
        const fuzzy = list.find((c) => String(c.name || '').toLowerCase().replace(/[^a-z0-9]/g, '') === needleNorm);
        if (fuzzy) return fuzzy;
      }
      return null;
    },

    resolveTourPort(nodeEl, portHint, preferredType) {
      if (!nodeEl) return null;
      const hint = String(portHint || '').trim();
      if (hint) {
        const byId = nodeEl.querySelector(`[data-port-id="${CSS.escape ? CSS.escape(hint) : hint}"]`);
        if (byId) return byId;
        const byLabel = nodeEl.querySelector(`[data-port-label="${hint.toUpperCase()}"]`);
        if (byLabel) return byLabel;
        const allPorts = Array.from(nodeEl.querySelectorAll('.port'));
        const byData = allPorts.find((p) => {
          const pid = String(p.getAttribute('data-port-id') || '').toLowerCase();
          const plbl = String(p.getAttribute('data-port-label') || '').toLowerCase();
          return pid === hint.toLowerCase() || plbl === hint.toLowerCase();
        });
        if (byData) return byData;
      }
      if (preferredType) {
        const byType = nodeEl.querySelector(`.port[data-port-type="${preferredType}"]`);
        if (byType) return byType;
      }
      return nodeEl.querySelector('.port');
    },

    findTourButton(el, step) {
      if (!el) return null;
      if (step?.selector) {
        try {
          const bySel = el.querySelector(step.selector);
          if (bySel) return bySel;
        } catch (e) {}
      }
      const wantedRaw = step?.buttonText !== undefined ? String(step.buttonText).trim() : '';
      if (wantedRaw) {
        const wanted = wantedRaw.toLowerCase();
        const btns = Array.from(el.querySelectorAll('button, [role="button"], .btn'));
        const exact = btns.find((b) => (b.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase() === wanted);
        if (exact) return exact;
        const exactTitle = btns.find((b) => {
          const t = String(b.getAttribute('title') || b.getAttribute('aria-label') || '').trim().toLowerCase();
          return t && t === wanted;
        });
        if (exactTitle) return exactTitle;
        const partial = btns.find((b) => (b.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase().includes(wanted));
        if (partial) return partial;
      }
      return el.querySelector('button');
    },

    readLiveNodeOutput(el) {
      if (!el) return '';
      const displayCandidates = [
        el.querySelector('.debug-val, [data-output], .debug-output, #display, #output, #result, pre, code'),
        el.querySelector('input[type="text"], textarea'),
      ].filter(Boolean);
      for (const cand of displayCandidates) {
        const val = cand.tagName === 'INPUT' || cand.tagName === 'TEXTAREA'
          ? String(cand.value || '').trim()
          : String(cand.textContent || '').replace(/\s+/g, ' ').trim();
        if (val) return val.slice(0, 120);
      }
      const clone = el.cloneNode(true);
      clone.querySelectorAll('.port, .qs-port-badge, .node-header, button, svg').forEach((n) => n.remove());
      return String(clone.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    },

    ensureTourConnection(activeTab, wrapper, srcId, srcPortId, tgtId, tgtPortId) {
      const tabId = activeTab?.getAttribute('data-content');
      const td = (mip4U.data || []).find((d) => d.id === tabId);
      if (!td || !td.fill) return;
      if (!td.fill.connections) td.fill.connections = [];
      const existing = td.fill.connections.find(
        (c) =>
          c.source?.nodeId === srcId &&
          c.source?.portId === srcPortId &&
          c.target?.nodeId === tgtId &&
          c.target?.portId === tgtPortId
      );
      const conn = existing || {
        id: `conn-tour-${Date.now()}-${Math.floor(Math.random() * 999)}`,
        source: { nodeId: srcId, portId: srcPortId },
        target: { nodeId: tgtId, portId: tgtPortId },
      };
      if (!existing) td.fill.connections.push(conn);
      if (mip4U.global.drawConnectionGlobal && wrapper) {
        const cid = `connection-${srcId}-${srcPortId}-${tgtId}-${tgtPortId}`;
        wrapper.querySelector(`[data-connection-id="${cid}"]`)?.remove();
        mip4U.global.drawConnectionGlobal(conn, wrapper);
      }
    },

    disconnectTourConnection(activeTab, wrapper, srcId, srcPortId, tgtId, tgtPortId) {
      const tabId = activeTab?.getAttribute('data-content');
      const td = (mip4U.data || []).find((d) => d.id === tabId);
      if (!td || !td.fill || !Array.isArray(td.fill.connections)) return false;
      const idx = td.fill.connections.findIndex((c) => {
        const sMatch = c.source?.nodeId === srcId && (!srcPortId || c.source?.portId === srcPortId);
        const tMatch = c.target?.nodeId === tgtId && (!tgtPortId || c.target?.portId === tgtPortId);
        return sMatch && tMatch;
      });
      if (idx < 0) return false;
      const removed = td.fill.connections[idx];
      const cid = `connection-${removed.source.nodeId}-${removed.source.portId}-${removed.target.nodeId}-${removed.target.portId}`;
      const wireEl = wrapper?.querySelector(`[data-connection-id="${cid}"]`) || document.querySelector(`[data-connection-id="${cid}"]`);
      if (wireEl) {
        wireEl.style.transition = 'opacity 0.35s ease, filter 0.35s ease';
        wireEl.style.opacity = '0';
        wireEl.style.filter = 'drop-shadow(0 0 8px rgba(244,63,94,0.8))';
        setTimeout(() => wireEl.remove(), 360);
      }
      td.fill.connections.splice(idx, 1);
      if (QulasExt.markMinimapDirty) QulasExt.markMinimapDirty();
      return true;
    },

    removeTourNode(liveId, nodeRef) {
      const el = liveId ? document.getElementById(liveId) : null;
      const doDelete = () => {
        if (mip4U.global.deleteNode) {
          mip4U.global.deleteNode(liveId, true);
        } else if (el) {
          el.remove();
        }
        if (nodeRef && this.tour.playNodeMap?.[nodeRef] === liveId) {
          delete this.tour.playNodeMap[nodeRef];
        }
        if (QulasExt.markMinimapDirty) QulasExt.markMinimapDirty();
      };
      if (el) {
        el.style.transition = 'transform 0.38s ease, opacity 0.38s ease';
        el.style.transform = 'scale(0.84)';
        el.style.opacity = '0';
        this.queueTourSubTimer(doDelete, 390);
      } else {
        doDelete();
      }
    },

    highlightResultRef(resultRef, delayMs = 350) {
      if (!resultRef) return;
      this.queueTourSubTimer(() => {
        const resId = this.tour.playNodeMap[resultRef] || resultRef;
        const resEl = resId ? document.getElementById(resId) : null;
        if (resEl) {
          resEl.classList.add('qs-tour-highlight');
          const rr = resEl.getBoundingClientRect();
          this.moveGhostCursorTo(rr.left + rr.width / 2, rr.top + rr.height / 2, false);
          const outText = this.readLiveNodeOutput(resEl);
          const badge = document.getElementById('qs-tour-live-output');
          if (badge && outText) {
            badge.textContent = `Output: ${outText}`;
            badge.classList.remove('hidden');
          }
        }
      }, delayMs);
    },

    executeTourStep(idx) {
      clearTimeout(this.tour.playTimer);
      this.clearTourSubTimers();
      this.clearHighlights();
      const t = this.tour.activeTour;
      if (!t || idx < 0 || idx >= t.steps.length) return;
      this.tour.playIndex = idx;
      const step = t.steps[idx];
      this.renderTourPlayerBar();

      const activeTab = document.querySelector('.tab-content:not(.hidden)');
      const wrapper = activeTab?.querySelector('#flow-canvas-wrapper') || activeTab;
      const editorEl = activeTab?.querySelector('.flow-editor') || wrapper;
      const tabId = activeTab?.getAttribute('data-content');
      const tabData = (mip4U.data || []).find((d) => d.id === tabId);
      const zoom = tabData?.fill?.zoom || 1;
      const wrapRect = wrapper ? wrapper.getBoundingClientRect() : { left: 120, top: 80 };
      const placement = this.tour.placement || { offsetX: 0, offsetY: 0, sx: window.innerWidth < 768 ? 0.56 : 1, sy: window.innerWidth < 768 ? 0.78 : 1 };

      if (step.action === 'add_node' && wrapper && mip4U.global.addNodeToFlow) {
        const existingId = step.nodeRef ? this.tour.playNodeMap[step.nodeRef] : null;
        const existingEl = existingId ? document.getElementById(existingId) : null;
        if (existingEl) {
          this.focusCameraOnNode(existingEl, editorEl);
          const r = existingEl.getBoundingClientRect();
          existingEl.classList.add('qs-tour-highlight');
          this.moveGhostCursorTo(r.left + r.width / 2, r.top + r.height / 2, false);
        } else {
          const resolvedCmp = this.resolveTourComponentByIdOrName(step.componentId);
          const targetCmpId = resolvedCmp?.id || step.componentId;
          const worldX = Math.round((step.x || 200) * placement.sx) + placement.offsetX;
          const worldY = Math.round((step.y || 160) * placement.sy) + placement.offsetY;
          const dropX = wrapRect.left + worldX * zoom;
          const dropY = wrapRect.top + worldY * zoom;
          this.moveGhostCursorTo(dropX, dropY, true);
          this.queueTourSubTimer(() => {
            const curWrapRect = wrapper.getBoundingClientRect();
            const curZoom = tabData?.fill?.zoom || 1;
            const liveDropX = curWrapRect.left + worldX * curZoom;
            const liveDropY = curWrapRect.top + worldY * curZoom;
            mip4U.global.addNodeToFlow({ componentId: targetCmpId }, liveDropX, liveDropY, editorEl, false);
            const lastNode = tabData?.fill?.data?.[tabData.fill.data.length - 1];
            if (lastNode) {
              if (step.nodeRef) this.tour.playNodeMap[step.nodeRef] = lastNode.id;
              const el = document.getElementById(lastNode.id);
              if (el) {
                el.classList.add('qs-tour-highlight');
                if (step.initialValue !== undefined) {
                  const inp = el.querySelector('input[type="text"], textarea');
                  if (inp) {
                    inp.value = String(step.initialValue);
                    if (mip4U.global[lastNode.id]?.state) mip4U.global[lastNode.id].state.value = inp.value;
                  }
                }
                if (typeof step.initialChecked === 'boolean') {
                  const cb = el.querySelector('input[type="checkbox"]');
                  if (cb) {
                    cb.checked = step.initialChecked;
                    if (mip4U.global[lastNode.id]?.state) mip4U.global[lastNode.id].state.checked = cb.checked;
                  }
                }
              }
            }
          }, 680);
        }
      } else if (step.action === 'move_node') {
        const liveId = this.tour.playNodeMap[step.nodeRef] || step.targetNodeId || step.nodeRef;
        const el = liveId ? document.getElementById(liveId) : null;
        if (el) {
          const r = el.getBoundingClientRect();
          this.moveGhostCursorTo(r.left + r.width / 2, r.top + r.height / 2, false);
          this.queueTourSubTimer(() => {
            el.style.transition = 'left 0.65s ease, top 0.65s ease';
            el.style.left = `${step.x}px`;
            el.style.top = `${step.y}px`;
            el.classList.add('qs-tour-highlight');
            const targetX = wrapRect.left + step.x + r.width / 2;
            const targetY = wrapRect.top + step.y + r.height / 2;
            this.moveGhostCursorTo(targetX, targetY, true);
            this.queueTourSubTimer(() => {
              el.style.transition = '';
              if (mip4U.global.restoreFlowVisuals && editorEl) {
                mip4U.global.restoreFlowVisuals(editorEl);
              }
            }, 700);
          }, 300);
        }
      } else if (step.action === 'connect' && wrapper) {
        const srcId = this.tour.playNodeMap[step.sourceRef] || step.sourceNodeId || step.sourceRef;
        const tgtId = this.tour.playNodeMap[step.targetRef] || step.targetNodeId || step.targetRef;
        const srcEl = srcId ? document.getElementById(srcId) : null;
        const tgtEl = tgtId ? document.getElementById(tgtId) : null;
        const srcPort = this.resolveTourPort(srcEl, step.sourcePort, 'out');
        const tgtPort = this.resolveTourPort(tgtEl, step.targetPort, 'in');
        if (srcPort && tgtPort) {
          const realSrcPort = srcPort.getAttribute('data-port-id') || step.sourcePort;
          const realTgtPort = tgtPort.getAttribute('data-port-id') || step.targetPort;
          srcEl?.classList.add('qs-tour-highlight');
          const sr = srcPort.getBoundingClientRect();
          const tr = tgtPort.getBoundingClientRect();
          this.moveGhostCursorTo(sr.left + sr.width / 2, sr.top + sr.height / 2, true);
          this.queueTourSubTimer(() => {
            tgtEl?.classList.add('qs-tour-highlight');
            this.moveGhostCursorTo(tr.left + tr.width / 2, tr.top + tr.height / 2, true);
            this.queueTourSubTimer(() => {
              this.ensureTourConnection(activeTab, wrapper, srcId, realSrcPort, tgtId, realTgtPort);
              // Redraw once more after fonts/layout settle so wire anchors align 1:1
              this.queueTourSubTimer(() => {
                this.ensureTourConnection(activeTab, wrapper, srcId, realSrcPort, tgtId, realTgtPort);
              }, 140);
            }, 380);
          }, 680);
        }
      } else if (step.action === 'disconnect' && wrapper) {
        const srcId = this.tour.playNodeMap[step.sourceRef] || step.sourceNodeId || step.sourceRef;
        const tgtId = this.tour.playNodeMap[step.targetRef] || step.targetNodeId || step.targetRef;
        const srcEl = srcId ? document.getElementById(srcId) : null;
        const tgtEl = tgtId ? document.getElementById(tgtId) : null;
        const srcPort = this.resolveTourPort(srcEl, step.sourcePort, 'out');
        const tgtPort = this.resolveTourPort(tgtEl, step.targetPort, 'in');
        const realSrcPort = srcPort?.getAttribute('data-port-id') || step.sourcePort || '';
        const realTgtPort = tgtPort?.getAttribute('data-port-id') || step.targetPort || '';
        if (srcEl) srcEl.classList.add('qs-tour-highlight');
        if (tgtEl) tgtEl.classList.add('qs-tour-highlight');
        const midTarget = tgtPort || tgtEl || srcEl;
        if (midTarget) {
          const mr = midTarget.getBoundingClientRect();
          this.moveGhostCursorTo(mr.left + mr.width / 2, mr.top + mr.height / 2, true);
        }
        this.queueTourSubTimer(() => {
          this.disconnectTourConnection(activeTab, wrapper, srcId, realSrcPort, tgtId, realTgtPort);
        }, 620);
      } else if (step.action === 'remove_node' || step.action === 'delete_node') {
        const liveId = this.tour.playNodeMap[step.nodeRef] || step.targetNodeId || step.nodeRef;
        const el = liveId ? document.getElementById(liveId) : null;
        if (el) {
          this.focusCameraOnNode(el, editorEl);
          el.classList.add('qs-tour-highlight');
          const r = el.getBoundingClientRect();
          this.moveGhostCursorTo(r.left + r.width / 2, r.top + r.height / 2, true);
          this.queueTourSubTimer(() => {
            this.removeTourNode(liveId, step.nodeRef);
          }, 720);
        } else if (liveId) {
          this.removeTourNode(liveId, step.nodeRef);
        }
      } else if (step.action === 'open_modal') {
        const liveId = this.tour.playNodeMap[step.nodeRef] || step.targetNodeId || step.nodeRef;
        const el = liveId ? document.getElementById(liveId) : null;
        if (el) {
          el.classList.add('qs-tour-highlight');
          const modalBtn = this.findTourButton(el, { selector: step.selector, buttonText: step.buttonText || '⚙' });
          const targetRect = (modalBtn || el).getBoundingClientRect();
          this.moveGhostCursorTo(targetRect.left + targetRect.width / 2, targetRect.top + targetRect.height / 2, true);
          this.queueTourSubTimer(() => {
            const scope = mip4U.global[liveId];
            if (typeof scope?.openSettings === 'function') {
              scope.openSettings(modalBtn || el);
            } else if (modalBtn) {
              modalBtn.click();
            }
          }, 680);
        }
      } else if (step.action === 'close_modal') {
        this.queueTourSubTimer(() => {
          if (mip4U.global.closeNodeModal) {
            mip4U.global.closeNodeModal();
          } else {
            document.getElementById('qs-node-modal-overlay')?.classList.remove('open');
          }
        }, 350);
      } else if (step.action === 'set_value') {
        const liveId = this.tour.playNodeMap[step.nodeRef] || step.targetNodeId || step.nodeRef;
        const el = liveId ? document.getElementById(liveId) : null;
        if (el) {
          el.classList.add('qs-tour-highlight');
          let field = null;
          if (step.selector) {
            try { field = el.querySelector(step.selector); } catch (e) {}
          }
          if (!field) field = el.querySelector('input[type="text"], input:not([type="checkbox"]):not([type="radio"]), textarea, select');
          const rectTarget = field || el;
          const r = rectTarget.getBoundingClientRect();
          this.moveGhostCursorTo(r.left + r.width / 2, r.top + r.height / 2, true);
          this.queueTourSubTimer(() => {
            const val = String(step.value ?? '');
            if (field) {
              field.focus?.();
              field.value = val;
              const scope = mip4U.global[liveId];
              if (scope && scope.state) scope.state.value = val;
              if (step.trigger !== false) {
                field.dispatchEvent(new Event('input', { bubbles: true }));
                field.dispatchEvent(new Event('change', { bubbles: true }));
              }
            } else if (mip4U.global.executeFlow) {
              mip4U.global.executeFlow(liveId, step.portId || 'port-0', val);
            }
            this.highlightResultRef(step.resultRef, 420);
          }, 680);
        }
      } else if (step.action === 'click_node' || step.action === 'execute') {
        const liveId = this.tour.playNodeMap[step.nodeRef] || step.targetNodeId || step.nodeRef;
        const el = liveId ? document.getElementById(liveId) : null;
        if (el) {
          el.classList.add('qs-tour-highlight');
          let explicitSelEl = null;
          if (step.selector) {
            try { explicitSelEl = el.querySelector(step.selector); } catch (e) {}
          }
          const btn = step.action === 'click_node' || step.buttonText || step.selector
            ? this.findTourButton(el, step)
            : null;
          const cb = explicitSelEl?.type === 'checkbox'
            ? explicitSelEl
            : (!step.buttonText && !step.selector ? el.querySelector('input[type="checkbox"]') : null);
          const labelTarget = cb ? (el.querySelector('label') || cb) : (btn || explicitSelEl || el);
          const r = labelTarget.getBoundingClientRect();
          this.moveGhostCursorTo(r.left + r.width / 2, r.top + r.height / 2, true);
          this.queueTourSubTimer(() => {
            if (cb) {
              const nextState = typeof step.checked === 'boolean' ? step.checked : !cb.checked;
              cb.checked = nextState;
              const scope = mip4U.global[liveId];
              if (scope && scope.state) scope.state.checked = nextState;
              cb.dispatchEvent(new Event('change', { bubbles: true }));
            } else if (btn && step.action === 'click_node') {
              btn.click();
            } else if (explicitSelEl && step.action === 'click_node') {
              explicitSelEl.click();
            } else if (btn && step.payload === undefined) {
              btn.click();
            } else if (step.payload !== undefined && mip4U.global.executeFlow) {
              mip4U.global.executeFlow(liveId, step.portId || 'port-0', step.payload);
            } else {
              const scope = mip4U.global[liveId];
              if (scope?.main) {
                const res = scope.main(step.payload, scope, step.portId || 'port-0');
                if (res !== undefined && mip4U.global.executeFlow) {
                  mip4U.global.executeFlow(liveId, step.portId || 'port-0', res);
                }
              }
            }
            this.highlightResultRef(step.resultRef, 460);
          }, 680);
        }
      } else {
        const liveId = this.tour.playNodeMap[step.nodeRef] || step.targetNodeId || step.nodeRef;
        const el = liveId ? document.getElementById(liveId) : null;
        if (el) {
          this.focusCameraOnNode(el, editorEl);
          el.classList.add('qs-tour-highlight');
          const r = el.getBoundingClientRect();
          this.moveGhostCursorTo(r.left + r.width / 2, r.top + r.height / 2, false);
        }
        if (step.resultRef) {
          this.highlightResultRef(step.resultRef, 360);
        }
      }

      // Speak narration aloud (Gemini TTS by default, auto-fallback to Browser TTS) & auto-advance naturally
      const scheduleAdvance = (delayMs) => {
        if (this.tour.isPaused || idx >= t.steps.length - 1) return;
        clearTimeout(this.tour.playTimer);
        this.tour.playTimer = setTimeout(() => {
          if (this.tour.isPlaying && !this.tour.isPaused && this.tour.playIndex === idx) {
            this.executeTourStep(idx + 1);
          }
        }, delayMs);
      };

      const longActions = new Set(['connect', 'disconnect', 'remove_node', 'delete_node', 'click_node', 'set_value', 'add_node', 'open_modal']);
      const minActionHold = longActions.has(step.action) ? 2500 : 1800;
      const stepStartedAt = Date.now();

      if (step.narration && !this.tour.muted) {
        this.speakText(step.narration, t.language || 'id-ID', this.tour.playSpeed, () => {
          const elapsed = Date.now() - stepStartedAt;
          const waitMore = Math.max(700, minActionHold - elapsed);
          scheduleAdvance(waitMore);
        });
        // Safety fallback timer in case audio never fires ended
        const words = (step.narration || '').split(/\s+/).filter(Boolean).length;
        const maxHold = Math.max(9000, Math.min(24000, (words * 650 + 5000) / this.tour.playSpeed));
        scheduleAdvance(maxHold);
      } else {
        const words = (step.narration || '').split(/\s+/).filter(Boolean).length;
        const duration = Math.max(3200, Math.min(10000, (words * 340 + 2000) / this.tour.playSpeed));
        scheduleAdvance(duration);
      }
    },

    stepTour(delta) {
      const next = this.tour.playIndex + delta;
      if (next >= 0 && this.tour.activeTour && next < this.tour.activeTour.steps.length) {
        this.executeTourStep(next);
      }
    },

    toggleTourPause() {
      this.tour.isPaused = !this.tour.isPaused;
      if (this.tour.isPaused) {
        clearTimeout(this.tour.playTimer);
        this.stopAllAudio();
      }
      this.renderTourPlayerBar();
      if (!this.tour.isPaused) this.executeTourStep(this.tour.playIndex);
    },

    stopTourPlayback() {
      clearTimeout(this.tour.playTimer);
      this.clearTourSubTimers();
      this.tour.isPlaying = false;
      this.clearHighlights();
      this.stopAllAudio();
      document.getElementById('qs-tour-player')?.remove();
      document.getElementById('qs-ghost-cursor')?.remove();
    },

    // --- HOOK EXISTING ENGINE FUNCTIONS FOR TOUR RECORDING ---
    hookEngineForRecording(mip) {
      const origAddNode = mip.global.addNodeToFlow;
      if (origAddNode && !origAddNode._qsWrapped) {
        const wrapped = function (cmp, x, y, el, isRestoring) {
          const res = origAddNode.apply(this, arguments);
          if (!isRestoring && QulasExt.tour.isRecording) {
            const tabId = el?.closest?.('.tab-content')?.getAttribute('data-content');
            const td = mip.data.find((d) => d.id === tabId);
            const lastNode = td?.fill?.data?.[td.fill.data.length - 1];
            if (lastNode) {
              const ref = `n${Object.keys(QulasExt.tour.recordedNodeMap).length + 1}`;
              QulasExt.tour.recordedNodeMap[lastNode.id] = ref;
              QulasExt.recordStep({
                action: 'add_node',
                nodeRef: ref,
                componentId: cmp.componentId || cmp.type,
                x: Math.round(lastNode.position?.x || 150),
                y: Math.round(lastNode.position?.y || 150),
                title: `Tambah ${cmp.name || lastNode.type}`,
                narration: `Tambahkan komponen ${cmp.name || lastNode.type} ke dalam area kerja.`,
                metaSummary: `add_node ${lastNode.type} @ (${Math.round(lastNode.position?.x || 0)}, ${Math.round(lastNode.position?.y || 0)})`,
              });
            }
          }
          return res;
        };
        wrapped._qsWrapped = true;
        mip.global.addNodeToFlow = wrapped;
      }

      const origDeleteNode = mip.global.deleteNode;
      if (origDeleteNode && !origDeleteNode._qsWrapped) {
        const wrappedDel = function (specificId, skipConfirm) {
          const res = origDeleteNode.apply(this, arguments);
          if (QulasExt.tour.isRecording && specificId) {
            const ref = QulasExt.tour.recordedNodeMap[specificId] || specificId;
            QulasExt.recordStep({
              action: 'remove_node',
              nodeRef: ref,
              title: `Hapus ${ref}`,
              narration: `Hapus komponen sementara ${ref} beserta kabelnya agar kanvas kembali rapi.`,
              metaSummary: `remove_node ${ref}`,
            });
          }
          return res;
        };
        wrappedDel._qsWrapped = true;
        mip.global.deleteNode = wrappedDel;
      }

      // Observe new connections added to active flow tab during recording
      document.addEventListener('mouseup', () => {
        if (!QulasExt.tour.isRecording) return;
        setTimeout(() => {
          const activeTab = document.querySelector('.tab-content:not(.hidden)');
          const tabId = activeTab?.getAttribute('data-content');
          const td = mip.data.find((d) => d.id === tabId);
          if (!td?.fill?.connections) return;
          const conns = td.fill.connections;
          const known = QulasExt.tour._seenConnIds || new Set();
          conns.forEach((c) => {
            if (!known.has(c.id)) {
              known.add(c.id);
              const sRef = QulasExt.tour.recordedNodeMap[c.source.nodeId] || c.source.nodeId;
              const tRef = QulasExt.tour.recordedNodeMap[c.target.nodeId] || c.target.nodeId;
              QulasExt.recordStep({
                action: 'connect',
                sourceRef: sRef,
                sourcePort: c.source.portId,
                targetRef: tRef,
                targetPort: c.target.portId,
                title: `Hubungkan Port`,
                narration: `Hubungkan output dari ${sRef} ke input ${tRef} agar data mengalir.`,
                metaSummary: `connect ${sRef}.${c.source.portId} → ${tRef}.${c.target.portId}`,
              });
            }
          });
          QulasExt.tour._seenConnIds = known;
        }, 120);
      });
    },

    // --- INJECT UI ENHANCEMENTS INTO DOM ---
    injectEditorEnhancements(mip, state) {
      // 1. Add Icon preview + upload + PNG->SVG converter right under #ce-inp-icon
      const iconInput = document.getElementById('ce-inp-icon');
      if (iconInput && !document.getElementById('qs-icon-tools')) {
        iconInput.rows = 4;
        iconInput.className = 'w-full h-24 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-xs font-mono bg-slate-50 dark:bg-slate-800 focus:outline-sky-500';
        const wrap = document.createElement('div');
        wrap.id = 'qs-icon-tools';
        wrap.className = 'mt-2.5 p-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/70 space-y-3';
        wrap.innerHTML = `
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div class="flex items-center gap-3">
              <div class="flex flex-col items-center gap-1">
                <div id="qs-icon-preview-24" class="w-8 h-8 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 flex items-center justify-center text-slate-800 dark:text-slate-100"></div>
                <span class="text-[9px] font-mono text-slate-400">24×24</span>
              </div>
              <div class="flex flex-col items-center gap-1">
                <div id="qs-icon-preview-48" class="w-12 h-12 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 flex items-center justify-center text-slate-800 dark:text-slate-100"></div>
                <span class="text-[9px] font-mono text-slate-400">Preview</span>
              </div>
              <div>
                <div id="qs-icon-dim-badge" class="text-[11px] font-mono text-slate-500">Checking...</div>
                <div class="text-[11px] text-slate-400">Standar ikon AQULAS: SVG 24×24</div>
              </div>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <label class="px-3 py-1.5 text-xs font-semibold rounded-lg bg-sky-600 hover:bg-sky-700 text-white cursor-pointer">
                Upload SVG / PNG
                <input type="file" accept=".svg,.png,.jpg,.jpeg,.webp,image/svg+xml,image/png,image/jpeg,image/webp" class="hidden" onchange="QulasExt.handleIconFileUpload(this)">
              </label>
              <button type="button" onclick="QulasExt.normalizeCurrentIcon()" class="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800">Sesuaikan 24×24</button>
            </div>
          </div>
          <div id="qs-png-convert-panel" class="hidden pt-2.5 border-t border-slate-200 dark:border-slate-700 flex flex-wrap items-center gap-4 text-xs">
            <div class="flex items-center gap-2">
              <span class="font-semibold text-slate-600 dark:text-slate-300">Mode Convert PNG → SVG:</span>
              <select id="qs-png-mode" onchange="QulasExt.reconvertLastPng()" class="border border-slate-200 dark:border-slate-700 rounded-md px-2 py-1 bg-white dark:bg-slate-800">
                <option value="trace">Trace Vector (1 warna SVG path)</option>
                <option value="embed">Full Color (24×24 SVG)</option>
              </select>
            </div>
            <div id="qs-png-trace-opts" class="flex items-center gap-3">
              <label class="flex items-center gap-1.5">Threshold
                <input id="qs-png-threshold" type="range" min="30" max="230" value="140" oninput="QulasExt.reconvertLastPng()" class="w-24 accent-sky-600">
                <span id="qs-png-thresh-val" class="font-mono tabular-nums w-7">140</span>
              </label>
              <label class="flex items-center gap-1 cursor-pointer">
                <input id="qs-png-invert" type="checkbox" onchange="QulasExt.reconvertLastPng()" class="accent-sky-600">
                Invert
              </label>
            </div>
          </div>
        `;
        iconInput.parentNode.appendChild(wrap);
        iconInput.addEventListener('input', () => QulasExt.updateIconPreview());
        QulasExt.updateIconPreview();
      }

      // 2. Add Update AI button inside Component Editor header (works for both staging & library components)
      const ceAiBtn = document.querySelector('#component-editor-modal button[onclick*="openAIModal"]');
      if (ceAiBtn && !document.getElementById('qs-ce-update-ai-btn')) {
        const updBtn = document.createElement('button');
        updBtn.type = 'button';
        updBtn.id = 'qs-ce-update-ai-btn';
        updBtn.className = 'flex items-center gap-1 px-2 py-1 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded transition';
        updBtn.textContent = 'Update AI';
        updBtn.title = 'Perbarui komponen yang sedang dibuka dengan AI';
        updBtn.onclick = () => QulasExt.openAIUpdateForEditor?.();
        ceAiBtn.parentNode.insertBefore(updBtn, ceAiBtn.nextSibling);
      }

      // 2.5. Add 5th tab: Tour & TTS inside Component Editor
      const tabBar = document.getElementById('ce-btn-ports')?.parentNode;
      if (tabBar && !document.getElementById('ce-btn-tour')) {
        document.getElementById('ce-btn-ports').classList.add('border-r');
        const tourBtn = document.createElement('button');
        tourBtn.id = 'ce-btn-tour';
        tourBtn.onclick = () => mip4U.global.switchEditorTab('tour');
        tourBtn.className = 'ce-tab-btn flex-1 py-2 hover:bg-gray-100';
        tourBtn.textContent = 'Tour & TTS';
        tabBar.appendChild(tourBtn);

        const contentHost = document.getElementById('ce-tab-ports')?.parentNode;
        const tourTab = document.createElement('div');
        tourTab.id = 'ce-tab-tour';
        tourTab.className = 'ce-tab-content h-full hidden';
        contentHost.appendChild(tourTab);
      }

      // 3. Patch switchEditorTab to support 'tour' & sync preview icon
      const origSwitch = mip.global.switchEditorTab;
      if (origSwitch && !origSwitch._qsWrapped) {
        const wrappedSwitch = (tabName) => {
          if (tabName === 'tour') {
            document.querySelectorAll('.ce-tab-content').forEach((el) => el.classList.add('hidden'));
            document.getElementById('ce-tab-tour')?.classList.remove('hidden');
            document.querySelectorAll('.ce-tab-btn').forEach((el) => el.classList.remove('bg-gray-200', 'font-bold'));
            document.getElementById('ce-btn-tour')?.classList.add('bg-gray-200', 'font-bold');
            state.currentTab = 'tour';
            QulasExt.renderTourEditorTab();
            return;
          }
          origSwitch(tabName);
          if (tabName === 'property') QulasExt.updateIconPreview();
        };
        wrappedSwitch._qsWrapped = true;
        mip.global.switchEditorTab = wrappedSwitch;
      }

      // 4. Patch saveComponent to preserve normalized 24x24 icon, Tour TTS data, AND apply updates to all tabs!
      const origSave = mip.global.saveComponent;
      if (origSave && !origSave._qsWrapped) {
        const wrappedSave = () => {
          QulasExt.normalizeCurrentIcon();
          const compId = state.data.id;
          const groupName = document.getElementById('ce-inp-group')?.value || 'Custom';
          const savedResult = origSave();
          // Attach tour draft to the saved component object
          const grp = mip4U.components.find((g) => g.name === groupName);
          const comp = grp?.data?.find((c) => c.id === compId);
          if (comp && comp.savedConfig) {
            const draft = QulasExt.tour.currentDraft;
            if (draft && Array.isArray(draft.steps) && draft.steps.length > 0) {
              comp.savedConfig.tour = JSON.parse(JSON.stringify(draft));
              comp.tour = comp.savedConfig.tour;
            } else {
              comp.savedConfig.tour = null;
              comp.tour = null;
            }
          }
          // Live-propagate updated component definition to ALL existing instances across ALL tabs
          const refreshed = QulasExt.applyComponentUpdateToAllTabs(compId);
          if (refreshed > 0) {
            QulasExt.toast(`Komponen diperbarui di ${refreshed} node pada semua tab!`, 'success');
          }
          if (mip4U.global.refreshSidebar) mip4U.global.refreshSidebar();
          QulasExt.scheduleAutoSave();
          return savedResult;
        };
        wrappedSave._qsWrapped = true;
        mip.global.saveComponent = wrappedSave;
      }

      // 5. Patch loadComponentForEdit to load tour draft (falling back to official built-in tour!) & update preview
      const origLoadEdit = mip.global.loadComponentForEdit;
      if (origLoadEdit && !origLoadEdit._qsWrapped) {
        const wrappedLoad = (groupName, itemId) => {
          QulasExt.stagingIndex = -1;
          QulasExt.renderStagingNavigator();
          origLoadEdit(groupName, itemId);
          const grp = mip4U.components.find((g) => g.name === groupName);
          const comp = grp?.data?.find((c) => c.id === itemId);
          QulasExt.updateIconPreview();
          const existingTour = comp?.savedConfig?.tour || comp?.tour || QulasExt.getTourForComponent(itemId);
          QulasExt.loadTourDraftIntoEditor(existingTour || null);
        };
        wrappedLoad._qsWrapped = true;
        mip.global.loadComponentForEdit = wrappedLoad;
      }

      // 6. Patch handleNewComponent to reset tour draft & preview
      const origNew = mip.global.handleNewComponent;
      if (origNew && !origNew._qsWrapped) {
        const wrappedNew = (e) => {
          QulasExt.stagingIndex = -1;
          QulasExt.renderStagingNavigator();
          origNew(e);
          QulasExt.updateIconPreview();
          QulasExt.loadTourDraftIntoEditor(null);
        };
        wrappedNew._qsWrapped = true;
        mip.global.handleNewComponent = wrappedNew;
      }

      // 7. Upgrade top navbar right actions (AI Flow, Save, Storage mode, Marketplace, Account/Auth)
      this.upgradeNavbar();

      // 8. Inject responsive mobile shell (backdrop + compact bottom dock)
      this.injectMobileShell(mip);

      // 9. Fix Delete Tab with in-page modal + inline close buttons
      this.installTabDeleteAndClose(mip);

      // 10. Seed built-in component & example tours + expose Play Tour buttons everywhere
      this.seedBuiltinExamplesAndTours(mip);
      this.injectSidebarTourButtons(mip);
      this.injectManagerTourButtons(mip);

      // 11. Intercept File -> Save / Load and tab mutations for Firebase/localStorage persistence
      this.installWorkspaceHooks(mip);
    },

    upgradeNavbar() {
      const btnMarket = document.getElementById('btn-marketplace');
      if (!btnMarket) return;
      const rightGroup = btnMarket.parentNode;
      if (!rightGroup || document.getElementById('qs-btn-ai-flow')) return;

      btnMarket.onclick = () => {
        window.parent.postMessage({ type: 'QULAS_OPEN_MARKETPLACE' }, '*');
      };
      btnMarket.className = 'qs-nav-btn qs-nav-btn-outline';
      btnMarket.textContent = 'Marketplace';

      const newCompBtn = document.createElement('button');
      newCompBtn.id = 'qs-btn-new-comp';
      newCompBtn.className = 'qs-nav-btn qs-nav-btn-ghost';
      newCompBtn.textContent = '+ Comp';
      newCompBtn.title = 'Buat Komponen Baru';
      newCompBtn.onclick = () => mip4U.global.handleNewComponent();
      rightGroup.insertBefore(newCompBtn, btnMarket);

      const aiFlowBtn = document.createElement('button');
      aiFlowBtn.id = 'qs-btn-ai-flow';
      aiFlowBtn.className = 'qs-nav-btn qs-nav-btn-outline';
      aiFlowBtn.textContent = 'AI Flow';
      aiFlowBtn.title = 'Buat Flow Otomatis dengan Gemini AI';
      aiFlowBtn.onclick = () => QulasExt.openAIStudio('flow');
      rightGroup.insertBefore(aiFlowBtn, btnMarket);

      const themeBtn = document.createElement('button');
      themeBtn.id = 'qs-btn-theme';
      themeBtn.className = 'qs-nav-btn qs-nav-btn-ghost';
      themeBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/></svg><span>Tema</span>`;
      themeBtn.title = 'Pilih Preset Tema atau Buat Tema Kustom';
      themeBtn.onclick = () => QulasExt.openThemeModal();
      rightGroup.insertBefore(themeBtn, btnMarket);

      const aiSettingsBtn = document.createElement('button');
      aiSettingsBtn.id = 'qs-btn-ai-settings';
      aiSettingsBtn.className = 'qs-nav-btn qs-nav-btn-outline';
      aiSettingsBtn.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01A1.65 1.65 0 0 0 10 3.09V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg><span>AI</span>`;
      aiSettingsBtn.title = 'AI Provider Manager (Text/Code AI &amp; TTS AI terpisah)';
      aiSettingsBtn.onclick = () => QulasExt.openAISettingsModal('text');
      rightGroup.insertBefore(aiSettingsBtn, btnMarket);
      QulasExt.syncAIProviderBadges();

      const saveWsBtn = document.createElement('button');
      saveWsBtn.id = 'qs-btn-save-ws';
      saveWsBtn.className = 'qs-nav-btn qs-nav-btn-ghost';
      saveWsBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg><span>Save</span>`;
      saveWsBtn.title = 'Simpan workspace (Cloud saat login, LocalStorage saat tamu)';
      saveWsBtn.onclick = () => QulasExt.saveWorkspace(true);
      rightGroup.insertBefore(saveWsBtn, btnMarket);

      const storageBadge = document.createElement('span');
      storageBadge.id = 'qs-storage-badge';
      storageBadge.className = 'qs-storage-label';
      storageBadge.textContent = 'Local';
      storageBadge.title = 'Mode penyimpanan aktif';
      rightGroup.insertBefore(storageBadge, btnMarket);

      const authBtn = document.createElement('button');
      authBtn.id = 'qs-btn-auth';
      authBtn.className = 'qs-nav-btn qs-nav-btn-primary';
      authBtn.textContent = 'Sign In';
      authBtn.onclick = () => window.parent.postMessage({ type: 'QULAS_OPEN_AUTH' }, '*');
      rightGroup.appendChild(authBtn);

      this.syncAuthButton();
    },

    syncStorageBadge() {
      const badge = document.getElementById('qs-storage-badge');
      const saveBtn = document.getElementById('qs-btn-save-ws');
      const isCloud = Boolean(this.activeUser);
      if (badge) {
        badge.textContent = isCloud ? 'Cloud' : 'Local';
        badge.title = isCloud
          ? 'Tersimpan otomatis di Firebase Firestore'
          : 'Tersimpan otomatis di LocalStorage perangkat ini';
        badge.style.color = isCloud ? 'var(--qs-success)' : 'var(--qs-muted)';
      }
      if (saveBtn) {
        saveBtn.title = isCloud
          ? 'Simpan ke Firebase Cloud'
          : 'Simpan ke LocalStorage perangkat ini';
      }
    },

    syncAuthButton() {
      const btn = document.getElementById('qs-btn-auth');
      if (btn) {
        if (this.activeUser) {
          btn.className = 'qs-nav-btn qs-nav-btn-outline';
          const first = (this.activeUser.displayName || this.activeUser.email || 'User').split(' ')[0];
          btn.innerHTML = `<span class="truncate max-w-[110px]">${this.escapeHtml(first)}</span>`;
          btn.title = `Akun: ${this.activeUser.email || first}`;
        } else {
          btn.className = 'qs-nav-btn qs-nav-btn-primary';
          btn.textContent = 'Sign In';
          btn.title = 'Login dengan Google atau Email/Password';
        }
      }
      this.syncStorageBadge();
    },

    // --- RESPONSIVE MOBILE SHELL (NATIVE APP BOTTOM DOCK, SHEET, TOUCH-DRAG, SELECTION BAR) ---
    syncMobileSelectionBar() {
      const bar = document.getElementById('qs-mobile-selection-bar');
      if (!bar) return;
      const isMobile = window.innerWidth < 768;
      const nodes = Array.isArray(mip4U?.global?.selectedNodes) ? mip4U.global.selectedNodes : [];
      const conn = mip4U?.global?.selectedConnection || null;
      const visible = isMobile && (nodes.length > 0 || Boolean(conn));
      bar.classList.toggle('visible', visible);
      if (!visible) return;
      const label = bar.querySelector('#qs-msb-label');
      const dupBtn = bar.querySelector('#qs-msb-dup');
      if (label) {
        if (nodes.length > 0) {
          label.textContent = `${nodes.length} node dipilih`;
        } else {
          label.textContent = '1 kabel dipilih';
        }
      }
      if (dupBtn) {
        dupBtn.style.display = nodes.length > 0 ? 'inline-flex' : 'none';
      }
    },

    syncMobileConnectHint(portType) {
      const hint = document.getElementById('qs-mobile-connect-hint');
      if (!hint) return;
      const isMobile = window.innerWidth < 768;
      const active = Boolean(portType) && isMobile;
      hint.classList.toggle('visible', active);
      const txt = hint.querySelector('#qs-mch-text');
      if (txt && portType) {
        const targetLabel = portType === 'out' ? 'IN' : 'OUT';
        txt.textContent = `Ketuk pin ${targetLabel} tujuan untuk menyambung`;
      }
    },

    closeMobileOverlays() {
      const moreSheet = document.getElementById('qs-mobile-more-sheet');
      const moreBackdrop = document.getElementById('qs-more-backdrop');
      if (moreSheet) moreSheet.classList.remove('open');
      if (moreBackdrop) moreBackdrop.classList.remove('visible');
      const dockMore = document.getElementById('qs-dock-more');
      if (dockMore) dockMore.classList.remove('active');
    },

    openMobileMoreSheet() {
      const sb = document.getElementById('sidebar-container');
      if (sb && !sb.classList.contains('collapsed') && window.innerWidth < 768) {
        mip4U.global.toggleSidebar();
      }
      const moreSheet = document.getElementById('qs-mobile-more-sheet');
      const moreBackdrop = document.getElementById('qs-more-backdrop');
      if (moreSheet) moreSheet.classList.add('open');
      if (moreBackdrop) moreBackdrop.classList.add('visible');
      const dockMore = document.getElementById('qs-dock-more');
      if (dockMore) dockMore.classList.add('active');
      this.syncMobilePWAUI();
    },

    syncMobilePWAUI() {
      const state = this._pwaState || { canInstall: false, isIOS: false, isStandalone: false };
      const btn = document.getElementById('qs-more-pwa-btn');
      const label = document.getElementById('qs-more-pwa-label');
      if (!btn) return;
      const show = !state.isStandalone && (state.canInstall || state.isIOS);
      btn.style.display = show ? 'flex' : 'none';
      if (label) {
        label.textContent = state.isIOS ? 'Tambah ke Layar Utama' : 'Install Aplikasi';
      }
    },

    duplicateSelectedNodesMobile() {
      const activeTab = document.querySelector('.tab-content:not(.hidden)');
      const editorEl = activeTab?.querySelector('.flow-editor');
      const tabId = activeTab?.getAttribute('data-content');
      const tabData = mip4U?.data?.find((d) => d.id === tabId);
      const selected = Array.isArray(mip4U?.global?.selectedNodes) ? [...mip4U.global.selectedNodes] : [];
      if (!editorEl || !tabData?.fill?.data || !selected.length) return;
      if (mip4U.global.saveHistory) mip4U.global.saveHistory(tabId);
      const newIds = [];
      selected.forEach((nodeId) => {
        const nodeObj = tabData.fill.data.find((n) => n.id === nodeId);
        if (!nodeObj) return;
        const stub = {
          componentId: nodeObj.type,
          type: nodeObj.type,
          state: nodeObj.state ? JSON.parse(JSON.stringify(nodeObj.state)) : undefined,
        };
        const created = mip4U.global.addNodeToFlow(
          stub,
          (nodeObj.position?.x || 0) + 32,
          (nodeObj.position?.y || 0) + 32,
          editorEl,
          true
        );
        if (created?.id) newIds.push(created.id);
      });
      if (newIds.length) {
        mip4U.global.clearSelection();
        newIds.forEach((id) => mip4U.global.addToSelection(id));
        this.syncMobileSelectionBar();
        this.scheduleWorkspaceSave();
        this.toast(`${newIds.length} node diduplikasi.`, 'success');
      }
    },

    injectMobileShell(mip) {
      const isMobile = () => window.innerWidth < 768;

      const syncBackdropAndDock = () => {
        const sidebar = document.getElementById('sidebar-container');
        const backdrop = document.getElementById('qs-sidebar-backdrop');
        const dockSideBtn = document.getElementById('qs-dock-sidebar');
        const dockCanvasBtn = document.getElementById('qs-dock-canvas');
        const isOpen = sidebar ? !sidebar.classList.contains('collapsed') : false;
        const moreOpen = document.getElementById('qs-mobile-more-sheet')?.classList.contains('open') || false;
        if (backdrop) {
          backdrop.classList.toggle('visible', isMobile() && isOpen);
        }
        if (dockSideBtn) {
          dockSideBtn.classList.toggle('active', isOpen);
        }
        if (dockCanvasBtn) {
          dockCanvasBtn.classList.toggle('active', !isOpen && !moreOpen);
        }
        this.syncMobileSelectionBar();
        if (!isMobile()) {
          this.syncMobileConnectHint(null);
          this.closeMobileOverlays();
        }
      };

      // Collapse sidebar by default on small viewports so the canvas takes center stage
      const sidebar = document.getElementById('sidebar-container');
      if (sidebar && isMobile() && !sidebar.classList.contains('collapsed')) {
        sidebar.classList.add('collapsed');
      }

      if (!document.getElementById('qs-sidebar-backdrop')) {
        const backdrop = document.createElement('div');
        backdrop.id = 'qs-sidebar-backdrop';
        backdrop.addEventListener('click', () => {
          const sb = document.getElementById('sidebar-container');
          if (sb && !sb.classList.contains('collapsed')) {
            mip.global.toggleSidebar();
          }
        });
        document.body.appendChild(backdrop);
      }

      if (!document.getElementById('qs-more-backdrop')) {
        const moreBackdrop = document.createElement('div');
        moreBackdrop.id = 'qs-more-backdrop';
        moreBackdrop.addEventListener('click', () => {
          this.closeMobileOverlays();
          syncBackdropAndDock();
        });
        document.body.appendChild(moreBackdrop);
      }

      // Floating Connect Hint Pill (during mobile tap-to-connect)
      if (!document.getElementById('qs-mobile-connect-hint')) {
        const hint = document.createElement('div');
        hint.id = 'qs-mobile-connect-hint';
        hint.innerHTML = `
          <span class="qs-mch-dot"></span>
          <span id="qs-mch-text">Ketuk pin tujuan untuk menyambung</span>
          <button type="button" id="qs-mch-cancel">Batal</button>
        `;
        document.body.appendChild(hint);
        hint.querySelector('#qs-mch-cancel')?.addEventListener('click', () => {
          mip.global.cancelPendingConnection?.();
          this.syncMobileConnectHint(null);
        });
      }

      // Floating Selection Bar (when node/wire is selected on mobile)
      if (!document.getElementById('qs-mobile-selection-bar')) {
        const selBar = document.createElement('div');
        selBar.id = 'qs-mobile-selection-bar';
        selBar.innerHTML = `
          <span id="qs-msb-label">1 dipilih</span>
          <div class="qs-msb-actions">
            <button type="button" id="qs-msb-dup" class="qs-msb-btn" title="Duplikat">Salin</button>
            <button type="button" id="qs-msb-undo" class="qs-msb-btn" title="Undo">Undo</button>
            <button type="button" id="qs-msb-del" class="qs-msb-btn qs-msb-del" title="Hapus">Hapus</button>
            <button type="button" id="qs-msb-close" class="qs-msb-btn" aria-label="Batal">&times;</button>
          </div>
        `;
        document.body.appendChild(selBar);
        selBar.querySelector('#qs-msb-dup')?.addEventListener('click', () => {
          this.duplicateSelectedNodesMobile();
        });
        selBar.querySelector('#qs-msb-undo')?.addEventListener('click', () => {
          mip.global.undo?.();
          this.syncMobileSelectionBar();
        });
        selBar.querySelector('#qs-msb-del')?.addEventListener('click', () => {
          mip.global.deleteNode?.();
          this.syncMobileSelectionBar();
          this.scheduleWorkspaceSave();
        });
        selBar.querySelector('#qs-msb-close')?.addEventListener('click', () => {
          mip.global.clearSelection?.();
          this.syncMobileSelectionBar();
        });
      }

      // "Lainnya" Bottom Action Sheet
      if (!document.getElementById('qs-mobile-more-sheet')) {
        const sheet = document.createElement('div');
        sheet.id = 'qs-mobile-more-sheet';
        sheet.setAttribute('aria-label', 'Menu lainnya');
        sheet.innerHTML = `
          <div class="qs-sheet-grab"></div>
          <div class="qs-more-head">
            <span>Menu AQULAS</span>
            <button type="button" id="qs-more-close" class="qs-icon-close" aria-label="Tutup">&times;</button>
          </div>
          <div class="qs-more-grid">
            <button type="button" class="qs-more-tile" data-action="new-comp">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/></svg>
              <span>Buat Komponen</span>
            </button>
            <button type="button" class="qs-more-tile" data-action="ai-settings">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01A1.65 1.65 0 0 0 10 3.09V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
              <span>AI Provider</span>
            </button>
            <button type="button" class="qs-more-tile" data-action="market">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M3 9l1.5-5h15L21 9"/><path d="M5 9v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9"/><path d="M9 13h6"/></svg>
              <span>Marketplace</span>
            </button>
            <button type="button" class="qs-more-tile" data-action="theme">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.93 0 1.65-.75 1.65-1.69 0-.44-.18-.84-.44-1.13-.29-.29-.44-.65-.44-1.13a1.64 1.64 0 0 1 1.67-1.67h2c3.05 0 5.56-2.5 5.56-5.55C21.97 6.01 17.46 2 12 2z"/></svg>
              <span>Tema</span>
            </button>
            <button type="button" class="qs-more-tile" data-action="undo">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6.7 3L3 13"/></svg>
              <span>Undo</span>
            </button>
            <button type="button" class="qs-more-tile" data-action="redo">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M21 7v6h-6"/><path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6.7 3L21 13"/></svg>
              <span>Redo</span>
            </button>
            <button type="button" class="qs-more-tile" data-action="reset-zoom">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.35-4.35M11 8v6M8 11h6"/></svg>
              <span>Reset Zoom</span>
            </button>
            <button type="button" class="qs-more-tile" data-action="console">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>
              <span>Console</span>
            </button>
            <button type="button" class="qs-more-tile" data-action="export">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
              <span>Export</span>
            </button>
            <button type="button" class="qs-more-tile" data-action="import">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
              <span>Import</span>
            </button>
            <button type="button" class="qs-more-tile" data-action="library">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>
              <span>Library</span>
            </button>
            <button type="button" class="qs-more-tile" data-action="ai-comp">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"/></svg>
              <span>AI Komponen</span>
            </button>
          </div>
          <button type="button" id="qs-more-pwa-btn" class="qs-more-pwa-btn" style="display:none;">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
            <span id="qs-more-pwa-label">Install Aplikasi</span>
          </button>
        `;
        document.body.appendChild(sheet);

        sheet.querySelector('#qs-more-close')?.addEventListener('click', () => {
          this.closeMobileOverlays();
          syncBackdropAndDock();
        });
        sheet.querySelector('#qs-more-pwa-btn')?.addEventListener('click', () => {
          this.closeMobileOverlays();
          syncBackdropAndDock();
          window.parent.postMessage({ type: 'QULAS_TRIGGER_PWA_INSTALL' }, '*');
        });
        sheet.querySelectorAll('.qs-more-tile').forEach((tile) => {
          tile.addEventListener('click', () => {
            const act = tile.getAttribute('data-action');
            this.closeMobileOverlays();
            syncBackdropAndDock();
            const editorEl = document.querySelector('.tab-content:not(.hidden) .flow-editor');
            if (act === 'new-comp') mip.global.handleNewComponent?.();
            else if (act === 'ai-settings') this.openAISettingsModal('text');
            else if (act === 'market') window.parent.postMessage({ type: 'QULAS_OPEN_MARKETPLACE' }, '*');
            else if (act === 'theme') this.openThemeModal();
            else if (act === 'undo') mip.global.undo?.();
            else if (act === 'redo') mip.global.redo?.();
            else if (act === 'reset-zoom' && editorEl) mip.global.resetZoom?.(editorEl);
            else if (act === 'console') mip.global.toggleDebugConsole?.();
            else if (act === 'export') mip.global.openSaveModal?.();
            else if (act === 'import') mip.global.openLoadModal?.();
            else if (act === 'library') mip.global.openManagerModal?.();
            else if (act === 'ai-comp') this.openAIStudio('component');
          });
        });
      }

      // Native 5-tab Bottom Dock
      if (!document.getElementById('qs-mobile-dock')) {
        const dock = document.createElement('nav');
        dock.id = 'qs-mobile-dock';
        dock.setAttribute('aria-label', 'Navigasi utama AQULAS');
        dock.innerHTML = `
          <button type="button" id="qs-dock-canvas" class="qs-dock-btn active" aria-label="Kanvas">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"/><path d="M8 12h8M12 8v8"/></svg>
            <span>Kanvas</span>
          </button>
          <button type="button" id="qs-dock-sidebar" class="qs-dock-btn" aria-label="Komponen">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>
            <span>Komponen</span>
          </button>
          <button type="button" id="qs-dock-ai-flow" class="qs-dock-btn qs-dock-ai" aria-label="AI Studio">
            <span class="qs-dock-ai-fab">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"/></svg>
            </span>
            <span>AI</span>
          </button>
          <button type="button" id="qs-dock-save" class="qs-dock-btn" aria-label="Simpan">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>
            <span>Simpan</span>
          </button>
          <button type="button" id="qs-dock-more" class="qs-dock-btn" aria-label="Lainnya">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/></svg>
            <span>Lainnya</span>
          </button>
        `;
        document.body.appendChild(dock);

        document.getElementById('qs-dock-canvas')?.addEventListener('click', () => {
          this.closeMobileOverlays();
          const sb = document.getElementById('sidebar-container');
          if (sb && !sb.classList.contains('collapsed') && isMobile()) {
            mip.global.toggleSidebar();
          }
          syncBackdropAndDock();
        });
        document.getElementById('qs-dock-sidebar')?.addEventListener('click', () => {
          this.closeMobileOverlays();
          mip.global.toggleSidebar();
          syncBackdropAndDock();
        });
        document.getElementById('qs-dock-ai-flow')?.addEventListener('click', () => {
          this.closeMobileOverlays();
          QulasExt.openAIStudio('flow');
        });
        document.getElementById('qs-dock-save')?.addEventListener('click', () => {
          this.closeMobileOverlays();
          QulasExt.saveWorkspace(true);
        });
        document.getElementById('qs-dock-more')?.addEventListener('click', () => {
          const isOpen = document.getElementById('qs-mobile-more-sheet')?.classList.contains('open');
          if (isOpen) {
            this.closeMobileOverlays();
          } else {
            this.openMobileMoreSheet();
          }
          syncBackdropAndDock();
        });
      }

      // Wrap toggleSidebar to keep backdrop & dock active state synchronized
      const origToggle = mip.global.toggleSidebar;
      if (origToggle && !origToggle._qsWrapped) {
        const wrappedToggle = function () {
          const res = origToggle.apply(this, arguments);
          syncBackdropAndDock();
          return res;
        };
        wrappedToggle._qsWrapped = true;
        mip.global.toggleSidebar = wrappedToggle;
      }

      // Delegated Touch-Drag Component Placement (mobile drag from bottom sheet directly onto canvas)
      const compWrap = document.getElementById('components-wrapper');
      if (compWrap && !compWrap._qsTouchDragBound) {
        compWrap._qsTouchDragBound = true;
        let dragState = null;
        let ghostEl = null;

        const clearGhost = () => {
          if (ghostEl) {
            ghostEl.remove();
            ghostEl = null;
          }
        };

        compWrap.addEventListener(
          'touchstart',
          (ev) => {
            if (!isMobile() || ev.touches.length !== 1) return;
            if (ev.target?.closest?.('.qs-comp-actions, button, input')) return;
            const card = ev.target?.closest?.('.mipflow-component[data-component-id]');
            if (!card) return;
            const t = ev.touches[0];
            dragState = {
              card,
              compId: card.dataset.componentId,
              label: card.querySelector('h4')?.textContent?.trim() || 'Komponen',
              startX: t.clientX,
              startY: t.clientY,
              dragging: false,
            };
          },
          { passive: true }
        );

        compWrap.addEventListener(
          'touchmove',
          (ev) => {
            if (!dragState || ev.touches.length !== 1) return;
            const t = ev.touches[0];
            const dx = t.clientX - dragState.startX;
            const dy = t.clientY - dragState.startY;

            // Only start ghost-drag when user drags predominantly upward (out of bottom sheet)
            // so normal vertical scrolling inside the component list still feels natural!
            if (!dragState.dragging) {
              if (Math.hypot(dx, dy) < 16) return;
              if (dy > -10 && Math.abs(dx) < 28) {
                dragState = null;
                return;
              }
              dragState.dragging = true;
              window._qsDidTouchDragComp = true;
              ghostEl = document.createElement('div');
              ghostEl.id = 'qs-touch-drag-ghost';
              ghostEl.textContent = `+ ${dragState.label}`;
              document.body.appendChild(ghostEl);
              const sb = document.getElementById('sidebar-container');
              if (sb && !sb.classList.contains('collapsed')) {
                mip.global.toggleSidebar();
              }
            }

            if (dragState.dragging) {
              ev.preventDefault();
              if (ghostEl) {
                ghostEl.style.left = `${t.clientX}px`;
                ghostEl.style.top = `${t.clientY}px`;
              }
            }
          },
          { passive: false }
        );

        const finishTouchDrag = (ev) => {
          if (!dragState) return;
          const ds = dragState;
          dragState = null;
          clearGhost();
          if (ds.dragging) {
            const t = ev.changedTouches?.[0];
            if (t && ds.compId && mip.global.quickAddComponent) {
              const dockRect = document.getElementById('qs-mobile-dock')?.getBoundingClientRect();
              const navRect = document.getElementById('qulas-navbar')?.getBoundingClientRect();
              const inDock = dockRect && t.clientY >= dockRect.top;
              const inNav = navRect && t.clientY <= navRect.bottom;
              if (!inDock && !inNav) {
                mip.global.quickAddComponent(ds.compId, t.clientX, t.clientY);
              }
            }
            setTimeout(() => {
              window._qsDidTouchDragComp = false;
            }, 350);
          }
        };

        compWrap.addEventListener('touchend', finishTouchDrag, { passive: true });
        compWrap.addEventListener('touchcancel', () => {
          dragState = null;
          clearGhost();
          window._qsDidTouchDragComp = false;
        }, { passive: true });
      }

      // Listen for PWA install capability pushed by parent React wrapper
      if (!window._qsPwaMsgBound) {
        window._qsPwaMsgBound = true;
        window.addEventListener('message', (ev) => {
          if (ev.data?.type === 'QULAS_PWA_STATE') {
            this._pwaState = ev.data.state || null;
            this.syncMobilePWAUI();
          }
        });
      }

      window.addEventListener('resize', syncBackdropAndDock);
      syncBackdropAndDock();
    },

    // --- WORKSPACE PERSISTENCE (GUEST: localStorage, LOGGED IN: Firebase) ---
    exportFullWorkspace() {
      const flow = JSON.parse(JSON.stringify(mip4U.data || []));
      const components = this.listExportableComponents().filter((c) => !c.isSystem);
      const examples = Array.isArray(mip4U.examples) ? JSON.parse(JSON.stringify(mip4U.examples)) : [];
      const plugins = this.listExportablePlugins().filter((p) => p.isCustom);
      const customThemes = this.getCustomThemes();
      const activeThemeId = this.getActiveThemePresetId();
      return { flow, components, examples, plugins, customThemes, activeThemeId };
    },

    loadFullWorkspace(ws, source = 'localStorage', silent = false) {
      if (!ws || typeof ws !== 'object') return;
      this._isRestoringWorkspace = true;
      try {
        // 0. Restore custom themes if provided
        if (Array.isArray(ws.customThemes) && ws.customThemes.length > 0) {
          this.saveCustomThemesList(ws.customThemes);
        }
        if (ws.activeThemeId) {
          this.applyThemePreset(ws.activeThemeId, true);
        }

        // 0.5 Restore custom plugins if provided
        if (Array.isArray(ws.plugins) && ws.plugins.length > 0) {
          ws.plugins.forEach((p) => this.registerSerializedPlugin(p, true));
        }

        // 1. Restore custom components first so nodes can resolve their templates
        if (Array.isArray(ws.components) && ws.components.length > 0) {
          ws.components.forEach((c) => {
            this.registerSerializedComponent(c, c.group || 'Custom');
          });
        }

        // 2. Restore tabs and flow canvas
        if (Array.isArray(ws.flow) && ws.flow.length > 0) {
          const tabContents = document.getElementById('tab-contents');
          const flowPlugin = mip4U.plugins?.data?.find((plg) => plg.name === 'flowEditor');
          const restoredTabs = JSON.parse(JSON.stringify(ws.flow));
          if (tabContents && flowPlugin) {
            tabContents.innerHTML = '';
            restoredTabs.forEach((tab, idx) => {
              const div = document.createElement('div');
              div.id = `tab-${tab.id}`;
              div.className = `tab-content ${idx === 0 ? '' : 'hidden'} h-full`;
              div.setAttribute('data-content', tab.id);
              div.innerHTML = mip4U.callPlugin(flowPlugin);
              tabContents.appendChild(div);
            });
          }
          mip4U.data = restoredTabs;
          if (mip4U.global.renderTabs) mip4U.global.renderTabs();

          const firstTabId = restoredTabs[0]?.id;
          const firstBtn = firstTabId ? document.querySelector(`[data-tab="${firstTabId}"] button`) : null;
          if (firstBtn && mip4U.global.tabClick) {
            mip4U.global.tabClick(null, firstBtn);
          }

          if (mip4U.global.restoreFlowVisuals) {
            setTimeout(() => {
              document.querySelectorAll('.flow-editor').forEach((ed) => {
                try { mip4U.global.restoreFlowVisuals(ed); } catch (e) {}
              });
            }, 80);
          }
        }

        // 3. Restore examples if provided & keep built-in showcase examples/tours present
        if (Array.isArray(ws.examples)) {
          mip4U.examples = JSON.parse(JSON.stringify(ws.examples));
        }
        this.seedBuiltinExamplesAndTours(mip4U);

        try {
          this._lastWorkspaceHash = this.getWorkspaceDirtyHash(this.exportFullWorkspace());
        } catch (e) {}

        if (!silent) {
          this.toast(
            source === 'firebase'
              ? 'Workspace dimuat dari Firebase Cloud.'
              : 'Workspace dimuat dari LocalStorage.',
            'success'
          );
        }
      } finally {
        setTimeout(() => {
          this._isRestoringWorkspace = false;
        }, 250);
      }
    },

    getWorkspaceDirtyHash(workspace) {
      try {
        const cleanFlow = Array.isArray(workspace?.flow)
          ? workspace.flow.map((tab) => {
              if (!tab || typeof tab !== 'object') return tab;
              const fill = tab.fill && typeof tab.fill === 'object' ? { ...tab.fill } : tab.fill;
              if (fill && typeof fill === 'object') {
                delete fill.pan;
                delete fill.zoom;
              }
              return { ...tab, fill };
            })
          : [];
        return JSON.stringify({
          flow: cleanFlow,
          components: Array.isArray(workspace?.components) ? workspace.components : [],
          examples: Array.isArray(workspace?.examples) ? workspace.examples : [],
        });
      } catch (e) {
        return '';
      }
    },

    saveWorkspace(manual = true) {
      const workspace = this.exportFullWorkspace();
      this._lastWorkspaceHash = this.getWorkspaceDirtyHash(workspace);
      window.parent.postMessage({ type: 'QULAS_SAVE_WORKSPACE', workspace, manual }, '*');
    },

    loadWorkspace() {
      window.parent.postMessage({ type: 'QULAS_REQUEST_WORKSPACE' }, '*');
    },

    scheduleAutoSave() {
      if (this._isRestoringWorkspace) return;
      clearTimeout(this._autoSaveTimer);
      this._autoSaveTimer = setTimeout(() => {
        if (this._isRestoringWorkspace) return;
        const workspace = this.exportFullWorkspace();
        const hash = this.getWorkspaceDirtyHash(workspace);
        if (!hash || hash === this._lastWorkspaceHash) return;
        this._lastWorkspaceHash = hash;
        window.parent.postMessage({ type: 'QULAS_SAVE_WORKSPACE', workspace, manual: false }, '*');
      }, 12000);
    },

    scheduleWorkspaceSave() {
      this.scheduleAutoSave();
    },

    // --- IN-PAGE GROUP CREATION MODAL (NO BLOCKED prompt/alert) ---
    openGroupModal(onConfirm) {
      document.getElementById('qs-group-modal')?.remove();
      const existingGroups = (mip4U.components || []).map((c) => c.name).filter(Boolean);
      const count = (mip4U.global.selectedNodes || []).length;
      const overlay = document.createElement('div');
      overlay.id = 'qs-group-modal';
      overlay.className = 'fixed inset-0 z-[20300] bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4';
      overlay.innerHTML = `
        <div class="w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden text-slate-900 dark:text-slate-100">
          <div class="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h3 class="text-sm font-bold">Buat Group dari Selection (${count} node)</h3>
            <button type="button" id="qs-grp-close" class="text-slate-400 hover:text-slate-700 dark:hover:text-white px-2">✕</button>
          </div>
          <div class="p-5 space-y-3.5 text-xs">
            <div>
              <label class="block font-semibold mb-1">Nama Komponen Group</label>
              <input id="qs-grp-name" type="text" value="MyGroup_${String(Date.now()).slice(-4)}" class="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm focus:outline-sky-500" />
            </div>
            <div>
              <label class="block font-semibold mb-1">Grup Sidebar</label>
              <input id="qs-grp-folder" type="text" list="qs-grp-list" value="Custom" class="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm focus:outline-sky-500" />
              <datalist id="qs-grp-list">
                ${existingGroups.map((g) => `<option value="${this.escapeHtml(g)}"></option>`).join('')}
              </datalist>
            </div>
            <div class="flex items-center justify-end gap-2 pt-2">
              <button type="button" id="qs-grp-cancel" class="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold">Batal</button>
              <button type="button" id="qs-grp-submit" class="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white font-semibold">Buat Group</button>
            </div>
          </div>
        </div>
      `;
      document.body.appendChild(overlay);
      const nameInput = overlay.querySelector('#qs-grp-name');
      const folderInput = overlay.querySelector('#qs-grp-folder');
      setTimeout(() => nameInput.select(), 40);
      const close = () => overlay.remove();
      const submit = () => {
        const name = nameInput.value.trim();
        const folder = folderInput.value.trim() || 'Custom';
        if (!name) {
          this.toast('Nama group tidak boleh kosong.', 'error');
          return;
        }
        close();
        if (onConfirm) onConfirm(name, folder);
      };
      overlay.querySelector('#qs-grp-close').onclick = close;
      overlay.querySelector('#qs-grp-cancel').onclick = close;
      overlay.querySelector('#qs-grp-submit').onclick = submit;
      nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
      overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    },

    // --- IN-PAGE EXPORT / IMPORT JSON WORKSPACE MODAL ---
    openWorkspaceIOModal(mode = 'export') {
      document.getElementById('qs-ws-io-modal')?.remove();
      const overlay = document.createElement('div');
      overlay.id = 'qs-ws-io-modal';
      overlay.className = 'fixed inset-0 z-[20300] bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4';
      const buildPayloadJson = () => JSON.stringify({
        app: 'AQULAS Flow Studio',
        version: '3.0',
        exportedAt: new Date().toISOString(),
        ...this.exportFullWorkspace(),
      }, null, 2);

      overlay.innerHTML = `
        <div class="w-full max-w-xl rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden text-slate-900 dark:text-slate-100">
          <div class="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h3 class="text-sm font-bold">Export / Import Workspace (JSON)</h3>
            <button type="button" id="qs-wsio-close" class="text-slate-400 hover:text-slate-700 dark:hover:text-white px-2">✕</button>
          </div>
          <div class="px-5 pt-3 flex items-center gap-2 border-b border-slate-200 dark:border-slate-800">
            <button type="button" id="qs-wsio-tab-export" class="px-3.5 py-2 text-xs font-semibold border-b-2 transition">Export JSON</button>
            <button type="button" id="qs-wsio-tab-import" class="px-3.5 py-2 text-xs font-semibold border-b-2 transition">Import JSON</button>
          </div>
          <div class="p-5 space-y-4 text-xs">
            <div id="qs-wsio-pane-export" class="space-y-3">
              <p class="text-slate-600 dark:text-slate-300">Unduh seluruh tab flow, koneksi, node group, dan komponen kustom Anda ke satu file <b>.json</b> atau salin teks JSON-nya.</p>
              <textarea id="qs-wsio-export-text" readonly rows="8" class="w-full font-mono text-[11px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 p-3 resize-none"></textarea>
              <div class="flex flex-wrap items-center justify-end gap-2">
                <button type="button" id="qs-wsio-save-sync" class="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold">Simpan ${this.activeUser ? 'ke Cloud' : 'ke LocalStorage'}</button>
                <button type="button" id="qs-wsio-copy" class="px-3.5 py-2 rounded-lg border border-sky-500 text-sky-600 dark:text-sky-400 hover:bg-sky-50 dark:hover:bg-sky-950/40 font-semibold">Salin JSON</button>
                <button type="button" id="qs-wsio-download" class="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white font-semibold">Unduh File .JSON</button>
              </div>
            </div>
            <div id="qs-wsio-pane-import" class="space-y-3 hidden">
              <p class="text-slate-600 dark:text-slate-300">Pilih file <b>.json</b> workspace AQULAS atau tempel isi JSON di bawah, lalu pilih mode gabung atau ganti seluruh workspace.</p>
              <div class="flex items-center gap-2">
                <input id="qs-wsio-file" type="file" accept=".json,application/json" class="hidden" />
                <button type="button" id="qs-wsio-pick" class="px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:border-sky-500 font-semibold">📂 Pilih File .JSON</button>
                <span id="qs-wsio-filename" class="text-[11px] text-slate-500 dark:text-slate-400 truncate">Belum ada file dipilih</span>
              </div>
              <textarea id="qs-wsio-import-text" rows="7" placeholder='Tempel JSON workspace di sini... {"flow":[...],"components":[...]}' class="w-full font-mono text-[11px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 p-3 resize-none"></textarea>
              <div class="flex flex-wrap items-center justify-end gap-2">
                <button type="button" id="qs-wsio-merge" class="px-4 py-2 rounded-lg border border-emerald-600 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 font-semibold">Gabung sebagai Tab Baru</button>
                <button type="button" id="qs-wsio-replace" class="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white font-semibold">Ganti Seluruh Workspace</button>
              </div>
            </div>
          </div>
        </div>
      `;
      document.body.appendChild(overlay);

      const exportText = overlay.querySelector('#qs-wsio-export-text');
      const importText = overlay.querySelector('#qs-wsio-import-text');
      const paneExp = overlay.querySelector('#qs-wsio-pane-export');
      const paneImp = overlay.querySelector('#qs-wsio-pane-import');
      const tabExp = overlay.querySelector('#qs-wsio-tab-export');
      const tabImp = overlay.querySelector('#qs-wsio-tab-import');

      const setMode = (m) => {
        const isExp = m === 'export';
        paneExp.classList.toggle('hidden', !isExp);
        paneImp.classList.toggle('hidden', isExp);
        tabExp.className = `px-3.5 py-2 text-xs font-semibold border-b-2 transition ${isExp ? 'border-sky-500 text-sky-600 dark:text-sky-400' : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-white'}`;
        tabImp.className = `px-3.5 py-2 text-xs font-semibold border-b-2 transition ${!isExp ? 'border-sky-500 text-sky-600 dark:text-sky-400' : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-white'}`;
        if (isExp) {
          exportText.value = buildPayloadJson();
        }
      };

      tabExp.onclick = () => setMode('export');
      tabImp.onclick = () => setMode('import');
      overlay.querySelector('#qs-wsio-close').onclick = () => overlay.remove();
      overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });

      overlay.querySelector('#qs-wsio-save-sync').onclick = () => {
        this.saveWorkspace(true);
      };
      overlay.querySelector('#qs-wsio-copy').onclick = () => {
        const val = exportText.value || buildPayloadJson();
        navigator.clipboard?.writeText(val).then(
          () => this.toast('JSON workspace disalin ke clipboard.', 'success'),
          () => { exportText.select(); document.execCommand('copy'); this.toast('JSON workspace disalin.', 'success'); }
        );
      };
      overlay.querySelector('#qs-wsio-download').onclick = () => {
        const jsonStr = exportText.value || buildPayloadJson();
        const blob = new Blob([jsonStr], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        const stamp = new Date().toISOString().slice(0, 10);
        a.download = `aqulas-workspace-${stamp}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        this.toast('File JSON workspace berhasil diunduh.', 'success');
      };

      const fileInput = overlay.querySelector('#qs-wsio-file');
      const fileLabel = overlay.querySelector('#qs-wsio-filename');
      overlay.querySelector('#qs-wsio-pick').onclick = () => fileInput.click();
      fileInput.onchange = (e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        fileLabel.textContent = f.name;
        const reader = new FileReader();
        reader.onload = (ev) => {
          importText.value = String(ev.target?.result || '');
        };
        reader.readAsText(f);
      };

      const runImport = (strategy) => {
        const raw = importText.value.trim();
        if (!raw) {
          this.toast('Pilih file JSON atau tempel isi JSON terlebih dahulu.', 'error');
          return;
        }
        let parsed;
        try {
          parsed = JSON.parse(raw);
        } catch (err) {
          this.toast('Format JSON tidak valid: ' + err.message, 'error');
          return;
        }
        if (!parsed || (!Array.isArray(parsed.flow) && !Array.isArray(parsed.components))) {
          this.toast('File JSON harus memiliki properti "flow" atau "components".', 'error');
          return;
        }
        if (strategy === 'replace') {
          this.loadFullWorkspace(parsed, 'file', true);
          this.saveWorkspace(false);
          this.toast(`Workspace berhasil diganti (${(parsed.flow || []).length} tab, ${(parsed.components || []).length} komponen).`, 'success');
        } else {
          // Merge components & append imported tabs with fresh IDs
          if (Array.isArray(parsed.components)) {
            parsed.components.forEach((c) => this.registerSerializedComponent(c, c.group || 'Imported'));
          }
          const tabContents = document.getElementById('tab-contents');
          const flowPlugin = mip4U.plugins?.data?.find((plg) => plg.name === 'flowEditor');
          let addedTabs = 0;
          if (Array.isArray(parsed.flow)) {
            parsed.flow.forEach((tab) => {
              const newTab = JSON.parse(JSON.stringify(tab));
              newTab.id = mip4U.createUUID();
              newTab.title = `${tab.title || 'Flow'} (Import)`;
              if (tabContents && flowPlugin) {
                const div = document.createElement('div');
                div.id = `tab-${newTab.id}`;
                div.className = 'tab-content hidden h-full';
                div.setAttribute('data-content', newTab.id);
                div.innerHTML = mip4U.callPlugin(flowPlugin);
                tabContents.appendChild(div);
              }
              mip4U.data.push(newTab);
              addedTabs++;
            });
            if (mip4U.global.renderTabs) mip4U.global.renderTabs();
            const last = mip4U.data[mip4U.data.length - 1];
            const btn = last ? document.querySelector(`[data-tab="${last.id}"] button`) : null;
            if (btn && mip4U.global.tabClick) mip4U.global.tabClick(null, btn);
            setTimeout(() => {
              document.querySelectorAll('.flow-editor').forEach((ed) => {
                try { mip4U.global.restoreFlowVisuals(ed); } catch (e) {}
              });
            }, 90);
          }
          this.saveWorkspace(false);
          this.toast(`Berhasil menggabungkan ${addedTabs} tab dan ${(parsed.components || []).length} komponen.`, 'success');
        }
        overlay.remove();
      };

      overlay.querySelector('#qs-wsio-merge').onclick = () => runImport('merge');
      overlay.querySelector('#qs-wsio-replace').onclick = () => runImport('replace');

      setMode(mode);
    },

    installWorkspaceHooks(mip) {
      // File -> Export/Import JSON Workspace opens the clean in-page Export/Import JSON modal!
      mip.global.openSaveModal = () => this.openWorkspaceIOModal('export');
      mip.global.openLoadModal = () => this.openWorkspaceIOModal('import');

      // Debounced auto-save on tab mutations
      ['addNewTab', 'deleteTab', 'saveTabSettings'].forEach((fnName) => {
        const orig = mip.global[fnName];
        if (typeof orig === 'function' && !orig._qsSaveHooked) {
          const wrapped = function () {
            const res = orig.apply(this, arguments);
            QulasExt.scheduleAutoSave();
            return res;
          };
          wrapped._qsSaveHooked = true;
          mip.global[fnName] = wrapped;
        }
      });

      // Debounced auto-save after canvas drag/connect ends (never on mousemove)
      document.addEventListener('mouseup', (ev) => {
        if (ev.target?.closest?.('.flow-editor, #tab-contents')) {
          this.scheduleAutoSave();
        }
      });
    },

    // --- RELIABLE DELETE TAB (NO BLOCKED window.confirm / window.alert) ---
    showConfirmDialog(title, message, confirmLabel, onConfirm) {
      document.getElementById('qs-confirm-modal')?.remove();
      const overlay = document.createElement('div');
      overlay.id = 'qs-confirm-modal';
      overlay.innerHTML = `
        <div class="qs-confirm-card">
          <h3 class="text-base font-bold">${this.escapeHtml(title)}</h3>
          <p class="text-xs mt-2 leading-relaxed" style="color: var(--qs-muted);">${this.escapeHtml(message)}</p>
          <div class="flex items-center justify-end gap-2 mt-5">
            <button type="button" id="qs-confirm-cancel" class="px-3.5 py-2 text-xs font-semibold rounded-lg border" style="border-color: var(--qs-border-strong); color: var(--qs-text-soft);">Batal</button>
            <button type="button" id="qs-confirm-ok" class="px-3.5 py-2 text-xs font-semibold rounded-lg bg-red-600 hover:bg-red-700 text-white">${this.escapeHtml(confirmLabel || 'Hapus')}</button>
          </div>
        </div>
      `;
      document.body.appendChild(overlay);
      overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
      document.getElementById('qs-confirm-cancel')?.addEventListener('click', () => overlay.remove());
      document.getElementById('qs-confirm-ok')?.addEventListener('click', () => {
        overlay.remove();
        onConfirm();
      });
    },

    performDeleteTab(id) {
      if (!id) return;
      if ((mip4U.data || []).length <= 1) {
        this.toast('Tidak bisa menghapus tab terakhir yang tersisa.', 'error');
        return;
      }
      const idx = mip4U.data.findIndex((d) => d.id === id);
      if (idx === -1) return;
      const deletedTitle = mip4U.data[idx]?.title || 'Tab';
      const activeContentEl = document.querySelector('.tab-content:not(.hidden)');
      const wasActive = activeContentEl?.getAttribute('data-content') === id;

      mip4U.data.splice(idx, 1);
      document.getElementById(`tab-${id}`)?.remove();
      document.getElementById('tab-settings-modal')?.classList.add('hidden');

      mip4U.global.renderTabs();

      if (wasActive && mip4U.data.length > 0) {
        const nextTab = mip4U.data[Math.min(idx, mip4U.data.length - 1)] || mip4U.data[0];
        const nextBtn = nextTab ? document.querySelector(`[data-tab="${nextTab.id}"] button.tab-button`) : null;
        if (nextBtn && mip4U.global.tabClick) {
          mip4U.global.tabClick(null, nextBtn);
        }
      }
      this.toast(`Tab "${deletedTitle}" berhasil dihapus.`, 'success');
      this.scheduleAutoSave();
    },

    confirmDeleteTab(id) {
      const targetId = id || document.getElementById('tab-edit-id')?.value;
      if (!targetId) return;
      if ((mip4U.data || []).length <= 1) {
        this.toast('Tidak bisa menghapus tab terakhir yang tersisa.', 'error');
        return;
      }
      const tabObj = mip4U.data.find((d) => d.id === targetId);
      const tabTitle = tabObj?.title || 'Tab ini';
      this.showConfirmDialog(
        'Hapus Tab?',
        `Tab "${tabTitle}" beserta seluruh node dan koneksi di dalamnya akan dihapus.`,
        'Hapus Tab',
        () => this.performDeleteTab(targetId)
      );
    },

    installTabDeleteAndClose(mip) {
      // Override deleteTab so Tab Settings modal button & programmatic calls work cleanly without window.confirm
      mip.global.deleteTab = (optionalId) => this.confirmDeleteTab(optionalId);

      // Enhance renderTabs to display inline close (×) button when > 1 tab exists
      mip.global.renderTabs = () => {
        const tabList = document.getElementById('tab-list');
        if (!tabList) return;
        const addBtn = tabList.querySelector('.tab-button-add');
        tabList.querySelectorAll('.tab-item').forEach((t) => t.remove());
        const canClose = (mip.data || []).length > 1;
        const html = (mip.data || []).map((item, index) => {
          const contentEl = document.getElementById(`tab-${item.id}`);
          const isActive = contentEl ? !contentEl.classList.contains('hidden') : index === 0;
          const activeClass = isActive
            ? `text-${mip.theme.set}-500 bg-${mip.theme.set}-200 border-${mip.theme.set}-400 font-bold border-b-${mip.theme.set}-200`
            : `text-${mip.theme.set}-300 bg-${mip.theme.set}-100 border-2 border-${mip.theme.set}-200`;
          const closeBtn = canClose
            ? `<button type="button" class="qs-tab-close" aria-label="Tutup tab ${QulasExt.escapeHtml(item.title)}" title="Hapus Tab" onclick="event.stopPropagation(); QulasExt.confirmDeleteTab('${item.id}')">×</button>`
            : '';
          return `
            <div class="tab-item" draggable="true" data-tab="${item.id}" ondragstart="mip4U.global.tabDragStart(event, ${index})" ondragover="mip4U.global.tabDragOver(event)" ondrop="mip4U.global.tabDrop(event, ${index})">
              <button onclick="mip4U.global.tabClick(event, this)" ondblclick="mip4U.global.openTabSettings('${item.id}')" title="${QulasExt.escapeHtml(item.description || item.title)} (klik ganda untuk pengaturan)" class="min-w-max tab-button ${canClose ? 'has-close' : ''} relative noselect overflow-hidden ${activeClass} flex justify-center items-center text-sm h-8 cursor-pointer px-3 block">${QulasExt.escapeHtml(item.title)}</button>
              ${closeBtn}
            </div>
          `;
        }).join('');
        if (addBtn) addBtn.insertAdjacentHTML('beforebegin', html);
        else tabList.insertAdjacentHTML('beforeend', html);
      };

      // Render immediately so initial tabs match our enhanced format
      mip.global.renderTabs();
    },

    // --- OFFICIAL BUILT-IN TOURS FOR EVERY COMPONENT & EXAMPLE (WITH REAL EXECUTION & RESULTS) ---
    BUILTIN_TOURS: {
      'button-component': {
        title: 'Panduan Resmi: Button',
        language: 'id-ID',
        description: 'Tombol pemicu (trigger) yang mengirim sinyal saat diklik.',
        steps: [
          { badge: 'Pasang', action: 'add_node', nodeRef: 'btn1', componentId: 'button-component', x: 160, y: 180, title: 'Tambah Komponen Button', narration: 'Komponen Button adalah pemicu awal. Setiap kali diklik, tombol mengirim sinyal keluar lewat port-0 di sisi kanan.', metaSummary: 'add_node button-component' },
          { badge: 'Pasang', action: 'add_node', nodeRef: 'dbg1', componentId: 'debug-component', x: 430, y: 180, title: 'Tambah Debug sebagai Output', narration: 'Kita tambahkan Debug di sebelah kanan agar hasil klik Button langsung terlihat.', metaSummary: 'add_node debug-component' },
          { badge: 'Koneksi', action: 'connect', sourceRef: 'btn1', sourcePort: 'port-0', targetRef: 'dbg1', targetPort: 'port-0', title: 'Sambungkan Button ke Debug', narration: 'Tarik kabel dari output port-0 Button menuju input port-0 Debug.', metaSummary: 'connect btn1.port-0 → dbg1.port-0' },
          { badge: 'Contoh 1 → Hasil 1', action: 'click_node', nodeRef: 'btn1', resultRef: 'dbg1', title: 'Contoh 1: Klik Button', narration: 'Sekarang kita klik tombol Click me. Hasil 1: sinyal bernilai "tes" mengalir melewati kabel dan langsung muncul di layar Debug!', metaSummary: 'click btn1 → Debug: tes' },
        ],
      },
      'text-input-component': {
        title: 'Panduan Resmi: Text Input',
        language: 'id-ID',
        description: 'Kolom input teks yang meneruskan ketikan maupun sinyal dari node sebelumnya.',
        steps: [
          { badge: 'Pasang', action: 'add_node', nodeRef: 'btn1', componentId: 'button-component', x: 120, y: 180, title: 'Tambah Pemicu Button', narration: 'Tambahkan Button di sisi kiri untuk mencoba pemicu eksternal.', metaSummary: 'add_node button-component' },
          { badge: 'Pasang', action: 'add_node', nodeRef: 'inp1', componentId: 'text-input-component', x: 350, y: 180, title: 'Tambah Text Input', narration: 'Text Input memiliki port-0 (in) di kiri untuk menerima sinyal, dan port-1 (out) di kanan untuk meneruskan teks.', metaSummary: 'add_node text-input-component' },
          { badge: 'Pasang', action: 'add_node', nodeRef: 'dbg1', componentId: 'debug-component', x: 630, y: 180, title: 'Tambah Debug Display', narration: 'Tambahkan Debug di sebelah kanan untuk melihat setiap hasil keluaran.', metaSummary: 'add_node debug-component' },
          { badge: 'Koneksi', action: 'connect', sourceRef: 'btn1', sourcePort: 'port-0', targetRef: 'inp1', targetPort: 'port-0', title: 'Kabel Button → Text Input', narration: 'Sambungkan output Button ke input port-0 Text Input.', metaSummary: 'connect btn1.port-0 → inp1.port-0' },
          { badge: 'Koneksi', action: 'connect', sourceRef: 'inp1', sourcePort: 'port-1', targetRef: 'dbg1', targetPort: 'port-0', title: 'Kabel Text Input → Debug', narration: 'Sambungkan output port-1 Text Input ke input Debug.', metaSummary: 'connect inp1.port-1 → dbg1.port-0' },
          { badge: 'Contoh 1 → Hasil 1', action: 'set_value', nodeRef: 'inp1', value: 'Halo AQULAS', resultRef: 'dbg1', title: 'Contoh 1: Ketik "Halo AQULAS"', narration: 'Contoh 1: kita isi kolom teks dengan "Halo AQULAS". Hasil 1 langsung tampil di Debug sebagai "Halo AQULAS".', metaSummary: 'input="Halo AQULAS" → Debug' },
          { badge: 'Contoh 2 → Hasil 2', action: 'set_value', nodeRef: 'inp1', value: 'Contoh Kedua 123', resultRef: 'dbg1', title: 'Contoh 2: Ketik "Contoh Kedua 123"', narration: 'Contoh 2: ubah isi teks menjadi "Contoh Kedua 123". Hasil 2 otomatis terbarui di Debug!', metaSummary: 'input="Contoh Kedua 123" → Debug' },
          { badge: 'Contoh 3 → Hasil 3', action: 'click_node', nodeRef: 'btn1', resultRef: 'dbg1', title: 'Contoh 3: Klik Button Pemicu', narration: 'Contoh 3: klik tombol Click me. Button mengirim sinyal "tes" ke Text Input dan meneruskannya ke Debug sebagai Hasil 3!', metaSummary: 'click btn1 → Input & Debug: tes' },
        ],
      },
      'debug-component': {
        title: 'Panduan Resmi: Debug',
        language: 'id-ID',
        description: 'Menampilkan hasil aliran data termasuk teks, angka, dan objek JSON rapi.',
        steps: [
          { badge: 'Pasang', action: 'add_node', nodeRef: 'dbg1', componentId: 'debug-component', x: 560, y: 180, title: 'Tambah Debug Display', narration: 'Komponen Debug menampilkan nilai apa pun yang masuk ke port-0, baik teks, angka, boolean, maupun objek JSON.', metaSummary: 'add_node debug-component' },
          { badge: 'Pasang', action: 'add_node', nodeRef: 'inp1', componentId: 'text-input-component', x: 250, y: 180, title: 'Tambah Text Input sebagai Sumber', narration: 'Kita tambahkan Text Input untuk mengirim beberapa contoh nilai ke Debug.', metaSummary: 'add_node text-input-component' },
          { badge: 'Koneksi', action: 'connect', sourceRef: 'inp1', sourcePort: 'port-1', targetRef: 'dbg1', targetPort: 'port-0', title: 'Sambungkan ke Input Debug', narration: 'Hubungkan output Text Input menuju port-0 Debug.', metaSummary: 'connect inp1.port-1 → dbg1.port-0' },
          { badge: 'Contoh 1 → Hasil 1', action: 'set_value', nodeRef: 'inp1', value: 'Data Pertama OK', resultRef: 'dbg1', title: 'Contoh 1: Kirim Teks', narration: 'Contoh 1: kirim teks "Data Pertama OK". Hasil 1 langsung tercetak jelas di layar Debug.', metaSummary: 'send "Data Pertama OK"' },
          { badge: 'Contoh 2 → Hasil 2', action: 'set_value', nodeRef: 'inp1', value: '{"status":"aktif","nilai":99}', resultRef: 'dbg1', title: 'Contoh 2: Kirim JSON', narration: 'Contoh 2: kirim format JSON. Hasil 2 terbaca utuh tanpa tulisan object Object!', metaSummary: 'send JSON string' },
        ],
      },
      'logic-switch': {
        title: 'Panduan Resmi: SWITCH',
        language: 'id-ID',
        description: 'Saklar logika boolean ON (true) dan OFF (false).',
        steps: [
          { badge: 'Pasang', action: 'add_node', nodeRef: 'sw1', componentId: 'logic-switch', x: 180, y: 180, title: 'Tambah Komponen SWITCH', narration: 'SWITCH adalah saklar biner yang mengeluarkan true saat ON dan false saat OFF lewat port-0.', metaSummary: 'add_node logic-switch' },
          { badge: 'Pasang', action: 'add_node', nodeRef: 'led1', componentId: 'logic-led', x: 430, y: 180, title: 'Tambah Indikator LED', narration: 'Pasangkan dengan komponen LED untuk melihat hasil saklar secara langsung.', metaSummary: 'add_node logic-led' },
          { badge: 'Koneksi', action: 'connect', sourceRef: 'sw1', sourcePort: 'port-0', targetRef: 'led1', targetPort: 'port-0', title: 'Sambungkan SWITCH ke LED', narration: 'Hubungkan output SWITCH ke input LED.', metaSummary: 'connect sw1.port-0 → led1.port-0' },
          { badge: 'Contoh 1 → Hasil 1', action: 'click_node', nodeRef: 'sw1', checked: true, resultRef: 'led1', title: 'Contoh 1: Geser SWITCH ke ON', narration: 'Contoh 1: kita hidupkan SWITCH ke posisi ON. Kabel berubah merah menyala dan Hasil 1: lampu LED menyala terang!', metaSummary: 'sw1=true → LED ON' },
          { badge: 'Contoh 2 → Hasil 2', action: 'click_node', nodeRef: 'sw1', checked: false, resultRef: 'led1', title: 'Contoh 2: Geser SWITCH ke OFF', narration: 'Contoh 2: kita matikan SWITCH ke posisi OFF. Hasil 2: arus berhenti dan lampu LED padam kembali.', metaSummary: 'sw1=false → LED OFF' },
        ],
      },
      'logic-led': {
        title: 'Panduan Resmi: LED',
        language: 'id-ID',
        description: 'Lampu indikator visual untuk nilai logika boolean.',
        steps: [
          { badge: 'Pasang', action: 'add_node', nodeRef: 'led1', componentId: 'logic-led', x: 430, y: 180, title: 'Tambah Indikator LED', narration: 'LED menerima nilai boolean pada port-0: true membuat lampu menyala merah, false membuatnya mati.', metaSummary: 'add_node logic-led' },
          { badge: 'Pasang', action: 'add_node', nodeRef: 'sw1', componentId: 'logic-switch', x: 170, y: 180, title: 'Tambah Saklar Penguji', narration: 'Tambahkan SWITCH untuk mencoba menyalakan dan mematikan LED.', metaSummary: 'add_node logic-switch' },
          { badge: 'Koneksi', action: 'connect', sourceRef: 'sw1', sourcePort: 'port-0', targetRef: 'led1', targetPort: 'port-0', title: 'Hubungkan SWITCH ke LED', narration: 'Sambungkan output SWITCH ke input port-0 LED.', metaSummary: 'connect sw1.port-0 → led1.port-0' },
          { badge: 'Contoh 1 → Hasil 1', action: 'click_node', nodeRef: 'sw1', checked: true, resultRef: 'led1', title: 'Contoh 1: Kirim Sinyal TRUE', narration: 'Contoh 1: kirim nilai true dari saklar. Hasil 1: LED langsung menyala merah!', metaSummary: 'true → LED menyala' },
          { badge: 'Contoh 2 → Hasil 2', action: 'click_node', nodeRef: 'sw1', checked: false, resultRef: 'led1', title: 'Contoh 2: Kirim Sinyal FALSE', narration: 'Contoh 2: kirim nilai false dari saklar. Hasil 2: LED padam.', metaSummary: 'false → LED padam' },
        ],
      },
      'logic-not': {
        title: 'Panduan Resmi: Gerbang NOT',
        language: 'id-ID',
        description: 'Inverter logika yang membalik nilai true menjadi false dan sebaliknya.',
        steps: [
          { badge: 'Pasang', action: 'add_node', nodeRef: 'sw1', componentId: 'logic-switch', x: 140, y: 180, title: 'Tambah SWITCH Input', narration: 'Tambahkan SWITCH sebagai input awal gerbang NOT.', metaSummary: 'add_node logic-switch' },
          { badge: 'Pasang', action: 'add_node', nodeRef: 'not1', componentId: 'logic-not', x: 360, y: 180, title: 'Tambah Gerbang NOT', narration: 'Gerbang NOT membalik setiap sinyal yang masuk: true menjadi false, false menjadi true.', metaSummary: 'add_node logic-not' },
          { badge: 'Pasang', action: 'add_node', nodeRef: 'led1', componentId: 'logic-led', x: 570, y: 180, title: 'Tambah LED Output', narration: 'Tambahkan LED untuk melihat hasil pembalikan sinyal.', metaSummary: 'add_node logic-led' },
          { badge: 'Koneksi', action: 'connect', sourceRef: 'sw1', sourcePort: 'port-0', targetRef: 'not1', targetPort: 'port-0', title: 'Hubungkan SWITCH → NOT', narration: 'Sambungkan output SWITCH ke input port-0 gerbang NOT.', metaSummary: 'connect sw1.port-0 → not1.port-0' },
          { badge: 'Koneksi', action: 'connect', sourceRef: 'not1', sourcePort: 'port-1', targetRef: 'led1', targetPort: 'port-0', title: 'Hubungkan NOT → LED', narration: 'Sambungkan output port-1 gerbang NOT ke input LED.', metaSummary: 'connect not1.port-1 → led1.port-0' },
          { badge: 'Contoh 1 → Hasil 1', action: 'click_node', nodeRef: 'sw1', checked: true, resultRef: 'led1', title: 'Contoh 1: Input ON → Output OFF', narration: 'Contoh 1: hidupkan SWITCH ke ON (true). Karena dibalik gerbang NOT, Hasil 1: lampu LED justru mati!', metaSummary: 'sw1=1 → NOT → LED=0' },
          { badge: 'Contoh 2 → Hasil 2', action: 'click_node', nodeRef: 'sw1', checked: false, resultRef: 'led1', title: 'Contoh 2: Input OFF → Output ON', narration: 'Contoh 2: matikan SWITCH ke OFF (false). Karena dibalik gerbang NOT, Hasil 2: lampu LED menyala terang!', metaSummary: 'sw1=0 → NOT → LED=1' },
        ],
      },
      'logic-and': {
        title: 'Panduan Resmi: Gerbang AND',
        language: 'id-ID',
        description: 'Menghasilkan true hanya jika kedua input A dan B sama-sama bernilai true.',
        steps: [
          { badge: 'Pasang', action: 'add_node', nodeRef: 'swA', componentId: 'logic-switch', x: 130, y: 120, title: 'Tambah SWITCH A', narration: 'Gerbang AND membutuhkan dua input. Pertama tambahkan SWITCH A di atas.', metaSummary: 'add_node logic-switch (A)' },
          { badge: 'Pasang', action: 'add_node', nodeRef: 'swB', componentId: 'logic-switch', x: 130, y: 260, title: 'Tambah SWITCH B', narration: 'Tambahkan SWITCH B di bawah sebagai input kedua.', metaSummary: 'add_node logic-switch (B)' },
          { badge: 'Pasang', action: 'add_node', nodeRef: 'and1', componentId: 'logic-and', x: 360, y: 190, title: 'Tambah Gerbang AND', narration: 'Gerbang AND hanya mengeluarkan true bila kedua input sama-sama ON.', metaSummary: 'add_node logic-and' },
          { badge: 'Pasang', action: 'add_node', nodeRef: 'led1', componentId: 'logic-led', x: 570, y: 190, title: 'Tambah LED Indikator', narration: 'Tambahkan LED untuk menampilkan hasil logika AND.', metaSummary: 'add_node logic-led' },
          { badge: 'Koneksi', action: 'connect', sourceRef: 'swA', sourcePort: 'port-0', targetRef: 'and1', targetPort: 'port-0', title: 'Kabel SWITCH A → AND (atas)', narration: 'Hubungkan SWITCH A ke input atas port-0 gerbang AND.', metaSummary: 'connect swA.port-0 → and1.port-0' },
          { badge: 'Koneksi', action: 'connect', sourceRef: 'swB', sourcePort: 'port-0', targetRef: 'and1', targetPort: 'port-1', title: 'Kabel SWITCH B → AND (bawah)', narration: 'Hubungkan SWITCH B ke input bawah port-1 gerbang AND.', metaSummary: 'connect swB.port-0 → and1.port-1' },
          { badge: 'Koneksi', action: 'connect', sourceRef: 'and1', sourcePort: 'port-2', targetRef: 'led1', targetPort: 'port-0', title: 'Kabel AND → LED', narration: 'Hubungkan output port-2 gerbang AND menuju LED.', metaSummary: 'connect and1.port-2 → led1.port-0' },
          { badge: 'Contoh 1 → Hasil 1', action: 'click_node', nodeRef: 'swA', checked: true, resultRef: 'led1', title: 'Contoh 1: A=ON, B=OFF', narration: 'Contoh 1: hanya SWITCH A yang ON sementara B masih OFF. Hasil 1: lampu LED tetap mati karena syarat AND belum terpenuhi.', metaSummary: '1 AND 0 = 0 (LED OFF)' },
          { badge: 'Contoh 2 → Hasil 2', action: 'click_node', nodeRef: 'swB', checked: true, resultRef: 'led1', title: 'Contoh 2: A=ON, B=ON', narration: 'Contoh 2: sekarang hidupkan SWITCH B sehingga A dan B sama-sama ON. Hasil 2: lampu LED menyala merah!', metaSummary: '1 AND 1 = 1 (LED ON)' },
          { badge: 'Contoh 3 → Hasil 3', action: 'click_node', nodeRef: 'swA', checked: false, resultRef: 'led1', title: 'Contoh 3: A=OFF, B=ON', narration: 'Contoh 3: matikan kembali SWITCH A. Hasil 3: lampu LED langsung padam karena salah satu input bernilai false.', metaSummary: '0 AND 1 = 0 (LED OFF)' },
        ],
      },
    },

    BUILTIN_EXAMPLES: [
      {
        id: 'ex-basic-echo',
        title: 'Basic Button → Text Input → Debug',
        description: 'Alur dasar AQULAS: tombol dan kolom teks mengalirkan hasil langsung ke Debug.',
        group: 'Basic',
        flow: [
          { id: 'exb-1', type: 'button-component', position: { x: 130, y: 180 }, state: {} },
          { id: 'exb-2', type: 'text-input-component', position: { x: 350, y: 180 }, state: { value: 'Halo AQULAS!' } },
          { id: 'exb-3', type: 'debug-component', position: { x: 630, y: 180 }, state: { content: '...' } },
        ],
        connections: [
          { id: 'exbc-1', source: { nodeId: 'exb-1', portId: 'port-0' }, target: { nodeId: 'exb-2', portId: 'port-0' } },
          { id: 'exbc-2', source: { nodeId: 'exb-2', portId: 'port-1' }, target: { nodeId: 'exb-3', portId: 'port-0' } },
        ],
        tour: {
          title: 'Example: Basic Button → Input → Debug',
          language: 'id-ID',
          description: 'Simulasi lengkap mengisi teks dan mengklik tombol hingga hasil tampil di Debug.',
          steps: [
            { badge: 'Pasang', action: 'add_node', nodeRef: 'b1', componentId: 'button-component', x: 120, y: 180, title: 'Pasang Button', narration: 'Pasang tombol pemicu di sisi kiri.', metaSummary: 'add_node button-component' },
            { badge: 'Pasang', action: 'add_node', nodeRef: 'i1', componentId: 'text-input-component', x: 350, y: 180, title: 'Pasang Text Input', narration: 'Pasang kolom Text Input di tengah.', metaSummary: 'add_node text-input-component' },
            { badge: 'Pasang', action: 'add_node', nodeRef: 'd1', componentId: 'debug-component', x: 630, y: 180, title: 'Pasang Debug', narration: 'Pasang node Debug di kanan sebagai tampilan output.', metaSummary: 'add_node debug-component' },
            { badge: 'Koneksi', action: 'connect', sourceRef: 'b1', sourcePort: 'port-0', targetRef: 'i1', targetPort: 'port-0', title: 'Kabel Button → Input', narration: 'Sambungkan output Button ke input Text Input.', metaSummary: 'connect b1.port-0 → i1.port-0' },
            { badge: 'Koneksi', action: 'connect', sourceRef: 'i1', sourcePort: 'port-1', targetRef: 'd1', targetPort: 'port-0', title: 'Kabel Input → Debug', narration: 'Sambungkan output Text Input ke input Debug.', metaSummary: 'connect i1.port-1 → d1.port-0' },
            { badge: 'Contoh 1 → Hasil 1', action: 'set_value', nodeRef: 'i1', value: 'Pesan Pertama', resultRef: 'd1', title: 'Contoh 1: Isi "Pesan Pertama"', narration: 'Contoh 1: ketik "Pesan Pertama" di Text Input. Hasil 1 langsung tampil di Debug!', metaSummary: 'input="Pesan Pertama" → Debug' },
            { badge: 'Contoh 2 → Hasil 2', action: 'set_value', nodeRef: 'i1', value: 'Pesan Kedua Sukses', resultRef: 'd1', title: 'Contoh 2: Isi "Pesan Kedua Sukses"', narration: 'Contoh 2: ganti teks menjadi "Pesan Kedua Sukses". Hasil 2 otomatis terbarui di Debug!', metaSummary: 'input="Pesan Kedua Sukses" → Debug' },
            { badge: 'Contoh 3 → Hasil 3', action: 'click_node', nodeRef: 'b1', resultRef: 'd1', title: 'Contoh 3: Klik Tombol', narration: 'Contoh 3: klik tombol Click me. Hasil 3: sinyal "tes" dari tombol mengisi Text Input dan tampil di Debug!', metaSummary: 'click b1 → Debug: tes' },
          ],
        },
      },
      {
        id: 'ex-logic-inverter',
        title: 'Logic Inverter (SWITCH → NOT → LED)',
        description: 'Rangkaian pembalik sinyal boolean menggunakan gerbang NOT.',
        group: 'Logic',
        flow: [
          { id: 'exi-1', type: 'logic-switch', position: { x: 140, y: 180 }, state: { checked: false } },
          { id: 'exi-2', type: 'logic-not', position: { x: 350, y: 180 }, state: {} },
          { id: 'exi-3', type: 'logic-led', position: { x: 560, y: 180 }, state: {} },
        ],
        connections: [
          { id: 'exic-1', source: { nodeId: 'exi-1', portId: 'port-0' }, target: { nodeId: 'exi-2', portId: 'port-0' } },
          { id: 'exic-2', source: { nodeId: 'exi-2', portId: 'port-1' }, target: { nodeId: 'exi-3', portId: 'port-0' } },
        ],
        tour: {
          title: 'Example: Logic Inverter (NOT)',
          language: 'id-ID',
          description: 'Menguji gerbang NOT dengan saklar ON dan OFF.',
          steps: [
            { badge: 'Pasang', action: 'add_node', nodeRef: 'sw', componentId: 'logic-switch', x: 140, y: 180, title: 'Pasang SWITCH', narration: 'Letakkan SWITCH sebagai saklar input utama.', metaSummary: 'add_node logic-switch' },
            { badge: 'Pasang', action: 'add_node', nodeRef: 'nt', componentId: 'logic-not', x: 350, y: 180, title: 'Pasang Gerbang NOT', narration: 'Tambahkan gerbang NOT untuk membalik sinyal masuk.', metaSummary: 'add_node logic-not' },
            { badge: 'Pasang', action: 'add_node', nodeRef: 'ld', componentId: 'logic-led', x: 560, y: 180, title: 'Pasang LED', narration: 'Tambahkan LED sebagai indikator output.', metaSummary: 'add_node logic-led' },
            { badge: 'Koneksi', action: 'connect', sourceRef: 'sw', sourcePort: 'port-0', targetRef: 'nt', targetPort: 'port-0', title: 'SWITCH → NOT', narration: 'Hubungkan output SWITCH ke input NOT.', metaSummary: 'connect sw.port-0 → nt.port-0' },
            { badge: 'Koneksi', action: 'connect', sourceRef: 'nt', sourcePort: 'port-1', targetRef: 'ld', targetPort: 'port-0', title: 'NOT → LED', narration: 'Hubungkan output NOT ke input LED.', metaSummary: 'connect nt.port-1 → ld.port-0' },
            { badge: 'Contoh 1 → Hasil 1', action: 'click_node', nodeRef: 'sw', checked: true, resultRef: 'ld', title: 'Contoh 1: SWITCH ON', narration: 'Contoh 1: ubah saklar ke ON. Hasil 1: output gerbang NOT menjadi false sehingga LED padam.', metaSummary: 'sw=1 → LED=0' },
            { badge: 'Contoh 2 → Hasil 2', action: 'click_node', nodeRef: 'sw', checked: false, resultRef: 'ld', title: 'Contoh 2: SWITCH OFF', narration: 'Contoh 2: matikan saklar ke OFF. Hasil 2: output gerbang NOT menjadi true sehingga LED menyala merah!', metaSummary: 'sw=0 → LED=1' },
          ],
        },
      },
      {
        id: 'ex-logic-and-gate',
        title: 'Gerbang Logika AND (2 Switch → AND → LED)',
        description: 'LED hanya menyala saat kedua saklar A dan B berada pada posisi ON.',
        group: 'Logic',
        flow: [
          { id: 'exa-1', type: 'logic-switch', position: { x: 140, y: 120 }, state: { checked: false } },
          { id: 'exa-2', type: 'logic-switch', position: { x: 140, y: 260 }, state: { checked: false } },
          { id: 'exa-3', type: 'logic-and', position: { x: 360, y: 190 }, state: { inputs: {} } },
          { id: 'exa-4', type: 'logic-led', position: { x: 570, y: 190 }, state: {} },
        ],
        connections: [
          { id: 'exac-1', source: { nodeId: 'exa-1', portId: 'port-0' }, target: { nodeId: 'exa-3', portId: 'port-0' } },
          { id: 'exac-2', source: { nodeId: 'exa-2', portId: 'port-0' }, target: { nodeId: 'exa-3', portId: 'port-1' } },
          { id: 'exac-3', source: { nodeId: 'exa-3', portId: 'port-2' }, target: { nodeId: 'exa-4', portId: 'port-0' } },
        ],
        tour: {
          title: 'Example: Gerbang Logika AND',
          language: 'id-ID',
          description: 'Uji kombinasi input A dan B pada gerbang AND.',
          steps: [
            { badge: 'Pasang', action: 'add_node', nodeRef: 'swA', componentId: 'logic-switch', x: 130, y: 120, title: 'Pasang SWITCH A', narration: 'Tambahkan SWITCH A sebagai input pertama.', metaSummary: 'add_node logic-switch' },
            { badge: 'Pasang', action: 'add_node', nodeRef: 'swB', componentId: 'logic-switch', x: 130, y: 260, title: 'Pasang SWITCH B', narration: 'Tambahkan SWITCH B sebagai input kedua.', metaSummary: 'add_node logic-switch' },
            { badge: 'Pasang', action: 'add_node', nodeRef: 'and1', componentId: 'logic-and', x: 360, y: 190, title: 'Pasang Gerbang AND', narration: 'Tambahkan gerbang AND di tengah.', metaSummary: 'add_node logic-and' },
            { badge: 'Pasang', action: 'add_node', nodeRef: 'ld', componentId: 'logic-led', x: 570, y: 190, title: 'Pasang LED', narration: 'Tambahkan LED di kanan.', metaSummary: 'add_node logic-led' },
            { badge: 'Koneksi', action: 'connect', sourceRef: 'swA', sourcePort: 'port-0', targetRef: 'and1', targetPort: 'port-0', title: 'A → AND port-0', narration: 'Sambungkan SWITCH A ke input atas AND.', metaSummary: 'connect swA → and1.port-0' },
            { badge: 'Koneksi', action: 'connect', sourceRef: 'swB', sourcePort: 'port-0', targetRef: 'and1', targetPort: 'port-1', title: 'B → AND port-1', narration: 'Sambungkan SWITCH B ke input bawah AND.', metaSummary: 'connect swB → and1.port-1' },
            { badge: 'Koneksi', action: 'connect', sourceRef: 'and1', sourcePort: 'port-2', targetRef: 'ld', targetPort: 'port-0', title: 'AND → LED', narration: 'Sambungkan output port-2 AND ke LED.', metaSummary: 'connect and1.port-2 → ld' },
            { badge: 'Contoh 1 → Hasil 1', action: 'click_node', nodeRef: 'swA', checked: true, resultRef: 'ld', title: 'Contoh 1: A=1, B=0', narration: 'Contoh 1: nyalakan hanya A. Hasil 1: LED tetap padam.', metaSummary: '1 & 0 = 0' },
            { badge: 'Contoh 2 → Hasil 2', action: 'click_node', nodeRef: 'swB', checked: true, resultRef: 'ld', title: 'Contoh 2: A=1, B=1', narration: 'Contoh 2: nyalakan juga B. Hasil 2: LED menyala merah terang!', metaSummary: '1 & 1 = 1' },
            { badge: 'Contoh 3 → Hasil 3', action: 'click_node', nodeRef: 'swA', checked: false, resultRef: 'ld', title: 'Contoh 3: A=0, B=1', narration: 'Contoh 3: matikan A. Hasil 3: LED kembali padam.', metaSummary: '0 & 1 = 0' },
          ],
        },
      },
      {
        id: 'ex-logic-nand-gate',
        title: 'Gerbang NAND (2 Switch → AND → NOT → LED)',
        description: 'Kombinasi gerbang AND dan NOT: LED hanya mati jika kedua saklar ON.',
        group: 'Logic',
        flow: [
          { id: 'exn-1', type: 'logic-switch', position: { x: 120, y: 120 }, state: { checked: false } },
          { id: 'exn-2', type: 'logic-switch', position: { x: 120, y: 260 }, state: { checked: false } },
          { id: 'exn-3', type: 'logic-and', position: { x: 320, y: 190 }, state: { inputs: {} } },
          { id: 'exn-4', type: 'logic-not', position: { x: 500, y: 190 }, state: {} },
          { id: 'exn-5', type: 'logic-led', position: { x: 680, y: 190 }, state: {} },
        ],
        connections: [
          { id: 'exnc-1', source: { nodeId: 'exn-1', portId: 'port-0' }, target: { nodeId: 'exn-3', portId: 'port-0' } },
          { id: 'exnc-2', source: { nodeId: 'exn-2', portId: 'port-0' }, target: { nodeId: 'exn-3', portId: 'port-1' } },
          { id: 'exnc-3', source: { nodeId: 'exn-3', portId: 'port-2' }, target: { nodeId: 'exn-4', portId: 'port-0' } },
          { id: 'exnc-4', source: { nodeId: 'exn-4', portId: 'port-1' }, target: { nodeId: 'exn-5', portId: 'port-0' } },
        ],
        tour: {
          title: 'Example: Gerbang NAND (AND + NOT)',
          language: 'id-ID',
          description: 'Uji kombinasi A dan B pada rangkaian NAND lengkap.',
          steps: [
            { badge: 'Pasang', action: 'add_node', nodeRef: 'swA', componentId: 'logic-switch', x: 110, y: 120, title: 'Pasang SWITCH A', narration: 'Pasang SWITCH A di kiri atas.', metaSummary: 'add_node logic-switch' },
            { badge: 'Pasang', action: 'add_node', nodeRef: 'swB', componentId: 'logic-switch', x: 110, y: 260, title: 'Pasang SWITCH B', narration: 'Pasang SWITCH B di kiri bawah.', metaSummary: 'add_node logic-switch' },
            { badge: 'Pasang', action: 'add_node', nodeRef: 'and1', componentId: 'logic-and', x: 310, y: 190, title: 'Pasang Gerbang AND', narration: 'Pasang gerbang AND untuk menggabungkan A dan B.', metaSummary: 'add_node logic-and' },
            { badge: 'Pasang', action: 'add_node', nodeRef: 'not1', componentId: 'logic-not', x: 490, y: 190, title: 'Pasang Gerbang NOT', narration: 'Pasang gerbang NOT setelah AND untuk membentuk gerbang NAND.', metaSummary: 'add_node logic-not' },
            { badge: 'Pasang', action: 'add_node', nodeRef: 'ld', componentId: 'logic-led', x: 680, y: 190, title: 'Pasang LED Output', narration: 'Pasang LED di ujung kanan.', metaSummary: 'add_node logic-led' },
            { badge: 'Koneksi', action: 'connect', sourceRef: 'swA', sourcePort: 'port-0', targetRef: 'and1', targetPort: 'port-0', title: 'A → AND port-0', narration: 'Hubungkan SWITCH A ke AND port-0.', metaSummary: 'connect swA → and1.port-0' },
            { badge: 'Koneksi', action: 'connect', sourceRef: 'swB', sourcePort: 'port-0', targetRef: 'and1', targetPort: 'port-1', title: 'B → AND port-1', narration: 'Hubungkan SWITCH B ke AND port-1.', metaSummary: 'connect swB → and1.port-1' },
            { badge: 'Koneksi', action: 'connect', sourceRef: 'and1', sourcePort: 'port-2', targetRef: 'not1', targetPort: 'port-0', title: 'AND → NOT', narration: 'Hubungkan output AND ke input NOT.', metaSummary: 'connect and1.port-2 → not1.port-0' },
            { badge: 'Koneksi', action: 'connect', sourceRef: 'not1', sourcePort: 'port-1', targetRef: 'ld', targetPort: 'port-0', title: 'NOT → LED', narration: 'Hubungkan output NOT ke LED.', metaSummary: 'connect not1.port-1 → ld.port-0' },
            { badge: 'Contoh 1 → Hasil 1', action: 'click_node', nodeRef: 'swA', checked: true, resultRef: 'ld', title: 'Contoh 1: A=1, B=0', narration: 'Contoh 1: hanya A yang ON. AND menghasilkan 0 lalu dibalik NOT menjadi 1. Hasil 1: LED menyala!', metaSummary: 'NAND(1,0)=1' },
            { badge: 'Contoh 2 → Hasil 2', action: 'click_node', nodeRef: 'swB', checked: true, resultRef: 'ld', title: 'Contoh 2: A=1, B=1', narration: 'Contoh 2: nyalakan B juga sehingga A dan B sama-sama ON. AND menghasilkan 1 lalu dibalik NOT menjadi 0. Hasil 2: LED padam!', metaSummary: 'NAND(1,1)=0' },
            { badge: 'Contoh 3 → Hasil 3', action: 'click_node', nodeRef: 'swA', checked: false, resultRef: 'ld', title: 'Contoh 3: A=0, B=1', narration: 'Contoh 3: matikan kembali A. Hasil 3: lampu LED kembali menyala!', metaSummary: 'NAND(0,1)=1' },
          ],
        },
      },
    ],

    findComponentMeta(componentId) {
      for (const grp of mip4U.components || []) {
        const found = (grp.data || []).find((c) => c.id === componentId);
        if (found) return { comp: found, groupName: grp.name };
      }
      return null;
    },

    hasComponentTour(componentId) {
      const meta = this.findComponentMeta(componentId);
      const savedTour = meta?.comp?.savedConfig?.tour || meta?.comp?.tour;
      if (savedTour && Array.isArray(savedTour.steps) && savedTour.steps.length > 0) {
        return true;
      }
      if (this.BUILTIN_TOURS[componentId] && Array.isArray(this.BUILTIN_TOURS[componentId].steps) && this.BUILTIN_TOURS[componentId].steps.length > 0) {
        return true;
      }
      return false;
    },

    getTourForComponent(componentId) {
      const meta = this.findComponentMeta(componentId);
      const savedTour = meta?.comp?.savedConfig?.tour || meta?.comp?.tour;
      if (savedTour && Array.isArray(savedTour.steps) && savedTour.steps.length > 0) {
        return JSON.parse(JSON.stringify(savedTour));
      }
      if (this.BUILTIN_TOURS[componentId]) {
        return JSON.parse(JSON.stringify(this.BUILTIN_TOURS[componentId]));
      }
      return null;
    },

    buildAutoDraftTourForComponent(componentId) {
      const meta = this.findComponentMeta(componentId);
      if (!meta) return null;

      // Auto-generate live interactive tour (connect + execute + result) for any custom / AI / Marketplace component
      const comp = meta.comp;
      let cfg = comp.savedConfig;
      if (!cfg && typeof comp.init === 'function') {
        try {
          cfg = comp.init({ theme: mip4U.theme || { set: 'sky' }, createUUID: () => 't', emit: () => {}, global: {} });
        } catch (e) { cfg = {}; }
      }
      const ports = cfg?.ports || [];
      const inPort = ports.find((p) => p.type === 'in');
      const outPort = ports.find((p) => p.type === 'out');
      const inPortsCount = ports.filter((p) => p.type === 'in').length;
      const outPortsCount = ports.filter((p) => p.type === 'out').length;
      const stateKeys = Object.keys(cfg?.state || {});
      const steps = [
        {
          badge: 'Pasang',
          action: 'add_node', nodeRef: 'c1', componentId: comp.id, x: 320, y: 180,
          title: `Tambahkan ${comp.name}`,
          narration: `Ini adalah komponen ${comp.name} dari grup ${meta.groupName} (${inPortsCount} input, ${outPortsCount} output).${stateKeys.length ? ` State yang tersedia: ${stateKeys.slice(0, 4).join(', ')}.` : ''}`,
          metaSummary: `add_node ${comp.id}`,
        },
      ];
      if (inPort) {
        steps.push({
          badge: 'Pasang',
          action: 'add_node', nodeRef: 'src1', componentId: 'text-input-component', x: 90, y: 180,
          title: 'Tambah Sumber Input',
          narration: 'Kita pasangkan Text Input di sebelah kiri untuk mengirim contoh data.',
          metaSummary: 'add_node text-input-component',
        });
        steps.push({
          badge: 'Koneksi',
          action: 'connect', sourceRef: 'src1', sourcePort: 'port-1', targetRef: 'c1', targetPort: inPort.portId || 'port-0',
          title: 'Sambungkan Input',
          narration: `Hubungkan output Text Input ke port input ${comp.name}.`,
          metaSummary: 'connect src1 → c1',
        });
      }
      if (outPort) {
        steps.push({
          badge: 'Pasang',
          action: 'add_node', nodeRef: 'dbg1', componentId: 'debug-component', x: 580, y: 180,
          title: 'Tambah Debug Output',
          narration: 'Tambahkan Debug di sebelah kanan untuk menampilkan hasil eksekusi.',
          metaSummary: 'add_node debug-component',
        });
        steps.push({
          badge: 'Koneksi',
          action: 'connect', sourceRef: 'c1', sourcePort: outPort.portId || 'port-0', targetRef: 'dbg1', targetPort: 'port-0',
          title: 'Sambungkan ke Debug',
          narration: `Hubungkan output ${comp.name} ke Debug.`,
          metaSummary: 'connect c1 → dbg1',
        });
      }
      if (inPort) {
        steps.push({
          badge: 'Contoh 1 → Hasil 1',
          action: 'set_value', nodeRef: 'src1', value: 'Contoh 1', resultRef: outPort ? 'dbg1' : 'c1',
          title: 'Contoh 1: Kirim "Contoh 1"',
          narration: 'Contoh 1: kirim teks "Contoh 1" untuk menguji respon pertama komponen.',
          metaSummary: 'send "Contoh 1"',
        });
        steps.push({
          badge: 'Contoh 2 → Hasil 2',
          action: 'set_value', nodeRef: 'src1', value: 'Contoh 2', resultRef: outPort ? 'dbg1' : 'c1',
          title: 'Contoh 2: Kirim "Contoh 2"',
          narration: 'Contoh 2: kirim teks "Contoh 2" dan amati perubahan hasilnya.',
          metaSummary: 'send "Contoh 2"',
        });
      } else {
        steps.push({
          badge: 'Contoh 1 → Hasil 1',
          action: 'click_node', nodeRef: 'c1', resultRef: outPort ? 'dbg1' : 'c1',
          title: `Contoh 1: Eksekusi ${comp.name}`,
          narration: `Contoh 1: klik / eksekusi ${comp.name} untuk melihat hasilnya mengalir.`,
          metaSummary: `execute ${comp.id}`,
        });
      }
      return {
        title: `Panduan: ${comp.name}`,
        language: 'id-ID',
        description: `Panduan interaktif otomatis untuk komponen ${comp.name}.`,
        steps,
      };
    },

    buildTourFromExample(ex) {
      if (!ex) return null;
      if (ex.tour && Array.isArray(ex.tour.steps) && ex.tour.steps.length > 0) {
        return JSON.parse(JSON.stringify(ex.tour));
      }
      const nodes = Array.isArray(ex.flow) ? ex.flow : [];
      const conns = Array.isArray(ex.connections) ? ex.connections : [];
      const steps = [];
      const idToRef = {};
      let firstResultRef = null;
      nodes.forEach((n, idx) => {
        const ref = `exn${idx + 1}`;
        idToRef[n.id] = ref;
        if (n.type === 'debug-component' || n.type === 'logic-led') firstResultRef = ref;
        const meta = this.findComponentMeta(n.type);
        const label = meta?.comp?.name || n.type;
        steps.push({
          badge: 'Pasang',
          action: 'add_node',
          nodeRef: ref,
          componentId: n.type,
          x: Math.round(n.position?.x || 120 + idx * 180),
          y: Math.round(n.position?.y || 180),
          title: `Tambah ${label}`,
          narration: `Langkah ${idx + 1}: tambahkan komponen ${label} ke rangkaian contoh "${ex.title || 'Example'}".`,
          metaSummary: `add_node ${n.type}`,
        });
      });
      conns.forEach((c, idx) => {
        const sRef = idToRef[c.source?.nodeId];
        const tRef = idToRef[c.target?.nodeId];
        if (!sRef || !tRef) return;
        steps.push({
          badge: 'Koneksi',
          action: 'connect',
          sourceRef: sRef,
          sourcePort: c.source.portId || 'port-0',
          targetRef: tRef,
          targetPort: c.target.portId || 'port-0',
          title: `Hubungkan Koneksi #${idx + 1}`,
          narration: `Sambungkan ${c.source.portId || 'port-0'} dari node ${sRef} ke ${c.target.portId || 'port-0'} node ${tRef}.`,
          metaSummary: `connect ${sRef}.${c.source.portId} → ${tRef}.${c.target.portId}`,
        });
      });
      // Automatically add live Contoh 1 -> Hasil 1, Contoh 2 -> Hasil 2 execution steps
      let exCounter = 1;
      nodes.forEach((n) => {
        const ref = idToRef[n.id];
        if (n.type === 'text-input-component') {
          steps.push({
            badge: `Contoh ${exCounter} → Hasil ${exCounter}`,
            action: 'set_value',
            nodeRef: ref,
            value: `Tes Data ${exCounter}`,
            resultRef: firstResultRef,
            title: `Contoh ${exCounter}: Isi "Tes Data ${exCounter}"`,
            narration: `Contoh ${exCounter}: isi input dengan "Tes Data ${exCounter}" dan lihat hasilnya langsung mengalir!`,
            metaSummary: `set_value ${ref}`,
          });
          exCounter++;
        } else if (n.type === 'logic-switch') {
          steps.push({
            badge: `Contoh ${exCounter} → Hasil ${exCounter}`,
            action: 'click_node',
            nodeRef: ref,
            checked: true,
            resultRef: firstResultRef,
            title: `Contoh ${exCounter}: Aktifkan Saklar`,
            narration: `Contoh ${exCounter}: ubah saklar ke posisi ON dan amati perubahan outputnya.`,
            metaSummary: `toggle ${ref}=ON`,
          });
          exCounter++;
        } else if (n.type === 'button-component') {
          steps.push({
            badge: `Contoh ${exCounter} → Hasil ${exCounter}`,
            action: 'click_node',
            nodeRef: ref,
            resultRef: firstResultRef,
            title: `Contoh ${exCounter}: Klik Button`,
            narration: `Contoh ${exCounter}: klik tombol pemicu untuk menjalankan aliran data!`,
            metaSummary: `click ${ref}`,
          });
          exCounter++;
        }
      });
      if (steps.length === 0) return null;
      return {
        title: `Example: ${ex.title || 'Demo Flow'}`,
        language: 'id-ID',
        description: ex.description || 'Tour otomatis dari example.',
        steps,
      };
    },

    playComponentTour(componentId) {
      const tour = this.getTourForComponent(componentId);
      if (!tour) {
        this.toast('Tour untuk komponen ini belum tersedia.', 'error');
        return;
      }
      // Close mobile sidebar drawer if open so user immediately sees live demo canvas
      if (window.innerWidth < 768) {
        const sb = document.getElementById('sidebar-container');
        if (sb && !sb.classList.contains('collapsed') && mip4U.global.toggleSidebar) {
          mip4U.global.toggleSidebar();
        }
      }
      this.playTour(tour);
    },

    playExampleTour(exampleId) {
      const ex = (mip4U.examples || []).find((e) => e.id === exampleId);
      const tour = this.buildTourFromExample(ex);
      if (!tour) {
        this.toast('Example tidak memiliki node untuk diputar sebagai tour.', 'error');
        return;
      }
      document.getElementById('manager-modal')?.classList.add('hidden');
      this.playTour(tour);
    },

    seedBuiltinExamplesAndTours(mip) {
      // Attach official tours directly onto every built-in component object
      (mip.components || []).forEach((grp) => {
        (grp.data || []).forEach((comp) => {
          if (this.BUILTIN_TOURS[comp.id] && !comp.tour) {
            comp.tour = JSON.parse(JSON.stringify(this.BUILTIN_TOURS[comp.id]));
          }
        });
      });

      // Seed built-in showcase examples if not already present (preserving any user examples)
      if (!Array.isArray(mip.examples)) mip.examples = [];
      this.BUILTIN_EXAMPLES.forEach((ex) => {
        if (!mip.examples.some((e) => e.id === ex.id)) {
          mip.examples.push(JSON.parse(JSON.stringify(ex)));
        }
      });

      // Ensure every existing example (including Ultimate Pokedex Flow or user examples) has a tour
      mip.examples.forEach((ex) => {
        if (!ex.tour || !Array.isArray(ex.tour.steps) || ex.tour.steps.length === 0) {
          ex.tour = this.buildTourFromExample(ex);
        }
      });
    },

    applyComponentUpdateToAllTabs(compId) {
      if (!compId || !window.mip4U || !Array.isArray(mip4U.data)) return 0;
      let updatedCount = 0;

      mip4U.data.forEach((tabData) => {
        const tabEl = document.getElementById(`tab-${tabData.id}`);
        const editorEl = tabEl?.querySelector('.flow-editor');
        const wrapper = editorEl?.querySelector('#flow-canvas-wrapper');
        if (!editorEl || !tabData?.fill?.data) return;

        const matchingNodes = tabData.fill.data.filter((n) => n.type === compId);
        if (matchingNodes.length === 0) return;

        // Gather all valid portIds from the newly saved component definition
        const meta = this.findComponentMeta(compId);
        let newPorts = null;
        if (meta?.comp) {
          let cfg = meta.comp.savedConfig;
          if (!cfg && typeof meta.comp.init === 'function') {
            try { cfg = meta.comp.init({ theme: mip4U.theme || { set: 'sky' }, createUUID: () => 't', emit: () => {}, global: {} }); } catch (e) {}
          }
          if (Array.isArray(cfg?.ports)) {
            newPorts = new Set(cfg.ports.map((p, i) => p.portId || `port-${i}`));
          }
        }

        const touchedNodeIds = new Set();
        matchingNodes.forEach((nodeModel) => {
          touchedNodeIds.add(nodeModel.id);
          const oldEl = tabEl.querySelector(`[id="${nodeModel.id}"]`) || document.getElementById(nodeModel.id);
          const posX = oldEl ? parseFloat(oldEl.style.left || nodeModel.position?.x || 0) : (nodeModel.position?.x || 0);
          const posY = oldEl ? parseFloat(oldEl.style.top || nodeModel.position?.y || 0) : (nodeModel.position?.y || 0);
          nodeModel.position = { x: posX, y: posY };

          const liveScope = mip4U.global[nodeModel.id];
          let preservedState = {};
          try {
            preservedState = JSON.parse(JSON.stringify(liveScope?.state || nodeModel.state || {}));
          } catch (e) {
            preservedState = nodeModel.state || {};
          }
          nodeModel.state = preservedState;

          // Remove old DOM element cleanly (keep connections in model!)
          if (oldEl) oldEl.remove();

          // Re-render node with updated component definition + preserved position/state
          const stub = {
            id: nodeModel.id,
            componentId: compId,
            type: compId,
            state: preservedState,
          };
          if (mip4U.global.addNodeToFlow) {
            mip4U.global.addNodeToFlow(stub, posX, posY, editorEl, true);
            updatedCount++;
          }
        });

        // Redraw every connection attached to touched nodes (pruning only genuinely removed ports)
        if (wrapper && Array.isArray(tabData.fill.connections)) {
          tabData.fill.connections = tabData.fill.connections.filter((conn) => {
            if (touchedNodeIds.has(conn.source.nodeId) && newPorts && !newPorts.has(conn.source.portId)) {
              wrapper.querySelector(`[data-conn-id="${conn.id}"]`)?.remove();
              return false;
            }
            if (touchedNodeIds.has(conn.target.nodeId) && newPorts && !newPorts.has(conn.target.portId)) {
              wrapper.querySelector(`[data-conn-id="${conn.id}"]`)?.remove();
              return false;
            }
            return true;
          });

          tabData.fill.connections.forEach((conn) => {
            if (touchedNodeIds.has(conn.source.nodeId) || touchedNodeIds.has(conn.target.nodeId)) {
              // Remove old SVG line so drawConnectionGlobal paints fresh aligned path
              wrapper.querySelectorAll(`[data-conn-id="${conn.id}"], #conn-${conn.id}`).forEach((el) => el.remove());
              try {
                if (mip4U.global.drawConnectionGlobal) {
                  mip4U.global.drawConnectionGlobal(conn, wrapper);
                }
              } catch (e) {}
            }
          });
        }
      });

      if (window.mip4U?.global?.markMinimapDirty) window.mip4U.global.markMinimapDirty();
      return updatedCount;
    },

    injectSidebarTourButtons(mip) {
      let isAttaching = false;
      const attachButtons = () => {
        if (isAttaching) return;
        isAttaching = true;
        try {
          document.querySelectorAll('#components-wrapper .mipflow-component').forEach((card) => {
            const compId = card.dataset.componentId;
            if (!compId) return;
            // Clean old actions container so re-renders stay accurate when a tour is added/removed
            card.querySelector('.qs-comp-actions')?.remove();
            card.querySelector('.qs-comp-tour-btn')?.remove();

            const meta = QulasExt.findComponentMeta(compId);
            const groupName = meta?.groupName || 'Custom';
            const hasTour = QulasExt.hasComponentTour(compId);

            const actions = document.createElement('div');
            actions.className = 'qs-comp-actions';

            // Optional Tour button: prominently displayed whenever the component has a saved/built-in tour
            if (hasTour) {
              const tourBtn = document.createElement('button');
              tourBtn.type = 'button';
              tourBtn.className = 'qs-comp-tour-btn';
              tourBtn.title = 'Putar Tour Interaktif TTS';
              tourBtn.setAttribute('aria-label', `Putar Tour ${meta?.comp?.name || compId}`);
              tourBtn.innerHTML = `<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" style="margin-left:1px"><path d="M7 4.5v15l12.5-7.5L7 4.5z"/></svg>`;
              tourBtn.addEventListener('click', (ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                QulasExt.playComponentTour(compId);
              });
              actions.appendChild(tourBtn);
            }

            // Edit Component button directly in sidebar
            const editBtn = document.createElement('button');
            editBtn.type = 'button';
            editBtn.className = 'qs-comp-edit-btn';
            editBtn.title = `Edit Komponen "${meta?.comp?.name || compId}"`;
            editBtn.setAttribute('aria-label', 'Edit Komponen');
            editBtn.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>`;
            editBtn.addEventListener('click', (ev) => {
              ev.preventDefault();
              ev.stopPropagation();
              if (mip4U.global.loadComponentForEdit) {
                mip4U.global.loadComponentForEdit(groupName, compId);
              }
            });
            actions.appendChild(editBtn);

            card.appendChild(actions);
          });
        } finally {
          isAttaching = false;
        }
      };

      const origRefresh = mip.global.refreshSidebar;
      if (typeof origRefresh === 'function' && !origRefresh._qsTourHooked) {
        const wrapped = function () {
          const res = origRefresh.apply(this, arguments);
          attachButtons();
          return res;
        };
        wrapped._qsTourHooked = true;
        mip.global.refreshSidebar = wrapped;
      }

      // Safety observer in case #components-wrapper is replaced directly without calling refreshSidebar
      const wrapper = document.getElementById('components-wrapper');
      if (wrapper && !wrapper._qsTourObserved) {
        wrapper._qsTourObserved = true;
        const obs = new MutationObserver((mutations) => {
          if (isAttaching) return;
          const touchedCard = mutations.some((m) =>
            Array.from(m.addedNodes).some((n) => n.nodeType === 1 && (n.matches?.('.mipflow-component') || n.querySelector?.('.mipflow-component')))
          );
          if (touchedCard) attachButtons();
        });
        obs.observe(wrapper, { childList: true, subtree: true });
      }
      attachButtons();
    },

    injectManagerTourButtons(mip) {
      // Enhance Library Manager rows (Examples always have tour; Components ONLY if they actually have a tour!)
      const patchManagerRows = () => {
        const modal = document.getElementById('manager-modal');
        if (!modal || modal.classList.contains('hidden')) return;
        modal.querySelectorAll('button[onclick*="loadExample("]').forEach((loadBtn) => {
          if (loadBtn.parentNode?.querySelector('.qs-mgr-tour-btn')) return;
          const m = (loadBtn.getAttribute('onclick') || '').match(/loadExample\(['"]([^'"]+)['"]\)/);
          if (!m) return;
          const tourBtn = document.createElement('button');
          tourBtn.type = 'button';
          tourBtn.className = 'qs-mgr-tour-btn';
          tourBtn.textContent = '▶ Tour';
          tourBtn.title = 'Putar Tour Interaktif TTS';
          tourBtn.onclick = (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            QulasExt.playExampleTour(m[1]);
          };
          loadBtn.parentNode.insertBefore(tourBtn, loadBtn);
        });
        modal.querySelectorAll('button[onclick*="mgrEditItem("]').forEach((editBtn) => {
          if (editBtn.parentNode?.querySelector('.qs-mgr-tour-btn')) return;
          const m = (editBtn.getAttribute('onclick') || '').match(/mgrEditItem\(['"]([^'"]+)['"],\s*['"]([^'"]+)['"],\s*['"]([^'"]+)['"]\)/);
          if (!m || m[3] === 'plugin') return;
          if (!QulasExt.hasComponentTour(m[2])) return;
          const tourBtn = document.createElement('button');
          tourBtn.type = 'button';
          tourBtn.className = 'qs-mgr-tour-btn';
          tourBtn.textContent = '▶ Tour';
          tourBtn.title = 'Putar Tour Panduan TTS Komponen';
          tourBtn.onclick = (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            document.getElementById('manager-modal')?.classList.add('hidden');
            QulasExt.playComponentTour(m[2]);
          };
          editBtn.parentNode.insertBefore(tourBtn, editBtn);
        });
      };

      const mgrModal = document.getElementById('manager-modal');
      if (mgrModal && !mgrModal._qsTourObserved) {
        mgrModal._qsTourObserved = true;
        const obs = new MutationObserver(() => patchManagerRows());
        obs.observe(mgrModal, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
      }
      patchManagerRows();
    },

    // --- BRIDGE API FOR REACT SHELL (AUTH & MARKETPLACE) ---
    listExportableComponents() {
      const dummyMip = { theme: mip4U.theme || { set: 'sky' }, createUUID: () => 't', emit: () => {}, global: {} };
      const out = [];
      (mip4U.components || []).forEach((grp) => {
        (grp.data || []).forEach((c) => {
          let cfg = c.savedConfig;
          if (!cfg && typeof c.init === 'function') {
            try { cfg = c.init(dummyMip); } catch (e) { cfg = {}; }
          }
          const scriptStr = {};
          if (cfg?.script && typeof cfg.script === 'object') {
            Object.keys(cfg.script).forEach((k) => {
              scriptStr[k] = typeof cfg.script[k] === 'function' ? cfg.script[k].toString() : String(cfg.script[k]);
            });
          }
          out.push({
            id: c.id,
            name: c.name,
            group: grp.name,
            isSystem: Boolean(c.isSystem),
            icon: QulasExt.normalizeSvgTo24(c.icon || '').svg,
            template: cfg?.template || '',
            style: cfg?.style || '',
            ports: (cfg?.ports || []).map((p, i) => ({
              x: Math.round(Number(p.x) || 0),
              y: Math.round(Number(p.y) || 0),
              type: p.type || 'in',
              portId: p.portId || `port-${i}`,
              ...(typeof p.label === 'string' && p.label.trim() ? { label: p.label.trim().toUpperCase() } : {}),
              ...(typeof p.description === 'string' && p.description.trim() ? { description: p.description.trim() } : {}),
              className: p.className || 'bg-sky-500',
            })),
            state: cfg?.state || {},
            script: scriptStr,
            tour: cfg?.tour || c.tour || null,
          });
        });
      });
      return out;
    },

    exportCurrentFlow(includeComponents = false) {
      const activeTabEl = document.querySelector('.tab-content:not(.hidden)');
      const activeTabId = activeTabEl?.getAttribute('data-content');
      const tab = (mip4U.data || []).find((d) => d.id === activeTabId) || mip4U.data?.[0];
      if (!tab) return { flow: [], components: [], nodeCount: 0, componentCount: 0, hasTour: false };

      const flowClone = JSON.parse(JSON.stringify([tab]));
      const usedTypes = new Set((tab.fill?.data || []).map((n) => n.type));
      const usedComponents = includeComponents
        ? this.listExportableComponents().filter((c) => usedTypes.has(c.id))
        : [];
      const hasTour = Boolean(tab.tour?.steps?.length) || usedComponents.some((c) => Boolean(c.tour?.steps?.length));

      return {
        title: tab.title || 'My Flow',
        flow: flowClone,
        components: usedComponents,
        nodeCount: (tab.fill?.data || []).length,
        componentCount: usedComponents.length,
        hasTour,
        tour: tab.tour || null,
      };
    },

    installMarketplacePayload(item) {
      if (!item || !item.payload) return;
      const p = item.payload;

      if (item.itemType === 'component' && p.component) {
        this.registerSerializedComponent(p.component, 'Marketplace');
        this.toast(`Komponen "${item.title}" ditambahkan ke grup Marketplace.`, 'success');
      } else if (item.itemType === 'bundle' && Array.isArray(p.components)) {
        const grpName = `Bundle: ${item.title}`;
        p.components.forEach((c) => this.registerSerializedComponent(c, grpName));
        this.toast(`${p.components.length} komponen dari bundle "${item.title}" berhasil dipasang!`, 'success');
      } else if ((item.itemType === 'flow' || item.itemType === 'flow_bundle') && Array.isArray(p.flow)) {
        if (item.itemType === 'flow_bundle' && Array.isArray(p.components)) {
          p.components.forEach((c) => this.registerSerializedComponent(c, `Bundle: ${item.title}`));
        }
        p.flow.forEach((tab) => {
          const newTabId = mip4U.createUUID();
          const newTab = JSON.parse(JSON.stringify(tab));
          newTab.id = newTabId;
          newTab.title = tab.title || item.title;
          const tabContents = document.getElementById('tab-contents');
          const flowPlugin = mip4U.plugins.data.find((plg) => plg.name === 'flowEditor');
          if (tabContents && flowPlugin) {
            const div = document.createElement('div');
            div.id = `tab-${newTabId}`;
            div.className = 'tab-content hidden h-full';
            div.setAttribute('data-content', newTabId);
            div.innerHTML = mip4U.callPlugin(flowPlugin);
            tabContents.appendChild(div);
          }
          mip4U.data.push(newTab);
          if (mip4U.global.renderTabs) mip4U.global.renderTabs();
          const btn = document.querySelector(`[data-tab="${newTabId}"] button`);
          if (btn && mip4U.global.tabClick) mip4U.global.tabClick(null, btn);
        });
        this.toast(`Flow "${item.title}" berhasil dipasang ke tab baru!`, 'success');
      } else if (item.itemType === 'theme' && p.theme) {
        this.saveCustomTheme(p.theme);
        this.applyThemePreset(p.theme.id, false);
        this.toast(`Tema "${item.title}" berhasil dipasang dan langsung diterapkan!`, 'success');
      } else if (item.itemType === 'plugin' && p.plugin) {
        this.registerSerializedPlugin(p.plugin, false);
        this.toast(`Plugin "${item.title}" berhasil dipasang ke Library Manager!`, 'success');
      }
      this.scheduleAutoSave();
    },

    // --- COMFORTABLE EYE-PLEASING THEME PRESETS & THEME STUDIO ---
    THEME_PRESETS: [
      {
        id: 'calm-slate',
        name: 'Calm Slate',
        description: 'Netral lembut, minim silau untuk kerja lama',
        light: {
          '--qs-bg': '#f2f4f7',
          '--qs-surface': '#fbfcfd',
          '--qs-surface-2': '#e7ebf0',
          '--qs-border': '#dde3ea',
          '--qs-border-strong': '#c5ced9',
          '--qs-text': '#1f2937',
          '--qs-text-soft': '#4b5563',
          '--qs-muted': '#6b7280',
          '--qs-accent': '#2f6f9f',
          '--qs-accent-hover': '#245a82',
          '--qs-accent-soft': 'rgba(47, 111, 159, 0.12)',
          '--qs-dot': 'rgba(100, 116, 139, 0.22)',
        },
        dark: {
          '--qs-bg': '#141921',
          '--qs-surface': '#1b222c',
          '--qs-surface-2': '#242d3a',
          '--qs-border': '#293342',
          '--qs-border-strong': '#38465a',
          '--qs-text': '#e5eaf1',
          '--qs-text-soft': '#b6c2d2',
          '--qs-muted': '#8a99ad',
          '--qs-accent': '#68a8d8',
          '--qs-accent-hover': '#4f92c6',
          '--qs-accent-soft': 'rgba(104, 168, 216, 0.16)',
          '--qs-dot': 'rgba(148, 163, 184, 0.16)',
        },
      },
      {
        id: 'warm-paper',
        name: 'Warm Paper',
        description: 'Nuansa kertas hangat yang ramah di mata',
        light: {
          '--qs-bg': '#f4efe6',
          '--qs-surface': '#fbf8f2',
          '--qs-surface-2': '#ebe4d6',
          '--qs-border': '#dfd6c5',
          '--qs-border-strong': '#c9beaa',
          '--qs-text': '#2f2923',
          '--qs-text-soft': '#574e45',
          '--qs-muted': '#7a6f63',
          '--qs-accent': '#b06d3b',
          '--qs-accent-hover': '#93572c',
          '--qs-accent-soft': 'rgba(176, 109, 59, 0.13)',
          '--qs-dot': 'rgba(122, 111, 99, 0.22)',
        },
        dark: {
          '--qs-bg': '#1c1815',
          '--qs-surface': '#25201c',
          '--qs-surface-2': '#302924',
          '--qs-border': '#383029',
          '--qs-border-strong': '#4b4037',
          '--qs-text': '#efe7dc',
          '--qs-text-soft': '#c6b9a8',
          '--qs-muted': '#968776',
          '--qs-accent': '#d99660',
          '--qs-accent-hover': '#c47e49',
          '--qs-accent-soft': 'rgba(217, 150, 96, 0.17)',
          '--qs-dot': 'rgba(198, 185, 168, 0.14)',
        },
      },
      {
        id: 'forest-calm',
        name: 'Forest Calm',
        description: 'Hijau sage redup yang menenangkan fokus',
        light: {
          '--qs-bg': '#edf2ee',
          '--qs-surface': '#f8faf8',
          '--qs-surface-2': '#e0e8e2',
          '--qs-border': '#d2ddd4',
          '--qs-border-strong': '#b8c9bc',
          '--qs-text': '#1f2d24',
          '--qs-text-soft': '#43584a',
          '--qs-muted': '#637a6a',
          '--qs-accent': '#3d7a5e',
          '--qs-accent-hover': '#2f624b',
          '--qs-accent-soft': 'rgba(61, 122, 94, 0.13)',
          '--qs-dot': 'rgba(67, 88, 74, 0.22)',
        },
        dark: {
          '--qs-bg': '#131b17',
          '--qs-surface': '#1a251f',
          '--qs-surface-2': '#223129',
          '--qs-border': '#283930',
          '--qs-border-strong': '#364d41',
          '--qs-text': '#e2ece6',
          '--qs-text-soft': '#b2c8ba',
          '--qs-muted': '#819b8b',
          '--qs-accent': '#6fb894',
          '--qs-accent-hover': '#58a37e',
          '--qs-accent-soft': 'rgba(111, 184, 148, 0.16)',
          '--qs-dot': 'rgba(130, 165, 145, 0.15)',
        },
      },
      {
        id: 'ocean-dusk',
        name: 'Ocean Dusk',
        description: 'Biru senja sejuk dengan kontras halus',
        light: {
          '--qs-bg': '#eef3f7',
          '--qs-surface': '#f7fafc',
          '--qs-surface-2': '#e1eaf1',
          '--qs-border': '#d2dfe8',
          '--qs-border-strong': '#b7cad8',
          '--qs-text': '#1b2c38',
          '--qs-text-soft': '#41596a',
          '--qs-muted': '#627c8f',
          '--qs-accent': '#287a8c',
          '--qs-accent-hover': '#1f6271',
          '--qs-accent-soft': 'rgba(40, 122, 140, 0.13)',
          '--qs-dot': 'rgba(65, 89, 106, 0.2)',
        },
        dark: {
          '--qs-bg': '#101a21',
          '--qs-surface': '#16242e',
          '--qs-surface-2': '#1e303d',
          '--qs-border': '#253947',
          '--qs-border-strong': '#334d5f',
          '--qs-text': '#e2edf4',
          '--qs-text-soft': '#b1c6d4',
          '--qs-muted': '#7e99ab',
          '--qs-accent': '#62b8c9',
          '--qs-accent-hover': '#4ca2b3',
          '--qs-accent-soft': 'rgba(98, 184, 201, 0.16)',
          '--qs-dot': 'rgba(126, 153, 171, 0.16)',
        },
      },
    ],

    getCustomThemes() {
      try {
        const raw = localStorage.getItem('qulas_custom_themes_v1');
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
      } catch (e) {
        return [];
      }
    },

    saveCustomThemesList(list) {
      try {
        localStorage.setItem('qulas_custom_themes_v1', JSON.stringify(list || []));
      } catch (e) {}
    },

    saveCustomTheme(themeObj) {
      if (!themeObj || !themeObj.id || !themeObj.name) return;
      const list = this.getCustomThemes();
      const idx = list.findIndex((t) => t.id === themeObj.id);
      if (idx >= 0) list[idx] = themeObj;
      else list.push(themeObj);
      this.saveCustomThemesList(list);
    },

    deleteCustomTheme(themeId) {
      const list = this.getCustomThemes().filter((t) => t.id !== themeId);
      this.saveCustomThemesList(list);
      if (this.getActiveThemePresetId() === themeId) {
        this.applyThemePreset('calm-slate', false);
      }
    },

    getAllThemes() {
      return [...this.THEME_PRESETS, ...this.getCustomThemes()];
    },

    getActiveThemePresetId() {
      try {
        return localStorage.getItem('qulas_theme_preset_v1') || 'calm-slate';
      } catch (e) {
        return 'calm-slate';
      }
    },

    applyThemePreset(themeId, silent = false) {
      const all = this.getAllThemes();
      const preset = all.find((t) => t.id === themeId) || this.THEME_PRESETS[0];
      if (!preset) return;
      try {
        localStorage.setItem('qulas_theme_preset_v1', preset.id);
      } catch (e) {}
      const styleId = 'qs-dynamic-theme-vars';
      let styleEl = document.getElementById(styleId);
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = styleId;
        document.head.appendChild(styleEl);
      }
      const lightDecls = Object.entries(preset.light || {}).map(([k, v]) => `  ${k}: ${v};`).join('\n');
      const darkDecls = Object.entries(preset.dark || {}).map(([k, v]) => `  ${k}: ${v};`).join('\n');
      styleEl.textContent = `:root {\n${lightDecls}\n}\nhtml.dark {\n${darkDecls}\n}`;
      if (window.mip4U?.global?.markMinimapDirty) window.mip4U.global.markMinimapDirty();
      if (!silent) this.toast(`Tema "${preset.name}" diterapkan.`, 'success');
    },

    openThemeModal() {
      let modal = document.getElementById('qs-theme-modal');
      if (!modal) {
        modal = document.createElement('div');
        modal.id = 'qs-theme-modal';
        modal.className = 'qs-modal-backdrop';
        modal.addEventListener('click', (e) => { if (e.target === modal) modal.classList.add('hidden'); });
        document.body.appendChild(modal);
      }

      const render = () => {
        const activeId = this.getActiveThemePresetId();
        const isDark = document.documentElement.classList.contains('dark');
        const themes = this.getAllThemes();
        const customIds = new Set(this.getCustomThemes().map((t) => t.id));
        const activeTheme = themes.find((t) => t.id === activeId) || themes[0];

        modal.innerHTML = `
          <div class="qs-theme-dialog" role="dialog" aria-label="Theme Studio">
            <div class="qs-theme-head">
              <div>
                <h3>Tema &amp; Kenyamanan Mata</h3>
                <p>Pilih palet yang lembut di mata, ganti mode terang/gelap, atau buat tema kustom untuk dibagikan/dijual di Marketplace.</p>
              </div>
              <button type="button" class="qs-icon-close" id="qs-theme-close" aria-label="Tutup">&times;</button>
            </div>
            <div class="qs-theme-body">
              <div class="qs-theme-mode-row">
                <span class="qs-field-label">Mode Aktif</span>
                <div class="qs-seg-btns">
                  <button type="button" id="qs-theme-mode-light" class="${!isDark ? 'active' : ''}">Terang</button>
                  <button type="button" id="qs-theme-mode-dark" class="${isDark ? 'active' : ''}">Gelap</button>
                </div>
              </div>
              <div class="qs-theme-grid">
                ${themes.map((t) => {
                  const sel = t.id === activeId;
                  const swatches = [t.light?.['--qs-bg'], t.light?.['--qs-surface'], t.dark?.['--qs-bg'], t.dark?.['--qs-surface'], t.dark?.['--qs-accent']];
                  return `
                    <div class="qs-theme-card ${sel ? 'selected' : ''}" data-theme-id="${this.escapeHtml(t.id)}">
                      <div class="qs-theme-card-top">
                        <strong>${this.escapeHtml(t.name)}</strong>
                        ${sel ? '<span class="qs-theme-active-tag">Aktif</span>' : ''}
                      </div>
                      <p>${this.escapeHtml(t.description || 'Tema kustom')}</p>
                      <div class="qs-theme-swatches">
                        ${swatches.map((s) => `<span style="background:${this.escapeHtml(s || '#888')}"></span>`).join('')}
                      </div>
                      <div class="qs-theme-card-actions">
                        <button type="button" class="qs-btn-xs qs-btn-xs-primary" data-apply-theme="${this.escapeHtml(t.id)}">${sel ? 'Dipakai' : 'Terapkan'}</button>
                        ${customIds.has(t.id) ? `<button type="button" class="qs-btn-xs qs-btn-xs-danger" data-del-theme="${this.escapeHtml(t.id)}">Hapus</button>` : ''}
                      </div>
                    </div>
                  `;
                }).join('')}
              </div>

              <div class="qs-theme-creator">
                <h4>Buat / Simpan Tema Kustom</h4>
                <div class="qs-theme-form-grid">
                  <label>Nama Tema
                    <input type="text" id="qs-tc-name" placeholder="Contoh: Midnight Sage" value="${this.escapeHtml(customIds.has(activeTheme.id) ? activeTheme.name : '')}" />
                  </label>
                  <label>Deskripsi Singkat
                    <input type="text" id="qs-tc-desc" placeholder="Nyaman untuk coding malam" value="${this.escapeHtml(customIds.has(activeTheme.id) ? (activeTheme.description || '') : '')}" />
                  </label>
                </div>
                <div class="qs-theme-pickers">
                  <div class="qs-picker-col">
                    <span class="qs-field-label">Mode Terang</span>
                    <label><span>Background</span><input type="color" id="qs-tc-l-bg" value="${activeTheme.light?.['--qs-bg'] || '#f2f4f7'}" /></label>
                    <label><span>Panel/Surface</span><input type="color" id="qs-tc-l-surf" value="${activeTheme.light?.['--qs-surface'] || '#fbfcfd'}" /></label>
                    <label><span>Aksen</span><input type="color" id="qs-tc-l-acc" value="${activeTheme.light?.['--qs-accent'] || '#2f6f9f'}" /></label>
                  </div>
                  <div class="qs-picker-col">
                    <span class="qs-field-label">Mode Gelap</span>
                    <label><span>Background</span><input type="color" id="qs-tc-d-bg" value="${activeTheme.dark?.['--qs-bg'] || '#141921'}" /></label>
                    <label><span>Panel/Surface</span><input type="color" id="qs-tc-d-surf" value="${activeTheme.dark?.['--qs-surface'] || '#1b222c'}" /></label>
                    <label><span>Aksen</span><input type="color" id="qs-tc-d-acc" value="${activeTheme.dark?.['--qs-accent'] || '#68a8d8'}" /></label>
                  </div>
                </div>
                <div class="qs-theme-creator-foot">
                  <button type="button" class="qs-btn-xs" id="qs-tc-share">Jual / Bagikan di Marketplace</button>
                  <button type="button" class="qs-btn-xs qs-btn-xs-primary" id="qs-tc-save">Simpan &amp; Terapkan Tema</button>
                </div>
              </div>
            </div>
          </div>
        `;

        modal.querySelector('#qs-theme-close')?.addEventListener('click', () => modal.classList.add('hidden'));
        modal.querySelector('#qs-theme-mode-light')?.addEventListener('click', () => {
          document.documentElement.classList.remove('dark');
          try { localStorage.setItem('qulas_theme', 'light'); } catch (e) {}
          window.parent.postMessage({ type: 'QULAS_THEME_CHANGED', theme: 'light' }, '*');
          if (typeof monaco !== 'undefined' && monaco.editor?.setTheme) monaco.editor.setTheme('vs-light');
          render();
        });
        modal.querySelector('#qs-theme-mode-dark')?.addEventListener('click', () => {
          document.documentElement.classList.add('dark');
          try { localStorage.setItem('qulas_theme', 'dark'); } catch (e) {}
          window.parent.postMessage({ type: 'QULAS_THEME_CHANGED', theme: 'dark' }, '*');
          if (typeof monaco !== 'undefined' && monaco.editor?.setTheme) monaco.editor.setTheme('vs-dark');
          render();
        });
        modal.querySelectorAll('[data-apply-theme]').forEach((btn) => {
          btn.addEventListener('click', () => {
            this.applyThemePreset(btn.getAttribute('data-apply-theme'), false);
            this.scheduleAutoSave();
            render();
          });
        });
        modal.querySelectorAll('[data-del-theme]').forEach((btn) => {
          btn.addEventListener('click', () => {
            this.deleteCustomTheme(btn.getAttribute('data-del-theme'));
            this.scheduleAutoSave();
            render();
          });
        });
        modal.querySelector('#qs-tc-share')?.addEventListener('click', () => {
          modal.classList.add('hidden');
          window.parent.postMessage({ type: 'QULAS_OPEN_MARKETPLACE' }, '*');
        });
        modal.querySelector('#qs-tc-save')?.addEventListener('click', () => {
          const name = (modal.querySelector('#qs-tc-name')?.value || '').trim();
          if (!name) {
            this.toast('Masukkan nama tema kustom terlebih dahulu.', 'error');
            return;
          }
          const desc = (modal.querySelector('#qs-tc-desc')?.value || '').trim();
          const lBg = modal.querySelector('#qs-tc-l-bg')?.value || '#f2f4f7';
          const lSurf = modal.querySelector('#qs-tc-l-surf')?.value || '#fbfcfd';
          const lAcc = modal.querySelector('#qs-tc-l-acc')?.value || '#2f6f9f';
          const dBg = modal.querySelector('#qs-tc-d-bg')?.value || '#141921';
          const dSurf = modal.querySelector('#qs-tc-d-surf')?.value || '#1b222c';
          const dAcc = modal.querySelector('#qs-tc-d-acc')?.value || '#68a8d8';
          const slug = 'custom-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32);
          const newTheme = {
            id: slug || `custom-${Date.now()}`,
            name,
            description: desc || 'Tema kustom pengguna',
            light: {
              ...this.THEME_PRESETS[0].light,
              '--qs-bg': lBg,
              '--qs-surface': lSurf,
              '--qs-surface-2': lBg,
              '--qs-accent': lAcc,
              '--qs-accent-hover': lAcc,
            },
            dark: {
              ...this.THEME_PRESETS[0].dark,
              '--qs-bg': dBg,
              '--qs-surface': dSurf,
              '--qs-surface-2': dBg,
              '--qs-accent': dAcc,
              '--qs-accent-hover': dAcc,
            },
          };
          this.saveCustomTheme(newTheme);
          this.applyThemePreset(newTheme.id, false);
          this.scheduleAutoSave();
          render();
        });
      };

      render();
      modal.classList.remove('hidden');
    },

    // --- SPACIOUS 2-PANE PLUGIN EDITOR + LIVE SANDBOX PREVIEW ---
    listExportablePlugins() {
      const list = mip4U?.plugins?.data || [];
      return list.map((p) => ({
        id: p.id,
        name: p.name || 'Unnamed Plugin',
        type: p.type || 'init',
        code: typeof p.code === 'string' && p.code ? p.code : (typeof p.init === 'function' ? p.init.toString() : ''),
        isCustom: Boolean(p.isCustom),
      }));
    },

    registerSerializedPlugin(p, silent = false) {
      if (!p || !p.id || !p.code) return false;
      let initFunc;
      try {
        initFunc = eval('(' + p.code + ')');
        if (typeof initFunc !== 'function') return false;
      } catch (e) {
        if (!silent) this.toast(`Gagal memuat plugin "${p.name || p.id}": ${e.message}`, 'error');
        return false;
      }
      const entry = {
        id: p.id,
        name: p.name || 'Custom Plugin',
        type: p.type || 'init',
        code: p.code,
        init: initFunc,
        isCustom: true,
      };
      if (!Array.isArray(mip4U.plugins.data)) mip4U.plugins.data = [];
      const idx = mip4U.plugins.data.findIndex((x) => x.id === entry.id);
      if (idx >= 0) mip4U.plugins.data[idx] = entry;
      else mip4U.plugins.data.push(entry);
      if (mip4U.global.mgrRenderList) {
        try { mip4U.global.mgrRenderList(); } catch (e) {}
      }
      return true;
    },

    _pluginEditorState: { id: '', name: '', type: 'init', code: '', previewDark: false, monaco: null, activeTab: 'code' },

    closePluginEditor() {
      document.getElementById('qs-plugin-editor-modal')?.classList.add('hidden');
      document.getElementById('mgr-plugin-modal')?.classList.add('hidden');
    },

    openPluginEditor(pluginId = null) {
      const defaultCode = `(mip) => {
  return {
    style: \`
      .demo-plugin-card {
        padding: 16px;
        border-radius: 12px;
        border: 1px solid rgba(100, 116, 139, 0.25);
        font-family: system-ui, sans-serif;
      }
      .demo-plugin-btn {
        margin-top: 10px;
        padding: 8px 14px;
        border: 0;
        border-radius: 8px;
        background: #2f6f9f;
        color: #fff;
        font-weight: 600;
        cursor: pointer;
      }
    \`,
    template: \`
      <div class="demo-plugin-card">
        <h3 style="margin:0 0 6px;font-size:15px;">Halo dari Plugin AQULAS</h3>
        <p style="margin:0;font-size:12px;opacity:0.75;">Klik tombol di bawah untuk menguji interaksi langsung.</p>
        <button class="demo-plugin-btn" id="demo-btn">Hitung: <span id="demo-cnt">0</span></button>
      </div>
    \`,
    script: {
      onMount() {
        let count = 0;
        const btn = document.getElementById('demo-btn');
        const cnt = document.getElementById('demo-cnt');
        if (btn && cnt) {
          btn.addEventListener('click', () => {
            count++;
            cnt.textContent = count;
            console.log('Tombol diklik:', count);
          });
        }
      }
    }
  };
}`;

      const st = this._pluginEditorState;
      st.id = pluginId || mip4U.createUUID();
      st.name = 'New Plugin';
      st.type = 'init';
      st.code = defaultCode;
      st.previewDark = document.documentElement.classList.contains('dark');

      if (pluginId) {
        const plg = (mip4U.plugins?.data || []).find((p) => p.id === pluginId);
        if (plg) {
          st.id = plg.id;
          st.name = plg.name || 'Plugin';
          st.type = plg.type || 'init';
          st.code = typeof plg.code === 'string' && plg.code ? plg.code : (typeof plg.init === 'function' ? plg.init.toString() : defaultCode);
        }
      }

      let modal = document.getElementById('qs-plugin-editor-modal');
      if (!modal) {
        modal = document.createElement('div');
        modal.id = 'qs-plugin-editor-modal';
        modal.className = 'qs-modal-backdrop qs-pe-backdrop';
        modal.innerHTML = `
          <div class="qs-pe-dialog" role="dialog" aria-label="Plugin Editor">
            <div class="qs-pe-header">
              <div class="qs-pe-title-group">
                <strong>Plugin Editor</strong>
                <span class="qs-pe-id-badge" id="qs-pe-id-badge"></span>
              </div>
              <div class="qs-pe-header-actions">
                <button type="button" class="qs-btn-xs" id="qs-pe-template-btn">Reset Template</button>
                <button type="button" class="qs-btn-xs" id="qs-pe-run-btn">▶ Run Preview</button>
                <button type="button" class="qs-btn-xs" id="qs-pe-cancel-btn">Batal</button>
                <button type="button" class="qs-btn-xs qs-btn-xs-primary" id="qs-pe-save-btn">Simpan Plugin</button>
              </div>
            </div>

            <div class="qs-pe-meta-bar">
              <label>Nama Plugin
                <input type="text" id="qs-pe-name" placeholder="Nama plugin..." />
              </label>
              <label>Tipe
                <select id="qs-pe-type">
                  <option value="init">init (UI / Global)</option>
                  <option value="call">call (Tab Content)</option>
                </select>
              </label>
            </div>

            <div class="qs-pe-split">
              <div class="qs-pe-left">
                <div class="qs-pe-pane-bar">
                  <div class="qs-pe-tabs">
                    <button type="button" class="active" data-pe-tab="code">Kode Plugin (JS)</button>
                    <button type="button" data-pe-tab="guide">Panduan &amp; Snippet</button>
                  </div>
                  <span class="qs-pe-hint">Format: (mip) =&gt; ({ style, template, script })</span>
                </div>
                <div id="qs-pe-code-wrap" class="qs-pe-code-wrap">
                  <div id="qs-pe-monaco" class="qs-pe-monaco"></div>
                  <textarea id="qs-pe-textarea" class="qs-pe-textarea" spellcheck="false"></textarea>
                </div>
                <div id="qs-pe-guide-wrap" class="qs-pe-guide-wrap hidden">
                  <h5>Struktur Plugin AQULAS</h5>
                  <p>Plugin harus mengembalikan objek dengan <code>style</code> (CSS), <code>template</code> (HTML), dan <code>script</code> (fungsi interaksi / <code>onMount()</code>).</p>
                  <div class="qs-pe-snippets">
                    <button type="button" data-pe-snip="card">Sisipkan Starter UI Card</button>
                    <button type="button" data-pe-snip="toolbar">Sisipkan Starter Mini Widget</button>
                    <button type="button" data-pe-snip="form">Sisipkan Starter Form Input</button>
                  </div>
                </div>
              </div>

              <div class="qs-pe-right">
                <div class="qs-pe-pane-bar">
                  <span class="qs-pe-preview-title">Live Preview Sandbox</span>
                  <div class="qs-pe-preview-controls">
                    <button type="button" class="qs-btn-xs" id="qs-pe-pv-theme">Mode Gelap</button>
                    <button type="button" class="qs-btn-xs" id="qs-pe-pv-reload">Reload</button>
                  </div>
                </div>
                <div id="qs-pe-error" class="qs-pe-error hidden"></div>
                <div class="qs-pe-iframe-wrap">
                  <iframe id="qs-pe-iframe" sandbox="allow-scripts" title="Plugin Live Preview"></iframe>
                </div>
                <div class="qs-pe-console">
                  <div class="qs-pe-console-head">
                    <span>Console Output</span>
                    <button type="button" id="qs-pe-console-clear">Clear</button>
                  </div>
                  <div id="qs-pe-console-body" class="qs-pe-console-body"></div>
                </div>
              </div>
            </div>
          </div>
        `;
        document.body.appendChild(modal);

        const logLine = (level, text) => {
          const body = document.getElementById('qs-pe-console-body');
          if (!body) return;
          const row = document.createElement('div');
          row.className = `qs-pe-log qs-pe-log-${level}`;
          row.textContent = `[${level}] ${text}`;
          body.appendChild(row);
          body.scrollTop = body.scrollHeight;
        };

        window.addEventListener('message', (ev) => {
          if (ev.data && ev.data.type === 'QS_PLUGIN_PREVIEW_LOG') {
            logLine(ev.data.level || 'log', String(ev.data.text || ''));
          }
        });

        const getCode = () => {
          if (this._pluginEditorState.monaco) return this._pluginEditorState.monaco.getValue();
          return document.getElementById('qs-pe-textarea')?.value || '';
        };
        const setCode = (val) => {
          if (this._pluginEditorState.monaco) this._pluginEditorState.monaco.setValue(val);
          const ta = document.getElementById('qs-pe-textarea');
          if (ta) ta.value = val;
        };

        const runPreview = () => {
          const code = getCode();
          const errBox = document.getElementById('qs-pe-error');
          const cBody = document.getElementById('qs-pe-console-body');
          const iframe = document.getElementById('qs-pe-iframe');
          if (cBody) cBody.innerHTML = '';
          if (errBox) { errBox.classList.add('hidden'); errBox.textContent = ''; }

          let out = null;
          let fn = null;
          try {
            fn = eval('(' + code + ')');
            if (typeof fn !== 'function') throw new Error('Kode harus berupa fungsi: (mip) => ({ style, template, script })');
            const mockMip = {
              theme: { set: this._pluginEditorState.previewDark ? 'slate' : 'sky' },
              createUUID: () => 'preview-id',
              emit: (k, v) => logLine('info', `emit(${k}, ${JSON.stringify(v)})`),
              global: {},
              data: [],
            };
            out = fn(mockMip) || {};
          } catch (err) {
            if (errBox) {
              errBox.textContent = `Error: ${err.message}`;
              errBox.classList.remove('hidden');
            }
            logLine('error', err.message);
            return;
          }

          const dark = this._pluginEditorState.previewDark;
          const bg = dark ? '#141921' : '#f4f6f8';
          const fg = dark ? '#e5eaf1' : '#1f2937';
          const safeStyle = String(out.style || '');
          const safeTpl = String(out.template || '<div style="opacity:.6">Plugin tidak mengembalikan template HTML.</div>');
          const onMountSrc = typeof out?.script?.onMount === 'function' ? out.script.onMount.toString() : '';

          const srcdoc = `<!DOCTYPE html>
<html><head><meta charset="UTF-8"><style>
  * { box-sizing: border-box; }
  body { margin: 0; padding: 18px; background: ${bg}; color: ${fg}; font-family: "Plus Jakarta Sans", system-ui, sans-serif; }
  ${safeStyle}
</style></head>
<body>
${safeTpl}
<script>
  const sendLog = (level, args) => {
    try {
      parent.postMessage({ type: 'QS_PLUGIN_PREVIEW_LOG', level, text: args.map(a => typeof a === 'object' ? JSON.stringify(a) : String(a)).join(' ') }, '*');
    } catch (e) {}
  };
  ['log','warn','error','info'].forEach(lv => {
    const orig = console[lv];
    console[lv] = (...args) => { sendLog(lv, args); orig.apply(console, args); };
  });
  window.onerror = (msg) => sendLog('error', [msg]);
  ${onMountSrc ? `try { (${onMountSrc})(); } catch (e) { sendLog('error', [e.message]); }` : ''}
</script></body></html>`;
          if (iframe) iframe.srcdoc = srcdoc;
          logLine('info', `Preview dijalankan (${this._pluginEditorState.type}).`);
        };
        this._runPluginPreview = runPreview;

        modal.querySelector('#qs-pe-cancel-btn')?.addEventListener('click', () => this.closePluginEditor());
        modal.querySelector('#qs-pe-run-btn')?.addEventListener('click', runPreview);
        modal.querySelector('#qs-pe-pv-reload')?.addEventListener('click', runPreview);
        modal.querySelector('#qs-pe-console-clear')?.addEventListener('click', () => {
          const b = document.getElementById('qs-pe-console-body');
          if (b) b.innerHTML = '';
        });
        modal.querySelector('#qs-pe-pv-theme')?.addEventListener('click', (e) => {
          this._pluginEditorState.previewDark = !this._pluginEditorState.previewDark;
          e.currentTarget.textContent = this._pluginEditorState.previewDark ? 'Mode Terang' : 'Mode Gelap';
          runPreview();
        });
        modal.querySelector('#qs-pe-template-btn')?.addEventListener('click', () => {
          setCode(defaultCode);
          runPreview();
        });
        modal.querySelector('#qs-pe-save-btn')?.addEventListener('click', () => {
          const name = (document.getElementById('qs-pe-name')?.value || 'Custom Plugin').trim();
          const type = document.getElementById('qs-pe-type')?.value || 'init';
          const code = getCode();
          let initFunc;
          try {
            initFunc = eval('(' + code + ')');
            if (typeof initFunc !== 'function') throw new Error('Kode harus berupa fungsi: (mip) => { ... }');
          } catch (err) {
            this.toast(`Syntax Error: ${err.message}`, 'error');
            return;
          }
          const entry = { id: this._pluginEditorState.id, name, type, code, init: initFunc, isCustom: true };
          if (!Array.isArray(mip4U.plugins.data)) mip4U.plugins.data = [];
          const idx = mip4U.plugins.data.findIndex((p) => p.id === entry.id);
          if (idx >= 0) mip4U.plugins.data[idx] = entry;
          else mip4U.plugins.data.push(entry);
          this.scheduleAutoSave();
          if (mip4U.global.mgrRenderList) mip4U.global.mgrRenderList();
          this.toast(`Plugin "${name}" berhasil disimpan!`, 'success');
          this.closePluginEditor();
        });

        modal.querySelectorAll('[data-pe-tab]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const tab = btn.getAttribute('data-pe-tab');
            modal.querySelectorAll('[data-pe-tab]').forEach((b) => b.classList.toggle('active', b === btn));
            document.getElementById('qs-pe-code-wrap')?.classList.toggle('hidden', tab !== 'code');
            document.getElementById('qs-pe-guide-wrap')?.classList.toggle('hidden', tab !== 'guide');
          });
        });

        const snippets = {
          card: defaultCode,
          toolbar: `(mip) => ({\n  style: \`.mini-bar{display:flex;gap:8px;align-items:center;padding:10px 14px;border-radius:10px;border:1px solid rgba(100,116,139,.25)}\`,\n  template: \`<div class="mini-bar"><strong>Status:</strong><span>Aktif</span></div>\`,\n  script: { onMount() { console.log('Mini Widget siap!'); } }\n})`,
          form: `(mip) => ({\n  style: \`.f-box{display:flex;flex-direction:column;gap:8px;max-width:300px}.f-inp{padding:8px 10px;border-radius:8px;border:1px solid rgba(100,116,139,.35)}.f-btn{padding:8px;border:0;border-radius:8px;background:#2f6f9f;color:#fff;font-weight:600;cursor:pointer}\`,\n  template: \`<form class="f-box" id="pf"><input class="f-inp" id="pi" placeholder="Tulis pesan..."/><button class="f-btn" type="submit">Kirim</button></form>\`,\n  script: { onMount(){ document.getElementById('pf')?.addEventListener('submit', e => { e.preventDefault(); console.log('Input:', document.getElementById('pi')?.value); }); } }\n})`,
        };
        modal.querySelectorAll('[data-pe-snip]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const k = btn.getAttribute('data-pe-snip');
            if (snippets[k]) {
              setCode(snippets[k]);
              modal.querySelector('[data-pe-tab="code"]')?.click();
              runPreview();
            }
          });
        });

        const ta = document.getElementById('qs-pe-textarea');
        let debounce = null;
        ta?.addEventListener('input', () => {
          clearTimeout(debounce);
          debounce = setTimeout(runPreview, 420);
        });
      }

      document.getElementById('qs-pe-id-badge').textContent = st.id.slice(0, 12);
      document.getElementById('qs-pe-name').value = st.name;
      document.getElementById('qs-pe-type').value = st.type;
      const pvBtn = document.getElementById('qs-pe-pv-theme');
      if (pvBtn) pvBtn.textContent = st.previewDark ? 'Mode Terang' : 'Mode Gelap';

      const ta = document.getElementById('qs-pe-textarea');
      if (ta) ta.value = st.code;

      modal.classList.remove('hidden');

      const monacoHost = document.getElementById('qs-pe-monaco');
      if (!st.monaco && typeof require !== 'undefined' && monacoHost) {
        try {
          require(['vs/editor/editor.main'], () => {
            if (st.monaco) return;
            st.monaco = monaco.editor.create(monacoHost, {
              value: st.code,
              language: 'javascript',
              theme: document.documentElement.classList.contains('dark') ? 'vs-dark' : 'vs-light',
              minimap: { enabled: false },
              fontSize: 13,
              automaticLayout: true,
              scrollBeyondLastLine: false,
            });
            monacoHost.classList.add('ready');
            if (ta) ta.classList.add('hidden');
            let deb = null;
            st.monaco.onDidChangeModelContent(() => {
              clearTimeout(deb);
              deb = setTimeout(() => this._runPluginPreview?.(), 450);
            });
          });
        } catch (e) {}
      } else if (st.monaco) {
        st.monaco.setValue(st.code);
        if (typeof monaco !== 'undefined' && monaco.editor?.setTheme) {
          monaco.editor.setTheme(document.documentElement.classList.contains('dark') ? 'vs-dark' : 'vs-light');
        }
      }

      setTimeout(() => this._runPluginPreview?.(), 80);
    },

    // Patch global Marketplace.render so legacy calls open our new React Marketplace
    patchLegacyMarketplace() {
      if (window.Marketplace) {
        window.Marketplace.render = () => {
          window.parent.postMessage({ type: 'QULAS_OPEN_MARKETPLACE' }, '*');
        };
      }
    },
  };

  window.QulasExt = QulasExt;

  // Listen to messages from React Shell
  window.addEventListener('message', (ev) => {
    const msg = ev.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'QULAS_SET_USER') {
      QulasExt.activeUser = msg.user || null;
      QulasExt.syncAuthButton();
      QulasExt.syncAIProviderBadges();
      QulasExt.pruneAndSyncAIPromptLogs(false);
      if (typeof QulasExt._refreshOpenAISettingsModal === 'function') {
        QulasExt._refreshOpenAISettingsModal();
      }
      if (typeof QulasExt._refreshOpenAIPromptLogsModal === 'function') {
        QulasExt._refreshOpenAIPromptLogsModal();
      }
    } else if (msg.type === 'QULAS_SET_AI_SETTINGS') {
      QulasExt.applyCloudAISettings(msg.uid || null, msg.settings || null);
    } else if (msg.type === 'QULAS_SET_AI_LOGS') {
      QulasExt.applyCloudAILogs(msg.uid || null, msg.entries === undefined ? null : msg.entries, msg.updatedAt || 0);
    } else if (msg.type === 'QULAS_LOAD_WORKSPACE') {
      QulasExt.loadFullWorkspace(msg.workspace, msg.source || 'localStorage', Boolean(msg.silent));
    } else if (msg.type === 'QULAS_NOTIFY') {
      QulasExt.toast(msg.message || '', msg.kind || 'info');
    } else if (msg.type === 'QULAS_INSTALL_ITEM') {
      QulasExt.installMarketplacePayload(msg.item);
    } else if (msg.type === 'QULAS_REQUEST_EXPORT_DATA') {
      const components = QulasExt.listExportableComponents();
      const flowOnly = QulasExt.exportCurrentFlow(false);
      const flowBundle = QulasExt.exportCurrentFlow(true);
      const plugins = QulasExt.listExportablePlugins();
      const themes = QulasExt.getAllThemes();
      window.parent.postMessage({
        type: 'QULAS_EXPORT_DATA_RESPONSE',
        requestId: msg.requestId,
        data: { components, flowOnly, flowBundle, plugins, themes },
      }, '*');
    } else if (msg.type === 'QULAS_PLAY_TOUR') {
      QulasExt.playTour(msg.tour);
    } else if (msg.type === 'QULAS_OPEN_AI_FLOW') {
      QulasExt.openAIStudio('flow');
    } else if (msg.type === 'QULAS_SET_THEME') {
      const dark = msg.theme === 'dark';
      document.documentElement.classList.toggle('dark', dark);
      try { localStorage.setItem('qulas_theme', dark ? 'dark' : 'light'); } catch (e) {}
      const sunIcon = document.getElementById('theme-icon-sun');
      const moonIcon = document.getElementById('theme-icon-moon');
      if (sunIcon && moonIcon) {
        sunIcon.classList.toggle('hidden', !dark);
        moonIcon.classList.toggle('hidden', dark);
      }
      if (typeof monaco !== 'undefined' && monaco.editor && monaco.editor.setTheme) {
        monaco.editor.setTheme(dark ? 'vs-dark' : 'vs-light');
      }
      if (window.mip4U?.global?.markMinimapDirty) window.mip4U.global.markMinimapDirty();
    }
  });

  // Wait until Qulas engine boots (`mip4U` ready)
  const waitBoot = setInterval(() => {
    if (window.mip4U && window.mip4U.global && document.getElementById('ce-ports-container')) {
      clearInterval(waitBoot);
      const mip = window.mip4U;
      // Access ComponentEditor state by hooking via existing closure-free object
      const ceStateProxy = {
        get data() {
          if (!this._data) {
            this._data = {
              id: mip.createUUID(),
              name: 'New Component',
              icon: QulasExt.normalizeSvgTo24('').svg,
              template: '<div class="p-3 bg-white border rounded-lg shadow-sm">My Component</div>',
              style: '',
              ports: [],
              script: { main: 'function(data, scope) { return data; }' },
              initialState: '{}',
              tour: null,
            };
          }
          return this._data;
        },
        set data(v) { this._data = v; },
        uiStateItems: [],
        stagingList: [],
        stagedExamples: [],
        currentTab: 'property',
        editorLanguage: 'html',
        activeScript: 'main',
        monacoInstance: null,
        editMode: false,
        originalGroup: null,
        originalId: null,
      };

      const targetState = window.__qulasCEState || ceStateProxy;
      QulasExt.installExactPortEditor(mip, targetState);
      QulasExt.installRichStateEditor(mip, targetState);
      QulasExt.installStagingManager(mip, targetState);
      QulasExt.installServerAI(mip, targetState);
      QulasExt.hookEngineForRecording(mip);
      QulasExt.injectEditorEnhancements(mip, targetState);
      QulasExt.patchLegacyMarketplace();
      QulasExt.applyThemePreset(QulasExt.getActiveThemePresetId(), true);
      QulasExt.initAIPromptLogMaintenance();

      // Add Play Guide button on sidebar components that have a tour
      window.parent.postMessage({ type: 'QULAS_READY' }, '*');
    }
  }, 150);
})();
