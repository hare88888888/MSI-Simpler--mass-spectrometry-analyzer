'use strict';
importScripts('core.js', 'full-core.js', 'radial-curve.js', 'spatial.js', 'pixel-cache.js',
  'paper-reference.js', 'ml-inference.js', 'ml-descriptors.js', 'ml-output.js');

const C = MSICore, F = MSIFull, P = MSISpatial;
const CACHE_DIR = 'msi-simpler-paper-pixels-v1';
const MODEL_SHA256 = 'ddfd7f7a770f7067cc42bc750928c18bec0ebea6036a6c755f65ae52e1d16867';
const BANK = 64, TILE = 128, CHUNK = 4 * 1024 * 1024;
const SHARD_BYTES = 512 * 1024 * 1024;
const massRange = [100, 1000];
let cancelled = false;
const yieldThread = () => new Promise((resolve) => setTimeout(resolve, 0));

function check(ok, message) {
  if (!ok) throw new Error(message);
}
function stop() {
  if (cancelled) throw new DOMException('This run was cancelled.', 'AbortError');
}
function progress(stage, done, total, info = {}) {
  self.postMessage({ type: 'progress', stage, done, total, ...info });
}

class PixelFile {
  constructor(directory, quota) {
    this.directory = directory;
    this.quota = quota;
    this.shards = [];
  }

  async initialize(features, grid) {
    this.count = features.length;
    this.capacity = grid.nx * grid.ny;
    const peakBytes = this.capacity * 8;
    this.bytes = this.count * peakBytes;
    check(Number.isSafeInteger(this.bytes) && peakBytes > 0, 'Full-peak image capacity is invalid.');
    check(!this.quota || this.bytes + 1024 * 1024 <= this.quota,
      'Local browser storage is insufficient. Full pixels need about ' + (this.bytes / 1e9).toFixed(2) + ' GB.');
    this.peaksPerShard = Math.max(1, Math.floor(SHARD_BYTES / (BANK * peakBytes))) * BANK;
    for (let first = 0; first < this.count; first += this.peaksPerShard) {
      stop();
      const bytes = Math.min(this.count - first, this.peaksPerShard) * peakBytes;
      const file = await this.directory.getFileHandle('pixels-' + this.shards.length + '.f64', { create: true });
      const handle = await file.createSyncAccessHandle();
      this.shards.push({ file, handle, bytes });
      handle.truncate(bytes);
    }
    this.rows = new Float64Array(TILE * this.count);
    this.tile = new Float64Array(TILE * BANK);
    this.firstRow = 0;
    this.rowOffset = 0;
    this.banks = [];
    for (let first = 0; first < this.count; first += BANK) {
      this.banks.push({ first, count: Math.min(BANK, this.count - first),
        shard: this.shards[Math.floor(first / this.peaksPerShard)],
        offset: (first % this.peaksPerShard) * peakBytes });
    }
    progress('read', 0, 0, { features: this.count, capacity: this.capacity, cacheBytes: this.bytes });
  }

  close() {
    for (const shard of this.shards) {
      shard.handle?.close();
      shard.handle = null;
    }
  }

  async snapshots() {
    for (const shard of this.shards) shard.handle.flush();
    this.close();
    const files = await Promise.all(this.shards.map((shard) => shard.file.getFile()));
    check(files.every((file, i) => file.size === this.shards[i].bytes), 'The full-peak image cache was not written completely.');
    return files;
  }

  set(feature, row, value) {
    if (feature === 0) {
      if (row - this.firstRow === TILE) {
        this.flush(TILE);
        this.firstRow = row;
      }
      this.rowOffset = (row - this.firstRow) * this.count;
    }
    this.rows[this.rowOffset + feature] = value;
  }

  transfer(handle, action, values, offset) {
    const view = new Uint8Array(values.buffer, values.byteOffset, values.byteLength);
    let done = 0;
    while (done < view.length) {
      const amount = handle[action](view.subarray(done), { at: offset + done });
      check(amount > 0, 'Access to the full-peak image cache was interrupted. Run in a normal Edge or Chrome window and check free disk space.');
      done += amount;
    }
  }

