/* All peak columns are aggregated. Optional pixelSink captures every original value without changing statistics. */
(function (root, factory) {
  const api = factory(typeof module === 'object' && module.exports ? require('./core.js') : root.MSICore);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MSIFull = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (C) {
  'use strict';
  const VERSION = '0.2.0', DEFAULT_CACHE = [1, 2, 9, 103, 235, 289, 962];
  const ensure = (ok, message) => { if (!ok) throw new Error(message); };
  function numeric(value, label) {
    ensure(String(value).trim() !== '', `${label} is empty`);
    const v = Number(value); ensure(Number.isFinite(v), `${label} is not a finite number`); return v;
  }
  async function readAggregate(lines, template, source = {}, options = {}) {
    const masks = C.buildMasks(template), g = template.grid, regions = template.positions.length;
    const cacheIds = options.cacheIds || DEFAULT_CACHE;
    ensure(cacheIds.length <= 32, 'The pixel cache holds at most 32 peak columns');
    const scans = [], cells = [], xs = [], ys = [], seenScans = new Set();
    const cellToRow = new Int32Array(g.nx * g.ny).fill(-1), recordedByRegion = new Uint32Array(regions);
    const headings = []; let h, features, cachedFeatures, cachedValues, stats, globalZeros, globalMissing;
    let corrections, cents, lineNo = 0, largestLine = 0, spatial = null;
    const spatialMasks = options.spatialMasks;
    if (spatialMasks) ensure(spatialMasks.lookup.length === g.nx * g.ny, 'Spatial zone grid mismatch');
    for await (const rawLine of lines) {
      lineNo++; const line = lineNo === 1 ? rawLine.replace(/^\uFEFF/, '') : rawLine;
      if (!h) {
        headings.push(line);
        if (headings[0].trim() === 'Raw output' && headings.length < 4) continue;
        h = C.header(headings);
        const [minMass, maxMass] = options.massRange || [50, 1000];
        features = h.features.filter(f => f.mz >= minMass && f.mz <= maxMass);
        ensure(features.length > 0 && features.length <= 50000, 'No peak columns in the selected m/z range, or the range exceeds the capacity of this build');
        if(options.pixelSink)await options.pixelSink.initialize(features,g);
        const n = features.length * regions;
        stats = {sum: new Float64Array(n), min: new Float64Array(n).fill(Infinity), max: new Float64Array(n).fill(-Infinity),
          valid: new Uint32Array(n), zeros: new Uint32Array(n), missing: new Uint32Array(n), exact: new Uint8Array(n).fill(1)};
        corrections = new Float64Array(n); cents = new Float64Array(n);
        if (spatialMasks) {
          const sn = spatialMasks.groups.length * features.length;
          spatial = {schema:'msi-spatial-bins-v1', config:spatialMasks.config, groups:spatialMasks.groups,
            expected:spatialMasks.expected, recorded:new Uint32Array(spatialMasks.groups.length),
            sum:new Float64Array(sn), valid:new Uint32Array(sn), zeros:new Uint32Array(sn), missing:new Uint32Array(sn)};
        }
        globalZeros = new Uint32Array(features.length); globalMissing = new Uint32Array(features.length);
        cachedFeatures = cacheIds.map(id => features.find(f => f.id === id)).filter(Boolean);
        cachedValues = cachedFeatures.map(() => []); continue;
      }
      if (line.trim() === '') continue;
      if (options.signal?.aborted) throw new Error('Read cancelled');
      largestLine = Math.max(largestLine, line.length);
      const fields = line.split(h.format === 'hdi_processed_txt' ? '\t' : ',');
      ensure(fields.length === h.fieldCount, `Line ${lineNo} has ${fields.length} columns; expected ${h.fieldCount}`);
      const scan = numeric(fields[0], `Line ${lineNo}: scan ID`), x = numeric(fields[1], 'x'), y = numeric(fields[2], 'y');
      ensure(Number.isSafeInteger(scan) && scan > 0 && !seenScans.has(scan), `Line ${lineNo}: scan ID is invalid or duplicated`);
      const ix = Math.round((x - g.x0) / g.dx), iy = Math.round((y - g.y0) / g.dy);
      ensure(ix >= 0 && ix < g.nx && iy >= 0 && iy < g.ny && Math.abs(x - g.x0 - ix * g.dx) < 1e-6 && Math.abs(y - g.y0 - iy * g.dy) < 1e-6, `Line ${lineNo}: coordinates are not on the fixed grid`);
      const cell = iy * g.nx + ix, region = masks.lookup[cell];
      ensure(cellToRow[cell] === -1, `Line ${lineNo}: duplicated coordinates`);
      const offset = region * features.length;
      const sg = spatialMasks ? spatialMasks.lookup[cell] : -1, so = sg * features.length;
      if (sg >= 0) spatial.recorded[sg]++;
      if (region !== -1) recordedByRegion[region]++;
      for (let f = 0; f < features.length; f++) {
        const text = fields[features[f].field];
        const trimmed = text.trim();
        const missing = trimmed === '' || trimmed.toUpperCase() === 'NA';
        if (missing) { if(options.pixelSink)options.pixelSink.set(f,scans.length,NaN);globalMissing[f]++; if (region !== -1) stats.missing[offset + f]++; if(sg>=0)spatial.missing[so+f]++; continue; }
        const value = Number(text);
        if (!Number.isFinite(value) || value < 0) throw new Error(`Line ${lineNo}, feature F${features[f].id}: intensity is invalid (negative or non-finite)`);
        if(options.pixelSink)options.pixelSink.set(f,scans.length,value);
        if (value === 0) globalZeros[f]++;
        if (sg >= 0) { const sk=so+f; spatial.valid[sk]++; spatial.sum[sk]+=value; if(value===0)spatial.zeros[sk]++; }
        if (region === -1) continue;
        const k = offset + f; stats.valid[k]++;
        if (value === 0) {
          stats.zeros[k]++;
          if (stats.min[k] > 0) stats.min[k] = 0;
          if (stats.max[k] < 0) stats.max[k] = 0;
          continue;
        }
        if (value < stats.min[k]) stats.min[k] = value;
        if (value > stats.max[k]) stats.max[k] = value;
        const sum = stats.sum[k], next = sum + value;
        corrections[k] += Math.abs(sum) >= value ? (sum - next) + value : (value - next) + sum;
        stats.sum[k] = next;
        if (stats.exact[k]) {
          const scaled = Math.round(value * 100), total = cents[k] + scaled;
          if (!Number.isSafeInteger(scaled) || scaled / 100 !== value || !Number.isSafeInteger(total)) stats.exact[k] = 0;
          else cents[k] = total;
        }
      }
      cachedFeatures.forEach((f, i) => {
        const text = fields[f.field].trim(); cachedValues[i].push(text === '' || text.toUpperCase() === 'NA' ? NaN : Number(text));
      });
      cellToRow[cell] = scans.length; seenScans.add(scan); scans.push(scan); cells.push(cell); xs.push(x); ys.push(y);
    }
    ensure(h && scans.length > 0, 'The file contains no readable pixel records');
    if(spatial) for(const value of spatial.sum) ensure(Number.isFinite(value), 'Total spatial-zone response exceeds the numeric range; output stopped');
    for (let k = 0; k < stats.sum.length; k++) {
      if (!stats.valid[k]) { stats.sum[k] = NaN; stats.min[k] = NaN; stats.max[k] = NaN; continue; }
      stats.sum[k] = stats.exact[k] ? cents[k] / 100 : stats.sum[k] + corrections[k];
      ensure(Number.isFinite(stats.sum[k]), 'Total intensity exceeds the numeric range; output stopped');
    }
    const metadata = {...source, format: h.format};
    const previewDataset = {source: metadata, allFeatureCount: h.features.length, features: cachedFeatures,
      scans: Float64Array.from(scans), cells: Int32Array.from(cells), xs: Float64Array.from(xs), ys: Float64Array.from(ys),
      values: cachedValues.map(v => Float64Array.from(v)), cellToRow,
      recordedPixels: scans.length, missingGridPixels: g.nx * g.ny - scans.length};
    const members = masks.cells.map((list, r) => ({position_id: template.positions[r].position_id,
      rows: list.map(cell => cellToRow[cell]).filter(i => i !== -1), expected: list.length}));
    return {schema: 'msi-simpler-full-aggregate-v1', version: VERSION, source: metadata, features,
      totalHeaderFeatures: h.features.length, inRangeFeatures: features.length, rowCount: features.length * regions,
      recordedPixels: scans.length, missingGridPixels: g.nx * g.ny - scans.length,
      isFullHDIScope: h.format === 'hdi_processed_txt', regions, recordedByRegion,
      stats, globalZeros, globalMissing, previewDataset, members, ...(spatial ? {spatial} : {}),
      retainedStatisticsBytes: Object.values(stats).reduce((n, a) => n + a.byteLength, 0),
      retainedPixelFeatureCount: cachedFeatures.length, largestLineCharacters: largestLine};
  }
  function getRow(a, template, f, r) {
    const feature = a.features[f], p = template.positions[r], k = r * a.features.length + f, valid = a.stats.valid[k];
    ensure(feature && p, 'Peak column or position does not exist');
    return {source_file: a.source.name || '', source_instance_id: a.source.id || '', source_format: a.source.format,
      function_id: template.function_id, feature_id: feature.id, exported_mz: feature.mzText,
      position_id: p.position_id, user_label: p.user_label, role: p.role, blank_type: p.blank_type || '',
      replicate_relationship: p.replicate_relationship || '', production_batch: p.production_batch || '', reference_lot: p.reference_lot || '',
      registration_status: template.registration_status, centre_x_mm: p.centre_x_mm, centre_y_mm: p.centre_y_mm, radius_mm: p.radius_mm,
      expected_grid_pixels: a.members[r].expected, recorded_pixels: a.recordedByRegion[r],
      missing_grid_pixels: a.members[r].expected - a.recordedByRegion[r], valid_intensity_pixels: valid,
      missing_intensity_values: a.stats.missing[k], zero_pixels: a.stats.zeros[k],
      sum_intensity: valid ? a.stats.sum[k] : null, mean_intensity: valid ? a.stats.sum[k] / valid : null,
      min_intensity: valid ? a.stats.min[k] : null, max_intensity: valid ? a.stats.max[k] : null,
      mean_denominator: valid, precision_mode: a.stats.exact[k] ? 'safe_integer_cents' : 'compensated_float64'};
  }
  function featureSummary(a, template, f) {
    let means = 0, available = 0, positive = 0, zeros = 0, valid = 0;
    template.positions.forEach((p, r) => {
      if (p.role !== 'commercial') return;
      const k = r * a.features.length + f, count = a.stats.valid[k];
      if (count) { const mean = a.stats.sum[k] / count; means += mean; available++; if (mean > 0) positive++; }
      zeros += a.stats.zeros[k]; valid += count;
    });
    return {commercialMean: available ? means / available : null, availableCommercialPositions: available,
      positiveCommercialPositions: positive, zeroFraction: valid ? zeros / valid : null};
  }
  function legacyResult(a, template, featureIds = DEFAULT_CACHE) {
    const rows = [];
    for (let f = 0; f < a.features.length; f++) if (featureIds.includes(a.features[f].id))
      for (let r = 0; r < a.regions; r++) rows.push(getRow(a, template, f, r));
    return {rows, members: a.members, dataset: a.previewDataset};
  }
  function nativeCheck(a, template, baseline) {
    const adjustment = template.registration_adjustment;
    if (adjustment && (adjustment.dx_mm !== 0 || adjustment.dy_mm !== 0))
      return {available: false, applicable: false, passed: null,
        reason: 'Wells were shifted; the original 484-scan reference applies only to the original position and does not decide pass or fail at the new position',
        base_template_sha256: adjustment.base_template_sha256};
    return C.nativeCheck(legacyResult(a, template, [baseline.feature_id]), baseline);
  }
  function fingerprintBytes(a, templateSha) {
    const header = new TextEncoder().encode(JSON.stringify({schema: a.schema, version: VERSION, template_sha256: templateSha,
      features: a.features.map(f => [f.id, f.mzText]), recorded: a.recordedPixels, missing_grid: a.missingGridPixels,
      arrays: ['sum:f64','min:f64','max:f64','valid:u32','zeros:u32','missing:u32','exact:u8','recordedByRegion:u32',
        'globalZeros:u32','globalMissing:u32','scans:f64','cells:i32','xs:f64','ys:f64'], byte_order: 'little-endian',
      ...(a.spatial?{spatial_config:a.spatial.config,spatial_groups:a.spatial.groups,
        additional_arrays:['spatial_expected:u32','spatial_recorded:u32','spatial_sum:f64','spatial_valid:u32','spatial_zeros:u32','spatial_missing:u32']}: {})}));
    // These typed-array bytes have an explicit format and are not a full-source-file hash.
    const littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
    ensure(littleEndian, 'This statistics fingerprint requires a little-endian host');
    const arrays = [...Object.values(a.stats), a.recordedByRegion, a.globalZeros, a.globalMissing,
      a.previewDataset.scans, a.previewDataset.cells, a.previewDataset.xs, a.previewDataset.ys];
    if(a.spatial)arrays.push(a.spatial.expected,a.spatial.recorded,a.spatial.sum,a.spatial.valid,a.spatial.zeros,a.spatial.missing);
    const bytes = new Uint8Array(4 + header.length + arrays.reduce((n, array) => n + array.byteLength, 0));
    new DataView(bytes.buffer).setUint32(0, header.length, true); bytes.set(header, 4);
    let offset = 4 + header.length;
    for (const array of arrays) { bytes.set(new Uint8Array(array.buffer, array.byteOffset, array.byteLength), offset); offset += array.byteLength; }
    return bytes;
  }
  function quote(value) {
    if (value === null || value === undefined) return '';
    let text = String(value); if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = "'" + text;
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  }
  const EXTRA_FIELDS = ['template_sha256','aggregate_sha256','analysis_mz_min','analysis_mz_max','intensity_threshold','additional_normalization','software_version','feature_scope'];
  function rowLine(row, fields, a, templateSha) {
    const data = {...row, template_sha256: templateSha, aggregate_sha256: a.aggregateSha256 || '',
      analysis_mz_min: 50, analysis_mz_max: 1000, intensity_threshold: 'none', additional_normalization: 'none',
      software_version: VERSION, feature_scope: a.isFullHDIScope ? 'all_exported_columns_in_range' : 'validation_subset'};
    return fields.map(field => {
      const value = data[field];
      if (typeof value === 'number' && /^(sum|min|max)_intensity$/.test(field) && data.precision_mode === 'safe_integer_cents') return value.toFixed(2);
      return quote(value);
    }).join(',');
  }
  async function* longCSVChunks(a, template, templateSha, featureIndexes) {
    const selected = featureIndexes || a.features.map((_, i) => i);
    const fields = [...Object.keys(getRow(a, template, selected[0], 0)), ...EXTRA_FIELDS];
    yield '\uFEFF' + fields.join(',') + '\r\n';
    let chunk = [];
    for (let i = 0; i < selected.length; i++) {
      for (let r = 0; r < a.regions; r++) chunk.push(rowLine(getRow(a, template, selected[i], r), fields, a, templateSha));
      if (chunk.length >= 2200 || i === selected.length - 1) { yield chunk.join('\r\n') + '\r\n'; chunk = []; }
    }
  }
  async function* matrixCSVChunks(a, template, templateSha) {
    const prefix = ['source_file','feature_id','exported_mz','registration_status','template_sha256','aggregate_sha256','mean_definition'];
    yield '\uFEFF' + [...prefix, ...template.positions.map(p => p.position_id)].join(',') + '\r\n';
    let chunk = [];
    for (let f = 0; f < a.features.length; f++) {
      const values = [a.source.name, a.features[f].id, a.features[f].mzText, template.registration_status, templateSha,
        a.aggregateSha256 || '', 'all_valid_recorded_pixels_including_true_zeros'];
      for (let r = 0; r < a.regions; r++) { const k = r * a.features.length + f; values.push(a.stats.valid[k] ? a.stats.sum[k] / a.stats.valid[k] : null); }
      chunk.push(values.map(quote).join(','));
      if (chunk.length === 250 || f === a.features.length - 1) { yield chunk.join('\r\n') + '\r\n'; chunk = []; }
    }
  }
  function membersCSV(a, template, templateSha) { return C.membersCSV([{members: a.members, dataset: a.previewDataset}], templateSha, template); }
  function auditSummary(a, template, templateSha, baseline) {
    return {schema: a.schema, software_version: VERSION, template_sha256: templateSha, template,
      source: a.source, aggregate_sha256: a.aggregateSha256 || null, aggregate_hash_scope: 'regional_statistics_and_spatial_records_not_original_file',
      total_header_features: a.totalHeaderFeatures, in_range_peak_columns: a.inRangeFeatures, regional_statistic_rows: a.rowCount,
      feature_scope: a.isFullHDIScope ? 'all_exported_columns_in_range' : 'validation_subset',
      recorded_pixels: a.recordedPixels, missing_grid_pixels: a.missingGridPixels,
      cached_pixel_feature_ids: a.previewDataset.features.map(f => f.id), retained_statistics_bytes: a.retainedStatisticsBytes,
      analysis_parameters: {mz_range: [50,1000], intensity_threshold: 'none', additional_normalization: 'none',
        mean_denominator: 'valid recorded intensities including true zeros; missing values excluded and counted'},
      native_484_check: nativeCheck(a, template, baseline), features: a.features,
      circle_members: a.members.map(m => ({position_id: m.position_id, expected_grid_pixels: m.expected,
        recorded_pixels: m.rows.length, scan_ids: m.rows.map(i => a.previewDataset.scans[i])})),
      limits: ['independently_verified: physical well-boundary registration was verified independently','Scope is the peak list exported by HDI; the complete raw spectrum cannot be reconstructed',
        'Declared source hashes are kept separate from the statistics fingerprint of this run; an unmeasured full-file hash is not presented as verified',
        'The 44-well mean image is a zone summary; a true pixel image must read the corresponding pixel values', 'Two wells without sample are not solvent or preparation blanks']};
  }
  return {VERSION, DEFAULT_CACHE, readAggregate, getRow, featureSummary, legacyResult, nativeCheck, fingerprintBytes,
    longCSVChunks, matrixCSVChunks, membersCSV, auditSummary};
});
