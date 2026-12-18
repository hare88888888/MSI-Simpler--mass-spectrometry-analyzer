'use strict';
(()=>{
  const I=MSIIsotope,$=id=>document.getElementById(id),S={matrix:null,result:null,support:[],supportSource:null,worker:null,busy:false,selected:[],page:0,source:null};
  const status=(s,error=false)=>{$('status').textContent=s;$('status').classList.toggle('error',error);};
  const elem=(tag,text)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;return e;};
  function controls(){for(const id of ['load-file','load-project','load-support','clear-support','select-all','select-none'])$(id).disabled=S.busy;for(const input of $('sample-rows').querySelectorAll('input,select'))input.disabled=S.busy;$('run').disabled=S.busy||!S.matrix||S.selected.filter(Boolean).length<3;$('cancel').hidden=!S.worker;}
  function invalidate(){S.result=null;$('results').hidden=true;S.page=0;controls();}
  function selectedCount() {
    const n = S.selected.filter(Boolean).length;
    $('training-count').textContent = n + ' selected';
    return n;
  }
  function sampleRows() {
    const body = $('sample-rows');
    body.replaceChildren();
    S.matrix.samples.forEach((s, i) => {
      const row = elem('tr'), cell = elem('td'), check = elem('input');
      check.type = 'checkbox';
      check.checked = S.selected[i];
      check.setAttribute('aria-label', s.id + ' used for grouping');
      check.addEventListener('change', () => {
        S.selected[i] = check.checked;
        selectedCount();
        invalidate();
        status('The sample selection changed. Run the grouping again.');
      });
      cell.append(check);
      row.append(cell, elem('td', s.id));
      body.append(row);
    });
    selectedCount();
  }
  function setMatrix(matrix, selected) {
    S.matrix = matrix;
    S.selected = selected || matrix.samples.map(() => true);
    invalidate();
    sampleRows();
    const mz = matrix.features.map((feature) => feature.mz);
    $('input-summary').textContent = (matrix.source.name || 'Single-slide response matrix') + ' · ' +
      matrix.samples.length + ' samples × ' + matrix.features.length + ' features · m/z ' +
      Math.min(...mz).toFixed(4) + '–' + Math.max(...mz).toFixed(4);
    $('sample-settings').hidden = false;
    $('support-settings').hidden = false;
    status('');
    controls();
  }
  async function sha(bytes){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');}
  async function openFile(file){if(!file||S.busy)return;S.busy=true;controls();status('Reading the local file…');try{const bytes=await file.arrayBuffer(),source={name:file.name,bytes:file.size,lastModified:file.lastModified,sha256:await sha(bytes)};let matrix;
      if(/\.xlsx$/i.test(file.name)){const result=await MSIMatrixXLSX.read(bytes,s=>status(s));matrix=I.fromRows(result.rows,{...source,sheet:result.sheet,sheetCount:result.sheetCount});}
      else matrix=I.parseMatrix(new TextDecoder('utf-8',{fatal:true}).decode(bytes),source);
      S.support=[];S.supportSource=null;supportSummary();setMatrix(matrix);
    }catch(e){status(e.message,true);}finally{S.busy=false;controls();}}
  function supportSummary(){$('support-summary').textContent=S.support.length?S.support.length+' supplementary isotope relations · '+(S.supportSource?.name||'Relations stored in the project'):'';}
  async function openSupport(file){if(!file||S.busy)return;try{const bytes=await file.arrayBuffer(),support=I.parseSupport(new TextDecoder('utf-8',{fatal:true}).decode(bytes));S.support=support;S.supportSource={name:file.name,sha256:await sha(bytes)};supportSummary();invalidate();status('Supplementary relations imported.');}catch(e){status(e.message,true);}}
  function audit(){const r=S.result,m=S.matrix;return {schema:'msi-isotope-audit-v1',version:I.VERSION,createdAt:r.createdAt,source:m.source,scope:r.scope,slide_label:r.slideLabel,parameters:r.parameters,input_peaks:r.inputCount,representatives:r.outputCount,removed_isotope_columns:r.removedCount,merged_groups:r.groups.filter(g=>g.members.length>1).length,mass_conflict_components:r.conflicts.map(g=>g.map(i=>m.features[i].id)),training_samples:r.trainingIndices.map(i=>({id:m.samples[i].id,plate:m.samples[i].plate})),exported_samples:m.samples.map(s=>({id:s.id,plate:s.plate})),support_source:S.supportSource,support_records:S.support.length,support_outside_matrix:r.supportIgnored,response_policy:r.policy,adduct_merging:false,msms_confirmation:'Not provided',zeros:'True zeros preserved',missing:'Missing values rejected on import; not imputed',note:'Representative = lowest observed m/z · regrouped per training fold during validation'};}
  function download(content,name,type='text/csv;charset=utf-8'){const url=URL.createObjectURL(new Blob([content],{type})),a=elem('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),15000);}
  function renderGroups(){if(!S.result)return;const r=S.result,m=S.matrix,query=$('search').value.trim().toLowerCase(),only=$('only-merged').checked,groups=r.groups.filter(g=>(!only||g.members.length>1)&&(!query||g.members.some(i=>m.features[i].id.toLowerCase().includes(query))));const totalPages=Math.max(1,Math.ceil(groups.length/60));S.page=Math.min(S.page,totalPages-1);const body=$('group-rows');body.replaceChildren();for(const g of groups.slice(S.page*60,(S.page+1)*60)){const mins=g.minCorrelations?[g.minCorrelations.pearson.toFixed(4),g.minCorrelations.spearman.toFixed(4)]:['—'];const tr=elem('tr');tr.append(elem('td',g.id),elem('td',m.features[g.representative].id),elem('td',g.members.filter(i=>i!==g.representative).map(i=>m.features[i].id).join('; ')||'Standalone feature'),elem('td',g.charge||'—'),elem('td',mins.join(' / ')));body.append(tr);}if(!groups.length){const tr=elem('tr'),td=elem('td',query?'No matching group found':'No multi-feature isotope groups');td.colSpan=5;tr.append(td);body.append(tr);}$('table-count').textContent=groups.length+' groups';$('page-label').textContent=(S.page+1)+' / '+totalPages;$('previous').disabled=S.page===0;$('next').disabled=S.page>=totalPages-1;}
  function showResult() {
    const r = S.result;
    $('results').hidden = false;
    $('stat-input').textContent = r.inputCount.toLocaleString('en-US');
    $('stat-output').textContent = r.outputCount.toLocaleString('en-US');
    $('stat-removed').textContent = r.removedCount.toLocaleString('en-US');
    $('stat-groups').textContent = r.groups.filter((g) => g.members.length > 1).length.toLocaleString('en-US');
    $('scope-note').textContent = 'This run uses ' + r.trainingIndices.length + ' samples from this slide are used for correlation; the export contains ' +
      S.matrix.samples.length + ' samples.' + (r.conflicts.length ? '' + r.conflicts.length + ' groups have conflicting mass steps; their features are reported separately.' : '');
    $('audit-preview').textContent = JSON.stringify(audit(), null, 2);
    renderGroups();
    status('Grouping complete.');
  }
  function run() {
    if (!S.matrix || S.busy) return;
    if (selectedCount() < 3) {
      status('Select at least 3 samples for grouping.', true);
      return;
    }
    S.busy = true;
    invalidate();
    status('Searching candidate mass differences.');
    const worker = new Worker('isotope-worker.js');
    S.worker = worker;
    controls();
    worker.onmessage = ({ data }) => {
      if (data.type === 'progress') {
        if (data.stage === 'mass') status('Found ' + data.total + ' candidate pairs.');
        else if (data.stage === 'correlation') status('Computing within-slide correlation for ' + data.done + ' / ' + data.total + '.');
        else if (data.stage === 'merge') status('Check within-group mass steps and select representatives.');
        return;
      }
      worker.terminate();
      S.worker = null;
      S.busy = false;
      if (data.type === 'error') status(data.message, true);
      else {
        S.result = data.result;
        showResult();
      }
      controls();
    };
    worker.onerror = (event) => {
      worker.terminate();
      S.worker = null;
      S.busy = false;
      status('Calculation interrupted.' + event.message, true);
      controls();
    };
    worker.postMessage({ matrix: S.matrix, options: {
      trainingIndices: S.selected.flatMap((value, i) => value ? [i] : []),
      support: S.support,
    } });
  }
  $('load-file').onclick=()=>{$('matrix-file').value='';$('matrix-file').click();};$('matrix-file').onchange=()=>openFile($('matrix-file').files[0]);
  $('load-support').onclick=()=>{$('support-file').value='';$('support-file').click();};$('support-file').onchange=()=>openSupport($('support-file').files[0]);$('clear-support').onclick=()=>{S.support=[];S.supportSource=null;supportSummary();invalidate();status('Supplementary relations cleared. Run the grouping again.');};
  for(const [id,value] of [['select-all',true],['select-none',false]])$(id).onclick=()=>{if(!S.matrix)return;S.selected.fill(value);sampleRows();invalidate();status('The sample selection was updated. Run the grouping again.');};
  $('run').onclick=run;$('cancel').onclick=()=>{S.worker?.terminate();S.worker=null;S.busy=false;invalidate();status('Cancelled. No result was produced.');controls();};
  for(const id of ['search','only-merged'])$(id).addEventListener(id==='search'?'input':'change',()=>{S.page=0;renderGroups();});$('previous').onclick=()=>{S.page--;renderGroups();};$('next').onclick=()=>{S.page++;renderGroups();};
  $('export-matrix').onclick=()=>download(I.representativeCSV(S.matrix,S.result),'MSI-Simpler_isotope_representatives.csv');$('export-members').onclick=()=>download(I.membersCSV(S.matrix,S.result),'MSI-Simpler_isotope_group_members.csv');$('export-pairs').onclick=()=>download(I.candidatesCSV(S.matrix,S.result),'MSI-Simpler_isotope_candidate_pairs.csv');$('export-audit').onclick=()=>download(JSON.stringify(audit(),null,2),'MSI-Simpler_isotope_run_record.json','application/json');
  $('save-project').onclick=()=>{const m=S.matrix;download(JSON.stringify({schema:'msi-isotope-project-v1',version:I.VERSION,matrix:{...m,values:m.values.map(v=>Array.from(v))},selected:S.selected,support:S.support,supportSource:S.supportSource,audit:audit()}),'MSI-Simpler_isotope_project.json','application/json');};
  $('load-project').onclick=()=>{$('project-file').value='';$('project-file').click();};$('project-file').onchange=async()=>{const file=$('project-file').files[0];if(!file||S.busy)return;try{const p=JSON.parse(await file.text());if(p.schema!=='msi-isotope-project-v1')throw new Error('Not a project saved by this module');const m=p.matrix,rows=[[...m.metadataHeaders,...m.features.map(f=>f.id)],...m.samples.map((s,k)=>[...s.metadata,...m.values[k]])],matrix=I.fromRows(rows,m.source);if(p.selected?.length!==matrix.samples.length||p.selected.some(b=>typeof b!=='boolean'))throw new Error('Invalid sample selection in the project');I.singleSlideLabel(m.samples);setMatrix(matrix,p.selected);S.support=p.support||[];S.supportSource=p.supportSource;supportSummary();status('Project opened.');}catch(e){status(e.message,true);}};
  const token=new URLSearchParams(location.search).get('transfer');
  if(token&&window.opener){status('Waiting for the retained-peak matrix from screening…');window.addEventListener('message',async e=>{if(e.origin!==location.origin||e.source!==window.opener||e.data?.type!=='msi-isotope-matrix'||e.data.token!==token||S.busy)return;try{const text=e.data.csv,matrix=I.parseMatrix(text,{name:e.data.name||'Retained matrix from screening',sha256:await sha(new TextEncoder().encode(text)),spatial:e.data.spatial});setMatrix(matrix);history.replaceState(null,'',location.pathname);window.opener.postMessage({type:'msi-isotope-received',token},location.origin);}catch(error){status(error.message,true);}});window.opener.postMessage({type:'msi-isotope-ready',token},location.origin);}
  $('rule-ppm').textContent = '±' + I.DEFAULTS.ppm + ' ppm';
  $('rule-delta').textContent = '¹³C mass difference ' + I.DELTA + ' Da';
  $('rule-pearson').textContent = '≥ ' + I.DEFAULTS.pearson;
  $('rule-spearman').textContent = '≥ ' + I.DEFAULTS.spearman;
  window.addEventListener('beforeunload',e=>{if(S.busy){e.preventDefault();e.returnValue='';}});controls();
  window.MSIIsotopeApp={get state(){return S;}};
})();