  flush(rows) {
    stop();
    if (!rows) return;
    for (const bank of this.banks) {
      for (let row = 0; row < rows; row++) {
        const from = row * this.count + bank.first;
        this.tile.set(this.rows.subarray(from, from + bank.count), row * bank.count);
      }
      this.transfer(bank.shard.handle, 'write', this.tile.subarray(0, rows * bank.count), bank.offset + this.firstRow * bank.count * 8);
    }
  }

  finish(recorded) {
    this.flush(recorded - this.firstRow);
    this.rows = null;
    this.tile = null;
  }

  readAndTranspose(bank, recorded, input, output) {
    const used = recorded * bank.count;
    const packed = input.subarray(0, used);
    this.transfer(bank.shard.handle, 'read', packed, bank.offset);
    for (let start = 0; start < recorded; start += TILE) {
      const end = Math.min(recorded, start + TILE);
      for (let f = 0; f < bank.count; f++) {
        for (let row = start; row < end; row++) {
          output[f * recorded + row] = packed[row * bank.count + f];
        }
      }
    }
    this.transfer(bank.shard.handle, 'write', output.subarray(0, used), bank.offset);
  }
}

async function loadModel() {
  const response = await fetch('ml-model.json');
  check(response.ok, 'The bundled machine-learning model could not be read.');
  const bytes = await response.arrayBuffer();
  const sha256 = await C.sha256(bytes);
  check(sha256 === MODEL_SHA256, 'Model integrity check failed; verify the software files.');
  const model = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  const names = MSIMLDescriptors.NAMES;
  check(model.schema === 'msi-hgb-numeric-inference-v1' && model.features.length === names.length &&
    names.every((name, i) => model.features[i] === name) && model.threshold === 0.5, 'The model does not match the 15-descriptor configuration.');
  const info = { algorithm: model.algorithm, version: model.version, sha256, features: model.features,
    descriptorSignificantDigits: MSIMLDescriptors.SIGNIFICANT_DIGITS,
    threshold: model.threshold, trainingPeaks: model.training_n, trees: model.trees.length,
    scoreKind: model.score_kind, validation: { scope: 'first_slide_grouped_holdout', n: 2004, matched: 1988,
      sampleExcluded: 7, sampleN: 486, backgroundRetained: 9, backgroundN: 1518 } };
  return { model, info };
}

async function buildSpatialInputs(aggregate, template, positions, modelInfo) {
  const { samples, blanks } = positions, n = aggregate.features.length;
  const profiles = new Float64Array(n * 3 * P.BINS);
  const responses = new Float64Array(n * samples.length), descriptors = new Float64Array(n * modelInfo.features.length);
  const records = [];
  const read = MSIMLDescriptors.createReader(aggregate, template, positions);
  progress('describe', 0, n);
  for (let f = 0; f < n; f++) {
    const feature = aggregate.features[f], data = read(f);
    descriptors.set(data.descriptors, f * modelInfo.features.length);
    responses.set(data.response, f * samples.length);
    data.profiles.forEach((series, i) => profiles.set(series.map((v) => Number.isFinite(v) ? v : NaN), (f * 3 + i) * P.BINS));
    records.push({ id: Number(feature.id), mz: feature.mzText, ...data.comparison,
      missingDescriptors: data.descriptors.filter((v) => !Number.isFinite(v)).length });
    if ((f + 1) % 160 === 0 || f + 1 === n) {
      progress('describe', f + 1, n);
      await yieldThread();
      stop();
    }
  }
  const grid = template.grid;
  const locations = template.positions.map((p) => ({ id: p.position_id, role: p.role, label: p.user_label,
    x: (Number(p.centre_x_mm) - grid.x0) / grid.dx + 0.5, y: (Number(p.centre_y_mm) - grid.y0) / grid.dy + 0.5,
    radius: p.radius_mm / grid.dx }));
  const meta = { records, samples: samples.length, sampleIds: samples.map((i) => template.positions[i].user_label),
    source: aggregate.source, model: modelInfo, grid: { width: grid.nx, height: grid.ny, positions: locations },
    radial: { bins: P.BINS, widthMm: P.WIDTH,
      series: [samples.length + '-well sample mean', ...blanks.map((i) => template.positions[i].position_id)] } };
  return { meta, profiles, responses, descriptors };
}

