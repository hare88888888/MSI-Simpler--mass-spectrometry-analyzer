(function (root, factory) {
  const api = factory(typeof module === 'object' && module.exports ? require('./spatial.js') : root.MSISpatial);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MSIMLDescriptors = api;
})(globalThis, function (spatial) {
  'use strict';

  const SIGNIFICANT_DIGITS = 12;
  const NAMES = Object.freeze([
    'center_to_blank_log2', 'center_to_outer_log2', 'center_to_far_log2',
    'core_to_blank_whole_log2', 'core_to_outer_log2', 'core_to_far_log2',
    'ring_to_center_log2', 'ring_to_blank_max_log2', 'outer_to_blank_center_log2',
    'inside_separation_scaled', 'sample_whole_positive_fraction', 'sample_center_positive_fraction',
    'blank1_center_positive_fraction', 'blank2_center_positive_fraction', 'sample_front_back_log2',
  ]);

  function layout(template) {
    const indices = (role) => template.positions.flatMap((p, i) => p.role === role ? [i] : []);
    const samples = indices('commercial'), blanks = indices('blank');
    const rows = [1, 2, 3, 4].map((row) => samples.flatMap((i, j) => Number(template.positions[i].row) === row ? [j] : []));
    if (template.positions.length !== 44 || samples.length !== 38 || spatial.excludedPositionIds(template).length ||
        blanks.map((i) => template.positions[i].position_id).join(',') !== 'R4C9,R4C10' ||
        rows.some((row) => !row.length) || rows.flat().length !== samples.length) {
      throw new Error('This model uses a 44-well template with four rows: 38 commercial sample wells plus two blank wells, R4C9 and R4C10. Check the plate template.');
    }
    return { samples, blanks, rows };
  }

  function mean(values) {
    const finite = values.filter(Number.isFinite);
    return finite.length ? finite.reduce((sum, value) => sum + value, 0) / finite.length : NaN;
  }

  function extreme(values, compare) {
    const finite = values.filter(Number.isFinite);
    return finite.length ? compare(...finite) : NaN;
  }

  function percentile95(values) {
    const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
    if (!sorted.length) return NaN;
    const index = (sorted.length - 1) * 0.95;
    const left = Math.floor(index), right = Math.ceil(index);
    return sorted[left] + (sorted[right] - sorted[left]) * (index - left);
  }

  function createReader(aggregate, template, positions) {
    const { samples, blanks, rows } = positions;
    const n = aggregate.features.length, { stats } = aggregate;
    const wholeMean = (index) => stats.valid[index] ? stats.sum[index] / stats.valid[index] : NaN;
    const wholePositive = (index) => stats.valid[index] ? (stats.valid[index] - stats.zeros[index]) / stats.valid[index] : NaN;
    const centerPositive = (hole) => hole.center.valid ? hole.center.positiveFraction : NaN;

    return function read(f) {
      const evidence = spatial.evidence(aggregate, template, f);
      const sampleHoles = samples.map((i) => evidence.holes[i]);
      const blankHoles = blanks.map((i) => evidence.holes[i]);
      const blankProfiles = blankHoles.map((hole) => hole.profile);
      const sampleProfile = Array.from({ length: spatial.BINS }, (_, b) => mean(sampleHoles.map((hole) => hole.profile[b])));
      const center = mean(sampleHoles.map((hole) => hole.center.mean));
      const core = mean(sampleHoles.map((hole) => hole.core.mean));
      const outer = mean(sampleHoles.map((hole) => hole.outer.mean));
      const far = evidence.far.mean;
      const blankCenters = blankHoles.map((hole) => Number.isFinite(hole.center.mean) ? hole.center.mean : NaN);
      const blankWholes = blanks.map((i) => wholeMean(i * n + f));
      const second = blankCenters[1] < blankCenters[0] ||
        (blankCenters[1] === blankCenters[0] && blankWholes[1] < blankWholes[0]);
      const selected = second ? 1 : 0;
      const blankCenter = blankCenters[selected], blankWhole = blankWholes[selected];
      const scale = Math.max(percentile95([...sampleProfile, ...blankProfiles[0], ...blankProfiles[1], far]) || 0, 1e-30);
      const eps = scale * 1e-6;
      const ratio = (left, right) => Number.isFinite(left) && Number.isFinite(right)
        ? Math.log2((Math.max(left, 0) + eps) / (Math.max(right, 0) + eps)) : NaN;

      const ring = extreme(sampleProfile.slice(4, 11).map((value, i) => (value + sampleProfile[i + 5]) / 2), Math.max);
      const sampleInsideMin = extreme(sampleProfile.slice(0, 12), Math.min);
      const blankInsideMax = extreme(blankProfiles[selected].slice(0, 12), Math.max);
      const response = samples.map((i) => wholeMean(i * n + f));
      const positive = mean(samples.map((i) => wholePositive(i * n + f)));
      const rowMeans = rows.map((indices) => mean(indices.map((i) => response[i])));
      const front = (rowMeans[0] + rowMeans[1]) / 2, back = (rowMeans[2] + rowMeans[3]) / 2;
      const descriptors = [
        ratio(center, blankCenter), ratio(center, outer), ratio(center, far),
        ratio(core, blankWhole), ratio(core, outer), ratio(core, far),
        ratio(ring, center), ratio(ring, blankInsideMax), ratio(outer, blankCenter),
        (sampleInsideMin - blankInsideMax) / scale,
        positive, mean(sampleHoles.map(centerPositive)),
        centerPositive(blankHoles[0]), centerPositive(blankHoles[1]), ratio(front, back),
      ];
      // The fitted model was trained on descriptors serialized to 12 significant digits.
      return { descriptors: descriptors.map((v) => Number.isFinite(v) ? Number(v.toPrecision(SIGNIFICANT_DIGITS)) : NaN),
        response, profiles: [sampleProfile, ...blankProfiles],
        comparison: { blank: blankHoles[selected].id, center, core, outer, far, blankCenter, ring, sampleInsideMin, blankInsideMax } };
    };
  }

  return { NAMES, SIGNIFICANT_DIGITS, layout, createReader };
});
