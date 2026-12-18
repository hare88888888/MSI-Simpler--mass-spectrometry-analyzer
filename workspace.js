/* MSI-Simpler local workflow. */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const isotope = window.MSIIsotope;
  const spatial = window.MSISpatial;
  const files = window.MSIReview;
  const outputs = window.MLScreeningExport;
  const number = new Intl.NumberFormat('en-US');
  const views = ['home', 'process', 'screening', 'grouping', 'export'];
  const steps = [...document.querySelectorAll('[data-view]')];
  const phaseRows = [...$('spatial-phases').querySelectorAll('[data-phase]')];
  const groupPhases = [...$('group-phases').querySelectorAll('[data-phase]')];
  const helpDialog = $('help-dialog');
  const helpTopics = [...helpDialog.querySelectorAll('[data-help-topic]')];
  const GROUP_PAGE_SIZE = 12;
  const CACHE_DIR = 'msi-simpler-paper-pixels-v1';
  const state = {
    view: 'home', mode: null, input: null, template: null, spatialJob: null,
    study: null, review: null, run: null, groupPage: 0,
  };

  function showMethodValues() {
    const i = isotope.DEFAULTS;
    const values = {
      binWidth: spatial.WIDTH.toFixed(2) + ' mm',
      massStep: 'Δm/z = ' + isotope.DELTA + '/z',
      charges: i.charges.join(' or '),
      ppm: '±' + i.ppm + ' ppm',
      pearson: 'Pearson ≥ ' + i.pearson,
      spearman: 'Spearman ≥ ' + i.spearman,
    };
    document.querySelectorAll('[data-method-value]').forEach((element) => {
      element.textContent = values[element.dataset.methodValue];
    });
  }

  function updateSteps() {
    const home = state.view === 'home', own = state.mode === 'matrix';
    $('flow-nav').hidden = home;
    $('change-data').hidden = home;
    for (const button of steps) {
      const view = button.dataset.view;
      button.hidden = own && (view === 'process' || view === 'screening');
      button.disabled =
        (view === 'process' && !state.input) ||
        (view === 'screening' && !state.study) ||
        (view === 'grouping' && !(state.study?.meta.counts.retain || state.run)) ||
        (view === 'export' && !state.run?.result);
      if (state.view === view) button.setAttribute('aria-current', 'step');
      else button.removeAttribute('aria-current');
      button.querySelector('b').textContent = own
        ? ['home', 'grouping', 'export'].indexOf(view) + 1 : views.indexOf(view) + 1;
    }
  }

  function show(view) {
    state.view = view;
    for (const key of views) $(key + '-view').hidden = key !== view;
    updateSteps();
    $(view + '-title').focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }

  function choose(id) {
    $(id).value = '';
    $(id).click();
  }

  function stopGroup() {
    state.run?.controller.abort();
    state.run = null;
  }

  function cacheName(id) {
    return 'run-' + id;
  }

  async function reserveCache(id) {
    if (!navigator.locks) return () => {};
    return new Promise((resolve, reject) => {
      navigator.locks.request(CACHE_DIR + '/' + cacheName(id), () =>
        new Promise((release) => resolve(release))).catch(reject);
    });
  }

  async function cacheDirectory() {
    if (!navigator.storage?.getDirectory) return null;
    const root = await navigator.storage.getDirectory();
    return root.getDirectoryHandle(CACHE_DIR).catch(() => null);
  }

  async function disposeCache(job) {
    try {
      const dir = await cacheDirectory();
      if (dir) await dir.removeEntry(cacheName(job.id), { recursive: true });
    } catch {
      // An interrupted browser session can leave its directory for the next launch.
    } finally {
      job.release?.();
    }
  }

  async function pruneCache() {
    if (!navigator.locks) return;
    try {
      const dir = await cacheDirectory();
      if (!dir) return;
      for await (const [name, entry] of dir.entries()) {
        if (entry.kind !== 'directory' || !/^run-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(name)) continue;
        await navigator.locks.request(CACHE_DIR + '/' + name, { ifAvailable: true },
          (lock) => lock ? dir.removeEntry(name, { recursive: true }).catch(() => {}) : undefined);
      }
    } catch {
      // Cache cleanup is optional when browser storage is unavailable.
    }
  }

  function cancelSpatial() {
    const job = state.spatialJob;
    if (!job || job.cancelled) return;
    job.cancelled = true;
    job.worker?.postMessage({ kind: 'cancel' });
    if (state.view === 'process') {
      $('cancel-spatial').disabled = true;
      $('spatial-status').textContent = 'Stopping and clearing the cache for this run…';
    }
  }

  async function releaseStudy() {
    const study = state.study;
    state.review?.destroy();
    state.review = null;
    state.study = null;
    if (study) await disposeCache(study.cacheJob);
  }

  function home() {
    cancelSpatial();
    state.spatialJob = null;
    stopGroup();
    void releaseStudy();
    state.input = null;
    state.mode = null;
    state.template = null;
    $('template-summary').textContent = 'Slide 1 · 44-well template';
    $('template-counts').textContent = '38 commercial (incl. 26) · 4 reference · 2 blank';
    $('home-status').textContent = '';
    $('home-status').classList.remove('error');
    show('home');
  }

  function byteSize(n) {
    return n < 1e6 ? (n / 1e3).toFixed(1) + ' KB'
      : n < 1e9 ? (n / 1e6).toFixed(1) + ' MB' : (n / 1e9).toFixed(2) + ' GB';
  }

  function setPhase(row, phase, detail) {
    row.dataset.state = phase;
    row.querySelector('.phase-state').textContent = {
      waiting: 'Waiting', running: 'Running', done: 'Done', interrupted: 'Interrupted',
    }[phase];
    if (detail !== undefined) row.querySelector('small').textContent = detail;
  }

  function setProcessStatus(message, error = false) {
    $('spatial-status').textContent = message;
    $('spatial-status').classList.toggle('error', error);
  }

  function resetProcess() {
    for (const row of phaseRows) setPhase(row, 'waiting', '');
    $('spatial-progress').hidden = true;
    $('view-spatial').hidden = true;
    $('start-spatial').textContent = 'Start';
    $('cancel-spatial').hidden = true;
    $('start-spatial').disabled = false;
    $('choose-template').disabled = isPaper();
    setProcessStatus('');
  }

  const isPaper = () => $('mode-paper').checked;
  function showMode() {
    const paper = isPaper();
    $('mode-intro').textContent = paper
      ? 'Use the full slide 1 TXT to inspect archived decisions and compare model predictions.'
      : 'Use the model to screen a compatible HDI slide.';
    $('process-title').textContent = paper ? 'Paper reference' : 'Automatic screening';
    $('mode-detail').textContent = paper
      ? 'The software verifies every block of the TXT, then matches archived decisions by feature ID and m/z. Model scores are shown for comparison.'
      : 'The model assigns decisions from spatial descriptors calculated for this slide.';
    $('rule-value').textContent = paper ? 'Archived spatial review' : 'Model score ≥ 0.50';
    $('choose-template').hidden = paper;
    $('use-auto').hidden = !paper;
    $('classify-title').textContent = paper ? 'Apply reference decisions and compare predictions' : 'Classify and build response matrix';
    $('read-title').textContent = paper ? 'Verify TXT and read pixel intensities' : 'Read pixels and spatial statistics';
  }

  function selectHDI(file) {
    if (!/\.txt$/i.test(file.name)) {
      $('home-status').textContent = 'Choose the numeric TXT exported by HDI.';
      $('home-status').classList.add('error');
      return;
    }
    state.input = file;
    state.mode = 'spatial';
    $('process-source').textContent = file.name + ' · ' + byteSize(file.size) + ' · m/z 100–1000';
    showMode();
    resetProcess();
    show('process');
    if (isPaper()) void startSpatial();
  }

  async function readJSON(path) {
    const response = await fetch(path);
    if (!response.ok) throw new Error('Could not read the bundled file ' + path + '. Open the complete folder through the launcher.');
    return response.json();
  }

  async function setTemplate(file) {
    if (state.spatialJob || !state.input || isPaper()) return;
    const input = state.input;
    try {
      const data = JSON.parse(await file.text());
      if (!data.grid || data.positions?.length !== 44) throw new Error('Choose a 44-well JSON template that matches the coordinates of this acquisition.');
      const { samples, blanks } = MSIMLDescriptors.layout(data);
      if (state.input !== input || state.spatialJob) return;
      stopGroup();
      void releaseStudy();
      state.template = data;
      $('template-summary').textContent = file.name + ' · 44-well template';
      $('template-counts').textContent = 'Commercial samples ' + samples.length + ' · blank ' + blanks.length;
      resetProcess();
      updateSteps();
    } catch (error) {
      if (state.input === input) setProcessStatus(error.message, true);
    }
  }

  function spatialProgress(job, message) {
    if (job.cancelled) return;
    const { stage, done, total } = message;
    const index = phaseRows.findIndex((row) => row.dataset.phase === stage);
    if (index < 0) return;
    const row = phaseRows[index];
    const previous = job.steps[stage] || {};
    job.steps[stage] = { ...previous, ...message, startedAt: previous.startedAt || new Date().toISOString() };
    const finished = total && done >= total && (stage !== 'read' || message.pixels);
    if (finished) job.steps[stage].completedAt = new Date().toISOString();
    const counts = total ? number.format(done) + ' / ' + number.format(total) + ' features' : '';
    let detail = counts;
    if (stage === 'setup') {
      detail = number.format(message.totalHeaderPeaks) + ' feature columns' +
        (message.positions ? ' · ' + message.positions + ' wells' : ' · building the well mask');
    } else if (stage === 'read') {
      detail = total ? byteSize(done) + ' / ' + byteSize(total) : 'Preparing the full-peak image cache';
      if (message.pixels) {
        detail += ' · ' + number.format(message.pixels) + ' measured pixels · ' +
          number.format(message.features) + ' features';
      }
    } else if (stage === 'classify' && done > 0) {
      detail += ' · retained ' + number.format(message.retain) + ' · excluded ' + number.format(message.exclude);
    }
    phaseRows.slice(0, index).forEach((earlier) => setPhase(earlier, 'done'));
    setPhase(row, finished ? 'done' : 'running', detail);
    const meter = $('spatial-progress');
    meter.hidden = false;
    if (total) {
      meter.max = total;
      meter.value = Math.min(done, total);
    } else {
      meter.removeAttribute('value');
    }
    meter.setAttribute('aria-valuetext', row.querySelector('strong').textContent + ' · ' + detail);
  }

  async function endSpatial(job, message) {
    job.worker?.terminate();
    const current = state.spatialJob === job;
    const complete = message.type === 'complete' && !job.cancelled && current;
    if (!complete) await disposeCache(job);
    if (state.spatialJob !== job) return;
    state.spatialJob = null;
    $('start-spatial').disabled = false;
    $('choose-template').disabled = isPaper();
    $('cancel-spatial').hidden = true;
    $('use-auto').disabled = false;
    $('spatial-progress').hidden = true;
    if (!complete) {
      $('start-spatial').textContent = 'Start';
      const active = phaseRows.find((row) => row.dataset.state === 'running');
      if (active) setPhase(active, 'interrupted');
      setProcessStatus(job.cancelled ? 'Calculation cancelled.' : message.message, !job.cancelled);
      updateSteps();
      return;
    }
    state.study = { ...message, cacheJob: job, manualCount: 0, manualEdits: [] };
    state.study.audit.steps = Object.values(job.steps).map(({ type, ...step }) => step);
    for (const row of phaseRows) setPhase(row, 'done');
    const paper = message.meta.decisionMode === 'paper_reference';
    setProcessStatus(paper ? 'Slide verified. Paper reference decisions loaded.' : 'Calculation complete.');
    $('use-auto').hidden = true;
    $('start-spatial').textContent = 'Run again';
    $('view-spatial').hidden = false;
    updateSteps();
    if (paper && state.view === 'process') showScreening();
  }

  async function startSpatial() {
    if (!state.input || state.spatialJob) return;
    const input = state.input;
    const job = { id: crypto.randomUUID(), worker: null, cancelled: false, steps: {},
      decisionMode: isPaper() ? 'paper_reference' : 'automatic_model' };
    state.spatialJob = job;
    stopGroup();
    resetProcess();
    $('start-spatial').disabled = true;
    $('use-auto').hidden = !isPaper();
    $('use-auto').disabled = true;
    $('start-spatial').textContent = 'Computing';
    $('choose-template').disabled = true;
    $('cancel-spatial').hidden = false;
    $('cancel-spatial').disabled = false;
    setPhase(phaseRows[0], 'running', 'Preparing the plate template');
    setProcessStatus('');
    updateSteps();
    try {
      await releaseStudy();
      job.release = await reserveCache(job.id);
      const [template, signature] = await Promise.all([
        state.template || readJSON('template-20241016.json'),
        readJSON('paper-input-signature.json'),
      ]);
      if (job.cancelled || state.spatialJob !== job) {
        await endSpatial(job, { type: 'error' });
        return;
      }
      const worker = new Worker('live-spatial-worker.js');
      job.worker = worker;
      worker.onmessage = ({ data }) => {
        if (data.type === 'progress') {
          if (state.spatialJob === job) spatialProgress(job, data);
        } else {
          void endSpatial(job, data);
        }
      };
      worker.onerror = (event) => {
        void endSpatial(job, { type: 'error', message: 'Calculation interrupted.' + (event.message || 'Run the calculation again.') });
      };
      worker.postMessage({ kind: 'start', file: input, template, signature, runId: job.id, decisionMode: job.decisionMode });
    } catch (error) {
      await endSpatial(job, { type: 'error', message: error.message });
    }
  }

  function updateScreeningSummary(study) {
    const { meta } = study;
    const paper = meta.decisionMode === 'paper_reference';
    $('screening-title').textContent = paper ? 'Paper reference' : 'Automatic screening';
    $('spatial-source').textContent = (paper ? 'Verified slide · ' : '') + meta.source.name + ' · ' + meta.samples + ' commercial sample wells' +
      (study.manualCount ? ' · manual edits ' + number.format(study.manualCount) + ' features' : '') +
      (meta.counts.retain ? '' : ' · no retained features on this slide');
    $('continue-group').disabled = !meta.counts.retain;
  }

  function setPeakAction(record, next) {
    const study = state.study;
    if (!study || record.action === next || (next !== 'retain' && next !== 'exclude')) return false;
    const previous = record.action;
    const editedAt = new Date().toISOString();
    const manual = next !== record.baseAction;
    const previouslyManual = previous !== record.baseAction;
    study.meta.counts[previous]--;
    study.meta.counts[next]++;
    study.manualCount += Number(manual) - Number(previouslyManual);
    record.action = next;
    record.editedAt = manual ? editedAt : null;
    study.manualEdits.push({ featureId: record.id, mz: record.mz, modelAction: record.mlAction,
      baseline: record.baseAction, paperAction: record.paperAction, previous, action: next, editedAt,
      source: manual ? 'manual' : record.paperAction ? 'restore_paper' : 'restore_model' });
    study.matrix = null;
    stopGroup();
    updateScreeningSummary(study);
    updateSteps();
    $('screen-status').textContent = 'F' + record.id + (manual ? (next === 'retain' ? ' Set to retained.' : ' Set to excluded.') : record.paperAction ? ' Paper decision restored.' : ' Model decision restored.');
    return true;
  }

  function showScreening() {
    if (!state.study) return;
    updateScreeningSummary(state.study);
    show('screening');
    if (state.review) {
      state.review.render();
    } else {
      $('peak-search').value = '';
      $('show-other-blank').checked = false;
      $('screen-status').textContent = '';
      state.review = new files.ReviewView(state.study, setPeakAction);
    }
  }

  function currentMatrix(study) {
    if (study.matrix === null) study.matrix = outputs.matrixCSV(study);
    return study.matrix;
  }

  function spatialFiles(zip, study) {
    zip.file('per_peak_screening.csv', outputs.decisionsCSV(study));
    zip.file('spatial_descriptors_15.csv', outputs.descriptorsCSV(study));
    zip.file('retained_peak_response_matrix.csv', currentMatrix(study));
    zip.file('spatial_run_record.json', JSON.stringify({
      ...study.audit, counts: study.meta.counts, manualOverrideCount: study.manualCount, manualEdits: study.manualEdits,
    }, null, 2));
  }

  async function downloadSpatial() {
    const study = state.study;
    if (!study || study.packing) return;
    study.packing = true;
    $('download-spatial').disabled = true;
    $('screen-status').textContent = 'Preparing the files for this run…';
    try {
      const zip = new JSZip();
      spatialFiles(zip, study);
      const output = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
      if (state.study !== study) return;
      files.download(output, 'MSI-Simpler_' + study.meta.decisionMode + '_screening.zip');
      $('screen-status').textContent = 'Download started.';
    } catch (error) {
      if (state.study === study) $('screen-status').textContent = 'Save failed.' + error.message;
    } finally {
      study.packing = false;
      $('download-spatial').disabled = false;
    }
  }

  function decodeTable(buffer) {
    const bytes = new Uint8Array(buffer);
    if (bytes[0] === 255 && bytes[1] === 254) {
      return { text: new TextDecoder('utf-16le', { fatal: true }).decode(bytes), encoding: 'UTF-16LE' };
    }
    if (bytes[0] === 254 && bytes[1] === 255) {
      return { text: new TextDecoder('utf-16be', { fatal: true }).decode(bytes), encoding: 'UTF-16BE' };
    }
    try {
      return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'UTF-8' };
    } catch {
      return { text: new TextDecoder('gb18030', { fatal: true }).decode(bytes), encoding: 'GB18030' };
    }
  }

  async function loadLocalMatrix(file, run) {
    if (!/\.(csv|tsv|txt|xlsx)$/i.test(file.name)) {
      throw new Error('Choose a CSV, TSV or XLSX response matrix.');
    }
    const excel = /\.xlsx$/i.test(file.name);
    if (!excel && /^Raw output\b/i.test(await file.slice(0, 128).text())) {
      throw new Error('This is an HDI pixel-intensity file. Choose a response matrix with one sample per row and one feature per column.');
    }
    const bytes = await file.arrayBuffer();
    if (run.controller.signal.aborted) throw new DOMException('Cancelled', 'AbortError');
    const source = { name: file.name, bytes: bytes.byteLength, sha256: await files.hash(bytes), kind: 'local_response_table' };
    if (excel) {
      const result = await MSIMatrixXLSX.read(bytes, (message) => {
        if (state.run === run && !run.controller.signal.aborted) $('run-status').textContent = message;
      });
      return isotope.fromRows(result.rows, { ...source, sheet: result.sheet, sheets: result.sheetCount });
    }
    const decoded = decodeTable(bytes);
    return isotope.parseMatrix(decoded.text, { ...source, encoding: decoded.encoding });
  }

  function showGroupProgress({ stage, done, total }) {
    if (stage === 'mass') {
      setPhase(groupPhases[1], 'done', number.format(total) + ' candidate pairs');
    } else if (stage === 'correlation') {
      setPhase(groupPhases[2], done === total ? 'done' : 'running',
        number.format(done) + ' / ' + number.format(total) + ' feature pairs');
    } else if (stage === 'merge') {
      setPhase(groupPhases[3], 'running', 'Checking mass steps of ' + number.format(total) + ' features');
    }
    const meter = $('run-progress');
    if (stage === 'correlation' && total) {
      meter.max = total;
      meter.value = done;
    } else {
      meter.removeAttribute('value');
    }
  }

  function calculate(matrix, run) {
    const { signal } = run.controller;
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(new DOMException('Cancelled', 'AbortError'));
        return;
      }
      const worker = new Worker('isotope-worker.js');
      const finish = (error, result) => {
        worker.terminate();
        signal.removeEventListener('abort', abort);
        if (error) reject(error);
        else resolve(result);
      };
      const abort = () => finish(new DOMException('Cancelled', 'AbortError'));
      signal.addEventListener('abort', abort, { once: true });
      worker.onmessage = ({ data }) => {
        if (data.type === 'progress') {
          if (state.run === run && !signal.aborted) showGroupProgress(data);
          return;
        }
        if (data.type === 'complete') finish(null, data.result);
        else finish(new Error(data.message));
      };
      worker.onerror = () => finish(new Error('Isotope grouping was interrupted; try again.'));
      worker.postMessage({ matrix, options: {} });
    });
  }

  function prepareMatrix(file) {
    stopGroup();
    const run = { file, study: file ? null : state.study, controller: new AbortController(), packing: false };
    state.run = run;
    state.mode = file ? 'matrix' : 'spatial';
    $('group-result').hidden = true;
    $('continue-export').hidden = true;
    $('grouping-subtitle').textContent = file?.name ||
      (run.study.meta.decisionMode === 'paper_reference' ? 'Paper reference · ' : 'Automatic model · ') +
      number.format(run.study.meta.samples) + ' commercial samples × ' +
      number.format(run.study.meta.counts.retain) + ' retained features from this run';
    for (const row of groupPhases) setPhase(row, 'waiting', '');
    $('run-status').textContent = '';
    $('run-status').classList.remove('error');
    $('run-progress').hidden = true;
    $('start-group').hidden = false;
    $('start-group').textContent = 'Start grouping';
    $('cancel-run').hidden = true;
    $('retry-own').hidden = !file;
    show('grouping');
  }

  function nextFromScreening() {
    if (!state.study?.meta.counts.retain) return;
    if (state.run?.study === state.study) show('grouping');
    else prepareMatrix();
  }

  function groupStopped(run, detail, error) {
    run.interrupted = true;
    const active = groupPhases.find((row) => row.dataset.state === 'running');
    if (active) setPhase(active, 'interrupted');
    $('run-status').textContent = detail;
    $('run-status').classList.toggle('error', error);
    $('run-progress').hidden = true;
    $('cancel-run').hidden = true;
    $('start-group').hidden = false;
    $('start-group').textContent = 'Run again';
    $('retry-own').hidden = !run.file;
  }

  async function startGroup() {
    if (state.run?.interrupted) prepareMatrix(state.run.file);
    const run = state.run;
    if (!run || run.started) return;
    run.started = new Date().toISOString();
    setPhase(groupPhases[0], 'running', 'Check samples and feature columns');
    $('run-status').textContent = '';
    $('run-progress').hidden = false;
    $('run-progress').removeAttribute('value');
    $('start-group').hidden = true;
    $('cancel-run').hidden = false;
    $('retry-own').hidden = true;
    try {
      run.matrix = run.file ? await loadLocalMatrix(run.file, run) :
        isotope.parseMatrix(currentMatrix(run.study), { ...run.study.meta.source, kind: run.study.meta.decisionMode === 'paper_reference' ? 'single_slide_reference_roi_matrix' : 'single_slide_ml_screened_roi_matrix', decisionMode: run.study.meta.decisionMode });
      if (state.run !== run || run.controller.signal.aborted) return;
      setPhase(groupPhases[0], 'done', number.format(run.matrix.samples.length) + ' samples × ' +
        number.format(run.matrix.features.length) + ' features');
      setPhase(groupPhases[1], 'running');
      run.result = await calculate(run.matrix, run);
      if (state.run !== run || run.controller.signal.aborted) return;
      run.merged = run.result.groups.filter((group) => group.members.length > 1);
      renderGroup(run);
      updateSteps();
    } catch (error) {
      if (state.run === run && !run.controller.signal.aborted) groupStopped(run, error.message, true);
    }
  }

  function renderGroup(run) {
    const { matrix, result } = run;
    setPhase(groupPhases[3], 'done', number.format(run.merged.length) + ' isotope groups · ' +
      number.format(result.removedCount) + ' grouped columns');
    $('run-progress').hidden = true;
    $('cancel-run').hidden = true;
    $('retry-own').hidden = !run.file;
    $('run-status').textContent = 'Grouping complete.';
    $('group-result').hidden = false;
    $('continue-export').hidden = false;
    $('group-input').textContent = number.format(result.inputCount);
    $('group-output').textContent = number.format(result.outputCount);
    $('group-removed').textContent = number.format(result.removedCount);
    $('group-samples').textContent = number.format(matrix.samples.length);
    $('group-warning').hidden = !result.conflicts.length;
    $('group-warning').textContent = result.conflicts.length
      ? '' + number.format(result.conflicts.length) + ' groups have conflicting mass steps; their features are reported separately.' : '';
    $('group-search').value = '';
    state.groupPage = 0;
    renderGroupTable();
  }

  function renderGroupTable() {
    const run = state.run;
    if (!run?.result) return;
    const search = $('group-search').value.toLowerCase().trim();
    const groups = run.merged.filter((g) => !search || g.members.some((i) =>
      run.matrix.features[i].id.toLowerCase().includes(search)));
    const pages = Math.max(1, Math.ceil(groups.length / GROUP_PAGE_SIZE));
    state.groupPage = Math.max(0, Math.min(state.groupPage, pages - 1));
    const start = state.groupPage * GROUP_PAGE_SIZE;
    const body = $('group-rows');
    body.replaceChildren();
    for (const group of groups.slice(start, start + GROUP_PAGE_SIZE)) {
      const rep = run.matrix.features[group.representative];
      const siblings = group.members.filter((index) => index !== group.representative)
        .map((index) => run.matrix.features[index].id);
      const row = body.insertRow();
      row.insertCell().textContent = rep.id;
      row.insertCell().textContent = siblings.join(', ');
      row.insertCell().textContent = group.charge ? '+' + group.charge : '—';
      const r = group.minCorrelations;
      row.insertCell().textContent = r ? r.pearson.toFixed(4) + ' / ' + r.spearman.toFixed(4) : '—';
    }
    if (!groups.length) {
      const cell = body.insertRow().insertCell();
      cell.colSpan = 4;
      cell.textContent = run.merged.length ? 'No matching group found' : 'No isotope groups; every feature is kept separately';
    }
    $('group-table-count').textContent = search ? number.format(groups.length) + ' groups' : '';
    $('group-page').textContent = (state.groupPage + 1) + ' / ' + pages;
    $('group-prev').disabled = state.groupPage === 0;
    $('group-next').disabled = state.groupPage + 1 >= pages;
  }

  function showExport() {
    const run = state.run;
    if (!run?.result) return;
    $('export-summary').textContent = (run.study ? (run.study.meta.decisionMode === 'paper_reference' ? 'Paper reference · ' : 'Automatic model · ') : '') + number.format(run.matrix.samples.length) + ' samples · ' +
      number.format(run.result.outputCount) + ' representative features';
    $('export-spatial').hidden = !run.study;
    if (!run.packing) $('export-status').textContent = '';
    show('export');
  }

  function runRecord(run) {
    const { matrix, result } = run;
    return {
      software: 'MSI-Simpler 1.0 · Paper Reference',
      isotopeEngine: result.version,
      started: run.started,
      completed: result.createdAt,
      source: matrix.source,
      scope: result.scope,
      slideLabel: result.slideLabel,
      plateMapping: matrix.plateMapping,
      samples: matrix.samples.map(({ id, plate }) => ({ id, plate })),
      correlationSampleCount: result.trainingIndices.length,
      candidatePairs: result.candidates.length,
      inputPeaks: result.inputCount,
      representatives: result.outputCount,
      removedIsotopeColumns: result.removedCount,
      mergedGroups: run.merged.length,
      parameters: result.parameters,
      responsePolicy: result.policy,
      spatialSource: run.study?.meta.source,
      screening: run.study ? { decisionMode: run.study.meta.decisionMode, algorithm: run.study.audit.decisionEngine,
        paperReference: run.study.audit.paperReference, modelRole: run.study.audit.modelRole,
        modelAlgorithm: run.study.meta.model.algorithm, modelSha256: run.study.meta.model.sha256,
        modelCounts: run.study.meta.modelCounts, counts: run.study.meta.counts,
        threshold: run.study.meta.model.threshold, manualOverrideCount: run.study.manualCount } : undefined,
    };
  }

  async function downloadZip() {
    const run = state.run;
    if (!run?.result || run.packing) return;
    run.packing = true;
    $('download-zip').disabled = true;
    $('download-matrix').disabled = true;
    $('export-status').textContent = 'Preparing the result package…';
    try {
      const zip = new JSZip();
      zip.file('representative_response_matrix.csv', isotope.representativeCSV(run.matrix, run.result));
      zip.file('isotope_group_members.csv', isotope.membersCSV(run.matrix, run.result));
      zip.file('candidate_pairs.csv', isotope.candidatesCSV(run.matrix, run.result));
      zip.file('run_record.json', JSON.stringify(runRecord(run), null, 2));
      if (run.study) spatialFiles(zip, run.study);
      const output = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
      if (state.run !== run) return;
      files.download(output, 'MSI-Simpler_' + (run.study?.meta.decisionMode || 'matrix') + '_' + new Date().toISOString().slice(0, 10) + '.zip');
      $('export-status').textContent = 'Download started.';
    } catch (error) {
      if (state.run === run) $('export-status').textContent = 'Save failed.' + error.message;
    } finally {
      run.packing = false;
      $('download-zip').disabled = false;
      $('download-matrix').disabled = false;
    }
  }

  function onFile(id, select) {
    $(id).onchange = () => {
      const file = $(id).files[0];
      if (file) select(file);
    };
  }

  function bindDrop(id, select) {
    const drop = $(id);
    drop.ondragover = (event) => { event.preventDefault(); drop.classList.add('is-over'); };
    drop.ondragleave = () => drop.classList.remove('is-over');
    drop.ondrop = (event) => {
      event.preventDefault();
      drop.classList.remove('is-over');
      const file = event.dataTransfer.files[0];
      if (file && location.protocol !== 'file:') select(file);
    };
  }

  function selectHelpTopic(name) {
    const active = helpTopics.find((button) => button.dataset.helpTopic === name) || helpTopics[0];
    for (const button of helpTopics) {
      const selected = button === active;
      button.setAttribute('aria-pressed', String(selected));
      $(button.getAttribute('aria-controls')).hidden = !selected;
    }
    helpDialog.scrollTop = 0;
    return active;
  }

  function openHelp(name) {
    const active = selectHelpTopic(name);
    if (!helpDialog.open) helpDialog.showModal();
    active.focus({ preventScroll: true });
  }

  for (const topic of helpTopics) topic.onclick = () => selectHelpTopic(topic.dataset.helpTopic);
  for (const button of document.querySelectorAll('[data-help-open]')) {
    button.onclick = () => openHelp(button.dataset.helpOpen);
  }

  $('mode-paper').onchange = $('mode-auto').onchange = showMode;
  $('use-auto').onclick = () => {
    if (state.spatialJob || state.study || !state.input) return;
    $('mode-auto').checked = true;
    showMode();
    resetProcess();
  };
  $('mode-paper').checked = true;
  showMode();
  $('choose-hdi').onclick = () => choose('hdi-input');
  onFile('hdi-input', selectHDI);
  bindDrop('hdi-drop', selectHDI);
  $('choose-template').onclick = () => choose('template-input');
  onFile('template-input', setTemplate);
  $('import-matrix').onclick = () => choose('matrix-input');
  onFile('matrix-input', prepareMatrix);
  bindDrop('matrix-drop', prepareMatrix);
  $('home-brand').onclick = home;
  $('change-data').onclick = home;
  $('open-help').onclick = () => openHelp('workflow');
  $('start-spatial').onclick = startSpatial;
  $('cancel-spatial').onclick = cancelSpatial;
  $('view-spatial').onclick = showScreening;
  $('download-spatial').onclick = downloadSpatial;
  $('continue-group').onclick = nextFromScreening;
  $('start-group').onclick = startGroup;
  $('continue-export').onclick = showExport;
  $('retry-own').onclick = () => choose('matrix-input');
  $('cancel-run').onclick = () => {
    const run = state.run;
    if (!run) return;
    run.controller.abort();
    groupStopped(run, 'Grouping cancelled. You can run it again.', false);
  };
  $('group-search').oninput = () => { state.groupPage = 0; renderGroupTable(); };
  $('group-prev').onclick = () => { state.groupPage--; renderGroupTable(); };
  $('group-next').onclick = () => { state.groupPage++; renderGroupTable(); };
  $('download-zip').onclick = downloadZip;
  $('download-matrix').onclick = () => {
    if (!state.run?.result) return;
    files.download(isotope.representativeCSV(state.run.matrix, state.run.result), 'MSI-Simpler_representative_matrix.csv');
    $('export-status').textContent = 'Download started.';
  };
  for (const step of steps) {
    step.onclick = () => {
      const view = step.dataset.view;
      if (view === 'home') home();
      else if (view === 'screening') showScreening();
      else if (view === 'grouping' && state.mode === 'spatial') nextFromScreening();
      else if (view === 'export') showExport();
      else show(view);
    };
  }

  $('try-example').onclick = async () => {
    const button = $('try-example');
    const status = $('home-status');
    button.disabled = true;
    status.classList.remove('error');
    status.textContent = 'Loading the single-slide response matrix…';
    try {
      const fileName = 'response_matrix_slide1_paper_2398.csv';
      const response = await fetch(fileName);
      if (!response.ok) throw new Error('Example data are unavailable.');
      const bytes = await response.arrayBuffer();
      if (await files.hash(bytes) !== 'f7ce718ef0b05ad0e7b8b3caf8fcdc3969b9223f8e9312657a52d8b5106517d7') throw new Error('The example matrix failed the integrity check.');
      if (state.view !== 'home') return;
      status.textContent = '';
      prepareMatrix(new File([bytes], fileName, {type: 'text/csv'}));
      await startGroup();
    } catch (error) {
      status.textContent = error.message + ' You can import the CSV directly.';
      status.classList.add('error');
    } finally { button.disabled = false; }
  };
  showMethodValues();
  if (location.protocol === 'file:') {
    $('launch-error').hidden = false;
    $('try-example').disabled = true;
    $('choose-hdi').disabled = true;
    $('import-matrix').disabled = true;
  } else {
    void pruneCache();
    const topic = new URLSearchParams(location.search).get('help');
    if (topic !== null) openHelp(topic);
  }
})();
