/* Review the stored slide at its original numerical precision. */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const number = new Intl.NumberFormat('en-US');
  const response = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 });
  const PAGE_SIZE = 45;
  const MAP_CACHE_SIZE = 12;
  const ACTIONS = { retain: 'Retained', exclude: 'Excluded' };
  const STOPS = [[10, 28, 42], [7, 78, 118], [18, 163, 157], [223, 195, 76], [255, 241, 200]];
  const SAMPLE_COLOR = '#244eb5';
  const BLANK_COLOR = '#a34f23';
  const OTHER_COLOR = '#526684';
  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function format(value) {
    if (!Number.isFinite(value)) return 'Missing';
    if (value !== 0 && (Math.abs(value) < 0.01 || Math.abs(value) >= 1e8)) return value.toExponential(2);
    return response.format(value);
  }

  async function hash(bytes) {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  function download(data, name, type = 'text/csv;charset=utf-8') {
    const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }));
    const link = element('a');
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 15000);
  }

  function matchesQuery(record, query) {
    if (!query) return true;
    const range = /^(\d+(?:\.\d+)?)\s*[-–~]\s*(\d+(?:\.\d+)?)$/.exec(query);
    if (range) {
      const start = Number(range[1]), end = Number(range[2]);
      return Number(record.mz) >= Math.min(start, end) && Number(record.mz) <= Math.max(start, end);
    }
    if (/^F\d+$/.test(query)) return record.id === Number(query.slice(1));
    return ('F' + record.id + '_MZ_' + record.mz).includes(query);
  }

  function colour(value) {
    const index = Math.min(3, Math.floor(value * 4));
    const fraction = value * 4 - index;
    return STOPS[index].map((start, k) => Math.round(start + fraction * (STOPS[index + 1][k] - start)));
  }

  function drawMap(canvas, grid, order, pixels, cap, regions) {
    const dpi = window.devicePixelRatio || 1;
    const displayWidth = canvas.clientWidth || grid.width * 2;
    const limit = Math.floor(8192 / Math.max(grid.width, grid.height));
    const factor = dpi >= 3 ? Math.max(1, Math.min(12, limit, Math.round(displayWidth * dpi / grid.width))) : 1;
    canvas.width = grid.width * factor;
    canvas.height = grid.height * factor;
    const context = canvas.getContext('2d');
    const image = context.createImageData(grid.width, grid.height);
    for (let row = 0; row < pixels.length; row++) {
      const index = order[row] * 4;
      const value = pixels[row];
      const intensity = Number.isFinite(value) ? Math.sqrt(Math.min(1, Math.max(0, value) / cap)) : 0;
      const rgb = colour(intensity);
      image.data[index] = rgb[0];
      image.data[index + 1] = rgb[1];
      image.data[index + 2] = rgb[2];
      image.data[index + 3] = 255;
    }
    if (factor === 1) {
      context.putImageData(image, 0, 0);
    } else {
      // Preserve the measured pixel grid. Only the well outlines are drawn at print resolution.
      const nativeMap = document.createElement('canvas');
      nativeMap.width = grid.width;
      nativeMap.height = grid.height;
      nativeMap.getContext('2d').putImageData(image, 0, 0);
      context.imageSmoothingEnabled = false;
      context.scale(factor, factor);
      context.drawImage(nativeMap, 0, 0);
    }
    if (!regions) return;
    for (const p of grid.positions) {
      context.beginPath();
      context.arc(p.x, p.y, p.radius, 0, 2 * Math.PI);
      context.lineWidth = p.role === 'blank' ? 0.85 : 0.55;
      context.setLineDash(p.role === 'blank' ? [2, 1.2] : []);
      context.strokeStyle = p.role === 'blank' ? '#fce7a7' : p.role === 'reference' ? '#a2e1da' : '#dbf5f592';
      context.stroke();
    }
  }

  class ReviewView {
    constructor(study, onDecision) {
      this.data = study;
      this.onDecision = onDecision;
      this.records = study.meta.records;
      this.recordIndices = new Map(this.records.map((record, index) => [record.id, index]));
      this.status = 'all';
      this.selected = this.recordIndices.has(4) ? 4 : this.records[0].id;
      this.visible = [];
      this.page = 0;
      this.cache = new Map();
      this.mapVersion = 0;
      this.activeChart = null;
      this.selectedBin = null;

      this.events = new AbortController();
      const on = (id, name, listener) =>
        $(id).addEventListener(name, listener, { signal: this.events.signal });

      this.paper = study.meta.decisionMode === 'paper_reference';
      this.comparison = false;
      this.savedFilters = {
        reference: {status:'all', query:'', selected:this.selected},
        comparison: {status:'different', query:'', selected:null}
      };
      $('result-switch').hidden = !this.paper;
      if (this.paper) {
        this.modelOnly = this.records.filter(r => r.mlAction === 'retain' && r.paperAction === 'exclude').length;
        this.paperOnly = this.records.filter(r => r.mlAction === 'exclude' && r.paperAction === 'retain').length;
        on('view-reference','click',()=>this.switchView(false));
        on('view-comparison','click',()=>this.switchView(true));
      }
      this.makeFilters();
      on('peak-search', 'input', () => this.filter());
      on('clear-filters', 'click', () => {
        $('peak-search').value = '';
        this.status = 'all';
        this.filter();
        $('peak-search').focus();
      });
      on('edit-decision', 'click', () => this.showEdit($('peak-edit-panel').hidden));
      on('peak-keep', 'click', () => this.changeDecision('retain'));
      on('peak-exclude', 'click', () => this.changeDecision('exclude'));
      on('peak-restore', 'click', () => this.changeDecision(this.record()?.baseAction));
      on('peak-edit-panel', 'keydown', (event) => {
        if (event.key === 'Escape') {
          this.showEdit(false);
          $('edit-decision').focus();
        }
      });
      on('map-retry', 'click', () => this.renderMap());
      on('show-regions', 'change', () => this.renderMap());
      on('show-other-blank', 'change', () => this.renderCurve());
      on('export-profile', 'click', () => this.exportProfile());
      on('peak-prev', 'click', () => this.turnPage(-1));
      on('peak-next', 'click', () => this.turnPage(1));
      on('peak-list', 'keydown', (event) => this.browse(event));
      on('radial-curve', 'pointermove', (event) => this.inspectCurve(event));
      on('radial-curve', 'pointerleave', () => this.hideCursor());
      on('radial-curve', 'blur', () => this.hideCursor());
      on('radial-curve', 'keydown', (event) => this.browseCurve(event));
      const { width, height } = this.data.meta.grid;
      $('map-stage').style.setProperty('--map-aspect', width + ' / ' + height);
      this.observer = new ResizeObserver(() => this.drawCurve());
      this.observer.observe($('radial-curve'));
      this.filter();
    }

    destroy() {
      this.events.abort();
      this.observer.disconnect();
      this.mapVersion++;
      this.cache.clear();
      const canvas = $('ion-map');
      canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
      canvas.dataset.ready = 'false';
      delete canvas.dataset.peak;
      $('peak-filters').replaceChildren();
      $('peak-list').replaceChildren();
    }

    showEdit(open) {
      $('peak-edit-panel').hidden = !open;
      $('edit-decision').setAttribute('aria-expanded', String(open));
    }

    changeDecision(action) {
      const record = this.record();
      if (!record || !action || !this.onDecision(record, action)) return;
      this.makeFilters();
      this.filter();
      (this.record() ? $('edit-decision') : $('peak-search')).focus({ preventScroll: true });
    }

    switchView(comparison) {
      if (!this.paper || this.comparison === comparison) return;
      const from = this.comparison ? 'comparison' : 'reference';
      this.savedFilters[from] = {status:this.status, query:$('peak-search').value, selected:this.selected};
      this.comparison = comparison;
      const next = this.savedFilters[comparison ? 'comparison' : 'reference'];
      this.status = next.status;
      this.selected = next.selected;
      $('peak-search').value = next.query;
      $('screen-status').textContent = '';
      this.makeFilters();
      this.filter();
    }

    makeFilters() {
      const { counts } = this.data.meta;
      const compare = this.comparison;
      const filters = compare
        ? [['all', 'All', counts.total], ['different', 'Differences', this.data.meta.differences],
           ['model-only', 'Model only', this.modelOnly], ['paper-only', 'Paper only', this.paperOnly]]
        : [['all', 'All', counts.total], ['retain', 'Retained', counts.retain], ['exclude', 'Excluded', counts.exclude]];
      $('peak-filters').classList.toggle('comparison-filters',compare);
      if (this.paper) {
        $('view-reference').setAttribute('aria-pressed',String(!compare));
        $('view-comparison').setAttribute('aria-pressed',String(compare));
        $('view-context').textContent = compare
          ? number.format(this.data.meta.differences) + ' disagreements before edits · ' +
            number.format(this.modelOnly) + ' retained only by the model · ' +
            number.format(this.paperOnly) + ' retained only in the paper'
          : (this.data.manualCount ? 'Reference decisions with manual edits.' : 'Archived spatial review.') +
            ' Select Model comparison to inspect disagreements.';
      }
      if (!compare && this.data.manualCount) filters.push(['manual', 'Manual', this.data.manualCount]);
      else if (this.status === 'manual') this.status = 'all';
      const buttons = filters.map(([key, label, count]) => {
        const button = element('button');
        button.type = 'button';
        button.dataset.filter = key;
        button.append(element('span', '', label), element('strong', '', number.format(count)));
        button.onclick = () => {
          this.status = key;
          this.filter();
        };
        return button;
      });
      $('peak-filters').replaceChildren(...buttons);
    }

    filter() {
      const query = $('peak-search').value.trim().replace(/^m\s*\/\s*z\s*/i, '').toUpperCase();
      this.visible = this.records.filter((record) =>
        (this.status === 'all' || record.action === this.status ||
          (this.status === 'different' && record.paperAction && record.paperAction !== record.mlAction) ||
          (this.status === 'model-only' && record.mlAction === 'retain' && record.paperAction === 'exclude') ||
          (this.status === 'paper-only' && record.mlAction === 'exclude' && record.paperAction === 'retain') ||
          (this.status === 'manual' && record.action !== record.baseAction)) && matchesQuery(record, query));
      const index = this.visible.findIndex((record) => record.id === this.selected);
      if (index === -1) this.selected = this.visible[0]?.id ?? null;
      this.page = Math.floor(Math.max(index, 0) / PAGE_SIZE);
      for (const button of $('peak-filters').children) {
        button.setAttribute('aria-pressed', String(button.dataset.filter === this.status));
      }
      this.renderList(true);
      this.render();
    }

    turnPage(delta) {
      const page = this.page + delta;
      if (page < 0 || page * PAGE_SIZE >= this.visible.length) return;
      this.select(this.visible[page * PAGE_SIZE]);
      $('peak-list').focus({ preventScroll: true });
    }

    browse(event) {
      if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key) || !this.visible.length) return;
      event.preventDefault();
      const index = this.visible.findIndex((record) => record.id === this.selected);
      let next = index + (event.key === 'ArrowUp' ? -1 : 1);
      if (event.key === 'Home') next = 0;
      if (event.key === 'End') next = this.visible.length - 1;
      next = Math.max(0, Math.min(this.visible.length - 1, next));
      this.select(this.visible[next], true);
    }

    select(record, focus = false) {
      const page = Math.floor(this.visible.indexOf(record) / PAGE_SIZE);
      const pageChanged = page !== this.page;
      this.page = page;
      this.selected = record.id;
      if (pageChanged) this.renderList(true);
      for (const button of $('peak-list').children) {
        const active = Number(button.dataset.peak) === this.selected;
        button.setAttribute('aria-pressed', String(active));
        if (active && focus) {
          button.focus({ preventScroll: true });
          this.scrollRowIntoView(button);
        }
      }
      this.render();
    }

    scrollRowIntoView(button) {
      const list = $('peak-list');
      const view = list.getBoundingClientRect(), row = button.getBoundingClientRect();
      if (row.top < view.top) list.scrollTop += row.top - view.top - 4;
      if (row.bottom > view.bottom) list.scrollTop += row.bottom - view.bottom + 4;
    }

    renderList(resetScroll) {
      const from = this.page * PAGE_SIZE;
      const subset = this.visible.slice(from, from + PAGE_SIZE);
      const rows = subset.map((record) => {
        const button = element('button', 'peak-row');
        button.type = 'button';
        button.dataset.peak = record.id;
        button.setAttribute('aria-pressed', String(this.selected === record.id));
        button.setAttribute('aria-label', 'F' + record.id + ' m/z ' + record.mz + ' ' +
          ACTIONS[record.action]);
        const main = element('span');
        main.append(element('strong', '', record.mz),
          element('span', 'peak-tag', 'F' + record.id));
        button.append(main, element('span', 'badge ' + record.action, ACTIONS[record.action]));
        button.onclick = () => this.select(record);
        return button;
      });
      $('peak-list').replaceChildren(...rows);
      if (resetScroll) {
        $('peak-list').scrollTop = 0;
        const selected = $('peak-list').querySelector('[aria-pressed="true"]');
        if (selected) this.scrollRowIntoView(selected);
      }
      $('peak-position').textContent = subset.length
        ? number.format(from + 1) + '–' + number.format(from + subset.length) + ' / ' + number.format(this.visible.length)
        : '0 features';
      $('peak-prev').disabled = this.page === 0;
      $('peak-next').disabled = from + subset.length >= this.visible.length;
    }

    record() {
      return this.records[this.recordIndices.get(this.selected)];
    }

    render() {
      const record = this.record();
      $('peak-empty').hidden = Boolean(record);
      $('peak-detail').hidden = !record;
      this.showEdit(false);
      this.hideCursor();
      if (!record) {
        this.mapVersion++;
        return;
      }
      $('peak-id').textContent = 'F' + record.id;
      $('peak-title').textContent = 'm/z ' + record.mz;
      $('peak-action').textContent = ACTIONS[record.action];
      $('peak-action').className = 'decision-status ' + record.action;
      const manual = record.action !== record.baseAction;
      const paper = this.data.meta.decisionMode === 'paper_reference';
      const threshold = this.data.meta.model.threshold;
      const score = Math.abs(record.score - threshold) < 0.0001 ? record.score.toPrecision(8) : record.score.toFixed(4);
      $('peak-label').hidden = paper && !manual;
      $('peak-label').textContent = manual ? 'Manual' : paper ? '' : 'Automatic';
      const showModel = !paper || this.comparison;
      $('peak-model-row').hidden = paper ? !this.comparison : !manual;
      $('peak-score-row').hidden = !showModel;
      $('peak-threshold-row').hidden = !showModel;
      $('peak-reason').hidden = !showModel && !manual;
      $('peak-paper-row').hidden = !paper || !manual;
      $('peak-paper-action').textContent = paper ? ACTIONS[record.paperAction] : '';
      $('peak-restore').textContent = paper ? 'Restore paper decision' : 'Restore model decision';
      $('peak-reference').hidden = !paper;
      $('peak-reference').open = false;
      if (paper) {
        const criteria = {
          radial_sample_retained: 'Sample enrichment',
          radial_coffee_ring_retained: 'Ring enrichment',
          radial_outside_background: 'Off-well background',
          radial_coating_background: 'Coating background',
          radial_insufficient: 'Insufficient radial evidence',
          row_gradient_author_excluded: 'Row gradient'
        };
        $('peak-criterion').textContent = criteria[record.paperCategory] || record.paperCategory;
        $('peak-original-reason').textContent = record.paperReason;
      }
      $('peak-model-action').textContent = ACTIONS[record.mlAction];
      $('peak-score').textContent = score;
      $('peak-threshold').textContent = threshold.toFixed(2);
      $('peak-missing').hidden = !showModel || !record.missingDescriptors;
      $('peak-missing').textContent = record.missingDescriptors
        ? 'Filled ' + record.missingDescriptors + ' missing descriptors' : '';
      $('peak-keep').disabled = record.action === 'retain';
      $('peak-exclude').disabled = record.action === 'exclude';
      $('peak-restore').hidden = !manual;
      const measurements = [
        ['Reference blank', record.blank ?? 'Not selected'],
        ['Sample mean centre', format(record.center)], ['Blank centre mean', format(record.blankCenter)],
        ['Sample mean core', format(record.core)], ['Sample mean outer', format(record.outer)],
        ['Far background mean', format(record.far)], ['Core ring mean', format(record.ring)],
      ];
      $('peak-metrics').replaceChildren(...measurements.map(([name, value]) => {
        const cell = element('div');
        cell.append(element('dt', '', name), element('dd', '', value));
        return cell;
      }));
      this.renderMap();
      this.renderCurve();
    }

    mapState(state, message) {
      const ready = state === 'ready';
      $('map-picture').hidden = !ready;
      $('map-scale').hidden = !ready;
      $('map-message').hidden = ready || !message;
      $('map-message-text').textContent = message;
      $('map-retry').hidden = state !== 'error';
      $('ion-map').dataset.ready = String(ready);
    }

    async readPixels(record) {
      const { bankSize, peaksPerShard, capacity, recordedPixels, pixelFiles, maxima } = this.data;
      const i = this.recordIndices.get(record.id);
      const inShard = i % peaksPerShard;
      const bankStart = Math.floor(inShard / bankSize) * bankSize;
      const offset = (bankStart * capacity + (inShard - bankStart) * recordedPixels) * 8;
      const shard = pixelFiles[Math.floor(i / peaksPerShard)];
      const buffer = await shard.slice(offset, offset + recordedPixels * 8).arrayBuffer();
      if (buffer.byteLength !== recordedPixels * 8) throw new Error('The image cache for this feature is incomplete; run the calculation again.');
      return { pixels: new Float64Array(buffer), cap: maxima[i] };
    }

    async renderMap() {
      const record = this.record();
      if (!record) return;
      const version = ++this.mapVersion;
      const isCurrent = () => this.mapVersion === version && this.selected === record.id;
      const canvas = $('ion-map');
      if (canvas.dataset.ready === 'true' && canvas.dataset.peak === String(record.id) &&
          this.regionsShown === $('show-regions').checked) return;
      canvas.dataset.peak = String(record.id);
      let timer;
      try {
        let image = this.cache.get(record.id);
        if (!image) {
          this.mapState('loading', '');
          timer = setTimeout(() => {
            if (isCurrent()) this.mapState('loading', 'Loading the local image cache…');
          }, 160);
          image = await this.readPixels(record);
        }
        if (!isCurrent()) return;
        this.cache.delete(record.id);
        this.cache.set(record.id, image);
        if (this.cache.size > MAP_CACHE_SIZE) this.cache.delete(this.cache.keys().next().value);
        this.regionsShown = $('show-regions').checked;
        drawMap(canvas, this.data.meta.grid, this.data.order, image.pixels, image.cap, this.regionsShown);
        canvas.setAttribute('aria-label', 'F' + record.id + ' measured ion distribution, m/z ' + record.mz);
        $('map-upper').textContent = format(image.cap);
        this.mapState('ready', '');
      } catch (error) {
        if (isCurrent()) this.mapState('error', 'The cache for this feature could not be read. Retry, or return to the compute step and run again.');
      } finally {
        clearTimeout(timer);
      }
    }

    seriesFor(record, showOther) {
      const { bins, series } = this.data.meta.radial;
      const offset = this.recordIndices.get(record.id) * bins * series.length;
      const profiles = series.map((name, i) => ({
        name, values: this.data.profiles.subarray(offset + i * bins, offset + (i + 1) * bins),
      }));
      const plotted = [{ ...profiles[0], colour: SAMPLE_COLOR, dash: false }];
      for (const blank of profiles.slice(1)) {
        const reference = record.blank === blank.name;
        if (reference || !record.blank || showOther) {
          plotted.push({ ...blank, name: blank.name + (reference ? ' reference blank' : ' blank'),
            colour: plotted.length === 1 ? BLANK_COLOR : OTHER_COLOR,
            dash: plotted.length === 1 ? 'dashed' : 'dotted' });
        }
      }
      return plotted;
    }

    renderCurve() {
      const record = this.record();
      if (!record) return;
      $('show-other-blank').closest('label').hidden = !record.blank;
      const plotted = this.seriesFor(record, $('show-other-blank').checked);
      this.hideCursor();
      this.activeChart = { plotted };
      const legend = plotted.map((line) => {
        const marker = element('span', 'curve-key' + (line.dash ? ' ' + line.dash : ''));
        marker.style.setProperty('--series', line.colour);
        marker.append(element('i'), element('span', '', line.name));
        return marker;
      });
      $('curve-legend').replaceChildren(...legend);
      this.drawCurve();
    }

    drawCurve() {
      if (!this.activeChart || $('peak-detail').hidden) return;
      const canvas = $('radial-curve');
      const width = canvas.clientWidth, height = canvas.clientHeight;
      if (!width || !height) return;
      const scale = Math.min(window.devicePixelRatio || 1, 5);
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      const ctx = canvas.getContext('2d');
      ctx.scale(scale, scale);

      const lines = this.activeChart.plotted;
      const { bins, widthMm } = this.data.meta.radial;
      const total = bins * widthMm;
      const left = 59, right = width - 14, top = 20, bottom = height - 38;
      const max = Math.max(1, ...lines.flatMap((line) => Array.from(line.values).filter(Number.isFinite)));
      const x = (distance) => left + (right - left) * distance / total;
      const y = (value) => bottom - (bottom - top) * value / max;
      this.activeChart.geometry = { x, y, left, right, top, bottom, width, height, total };

      ctx.font = '12px "Segoe UI", sans-serif';
      ctx.fillStyle = '#edf2fa';
      ctx.fillRect(x(1.32), top, x(1.68) - x(1.32), bottom - top);
      ctx.fillStyle = '#4d5c72';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'right';
      for (let i = 0; i <= 3; i++) {
        const value = max * i / 3;
        ctx.strokeStyle = '#dbe3ee';
        ctx.beginPath();
        ctx.moveTo(left, y(value));
        ctx.lineTo(right, y(value));
        ctx.stroke();
        const short = Math.abs(value) >= 10000 ? value.toExponential(1) : response.format(value);
        ctx.fillText(short, left - 6, y(value));
      }
      ctx.strokeStyle = '#8193af';
      ctx.setLineDash([4,3]);
      ctx.beginPath();
      ctx.moveTo(x(1.5), top);
      ctx.lineTo(x(1.5), bottom);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.textAlign = 'center';
      ctx.fillText('Well edge 1.50 mm', x(1.5), 9);
      const ticks = width < 420 ? [0, 0.48, 0.96, 1.92] : [0, 0.48, 0.96, 1.44, 1.92];
      for (const tick of ticks) ctx.fillText(tick.toFixed(2), x(tick), bottom + 12);
      ctx.fillText('Distance from well centre (mm)', (left + right) / 2, height - 8);
      ctx.textAlign = 'left';
      ctx.fillText('Mean response', 0, 9);

      for (const line of lines) {
        ctx.beginPath();
        ctx.strokeStyle = line.colour;
        ctx.lineWidth = line.dash ? 1.65 : 2.5;
        ctx.setLineDash(line.dash === 'dotted' ? [2, 3] : line.dash ? [5, 3] : []);
        let continuing = false;
        line.values.forEach((value, i) => {
          if (!Number.isFinite(value)) {
            continuing = false;
            return;
          }
          const px = x((i + 0.5) * widthMm), py = y(value);
          if (continuing) ctx.lineTo(px, py);
          else ctx.moveTo(px, py);
          continuing = true;
        });
        ctx.stroke();
      }
      ctx.setLineDash([]);
      if (this.selectedBin !== null) {
        const px = x((this.selectedBin + 0.5) * widthMm);
        ctx.strokeStyle = '#596f91';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(px, top);
        ctx.lineTo(px, bottom);
        ctx.stroke();
      }
    }

    inspectCurve(event) {
      const chart = this.activeChart;
      const box = chart?.geometry;
      if (!box) return;
      const localX = event.clientX - $('radial-curve').getBoundingClientRect().left;
      if (localX < box.left || localX > box.right) {
        this.hideCursor();
        return;
      }
      const { bins } = this.data.meta.radial;
      const bin = Math.min(bins - 1, Math.floor((localX - box.left) / (box.right - box.left) * bins));
      if (bin !== this.selectedBin) this.showBin(bin);
    }

    browseCurve(event) {
      if (event.key === 'Escape' && this.selectedBin !== null) {
        event.stopPropagation();
        this.hideCursor();
        return;
      }
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const { bins } = this.data.meta.radial;
      const next = this.selectedBin === null ? 0 : this.selectedBin + (event.key === 'ArrowRight' ? 1 : -1);
      this.showBin(Math.min(bins - 1, Math.max(0, next)), true);
    }

    showBin(bin, announce = false) {
      const chart = this.activeChart;
      const box = chart?.geometry;
      if (!box) return;
      const { widthMm } = this.data.meta.radial;
      this.selectedBin = bin;
      const tooltip = $('curve-tooltip');
      const distance = (bin * widthMm).toFixed(2) + '–' + ((bin + 1) * widthMm).toFixed(2) + ' mm';
      const values = chart.plotted.map((line) => line.name + '  ' + format(line.values[bin]));
      tooltip.replaceChildren(element('strong', '', distance), ...values.map((value) => element('span', '', value)));
      if (announce) $('curve-readout').textContent = [distance, ...values].join('; ');
      tooltip.hidden = false;
      const cursor = box.x((bin + 0.5) * widthMm);
      tooltip.style.left = Math.max(0, Math.min(cursor + 10, box.width - tooltip.offsetWidth)) + 'px';
      this.drawCurve();
    }

    hideCursor() {
      $('curve-tooltip').hidden = true;
      $('curve-readout').textContent = '';
      if (this.selectedBin !== null) {
        this.selectedBin = null;
        this.drawCurve();
      }
    }

    exportProfile() {
      const record = this.record();
      const { bins, widthMm, series } = this.data.meta.radial;
      const offset = this.recordIndices.get(record.id) * bins * series.length;
      const rows = [['Feature ID','m/z','bin_lower_mm','bin_upper_mm',...series,'Reference blank']];
      for (let i = 0; i < bins; i++) {
        const values = series.map((_, index) => this.data.profiles[offset + index * bins + i]);
        rows.push(['F' + record.id, record.mz, (i * widthMm).toFixed(2), ((i + 1) * widthMm).toFixed(2),
          ...values.map((value) => Number.isFinite(value) ? value : ''), record.blank ?? '']);
      }
      download(MSIIsotope.csv(rows), 'MSI-Simpler_F' + record.id + '_radial_profile.csv');
    }
  }

  window.MSIReview = { ReviewView, download, hash };
})();



