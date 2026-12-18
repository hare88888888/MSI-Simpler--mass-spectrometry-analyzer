(function (root, factory) {
  const api = factory(typeof module === 'object' && module.exports ? require('./spatial.js') : root.MSISpatial);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MLScreeningExport = api;
})(globalThis, function (spatial) {
  'use strict';

  function csv(header, rows) {
    return '\uFEFF' + [header, ...rows].map((row) => row.map((value) =>
      spatial.quote(typeof value === 'number' && !Number.isFinite(value) ? null : value)).join(',')).join('\r\n') + '\r\n';
  }

  function matrixCSV(study) {
    const { records, sampleIds } = study.meta;
    const peaks = records.flatMap((record, i) => record.action === 'retain' ? [i] : []);
    const header = ['sample_id', ...peaks.map((i) => 'F' + records[i].id + '_mz_' + records[i].mz)];
    const rows = sampleIds.map((id, sample) => [id, ...peaks.map((i) =>
      study.responses[i * sampleIds.length + sample])]);
    return csv(header, rows);
  }

  function decisionsCSV(study) {
    const header = ['feature_id', 'mz', 'action', 'ml_action', 'ml_retain_score', 'ml_threshold', 'manual_override',
      'manual_updated_at', 'missing_descriptors', 'blank', 'center', 'inner', 'outside', 'background',
      'decision_mode', 'baseline_action', 'paper_action', 'paper_category', 'paper_reason', 'paper_model_difference'];
    return csv(header, study.meta.records.map((r) =>
      [r.id, r.mz, r.action, r.mlAction, r.score, study.meta.model.threshold, r.action === r.baseAction ? 'no' : 'yes',
        r.editedAt, r.missingDescriptors, r.blank, r.center, r.core, r.outer, r.far,
        study.meta.decisionMode, r.baseAction, r.paperAction ?? '', r.paperCategory ?? '', r.paperReason ?? '',
        r.paperAction ? (r.paperAction !== r.mlAction ? 'yes' : 'no') : '']));
  }

  function descriptorsCSV(study) {
    const names = study.meta.model.features;
    return csv(['feature_id', 'mz', ...names], study.meta.records.map((record, i) =>
      [record.id, record.mz, ...study.descriptors.subarray(i * names.length, (i + 1) * names.length)]));
  }

  return { matrixCSV, decisionsCSV, descriptorsCSV };
});
