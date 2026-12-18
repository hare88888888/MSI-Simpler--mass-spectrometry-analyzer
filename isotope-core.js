/* Single-slide isotope grouping using the original sample responses. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.MSIIsotope=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const VERSION='0.8.0',DELTA=1.00335483507;
  const DEFAULTS=Object.freeze({ppm:5,pearson:.98,spearman:.95,charges:[1,2]});
  const ensure=(ok,message)=>{if(!ok)throw new Error(message);};
  function parseDelimited(text){
    text=String(text).replace(/^\uFEFF/,'');const first=text.split(/\r?\n/,1)[0],sep=first.includes('\t')?'\t':',';
    const rows=[];let row=[],cell='',quoted=false,after=false;
    for(let i=0;i<text.length;i++){const c=text[i];
      if(quoted){if(c==='"'){if(text[i+1]==='"'){cell+='"';i++;}else{quoted=false;after=true;}}else cell+=c;}
      else if(c==='"'&&!cell&&!after)quoted=true;
      else if(c===sep){row.push(cell);cell='';after=false;}
      else if(c==='\r'||c==='\n'){if(c==='\r'&&text[i+1]==='\n')i++;row.push(cell);if(row.some(v=>v.trim()!==''))rows.push(row);row=[];cell='';after=false;}
      else{ensure(!after||/\s/.test(c),'Unexpected characters after a closing quote');cell+=c;}
    }
    ensure(!quoted,'Unclosed quote in CSV');row.push(cell);if(row.some(v=>v.trim()!==''))rows.push(row);return rows;
  }
  const plateHeader = /^(plate[_ ]?id|plate|board)$/i;

  function inferredPlate(id) {
    const match = /^M\d{2}_16L(?:-([12]))?$/i.exec(id);
    if (!match) return null;
    return match[1] ? String(Number(match[1]) + 1) : '1';
  }

  function normalizePlate(value) {
    const label = String(value ?? '').trim();
    const numbered = /^(?:P|plate\s*)?([123])(?:\s*plate)?$/i.exec(label);
    return numbered ? numbered[1] : label || null;
  }

  function singleSlideLabel(samples) {
    const labels = new Set(samples.map((sample) => normalizePlate(sample.plate)).filter(Boolean));
    ensure(labels.size <= 1, 'The matrix contains more than one plate. Use a matrix from a single plate.');
    return labels.values().next().value ?? null;
  }

  function fromRows(rows, source = {}) {
    rows = rows.filter((row) => row.some((value) => value != null && String(value).trim() !== ''));
    ensure(rows.length >= 4, 'A header and at least 3 samples are required.');
    const head = rows[0].map((value) => String(value ?? '').trim());
    const features = [], meta = [];
    let sampleCol = -1, plateCol = -1;
    head.forEach((label, column) => {
      const peak = /^F(\d+)_mz_([\d.]+)$/i.exec(label);
      if (peak) {
        const mz = Number(peak[2]);
        ensure(mz > 0 && Number.isFinite(mz), 'Invalid m/z ' + label);
        features.push({ id: label, peakId: 'F' + peak[1], mz, mzText: peak[2], column });
      } else {
        meta.push(column);
        if (/^(sample[_ ]?id|sample|specimen[_ ]?id)$/i.test(label)) sampleCol = column;
        if (plateHeader.test(label)) plateCol = column;
      }
    });
    if (sampleCol < 0) sampleCol = meta[0] ?? -1;
    ensure(sampleCol >= 0 && features.length > 0, 'A sample-ID column and peak columns are required, for example F4_mz_403.1387.');
    ensure(new Set(features.map((feature) => feature.peakId)).size === features.length, 'Duplicated feature IDs; check the matrix.');
    ensure(new Set(head).size === head.length, 'Duplicated header in the matrix.');

    const ids = new Set();
    const samples = rows.slice(1).map((line, i) => {
      const id = String(line[sampleCol] ?? '').trim();
      ensure(id, 'Row ' + (i + 2) + ' row is missing a sample ID.');
      ensure(!ids.has(id), 'Duplicated sample ID ' + id + '.');
      ids.add(id);
      const plate = plateCol >= 0 ? normalizePlate(line[plateCol]) : inferredPlate(id);
      return { id, plate, metadata: meta.map((column) => String(line[column] ?? '')) };
    });
    const slideLabel = singleSlideLabel(samples);
    const values = rows.slice(1).map((line, i) => Float64Array.from(features, ({ column, id }) => {
      const raw = line[column];
      const location = samples[i].id + ' / ' + id;
      ensure(raw != null && String(raw).trim() !== '', 'Missing response ' + location + '. Check the input table.');
      const value = Number(raw);
      ensure(Number.isFinite(value) && value >= 0, 'Responses must be non-negative finite values ' + location + '.');
      return value;
    }));
    return { schema: 'msi-isotope-matrix-v1', features, samples, values, metadataHeaders: meta.map((i) => head[i]),
      source, slideLabel, plateMapping: plateCol >= 0 ? 'explicit' : slideLabel ? 'sample_suffix' : 'single_slide_unlabelled' };
  }
  function parseMatrix(text,source){return fromRows(parseDelimited(text),source);}
  function ranks(x){const order=Array.from(x,(_,i)=>i).sort((a,b)=>x[a]-x[b]||a-b),out=new Float64Array(x.length);for(let i=0;i<order.length;){let k=i+1;while(k<order.length&&x[order[k]]===x[order[i]])k++;const rank=(i+k+1)/2;for(let j=i;j<k;j++)out[order[j]]=rank;i=k;}return out;}
  function normalize(x){const out=new Float64Array(x.length);let mean=0;for(const v of x)mean+=v;mean/=x.length;let norm=0;for(let i=0;i<x.length;i++){out[i]=x[i]-mean;norm+=out[i]*out[i];}norm=Math.sqrt(norm);if(norm)for(let i=0;i<x.length;i++)out[i]/=norm;return {values:out,constant:!norm};}
  function dot(a,b){if(a.constant||b.constant)return null;let out=0;for(let i=0;i<a.values.length;i++)out+=a.values[i]*b.values[i];return Math.max(-1,Math.min(1,out));}
  function lower(a,v){let lo=0,hi=a.length;while(lo<hi){const mid=(lo+hi)>>>1;if(a[mid]<v)lo=mid+1;else hi=mid;}return lo;}
  function evenRound(v){const n=Math.floor(v),f=v-n;return f===.5?n%2?n+1:n:Math.round(v);}
  function group(matrix, options = {}, notify = () => {}) {
    const p = { ...DEFAULTS, ...options };
    ensure(p.ppm > 0 && p.ppm <= 100, 'Invalid ppm threshold.');
    for (const key of ['pearson', 'spearman']) ensure(p[key] > 0 && p[key] <= 1, 'Invalid correlation threshold.');
    ensure(p.charges.length && p.charges.every((z) => z === 1 || z === 2), 'Charges 1 and 2 are supported.');
    const slideLabel = singleSlideLabel(matrix.samples);
    const n = matrix.features.length;
    const rows = options.trainingIndices ?? matrix.samples.map((_, i) => i);
    ensure(rows.length >= 3, 'At least 3 samples are required for grouping.');
    ensure(new Set(rows).size === rows.length && rows.every((i) =>
      Number.isInteger(i) && i >= 0 && i < matrix.samples.length), 'Invalid sample index for grouping.');

    const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => matrix.features[a].mz - matrix.features[b].mz || a - b);
    const mass = order.map((i) => matrix.features[i].mz), tol = p.ppm * 1e-6, candidates = [];
    for (const a of order) {
      for (const z of p.charges) {
        const expected = matrix.features[a].mz + DELTA / z;
        const end = lower(mass, expected * (1 + tol));
        for (let j = lower(mass, expected * (1 - tol)); j < end; j++) {
          const b = order[j];
          if (matrix.features[b].mz > matrix.features[a].mz) {
            candidates.push({ a, b, kind: '13C M+1 z=' + z, charge: z,
              ppm: (matrix.features[b].mz - expected) / expected * 1e6, structure: '' });
          }
        }
      }
    }
    let supportIgnored = 0;
    if (options.support?.length) {
      const byId = new Map(matrix.features.map((feature, i) => [feature.id, i]));
      for (const relation of options.support) {
        if (!['13C M+2', 'Supplementary isotope'].includes(relation.kind)) continue;
        const a0 = byId.get(relation.a), b0 = byId.get(relation.b);
        if (a0 === undefined || b0 === undefined) {
          supportIgnored++;
          continue;
        }
        ensure(a0 !== b0, 'A supplementary relation needs two distinct features.');
        const [a, b] = [a0, b0].sort((i, j) => matrix.features[i].mz - matrix.features[j].mz);
        candidates.push({ a, b, kind: relation.kind, charge: null, ppm: null, structure: relation.structure || '' });
      }
    }
    notify({ stage: 'mass', done: candidates.length, total: candidates.length });

    const parent = Array.from({ length: n }, (_, i) => i);
    function root(i) {
      while (parent[i] !== i) {
        parent[i] = parent[parent[i]];
        i = parent[i];
      }
      return i;
    }
    const columns = new Map(), pairs = new Map();
    function normalizedColumn(i) {
      if (!columns.has(i)) {
        const values = rows.map((r) => matrix.values[r][i]);
        columns.set(i, { response: normalize(values), rank: normalize(ranks(values)) });
      }
      return columns.get(i);
    }

    notify({ stage: 'correlation', done: 0, total: candidates.length });
    candidates.forEach((edge, i) => {
      const key = edge.a + ':' + edge.b;
      if (!pairs.has(key)) {
        const a = normalizedColumn(edge.a), b = normalizedColumn(edge.b);
        pairs.set(key, { pearson: dot(a.response, b.response), spearman: dot(a.rank, b.rank) });
      }
      Object.assign(edge, pairs.get(key));
      edge.correlationPassed = edge.pearson !== null && edge.pearson >= p.pearson &&
        edge.spearman !== null && edge.spearman >= p.spearman;
      if (edge.correlationPassed) parent[root(edge.b)] = root(edge.a);
      if ((i + 1) % 100 === 0 || i + 1 === candidates.length) {
        notify({ stage: 'correlation', done: i + 1, total: candidates.length });
      }
    });
    notify({ stage: 'merge', done: 0, total: n });

    const components = new Map();
    for (let i = 0; i < n; i++) {
      const id = root(i);
      if (!components.has(id)) components.set(id, []);
      components.get(id).push(i);
    }
    const groups = [], conflicts = [];
    for (const indices of components.values()) {
      indices.sort((a, b) => matrix.features[a].mz - matrix.features[b].mz || a - b);
      const representative = indices[0];
      let valid = indices.length === 1, charge = null, steps = [0];
      if (!valid) {
        for (const z of p.charges) {
          const delta = DELTA / z;
          steps = indices.map((i) => evenRound((matrix.features[i].mz - matrix.features[representative].mz) / delta));
          const lo = indices.map((i, k) => matrix.features[i].mz / (1 + tol) - steps[k] * delta);
          const hi = indices.map((i, k) => matrix.features[i].mz / (1 - tol) - steps[k] * delta);
          if (new Set(steps).size === indices.length && Math.max(...lo) <= Math.min(...hi)) {
            valid = true;
            charge = z;
            break;
          }
        }
      }
      if (valid) {
        groups.push({ members: indices, representative, charge, steps });
      } else {
        conflicts.push(indices);
        for (const i of indices) groups.push({ members: [i], representative: i, charge: null, steps: [0], conflict: true });
      }
    }

    groups.sort((a, b) => a.representative - b.representative);
    const groupFor = Array(n);
    groups.forEach((g, i) => {
      g.id = 'ISO' + String(i + 1).padStart(5, '0');
      g.members.forEach((member) => { groupFor[member] = i; });
      g.detection = rows.filter((r) => matrix.values[r][g.representative] > 0).length / rows.length;
    });
    for (const edge of candidates) {
      edge.accepted = edge.correlationPassed && groupFor[edge.a] === groupFor[edge.b];
      if (edge.accepted) {
        edge.reason = 'Passes the mass and response-correlation rule';
        const g = groups[groupFor[edge.a]];
        g.minCorrelations = {
          pearson: Math.min(g.minCorrelations?.pearson ?? 1, edge.pearson),
          spearman: Math.min(g.minCorrelations?.spearman ?? 1, edge.spearman),
        };
      } else {
        edge.reason = edge.correlationPassed ? 'Mass steps differ within the group; each source peak is kept separately' : 'Response correlation below threshold, or the column is constant';
      }
    }
    return { schema: 'msi-isotope-result-v1', version: VERSION, createdAt: new Date().toISOString(),
      parameters: { ppm: p.ppm, pearson: p.pearson, spearman: p.spearman, charges: p.charges, delta: DELTA },
      scope: 'single_slide', slideLabel, trainingIndices: rows, groups, groupFor, candidates, conflicts, supportIgnored,
      inputCount: n, outputCount: groups.length, removedCount: n - groups.length,
      policy: 'isotope_only_lowest_observed_mz_original_column_no_sum', source: matrix.source };
  }
  const quote=v=>{const s=String(v??'');return /[",\n\r]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s;};
  const csv=rows=>'\uFEFF'+rows.map(r=>r.map(quote).join(',')).join('\r\n');
  function representativeCSV(m,r){const reps=r.groups.map(g=>g.representative);return csv([[...m.metadataHeaders,...reps.map(i=>m.features[i].id)],...m.samples.map((s,k)=>[...s.metadata,...reps.map(i=>m.values[k][i])])]);}
  function membersCSV(m,r){const out=[['isotope_group','feature_id','measured_mz','representative_id','is_representative','candidate_charge','within_group_step','representative_detection_rate','interpretation','response_handling']];for(const g of r.groups)g.members.forEach((i,k)=>out.push([g.id,m.features[i].id,m.features[i].mzText,m.features[g.representative].id,i===g.representative?'yes':'no',g.charge,g.steps[k],g.detection,g.conflict?'Mass conflict; not merged':g.members.length>1?'Supported by isotope statistics; no structural confirmation':'Standalone feature','Representative column kept as observed; not summed']));return csv(out);}
  function candidatesCSV(m,r){return csv([['feature_A_id','feature_B_id','relation_type','candidate_charge','mass_error_ppm','structure_id','grouping_sample_pearson','grouping_sample_spearman','final_merge','reason'],...r.candidates.map(e=>[m.features[e.a].id,m.features[e.b].id,e.kind,e.charge,e.ppm,e.structure,e.pearson,e.spearman,e.accepted?'yes':'no',e.reason])]);}
  function parseSupport(text){const rows=parseDelimited(text);ensure(rows.length>0,'The supplementary relation table is empty');const h=rows[0],ix=names=>h.findIndex(s=>names.includes(s));const a=ix(['feature_A_id','a']),b=ix(['feature_B_id','b']),k=ix(['relation_type','kind']),s=ix(['structure_id','structure']);ensure(a>=0&&b>=0&&k>=0,'The supplementary relation table needs feature_A_id, feature_B_id and relation_type');return rows.slice(1).filter(r=>['13C M+2','Supplementary isotope'].includes(r[k])).map(r=>({a:r[a],b:r[b],kind:r[k],structure:s>=0?r[s]:''}));}
  return {VERSION,DELTA,DEFAULTS,parseDelimited,fromRows,parseMatrix,inferredPlate,singleSlideLabel,group,quote,csv,representativeCSV,membersCSV,candidatesCSV,parseSupport,ranks};
});