async function indexImages(store, aggregate) {
  const total = aggregate.features.length, rows = aggregate.recordedPixels;
  const input = new Float64Array(Math.min(BANK, total) * rows), output = new Float64Array(input.length);
  const maxima = new Float64Array(total), quantileWork = new Float64Array(rows);
  progress('images', 0, total);
  for (const bank of store.banks) {
    stop();
    store.readAndTranspose(bank, rows, input, output);
    for (let i = 0; i < bank.count; i++) {
      maxima[bank.first + i] = MSIPixelCache.displayMax(output.subarray(i * rows, (i + 1) * rows), quantileWork);
    }
    progress('images', bank.first + bank.count, total);
    await yieldThread();
  }
  stop();
  return maxima;
}

async function classifyAndPack(result, model, applied) {
  const { records } = result.meta;
  const counts = { total: records.length, retain: 0, exclude: 0 };
  const modelCounts = { ...counts };
  let differences = 0;
  progress('classify', 0, counts.total);
  for (let f = 0; f < counts.total; f++) {
    const width = model.features.length;
    const score = MSIML.predict(model, result.descriptors.subarray(f * width, (f + 1) * width));
    check(Number.isFinite(score), 'Feature F' + records[f].id + ' has an invalid model score.');
    const mlAction = score >= model.threshold ? 'retain' : 'exclude';
    const reference = applied?.[f];
    const action = reference ? reference.action : mlAction;
    Object.assign(records[f], { score, mlAction, baseAction: action, action });
    if (reference) {
      records[f].paperAction = reference.action;
      records[f].paperCategory = reference.category;
      records[f].paperReason = reference.reason;
      if (reference.action !== mlAction) differences++;
    }
    modelCounts[mlAction]++;
    counts[action]++;
    if ((f + 1) % 160 === 0 || f + 1 === counts.total) {
      if (f + 1 < counts.total) progress('classify', f + 1, counts.total, { retain: counts.retain, exclude: counts.exclude });
      await yieldThread();
      stop();
    }
  }
  result.meta.counts = counts;
  result.meta.modelCounts = modelCounts;
  result.meta.decisionMode = applied ? 'paper_reference' : 'automatic_model';
  result.meta.differences = applied ? differences : null;
  result.matrix = MLScreeningExport.matrixCSV(result);
  progress('classify', counts.total, counts.total, { retain: counts.retain, exclude: counts.exclude });
}

