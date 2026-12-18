/* Numerical calculations never read a canvas or display setting. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MSICore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const VERSION = '0.1.0';
  const MAX_FEATURES = 64;
  const ANALYSIS_RANGE = [50, 1000];
  function requireThat(condition, message) { if (!condition) throw new Error(message); }
  function number(text, label) {
    requireThat(String(text).trim() !== '', `${label} is empty`);
    const value = Number(text);
    requireThat(Number.isFinite(value), `${label} is not a finite number`);
    return value;
  }
  function header(lines) {
    requireThat(lines.length > 0, 'The file is empty');
    const first = lines[0].replace(/^\uFEFF/, '').trim();
    let features, format, headerLines, fieldCount;
    if (first === 'Raw output') {
      requireThat(lines.length >= 4, 'The HDI file is missing its four header lines');
      const ids = lines[2].split('\t').slice(3);
      const masses = lines[3].split('\t').slice(3);
      requireThat(ids.length > 0 && ids.length === masses.length, 'HDI feature IDs do not match the m/z header');
      requireThat(lines[1].split('\t').length === ids.length + 3, 'HDI line 2: header column count mismatch');
      features = masses.map((mz, i) => ({id: number(ids[i], 'Feature ID'), mz: number(mz, 'm/z'), mzText: mz.trim(), field: i + 3}));
      format = 'hdi_processed_txt'; headerLines = 4; fieldCount = features.length + 6;
    } else {
      const fields = first.split(',');
      requireThat(fields.slice(0, 3).join(',') === 'pixel_id,x_mm,y_mm', 'Expected an HDI Raw output TXT or a verification pixel CSV');
      features = fields.slice(3).map((value, i) => {
        const match = /^F(\d+)_mz_(\d+(?:\.\d+)?)$/.exec(value);
        requireThat(match, `CSV column ${i + 4}: unrecognised header`);
        return {id: Number(match[1]), mz: Number(match[2]), mzText: match[2], field: i + 3};
      });
      format = 'derived_selected_pixel_csv'; headerLines = 1; fieldCount = fields.length;
    }
    const ids = new Set();
    for (const f of features) {
      requireThat(Number.isSafeInteger(f.id) && f.id > 0 && !ids.has(f.id), 'Feature IDs must be unique positive integers');
      requireThat(f.mz > 0, 'm/z must be greater than 0'); ids.add(f.id);
    }
    return {format, headerLines, fieldCount, features};
  }
  function validateTemplate(template) {
    requireThat(template.schema === 'msi-simpler-circle-template-v1', 'Unsupported template format');
    requireThat(['candidate_unverified', 'independently_verified'].includes(template.registration_status), 'Unsupported template registration status');
    const g = template.grid;
    requireThat(g && [g.x0, g.y0, g.dx, g.dy].every(Number.isFinite), 'The template has no numeric grid');
    requireThat(g.dx > 0 && g.dy > 0 && Number.isInteger(g.nx) && Number.isInteger(g.ny) && g.nx > 0 && g.ny > 0 && g.nx * g.ny < 10000000, 'Invalid template grid');
    requireThat(Array.isArray(template.positions) && template.positions.length > 0, 'The template has no zones');
    const ids = new Set();
    for (const p of template.positions) {
      requireThat(typeof p.position_id === 'string' && !ids.has(p.position_id), 'Template position IDs are duplicated or invalid'); ids.add(p.position_id);
      requireThat(Number.isFinite(Number(p.centre_x_mm)) && Number.isFinite(Number(p.centre_y_mm)) && p.radius_mm > 0, 'Invalid well parameters');
      requireThat(['commercial', 'reference', 'blank'].includes(p.role), 'Unknown position role');
      requireThat(['candidate_unverified', 'independently_verified'].includes(p.registration_status), 'Inconsistent registration status');
    }
    return template;
  }
  function buildMasks(template) {
    validateTemplate(template);
    const g = template.grid;
    const lookup = new Int16Array(g.nx * g.ny).fill(-1);
    const cells = template.positions.map(() => []);
    template.positions.forEach((p, region) => {
      const cx = Number(p.centre_x_mm), cy = Number(p.centre_y_mm), r = Number(p.radius_mm);
      requireThat(cx - r >= g.x0 - 1e-8 && cy - r >= g.y0 - 1e-8 && cx + r <= g.x0 + (g.nx - 1) * g.dx + 1e-8 && cy + r <= g.y0 + (g.ny - 1) * g.dy + 1e-8, `${p.position_id} is outside the acquisition area`);
      for (let iy = Math.max(0, Math.floor((cy - r - g.y0) / g.dy)); iy <= Math.min(g.ny - 1, Math.ceil((cy + r - g.y0) / g.dy)); iy++) {
        for (let ix = Math.max(0, Math.floor((cx - r - g.x0) / g.dx)); ix <= Math.min(g.nx - 1, Math.ceil((cx + r - g.x0) / g.dx)); ix++) {
          const x = g.x0 + ix * g.dx, y = g.y0 + iy * g.dy;
          if ((x - cx) ** 2 + (y - cy) ** 2 <= r ** 2 + 1e-9) {
            const cell = iy * g.nx + ix;
            requireThat(lookup[cell] === -1, 'Overlapping wells in the template; calculation stopped');
            lookup[cell] = region; cells[region].push(cell);
          }
        }
      }
      requireThat(cells[region].length > 0, `${p.position_id} has no grid point`);
      if (p.expected_grid_pixels !== undefined) requireThat(p.expected_grid_pixels === cells[region].length, `${p.position_id} member count does not match the frozen template`);
    });
    return {lookup, cells};
  }
  async function* textLines(chunks, onProgress, signal) {
    const decoder = new TextDecoder('utf-8', {fatal: true});
    let pending = '', bytes = 0;
    for await (const chunk of chunks) {
      if (signal?.aborted) throw new Error('Read cancelled');
      bytes += chunk.byteLength;
      pending += decoder.decode(chunk, {stream: true});
      let start = 0, end;
      while ((end = pending.indexOf('\n', start)) >= 0) {
        let line = pending.slice(start, end);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        yield line; start = end + 1;
      }
      pending = pending.slice(start);
      requireThat(pending.length < 32 * 1024 * 1024, 'A line exceeds 32 MB; the file format may be wrong');
      if (onProgress) await onProgress(bytes);
    }
    pending += decoder.decode();
    if (pending) yield pending.endsWith('\r') ? pending.slice(0, -1) : pending;
  }
  async function* stringLines(text) {
    const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
    for (const line of lines) yield line;
  }
  async function readDataset(lines, selectedIds, template, source = {}) {
    validateTemplate(template);
    requireThat(Array.isArray(selectedIds) && selectedIds.length > 0 && selectedIds.length <= MAX_FEATURES, `Select 1–${MAX_FEATURES} feature IDs at a time`);
    requireThat(new Set(selectedIds).size === selectedIds.length, 'Duplicate feature IDs selected');
    const g = template.grid, scanIds = [], cells = [], xs = [], ys = [], values = selectedIds.map(() => []);
    const cellToRow = new Int32Array(g.nx * g.ny).fill(-1), seenScans = new Set();
    const headings = []; let h, selected, lineNo = 0;
    for await (const rawLine of lines) {
      lineNo++;
      const line = lineNo === 1 ? rawLine.replace(/^\uFEFF/, '') : rawLine;
      if (!h) {
        headings.push(line);
        if (headings[0].trim() === 'Raw output' && headings.length < 4) continue;
        h = header(headings);
        const byId = new Map(h.features.map(f => [f.id, f]));
        selected = selectedIds.map(id => {
          const f = byId.get(id);
          requireThat(f, `Feature F${id} is not present in the file`);
          requireThat(f.mz >= ANALYSIS_RANGE[0] && f.mz <= ANALYSIS_RANGE[1], `F${id} m/z ${f.mzText} is outside 50–1000`);
          return f;
        });
        continue;
      }
      if (line.trim() === '') continue;
      const fields = line.split(h.format === 'hdi_processed_txt' ? '\t' : ',');
      requireThat(fields.length === h.fieldCount, `Line ${lineNo} has ${fields.length} columns; expected ${h.fieldCount}; output stopped`);
      const scanId = number(fields[0], `Line ${lineNo}: scan ID`), x = number(fields[1], 'x'), y = number(fields[2], 'y');
      requireThat(Number.isSafeInteger(scanId) && scanId > 0 && !seenScans.has(scanId), `Line ${lineNo}: scan ID is invalid or duplicated`);
      const ix = Math.round((x - g.x0) / g.dx), iy = Math.round((y - g.y0) / g.dy);
      requireThat(ix >= 0 && ix < g.nx && iy >= 0 && iy < g.ny && Math.abs(x - (g.x0 + ix * g.dx)) < 1e-6 && Math.abs(y - (g.y0 + iy * g.dy)) < 1e-6, `Line ${lineNo}: coordinates are not on the fixed grid of this slide`);
      const cell = iy * g.nx + ix;
      requireThat(cellToRow[cell] === -1, `Line ${lineNo}: duplicated coordinates`);
      selected.forEach((f, i) => {
        const text = fields[f.field].trim();
        if (text === '' || text.toUpperCase() === 'NA') values[i].push(NaN);
        else {
          const v = number(text, `Line ${lineNo}, feature F${f.id}: intensity`);
          requireThat(v >= 0, `Line ${lineNo}, feature F${f.id}: negative intensity`); values[i].push(v);
        }
      });
      cellToRow[cell] = scanIds.length; seenScans.add(scanId);
      scanIds.push(scanId); cells.push(cell); xs.push(x); ys.push(y);
    }
    requireThat(h && scanIds.length > 0, 'The file contains no readable pixel records');
    return {
      source: {...source, format: h.format}, allFeatureCount: h.features.length,
      features: selected, scans: Float64Array.from(scanIds), cells: Int32Array.from(cells),
      xs: Float64Array.from(xs), ys: Float64Array.from(ys), values: values.map(v => Float64Array.from(v)),
      cellToRow, recordedPixels: scanIds.length, missingGridPixels: g.nx * g.ny - scanIds.length
    };
  }
  function statistics(values, rows) {
    let count = 0, zeros = 0, missing = 0, min = Infinity, max = -Infinity, sum = 0, compensation = 0, cents = 0, exact = true;
    for (const row of rows) {
      const v = values[row];
      if (Number.isNaN(v)) { missing++; continue; }
      requireThat(Number.isFinite(v) && v >= 0, 'Statistics input contains invalid values');
      count++; if (v === 0) zeros++; min = Math.min(min, v); max = Math.max(max, v);
      const next = sum + v;
      compensation += Math.abs(sum) >= Math.abs(v) ? (sum - next) + v : (v - next) + sum;
      sum = next;
      const scaled = Math.round(v * 100);
      if (!Number.isSafeInteger(scaled) || scaled / 100 !== v || !Number.isSafeInteger(cents + scaled)) exact = false;
      if (exact) cents += scaled;
    }
    const total = count ? (exact ? cents / 100 : sum + compensation) : null;
    requireThat(total === null || Number.isFinite(total), 'Total intensity exceeds the numeric range; output stopped');
    return {valid_intensity_pixels: count, missing_intensity_values: missing, zero_pixels: zeros,
      sum_intensity: total, mean_intensity: count ? total / count : null,
      min_intensity: count ? min : null, max_intensity: count ? max : null,
      mean_denominator: count, precision_mode: exact ? 'safe_integer_cents' : 'compensated_float64'};
  }
  function analyzeDataset(dataset, template, masks = buildMasks(template)) {
    const members = masks.cells.map((cells, i) => {
      const rows = cells.map(cell => dataset.cellToRow[cell]).filter(row => row !== -1);
      return {position_id: template.positions[i].position_id, rows, expected: cells.length};
    });
    const rows = [];
    dataset.features.forEach((feature, f) => {
      members.forEach((member, r) => {
        const p = template.positions[r];
        rows.push({source_file: dataset.source.name || '', source_instance_id: dataset.source.id || '', source_format: dataset.source.format,
          function_id: template.function_id, feature_id: feature.id, exported_mz: feature.mzText,
          position_id: p.position_id, user_label: p.user_label, role: p.role, blank_type: p.blank_type || '',
          replicate_relationship: p.replicate_relationship || '', production_batch: p.production_batch || '',
          reference_lot: p.reference_lot || '', registration_status: template.registration_status,
          centre_x_mm: p.centre_x_mm, centre_y_mm: p.centre_y_mm, radius_mm: p.radius_mm,
          expected_grid_pixels: member.expected, recorded_pixels: member.rows.length,
          missing_grid_pixels: member.expected - member.rows.length,
          ...statistics(dataset.values[f], member.rows)});
      });
    });
    return {rows, members, dataset};
  }
  async function runSources(sources, loader, template, masks = buildMasks(template)) {
    const results = [];
    for (const source of sources) results.push(analyzeDataset(await loader(source), template, masks));
    return results;
  }
  function canonicalData(dataset) {
    return JSON.stringify({features: dataset.features.map(f => ({id: f.id, mz: f.mzText})),
      pixels: Array.from(dataset.scans, (scan, i) => [scan, dataset.xs[i], dataset.ys[i], ...dataset.values.map(v => Number.isNaN(v[i]) ? null : v[i])])});
  }
  async function sha256(text) {
    requireThat(globalThis.crypto?.subtle, 'This browser lacks local SHA-256; use a current version of Edge or Chrome');
    const bytes = typeof text === 'string' ? new TextEncoder().encode(text) : text;
    const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
  }
  function nativeCheck(result, baseline) {
    const row = result.rows.find(r => r.position_id === baseline.position_id && r.feature_id === baseline.feature_id && Number(r.exported_mz) === baseline.mz);
    if (!row) return {available: false, passed: false, reason: 'F9 / m/z 403.1387 was not read'};
    const member = result.members.find(m => m.position_id === baseline.position_id);
    const ids = member.rows.map(r => result.dataset.scans[r]).sort((a, b) => a - b);
    const expectedIds = [...baseline.scan_ids].sort((a, b) => a - b);
    const checks = {scan_ids: ids.length === expectedIds.length && ids.every((v, i) => v === expectedIds[i]),
      recorded_pixels: row.recorded_pixels === 484, true_zero_pixels: row.zero_pixels === 24,
      missing_grid_pixels: row.missing_grid_pixels === 0, missing_intensity_values: row.missing_intensity_values === 0};
    for (const key of ['sum_intensity', 'mean_intensity', 'min_intensity', 'max_intensity']) checks[key] = row[key] !== null && row[key].toFixed(2) === baseline[key];
    return {available: true, passed: Object.values(checks).every(Boolean), checks, row};
  }
  function csvValue(value) {
    if (value === null || value === undefined) return '';
    let text = String(value);
    // Exported filenames/labels cannot become spreadsheet formulas.
    if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = "'" + text;
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  }
  function rowsCSV(rows, templateSha, hashes = {}) {
    requireThat(rows.length > 0, 'No statistics to export');
    const fields = [...Object.keys(rows[0]), 'template_sha256', 'selected_numeric_sha256', 'analysis_mz_min', 'analysis_mz_max', 'intensity_threshold', 'additional_normalization', 'software_version'];
    const output = [fields.join(',')];
    for (const row of rows) {
      const data = {...row, template_sha256: templateSha, selected_numeric_sha256: hashes[row.source_instance_id] || hashes[row.source_file] || '',
        analysis_mz_min: 50, analysis_mz_max: 1000, intensity_threshold: 'none', additional_normalization: 'none', software_version: VERSION};
      output.push(fields.map(f => {
        const value = data[f];
        if (typeof value === 'number' && /^(sum|min|max)_intensity$/.test(f) && data.precision_mode === 'safe_integer_cents') return value.toFixed(2);
        return csvValue(value);
      }).join(','));
    }
    return '\uFEFF' + output.join('\r\n') + '\r\n';
  }
  function membersCSV(results, templateSha, template) {
    const fields = ['source_file', 'source_instance_id', 'function_id', 'position_id', 'scan_id', 'x_mm', 'y_mm', 'registration_status', 'template_sha256'];
    const output = [fields.join(',')];
    for (const result of results) for (const member of result.members) for (const i of member.rows) {
      output.push([result.dataset.source.name, result.dataset.source.id || '', template.function_id, member.position_id, result.dataset.scans[i], result.dataset.xs[i], result.dataset.ys[i], template.registration_status, templateSha].map(csvValue).join(','));
    }
    return '\uFEFF' + output.join('\r\n') + '\r\n';
  }
  return {VERSION, MAX_FEATURES, ANALYSIS_RANGE, header, validateTemplate, buildMasks, textLines, stringLines,
    readDataset, statistics, analyzeDataset, runSources, canonicalData, sha256, nativeCheck, rowsCSV, membersCSV};
});
