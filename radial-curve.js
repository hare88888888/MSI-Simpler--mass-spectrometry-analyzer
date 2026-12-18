/* Equal-weight sample curves and author-defined screening. No image colours or class labels. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.MSIRadialCurve=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const POLICY='sample_mean38_vs_lowest_center_blank_strict_ring_separation_v1';
  const BLANK_POLICY='lowest_center_then_whole_circle_then_position_v1';
  const EXCLUSION_POLICY='author_reviewed_row_gradient_feature_set_exclude_v1';
  const INSIDE_BINS=12, WIDTH=.12;
  const finite=v=>typeof v==='number'&&Number.isFinite(v);
  const average=vs=>vs.length&&vs.every(finite)?vs.reduce((s,v)=>s+v,0)/vs.length:null;
  const fmt=v=>!finite(v)?'Not available':v===0?'0':Math.abs(v)>=1e7||Math.abs(v)<.01?v.toExponential(3):v.toLocaleString('en-US',{maximumFractionDigits:4});
  const max=vs=>vs.every(finite)?Math.max(...vs):null;
  const min=vs=>vs.every(finite)?Math.min(...vs):null;
  function combine(zones,p){
    const valid=zones.reduce((s,z)=>s+z.valid,0),expected=zones.reduce((s,z)=>s+z.expected,0),zeros=zones.reduce((s,z)=>s+z.zeros,0);
    return {mean:average(zones.map(z=>z.mean)),valid,expected,zeros,coverage:expected?valid/expected:0,
      positiveFraction:valid?(valid-zeros)/valid:0,count:zones.filter(z=>finite(z.mean)).length,
      sufficient:zones.length>0&&zones.every(z=>finite(z.mean)&&z.coverage>=p.minCoverage)};
  }
  function derive(a,t,f,e,p,zone){
    const samples=e.holes.filter(h=>h.role==='commercial'&&!h.excluded);
    const profile=[],counts=[],coverage=[],complete=[];
    for(let b=0;b<16;b++){
      const zones=samples.map(h=>zone(a,f,e.holes.indexOf(h),b,b)),z=combine(zones,p);
      profile.push(z.mean);counts.push(z.count);coverage.push(z.coverage);complete.push(z.sufficient);
    }
    const avg={id:'SAMPLE_MEAN_38',role:'sample_mean',profile};
    for(const key of ['center','core','innerPeak','edge','rim','outer'])avg[key]=combine(samples.map(h=>h[key]),p);
    const choices=e.blanks.map(h=>{const r=e.holes.indexOf(h),k=r*a.features.length+f;return {...h,
      wholeMean:a.stats.valid[k]?a.stats.sum[k]/a.stats.valid[k]:null};});
    const selectionReady=choices.length===2&&choices.every(b=>finite(b.center.mean)&&b.center.coverage>=p.minCoverage);
    let selectionReason='Insufficient valid coverage of the blank centre',selected=null,tie='none';
    if(selectionReady){
      const [one,two]=choices;
      if(one.center.mean!==two.center.mean){selected=one.center.mean<two.center.mean?one:two;selectionReason='Lower mean over the central 0–0.48 mm';}
      else if(choices.every(b=>finite(b.wholeMean))){
        tie='center';
        if(one.wholeMean!==two.wholeMean){selected=one.wholeMean<two.wholeMean?one:two;selectionReason='Equal centres; lower whole-well mean';}
        else {selected=choices[0];tie='center_and_whole';selectionReason='Centre and whole-well means are both equal; fixed well order used';}
      }else selectionReason='The blank centres are equal but the whole-well mean is missing, so the established rule cannot select one';
    }
    const sampleInside=profile.slice(0,INSIDE_BINS),blankInside=selected?.profile.slice(0,INSIDE_BINS)||Array(INSIDE_BINS).fill(null);
    const sampleMin=min(sampleInside),blankMax=max(blankInside);
    const blankBinsReady=Boolean(selected)&&Array.from({length:16},(_,b)=>zone(a,f,e.holes.findIndex(h=>h.id===selected.id),b,b)).every(z=>finite(z.mean)&&z.coverage>=p.minCoverage);
    let peak=null;
    for(let b=4;b<INSIDE_BINS-1;b++){
      const value=average(profile.slice(b,b+2));
      if(finite(value)&&(!peak||value>peak.value))peak={value,lower:Math.min(profile[b],profile[b+1]),inner:b*WIDTH,outer:(b+2)*WIDTH};
    }
    const dataReady=samples.length===38&&complete.every(Boolean)&&blankBinsReady&&Boolean(selected)&&Object.values(avg).filter(v=>v&&typeof v==='object'&&!Array.isArray(v)).every(z=>z.sufficient);
    return {samples,average:avg,blanks:choices,selected,selectionReason,tie,selectionReady,counts,coverage,complete,dataReady,
      sampleMin,blankMax,separation:finite(sampleMin)&&finite(blankMax)?sampleMin-blankMax:null,
      strictlySeparated:finite(sampleMin)&&finite(blankMax)&&blankMax<sampleMin,peak};
  }
  function assess(a,t,f,e,p,zone,diagnostic){
    const m=derive(a,t,f,e,p,zone),s=m.average,b=m.selected;
    const sufficient=z=>Boolean(z&&finite(z.mean)&&z.coverage>=p.minCoverage);
    const reliable=z=>sufficient(z)&&z.mean>0&&z.positiveFraction>=p.minPositiveFraction;
    const peakMax=Math.max(0,...s.profile.filter(finite),...(b?.profile||[]).filter(finite));
    const floor=Math.max(p.outsideAbsoluteFloor,peakMax*p.outsideRelativeFloor);
    const outsideHits=m.samples.filter(h=>sufficient(h.center)&&reliable(h.outer)&&h.outer.mean>floor&&h.outer.mean>h.center.mean*p.outerDominance);
    const filledBlank=reliable(b?.center)&&b.center.positiveFraction>=p.blankFilledFraction;
    const hollow=h=>sufficient(h.center)&&reliable(h.rim)&&h.rim.mean>h.center.mean*p.enrichmentFactor&&h.rim.mean>h.outer.mean*p.outerDominance;
    const coatingHits=filledBlank?m.samples.filter(h=>hollow(h)&&b.center.mean>h.center.mean*p.blankContrast):[];
    const avgOutside=reliable(s.outer)&&s.outer.mean>floor&&s.outer.mean>s.center.mean*p.outerDominance;
    const avgCoating=filledBlank&&hollow(s)&&b.center.mean>s.center.mean*p.blankContrast;
    const farReady=sufficient(e.far),far=farReady?e.far.mean:null;
    const ringLike=Boolean(m.peak)&&finite(s.center.mean)&&m.peak.lower>s.center.mean*p.enrichmentFactor;
    const ringBackground=b&&farReady?Math.max(m.blankMax??Infinity,s.outer.mean??Infinity,b.outer.mean??Infinity,far):Infinity;
    const ringEnriched=Boolean(m.peak)&&m.peak.lower>ringBackground*p.enrichmentFactor;
    const centerBackground=b&&farReady?Math.max(b.center.mean??Infinity,s.outer.mean??Infinity,b.outer.mean??Infinity,far):Infinity;
    const coreBackground=b&&farReady?Math.max(b.core.mean??Infinity,s.outer.mean??Infinity,b.outer.mean??Infinity,far):Infinity;
    const centerEnriched=reliable(s.center)&&s.center.mean>centerBackground*p.enrichmentFactor;
    const coreEnriched=reliable(s.core)&&s.core.mean>coreBackground*p.enrichmentFactor;
    const outsideQualified=avgOutside&&outsideHits.length>=p.minBackgroundSamples;
    const coatingQualified=avgCoating&&coatingHits.length>=p.minBackgroundSamples;
    let category='radial_insufficient',action='exclude',label='Insufficient curve evidence · excluded',reason='The mean curve does not meet the centre/core enrichment or the core-ring retention condition';
    const checks=[
      ['Bin coverage of the 38 samples and the selected blank meets the requirement',m.dataReady],
      [`Highest blank core bin ${fmt(m.blankMax)} < lowest sample-mean core bin ${fmt(m.sampleMin)}`,m.strictlySeparated],
      [`A contiguous core ring is ${p.enrichmentFactor}× stronger than the centre`,ringLike],
      [`The ring exceeds the blank, the outer zone and the far background by ${p.enrichmentFactor}×`,ringEnriched],
      [`The mean centre exceeds background by ${p.enrichmentFactor}×`,centerEnriched],
      [`The mean core exceeds background by ${p.enrichmentFactor}×`,coreEnriched]
    ];
    if(!e.analysisReady){category='insufficient';action='insufficient';label='Verification incomplete';reason='Background verification is incomplete; no final classification';}
    else if(!m.dataReady)reason='Coverage of the 38-sample mean curve or of the blank curve is insufficient, or the whole-well mean needed to break a blank tie is missing, so no complete comparison can be made; missing values are not treated as zero';
    else if(diagnostic.constant_in_samples){category='zero_variance';label='No variation in sample response';reason='The whole-well means of the 38 normal samples are identical; the feature is removed from the modelling matrix under the established rule';}
    else if(coatingQualified){category='radial_coating_background';label='Coating background · excluded by curve rule';reason=`The selected blank centre ${fmt(b.center.mean)} is ${p.blankContrast}× the sample-mean centre ${fmt(s.center.mean)}; the sample mean shows a hollow ring and ${coatingHits.length} normal sample wells support the same rule, so the feature is excluded as coating background`;}
    else if(outsideQualified){category='radial_outside_background';label='Outer background · excluded by curve rule';reason=`The sample-mean outer response ${fmt(s.outer.mean)} exceeds ${p.outerDominance}× the mean centre ${fmt(s.center.mean)} and passes the response floor; ${outsideHits.length} normal sample wells support outer dominance, so the feature is excluded as background`;}
    else if(!farReady)reason='Far-background coverage is insufficient for the established enrichment comparison';
    else if(ringLike){
      if(m.strictlySeparated&&ringEnriched){category='radial_coffee_ring_retained';action='retain';label='Core-ring enrichment · retained';reason=`The sample mean shows a core-ring enhancement with an outer fall-off; the highest blank core bin ${fmt(m.blankMax)} is strictly below the lowest sample-mean core bin ${fmt(m.sampleMin)}, and the ring passes the ${p.enrichmentFactor}× background comparison, so the feature is retained under the core-ring rule (possible coffee-ring effect)`;}
      else reason='The sample mean shows ring enhancement but does not meet the core-ring retention requirements: '+[!m.strictlySeparated?`The highest blank core bin ${fmt(m.blankMax)} is not strictly below the lowest sample-mean core bin ${fmt(m.sampleMin)} (equality also fails)`:'',!ringEnriched?`The ring has not yet exceeded all background references by ${p.enrichmentFactor}×, or the outer zone has not fallen sufficiently`:''].filter(Boolean).join('; ');
    }else if(centerEnriched||coreEnriched){category='radial_sample_retained';action='retain';label='Sample-mean enrichment · retained';reason=`The mean ${centerEnriched?'centre':'core'} response of the 38 normal samples exceeds the selected blank, the outer zone and the far background by ${p.enrichmentFactor}×, so the feature is retained on the sample-mean curve`;}
    const reference=b?`${b.id} (${m.selectionReason})`:'Could not select';
    reason='Reference blank: '+reference+'. '+reason;
    const ignored=e.blanks.filter(h=>h.id!==b?.id).map(h=>h.id);
    const retainedFields=new Set(['feature_id','mz','excluded_position_ids','analysis_sample_count','required_background_samples','feature_peak_radial_mean','far_mean','far_coverage','far_excludes_abnormal_position','constant_in_samples','donut_screening_complete']);
    const provenance={};for(const [key,value] of Object.entries(diagnostic))if(retainedFields.has(key))provenance[key]=value;
    return {model:m,decision:{...provenance,category,action,label,reason,evidence_category:category,evidence_action:action,evidence_reason:reason,
      software_version:'0.6.1',classification_basis:'author_defined_sample_mean_radial_curve',radial_policy:POLICY,
      author_rule_policy:POLICY,trigger_policy:'mean_curve_background_with_at_least_two_commercial_supports_v1',review_policy:'sample_mean_radial_curve_no_trigger_count_vote_v1',
      insufficient_policy:'completed_radial_curve_insufficient_evidence_exclude_v1',edge_review_policy:'radial_curve_replaces_edge_vote_v1',legacy_per_hole_fields_diagnostic_only:true,
      diagnostic_legacy_category:diagnostic.category,diagnostic_legacy_action:diagnostic.action,
      diagnostic_legacy_review_trigger_count:diagnostic.review_trigger_count,diagnostic_legacy_peak_floor:diagnostic.feature_peak_radial_mean,
      policy_retained_for_review_tolerance:false,policy_excluded_for_remaining_review:false,
      review_tolerance_policy:'superseded_by_radial_curve',remaining_review_policy:'superseded_by_radial_curve',
      policy_excluded_for_insufficient_evidence:category==='radial_insufficient',
      blank_reference_policy:BLANK_POLICY,blank_amplitude_definition:'center_0_0.48mm_then_whole_circle_0_1.50mm',background_reference_mode:'lowest_center_then_whole_circle',background_reference_positions:b?[b.id]:[],blank_excluded_positions:ignored,
      blank_selection_reason:m.selectionReason,blank_selection_tie:m.tie,blank_selected_center:b?.center.mean??null,blank_selected_whole_mean:b?.wholeMean??null,
      blank_1_center:m.blanks[0]?.center.mean??null,blank_2_center:m.blanks[1]?.center.mean??null,
      blank_1_whole_mean:m.blanks[0]?.wholeMean??null,blank_2_whole_mean:m.blanks[1]?.wholeMean??null,
      radial_sample_positions:m.samples.map(h=>h.id),radial_sample_count:m.samples.length,radial_sample_mean_profile:s.profile,
      radial_sample_counts:m.counts,radial_sample_coverage:m.coverage,radial_blank_profile:b?.profile||[],radial_data_ready:m.dataReady,
      radial_center_mean:s.center.mean,radial_core_mean:s.core.mean,radial_inner_peak_mean:s.innerPeak.mean,radial_rim_mean:s.rim.mean,radial_outer_mean:s.outer.mean,
      radial_inside_interval_mm:[0,1.44],radial_sample_inside_min:m.sampleMin,radial_blank_inside_max:m.blankMax,
      radial_separation_margin:m.separation,radial_strictly_separated:m.strictlySeparated,radial_ring_like:ringLike,radial_ring_enriched:ringEnriched,
      radial_ring_pair_mean:m.peak?.value??null,radial_ring_pair_lower:m.peak?.lower??null,radial_ring_interval_mm:m.peak?[m.peak.inner,m.peak.outer]:[],
      radial_center_enriched:centerEnriched,radial_core_enriched:coreEnriched,radial_response_floor:floor,
      radial_outside_positions:outsideHits.map(h=>h.id),radial_coating_positions:coatingHits.map(h=>h.id),
      radial_outside_qualified:outsideQualified,radial_coating_qualified:coatingQualified,
      coating_rule_confirmed:category==='radial_coating_background',qualified_background_rules:[coatingQualified?'radial_coating_background':'',outsideQualified?'radial_outside_background':''].filter(Boolean),
      radial_checks:checks.map(([text,passed])=>(passed?'Met: ':'Not met: ')+text),
      chemical_source_independently_validated:false,scope:'author_defined_radial_curve_screening'}};
  }
  function applyAuthorExclusion(a,t,decision){
    const group=t.analysis_policy?.author_feature_exclusions,source=a.source||{};
    const observedSha=source.observed_full_file_sha256||source.sha256||null;
    const sourceMatches=Boolean(group&&group.id===EXCLUSION_POLICY&&group.source?.dataset_id===t.dataset_id&&
      group.source.name===source.name&&group.source.bytes===source.bytes&&(!observedSha||observedSha===group.source.sha256));
    const hit=sourceMatches&&Array.isArray(group.features)?group.features.find(row=>row.feature_id===decision.feature_id&&row.mz===decision.mz):null;
    const fields={author_exclusion_policy:group?.id||null,policy_excluded_for_row_gradient:false,
      author_exclusion_source_match:sourceMatches,author_exclusion_source_identity:sourceMatches?(observedSha?'name_bytes_dataset_feature_mass_and_observed_sha256':'name_bytes_dataset_feature_mass_sha256_not_available'):'not_matched',
      row_exclusion_original_category:null,row_exclusion_original_action:null,row_exclusion_original_reason:null,
      row_exclusion_recorded_row_means:[],row_exclusion_recorded_control_means:[],row_exclusion_front_mean:null,row_exclusion_back_mean:null,
      row_exclusion_front_back_ratio:null,row_exclusion_control_front_back_ratio:null,row_exclusion_recorded_template_sha256:group?.recorded_template_sha256||null,
      row_exclusion_requested_on:group?.requested_on||null,row_exclusion_chemical_source_confirmed:false};
    if(!hit)return {...decision,...fields};
    const reason=`Per the author's request of ${group.requested_on}, row-gradient features verified in this run were moved to excluded. Check record: mean of the first two rows ${fmt(hit.front_mean)}, of the last two rows ${fmt(hit.back_mean)}, ratio ${fmt(hit.front_back_ratio)}; the original curve screening decision was ${hit.original_action==='retain'?'retained':hit.original_action}. This is an analysis-inclusion decision; the chemical origin is not independently confirmed.`;
    return {...decision,...fields,category:'row_gradient_author_excluded',action:'exclude',label:'Row-gradient anomaly · excluded at author request',reason,
      classification_basis:'author_directed_feature_exclusion_after_row_gradient_review',author_rule_policy:EXCLUSION_POLICY,
      policy_excluded_for_row_gradient:true,row_exclusion_original_category:decision.category,row_exclusion_original_action:decision.action,row_exclusion_original_reason:decision.reason,
      row_exclusion_recorded_row_means:[...hit.row_means],row_exclusion_recorded_control_means:[...hit.row_controls],row_exclusion_front_mean:hit.front_mean,row_exclusion_back_mean:hit.back_mean,
      row_exclusion_front_back_ratio:hit.front_back_ratio,row_exclusion_control_front_back_ratio:hit.control_front_back_ratio,
      radial_checks:[...decision.radial_checks,'Excluded: this feature belongs to the verified list of 227 row-gradient features and follows the author-specified exclusion decision'],
      chemical_source_independently_validated:false,scope:'author_defined_analysis_exclusion'};
  }
  return {POLICY,BLANK_POLICY,EXCLUSION_POLICY,INSIDE_BINS,WIDTH,derive,assess,applyAuthorExclusion};
});