async function run({ file, template, signature, runId, decisionMode }) {
  let dir, collector, failure, published = false;
  const directory = 'run-' + runId;
  const started = new Date().toISOString();
  try {
    check(navigator.storage?.getDirectory, 'Open the software at its local address in Edge or Chrome so the full-peak image cache can be written.');
    check(template?.positions?.length === 44, 'Use a matching template with 44 wells.');
    check(['paper_reference', 'automatic_model'].includes(decisionMode), 'Choose a decision mode.');
    const ref = decisionMode === 'paper_reference'
      ? await PaperReference.prepare(file, template, signature, CHUNK) : null;
    const positions = MSIMLDescriptors.layout(template);
    const header = C.header((await file.slice(0, 1024 * 1024).text()).split(/\r?\n/).slice(0, 4));
    check(header.format === 'hdi_processed_txt', 'Choose the Raw output numeric TXT exported by HDI.');
    progress('setup', 1, 3, { totalHeaderPeaks: header.features.length });
    const masks = P.buildMasks(template);
    const setup = { totalHeaderPeaks: header.features.length, positions: template.positions.length };
    progress('setup', 2, 3, setup);
    const { model, info } = await loadModel();
    progress('setup', 3, 3, { ...setup, descriptorCount: info.features.length });
    stop();
    dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(CACHE_DIR, { create: true });
    const estimate = await navigator.storage.estimate();
    const cache = await dir.getDirectoryHandle(directory, { create: true });
    collector = new PixelFile(cache, estimate.quota ? Math.max(1, estimate.quota - (estimate.usage || 0)) : 0);
    let matches = signature?.size === file.size && signature.chunkBytes === CHUNK;
    let part = 0;
    async function* chunks() {
      for (let offset = 0; offset < file.size; offset += CHUNK) {
        stop();
        const bytes = new Uint8Array(await file.slice(offset, offset + CHUNK).arrayBuffer());
        if (matches && await C.sha256(bytes) !== signature.chunks[part]) {
          if (ref) throw new Error(PaperReference.mismatch);
          matches = false;
        }
        part++;
        yield bytes;
      }
    }
    let reported = 0;
    const lines = C.textLines(chunks(), (bytes) => {
      const now = performance.now();
      if (now - reported > 250) {
        progress('read', Math.min(bytes, file.size), file.size);
        reported = now;
      }
    });
    const source = { id: runId, name: file.name, bytes: file.size, kind: 'hdi_processed_txt', last_modified: file.lastModified };
    const aggregate = await F.readAggregate(lines, template, source, {
      cacheIds: [], massRange, spatialMasks: masks, pixelSink: collector,
      signal: { get aborted() { return cancelled; } },
    });
    const verified = Boolean(matches && part === signature.chunks.length);
    aggregate.source.observed_full_file_sha256 = verified ? signature.sha256 : null;
    aggregate.source.verifiedAgainstReferenceChunks = verified;
    const applied = ref ? PaperReference.bind(ref, aggregate, positions) : null;
    collector.finish(aggregate.recordedPixels);
    progress('read', file.size, file.size, { features: aggregate.features.length, pixels: aggregate.recordedPixels,
      cacheBytes: collector.bytes });
    stop();

    const result = await buildSpatialInputs(aggregate, template, positions, info);
    const maxima = await indexImages(collector, aggregate);
    await classifyAndPack(result, model, applied);
    const pixelFiles = await collector.snapshots();
    stop();
    const order = aggregate.previewDataset.cells;
    const audit = { app: 'MSI-Simpler 1.0 · Paper Reference',
      decisionMode: result.meta.decisionMode,
      decisionEngine: ref ? 'archived_rule_guided_reference' : 'histogram_gradient_boosting',
      paperReference: ref ? { ...ref.metadata, sourceVerified: true, matchedFeatures: applied.length,
        counts: { ...result.meta.counts }, differencesFromModel: result.meta.differences } : null,
      modelRole: ref ? 'comparison_only' : 'screening',
      initialCounts: { ...result.meta.counts },
      started, completed: new Date().toISOString(), source: aggregate.source, massRange,
      template_id: template.template_id, registration: template.registration_status, model: info,
      samples: result.meta.samples, positions: template.positions.length,
      modelCounts: { ...result.meta.modelCounts }, recordedPixels: aggregate.recordedPixels, missingGridPixels: aggregate.missingGridPixels,
      imageCache: { allFeatures: result.meta.counts.total, bytes: collector.bytes, shards: pixelFiles.length, valueType: 'Float64' },
      stageOrder: ['setup','read','describe','images','classify'] };
    self.postMessage({ type: 'complete', ...result, order, maxima, pixelFiles,
      bankSize: BANK, peaksPerShard: collector.peaksPerShard, capacity: collector.capacity, recordedPixels: aggregate.recordedPixels, audit },
      [result.profiles.buffer, result.responses.buffer, result.descriptors.buffer, order.buffer, maxima.buffer]);
    published = true;
  } catch (error) {
    failure = error;
  } finally {
    collector?.close();
    if (dir && !published) await dir.removeEntry(directory, { recursive: true }).catch(() => {});
  }
  if (failure) self.postMessage({ type: 'error', message: failure.name === 'QuotaExceededError'
    ? 'Browser storage is nearly full. Run in a normal Edge or Chrome window and check free disk space.'
    : failure.message || String(failure), cancelled });
}

self.onmessage = ({ data }) => {
  if (data.kind === 'cancel') cancelled = true;
  else if (data.kind === 'start') run(data);
};

