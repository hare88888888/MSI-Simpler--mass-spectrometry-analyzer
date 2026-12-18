/* Fixed geometry, numerical evidence, and reversible feature decisions. No image colors or sample-class labels. */
(function(root,factory){const api=factory(typeof module==='object'&&module.exports?require('./radial-curve.js'):root.MSIRadialCurve);if(typeof module==='object'&&module.exports)module.exports=api;else root.MSISpatial=api;})(typeof globalThis!=='undefined'?globalThis:this,function(Radial){
  'use strict';
  const VERSION='0.6.1', BINS=16, WIDTH=.12;
  const BLANK_REFERENCE_POLICY=Radial.BLANK_POLICY;
  const BLANK_AMPLITUDE_DEFINITION='center_0_0.48mm_then_whole_circle_0_1.50mm';
  const TRIGGER_POLICY='mean_curve_background_with_at_least_two_commercial_supports_v1';
  const AUTHOR_RULE_POLICY=Radial.POLICY;
  const SIGNATURE_POLICY='mean_filled_blank_hollow_sample_double_support_v3';
  const REVIEW_POLICY='sample_mean_radial_curve_no_trigger_count_vote_v1';
  const EDGE_REVIEW_POLICY='radial_curve_replaces_edge_vote_v1';
  const REVIEW_TOLERANCE_POLICY='superseded_by_radial_curve';
  const REMAINING_REVIEW_POLICY='superseded_by_radial_curve';
  const INSUFFICIENT_POLICY='completed_radial_curve_insufficient_evidence_exclude_v1';
  const DEFAULTS=Object.freeze({minCoverage:.9,minPositiveFraction:.1,outerDominance:2,blankAgreementMax:4,
    enrichmentFactor:3,shapeSimilarity:.75,blankContrast:2,outsideRelativeFloor:.01,outsideAbsoluteFloor:0,blankFilledFraction:.5,minBackgroundSamples:2,reviewToleranceMax:20});
  const LABELS={background_ring:'Supported by both blanks · ring-shaped outer background',background_suppressed:'Supported by both blanks · reduced centre in sample wells',
    background_outside_author:'Valid outer response · excluded by author rule',background_coating:'Blank centre responds · sample well has a hollow ring',
    background_diffuse:'Supported by both blanks · widespread background',coffee_candidate:'Sample-related · core edge enrichment',sample_associated:'Sample-well enrichment',
    mixed:'Mixture of background and sample response',uncertain:'Insufficient evidence / uncertain distribution',zero_variance:'No variation in sample response',
    previous_review_excluded:'Legacy category',donut_review:'Ring · pending manual review',edge_enrichment_review:'Edge enrichment · pending manual review',
    background_coating_confirmed:'Coating background',insufficient:'Check incomplete · insufficient evidence',insufficient_excluded:'Insufficient evidence · excluded by rule',review_tolerance_retained:'Few triggers · retained within tolerance',remaining_review_excluded:'Previously under review · excluded as specified'};
  const ensure=(ok,msg)=>{if(!ok)throw new Error(msg);};
  function parameters(input={}){
    const legacy={...input};delete legacy.minPatternFraction;
    const p={...DEFAULTS,...legacy};for(const [key,v] of Object.entries(p))ensure(typeof v==='number'&&Number.isFinite(v),`Invalid rule parameter ${key}`);
    for(const k of ['minCoverage','minPositiveFraction'])ensure(p[k]>0&&p[k]<=1,`${k} must be greater than 0 and at most 1`);
    for(const k of ['outsideRelativeFloor','blankFilledFraction'])ensure(p[k]>=0&&p[k]<=1,`${k} must be between 0 and 1`);
    ensure(p.outsideAbsoluteFloor>=0,'The absolute outer-response floor must not be negative');
    for(const k of ['outerDominance','blankAgreementMax','enrichmentFactor','blankContrast'])ensure(p[k]>1,`${k} must be greater than 1`);
    ensure(p.shapeSimilarity>=-1&&p.shapeSimilarity<=1,'Similarity must be between -1 and 1');ensure(Number.isInteger(p.minBackgroundSamples)&&p.minBackgroundSamples>=2,'Background exclusion requires at least two normal commercial sample wells');
    ensure(Number.isInteger(p.reviewToleranceMax)&&p.reviewToleranceMax>=0&&p.reviewToleranceMax<=41,'The review-trigger tolerance must be an integer from 0 to 41 inclusive');return p;
  }
  function excludedPositionIds(t){return [...new Set(t.analysis_policy?.excluded_position_ids||[])].sort();}
  function isExcluded(t,position){return excludedPositionIds(t).includes(typeof position==='string'?position:position.position_id);}
  function analysisSamples(t){return t.positions.filter(p=>p.role==='commercial'&&!isExcluded(t,p));}
  function reviewTriggerPositions(t,donutPositions=[],edgePositions=[]){
    const ids=new Set([...donutPositions,...edgePositions]);
    return t.positions.filter(p=>p.role!=='blank'&&!isExcluded(t,p)&&ids.has(p.position_id)).map(p=>p.position_id);
  }
  function buildMasks(t){
    const g=t.grid,n=t.positions.length,groups=[];
    ensure(n===44,'This module requires a confirmed 44-well template');
    ensure(t.positions.filter(p=>p.role==='blank').map(p=>p.position_id).join(',')==='R4C9,R4C10','R4C9 and R4C10 must be declared as blank wells without sample');
    t.positions.forEach((p,r)=>{ensure(Math.abs(p.radius_mm-1.5)<1e-8,'This module fixes the well diameter at 3 mm');for(let b=0;b<BINS;b++)groups.push({position:r,position_id:p.position_id,bin:b,inner_mm:b*WIDTH,outer_mm:(b+1)*WIDTH});});
    const farGroup=groups.length;groups.push({position:-1,position_id:'FAR_OUTSIDE',bin:-1,inner_mm:2.16});
    const expected=new Uint32Array(groups.length),lookup=new Int32Array(g.nx*g.ny).fill(-1);
    for(let iy=0;iy<g.ny;iy++)for(let ix=0;ix<g.nx;ix++){
      const x=g.x0+ix*g.dx,y=g.y0+iy*g.dy;let nearest=-1,d2=Infinity;
      t.positions.forEach((p,r)=>{const v=(x-Number(p.centre_x_mm))**2+(y-Number(p.centre_y_mm))**2;if(v<d2){d2=v;nearest=r;}});
      const d=Math.sqrt(d2);let group=-1;if(d<BINS*WIDTH)group=nearest*BINS+Math.min(BINS-1,Math.floor((d+1e-10)/WIDTH));else if(d>=2.16)group=farGroup;
      if(group>=0){lookup[iy*g.nx+ix]=group;expected[group]++;}
    }
    return {lookup,expected,groups,config:{version:VERSION,bins:BINS,width_mm:WIDTH,core_bins:[0,8],edge_bins:[9,10],
      inner_peak_bins:[9,11],outer_bins:[14,15],boundary_guard_mm:[1.32,1.68],far_min_distance_mm:2.16,
      far_group:farGroup,assignment:'nearest_circle_exclusive',zero_policy:'include_true_zeros',missing_policy:'exclude_and_count'}};
  }
  function zone(a,f,r,lo,hi){
    const s=a.spatial,n=a.features.length;let sum=0,valid=0,zeros=0,expected=0,missing=0,recorded=0;
    for(let b=lo;b<=hi;b++){const group=r<0?s.config.far_group:r*BINS+b,k=group*n+f;sum+=s.sum[k];valid+=s.valid[k];zeros+=s.zeros[k];missing+=s.missing[k];expected+=s.expected[group];recorded+=s.recorded[group];}
    return {mean:valid?sum/valid:null,sum:valid?sum:null,valid,zeros,expected,missing,recorded,
      coverage:expected?valid/expected:0,positiveFraction:valid?(valid-zeros)/valid:0};
  }
  function profile(a,f,r){return Array.from({length:BINS},(_,b)=>zone(a,f,r,b,b).mean);}
  function correlation(x,y){
    const pairs=x.map((v,i)=>[v,y[i]]).filter(p=>p.every(v=>v!==null&&Number.isFinite(v)));if(pairs.length<4)return null;
    const n=pairs.length,mx=pairs.reduce((s,p)=>s+p[0],0)/n,my=pairs.reduce((s,p)=>s+p[1],0)/n;
    let xx=0,yy=0,xy=0;for(const [a,b] of pairs){xx+=(a-mx)**2;yy+=(b-my)**2;xy+=(a-mx)*(b-my);}
    if(xx<=Math.max(1e-24,mx*mx*n*1e-12)||yy<=Math.max(1e-24,my*my*n*1e-12))return null;
    return Math.max(-1,Math.min(1,xy/Math.sqrt(xx*yy)));
  }
  const ratio=(a,b)=>a===null||b===null||b<=0?null:a/b;
  const avg=vs=>{const good=vs.filter(v=>v!==null&&Number.isFinite(v));return good.length?good.reduce((a,b)=>a+b,0)/good.length:null;};
  function evidence(a,t,f){
    ensure(a.spatial,'These results carry no full-peak spatial statistics; extract them again');
    const excluded=excludedPositionIds(t),entry=a.donut_review?.schema==='msi-multisector-donut-review-v2'&&
      JSON.stringify(a.donut_review.scope.excluded_position_ids)===JSON.stringify(excluded)&&a.donut_review.features?.[f]?.feature_id===a.features[f].id?a.donut_review.features[f]:null;
    const holes=t.positions.map((p,r)=>({id:p.position_id,role:p.role,excluded:isExcluded(t,p),center:zone(a,f,r,0,3),rim:zone(a,f,r,6,13),core:zone(a,f,r,0,8),edge:zone(a,f,r,9,10),
      innerPeak:zone(a,f,r,9,11),outer:zone(a,f,r,14,15),profile:profile(a,f,r)}));
    const spots=holes.filter(p=>p.role!=='blank'&&!p.excluded),blanks=holes.filter(p=>p.role==='blank'&&!p.excluded);
    const spotProfile=Array.from({length:BINS},(_,b)=>avg(spots.map(p=>p.profile[b])));
    const missingFar={mean:null,sum:null,valid:0,zeros:0,expected:0,missing:0,recorded:0,coverage:0,positiveFraction:0};
    return {holes,spots,blanks,far:entry?.far||(excluded.length?missingFar:zone(a,f,-1,0,0)),spotProfile,
      analysisReady:excluded.length===0||Boolean(entry?.far),donut:entry,
      similarities:blanks.map(b=>correlation(spotProfile,b.profile)),blankPairSimilarity:correlation(blanks[0].profile,blanks[1].profile)};
  }
  function classify(a,t,f,input={}){
    const p=parameters(input),e=evidence(a,t,f),{spots,blanks,far}=e,excluded=excludedPositionIds(t),sampleCount=analysisSamples(t).length;
    const sufficient=z=>z.mean!==null&&z.coverage>=p.minCoverage;
    const reliable=z=>sufficient(z)&&z.mean>0&&z.positiveFraction>=p.minPositiveFraction;
    const maxMean=zs=>Math.max(0,...zs.map(z=>z.mean??0));
    const blankScales=blanks.map(b=>[b.core,b.edge,b.outer].every(sufficient)?maxMean([b.core,b.edge,b.outer]):null);
    let agreement=null,agreementState='unavailable',disagreement=false;
    if(blankScales.every(v=>v!==null)){
      if(blankScales.every(v=>v>0)){agreement=Math.max(...blankScales)/Math.min(...blankScales);agreementState='finite';disagreement=agreement>p.blankAgreementMax;}
      else if(blankScales.some(v=>v>0)){agreementState='one_zero';disagreement=true;}else agreementState='both_zero';
    }
    const lowerIndex=disagreement?(blankScales[0]<blankScales[1]?0:1):-1;
    const references=disagreement?[blanks[lowerIndex]]:blanks;ensure(references.length&&references.every(Boolean),'No blank reference found for this run');
    const ignoredBlankIds=disagreement?[blanks[1-lowerIndex].id]:[];
    const blankOK=references.every(b=>sufficient(b.core)&&sufficient(b.edge)&&sufficient(b.outer));
    const usable=spots.filter(s=>sufficient(s.core)&&sufficient(s.edge)&&sufficient(s.outer)),samples=usable.filter(s=>s.role==='commercial');
    const blankCore=maxMean(references.map(b=>b.core)),blankEdge=maxMean(references.map(b=>b.innerPeak)),farMean=far.mean??0;
    // Neither sample 26 nor a rejected higher-response blank may set the response floor.
    const peakRadialMean=Math.max(0,...e.holes.filter(s=>!s.excluded&&!ignoredBlankIds.includes(s.id)).flatMap(s=>s.profile).filter(v=>v!==null));
    const outsideFloor=Math.max(p.outsideAbsoluteFloor,peakRadialMean*p.outsideRelativeFloor);
    const outsideTriggers=samples.filter(s=>sufficient(s.center)&&reliable(s.outer)&&s.outer.mean>outsideFloor&&s.outer.mean>s.center.mean*p.outerDominance);
    const filledBlank=blankOK&&references.every(b=>reliable(b.center)&&b.center.positiveFraction>=p.blankFilledFraction);
    const hollow=s=>sufficient(s.center)&&reliable(s.rim)&&s.rim.mean>s.center.mean*p.enrichmentFactor&&s.rim.mean>s.outer.mean*p.outerDominance;
    const coatingTriggers=filledBlank?samples.filter(s=>hollow(s)&&references.every(b=>b.center.mean>s.center.mean*p.blankContrast)):[];
    const matches={ring:s=>reliable(s.outer)&&s.outer.mean>s.core.mean*p.outerDominance&&s.outer.mean>s.edge.mean*p.outerDominance,
      diffuse:s=>reliable(s.outer)&&s.outer.mean>s.core.mean*p.outerDominance&&reliable(far)&&far.mean>s.core.mean*p.outerDominance,
      suppressed:s=>references.every(b=>reliable(b.core)&&b.core.mean>s.core.mean*p.blankContrast)};
    const consistent=disagreement||agreement!==null&&agreement<=p.blankAgreementMax;
    const shapeSupported=s=>references.every(b=>{const similarity=correlation(s.profile,b.profile);return similarity!==null&&similarity>=p.shapeSimilarity;});
    const ringBlank=references.every(b=>reliable(b.outer)&&b.outer.mean>b.core.mean*p.outerDominance&&b.outer.mean>b.edge.mean*p.outerDominance);
    const supported=blankOK&&samples.length>0&&consistent,broadBlank=references.every(b=>reliable(b.core)||reliable(b.outer));
    const ringTriggers=supported&&ringBlank?samples.filter(s=>matches.ring(s)&&shapeSupported(s)):[];
    const diffuseTriggers=supported&&broadBlank?samples.filter(matches.diffuse):[];
    const suppressedTriggers=supported&&references.every(b=>reliable(b.core))?samples.filter(matches.suppressed):[];
    const types=[['background_coating_confirmed',coatingTriggers],['background_outside_author',outsideTriggers],['background_ring',ringTriggers],['background_diffuse',diffuseTriggers],['background_suppressed',suppressedTriggers]];
    const qualified=types.filter(([,hits])=>hits.length>=p.minBackgroundSamples),triggerIds=[...new Set(types.flatMap(([,hits])=>hits.map(s=>s.id)))];
    const selected=qualified[0],firstTrigger=selected?.[1][0]||types.find(([,hits])=>hits.length)?.[1][0]||null;
    const firstSimilarities=firstTrigger?blanks.map(b=>ignoredBlankIds.includes(b.id)?null:correlation(firstTrigger.profile,b.profile)):[null,null];
    const farOK=sufficient(far),innerEnriched=farOK?usable.filter(s=>reliable(s.core)&&s.core.mean>Math.max(blankCore,s.outer.mean,farMean)*p.enrichmentFactor):[];
    const edgeEnriched=farOK?usable.filter(s=>reliable(s.innerPeak)&&s.innerPeak.mean>Math.max(blankEdge,s.outer.mean,farMean)*p.enrichmentFactor):[];
    const blankCenter=maxMean(references.map(b=>b.center)),blankCenterOK=references.every(b=>sufficient(b.center));
    const centerEnriched=farOK&&blankCenterOK?usable.filter(s=>reliable(s.center)&&s.center.mean>Math.max(blankCenter,s.outer.mean,farMean)*p.enrichmentFactor):[];
    const coreIds=new Set(innerEnriched.map(s=>s.id)),centerIds=new Set(centerEnriched.map(s=>s.id));
    const centerDominatedEdges=edgeEnriched.filter(s=>sufficient(s.center)&&s.center.mean>=s.innerPeak.mean);
    const centerSupportedEdges=centerDominatedEdges.filter(s=>coreIds.has(s.id)||centerIds.has(s.id));
    const supportedIds=new Set(centerSupportedEdges.map(s=>s.id));
    const edgeReview=edgeEnriched.filter(s=>!supportedIds.has(s.id));
    const edgeDominant=edgeReview.filter(s=>sufficient(s.center)&&s.innerPeak.mean>s.center.mean);
    const dominantIds=new Set(edgeDominant.map(s=>s.id));
    const edgeUnresolved=edgeReview.filter(s=>!dominantIds.has(s.id));
    const firstEdge=edgeReview[0]||centerSupportedEdges[0]||edgeEnriched[0]||null;
    const donut=e.donut,donutPositions=(donut?.positions||[]).filter(id=>!excluded.includes(id));
    let category='insufficient',action='insufficient',reason='Core enrichment, edge enrichment and background evidence all fall short of this rule';
    if(!e.analysisReady)reason='The ring and far-background check after excluding anomalous wells is not complete';
    else if(selected){
      category=selected[0];action='exclude';const ids=selected[1].map(s=>s.id).join(', ');
      reason=category==='background_coating_confirmed'?`${selected[1].length} normal sample wells (${ids}) meet the bright-blank, hollow-ring rule, so the feature is classified as coating background and excluded under this rule`:
        `${selected[1].length} normal sample wells (${ids}) meet the ${LABELS[category]} rule, reaching the minimum of ${p.minBackgroundSamples} wells, so the whole feature is excluded`;
    }else if(!blankOK||!samples.length)reason='Valid coverage of the blank reference or of the normal sample wells is insufficient; classified as insufficient evidence';
    else if(donutPositions.length){category='donut_review';action='review';reason=`${donutPositions[0]} passes the unified ring check (at least 6 of 8 directions), pending manual review`;} 
    else if(edgeReview.length){category='edge_enrichment_review';action='review';reason=(edgeDominant.length?`The edge response of ${edgeDominant.map(s=>s.id).join(', ')} exceeds the matching blank, the outer zone and the far background by ${p.enrichmentFactor}× and is also above the centre of the same well; `:'')+(edgeUnresolved.length?`The edge of ${edgeUnresolved.map(s=>s.id).join(', ')} exceeds background, but coverage of the same-well centre or valid centre/core enrichment evidence is insufficient, so the feature cannot yet be retained on the grounds of a stronger centre; `:'')+'Classified for review, not labelled as a ring';}
    else if(innerEnriched.length){category='sample_associated';action='retain';reason=`The core response of ${innerEnriched.map(s=>s.id).join(', ')} exceeds the matching blank, the outer zone and the far background by ${p.enrichmentFactor}×, so it is retained`+(centerSupportedEdges.length?`; the edge of ${centerSupportedEdges.map(s=>s.id).join(', ')} is not above the same-well centre and the well has valid enrichment evidence, so no edge review is triggered`:'');}
    else if(centerSupportedEdges.length){category='sample_associated';action='retain';reason=`The centre of ${centerSupportedEdges.map(s=>s.id).join(', ')} is not below the same-well edge, and the centre response exceeds the matching blank, the outer zone and the far background by ${p.enrichmentFactor}× and meets the coverage and positive-response floor, so the feature is retained under this rule`;}
    else if(triggerIds.length)reason=`${triggerIds.length} wells show background-related responses, but no single background rule reaches ${p.minBackgroundSamples} normal sample wells, and other enrichment evidence is also insufficient`;
    else if(!farOK)reason='After excluding the anomalous wells, far-background coverage is insufficient for the enrichment comparison';
    const sampleMeans=t.positions.map((pos,r)=>pos.role==='commercial'&&!isExcluded(t,pos)&&a.stats.valid[r*a.features.length+f]?a.stats.sum[r*a.features.length+f]/a.stats.valid[r*a.features.length+f]:null).filter(v=>v!==null);
    const constant=sampleCount>1&&sampleMeans.length===sampleCount&&sampleMeans.every(v=>v===sampleMeans[0]);
    if(constant){category='zero_variance';action='exclude';reason=`The whole-well means of ${sampleCount} normal samples are identical; the feature is removed from the modelling matrix as non-varying`;}
    if(disagreement)reason=`The two blanks differ substantially in magnitude, so only the lower-response blank ${references[0].id} is used as reference and ${ignoredBlankIds[0]} does not take part; `+reason;
    const evidenceCategory=category,evidenceAction=action,evidenceReason=reason;
    const reviewPositions=reviewTriggerPositions(t,donutPositions,edgeReview.map(s=>s.id));
    const toleranceRetained=action==='review'&&e.analysisReady&&Boolean(donut)&&reviewPositions.length>0&&reviewPositions.length<=p.reviewToleranceMax;
    if(toleranceRetained){category='review_tolerance_retained';action='retain';reason=`The review-trigger wells of this feature merge to ${reviewPositions.length} unique wells (${reviewPositions.join(', ')}), within the allowed tolerance of ${p.reviewToleranceMax}, so the feature is retained under the author-specified tolerance rule; original decision: `+evidenceReason;}
    const remainingReviewExcluded=action==='review'&&e.analysisReady&&Boolean(donut);
    if(remainingReviewExcluded){category='remaining_review_excluded';action='exclude';reason=`Under the author-specified rule "all remaining review features move to excluded", the review-trigger wells of this feature merge to ${reviewPositions.length} unique wells, above the tolerance of ${p.reviewToleranceMax}, so the feature is removed from the analysis matrix; original decision: `+evidenceReason;}
    const insufficientExcluded=action==='insufficient'&&e.analysisReady;
    if(insufficientExcluded){category='insufficient_excluded';action='exclude';reason='Under the author-specified insufficient-evidence rule, the feature meets neither the retention nor the review condition after this check and is removed from the analysis matrix; original decision: '+evidenceReason;}
    const firstDonut=donut?.first;
    const diagnostic={feature_id:a.features[f].id,mz:a.features[f].mzText,category,label:category==='background_coating_confirmed'?LABELS[category]:disagreement?LABELS[category].replace('Supported by both blanks',references[0].id+'Reference'):LABELS[category],action,reason,
      software_version:VERSION,blank_reference_policy:BLANK_REFERENCE_POLICY,trigger_policy:TRIGGER_POLICY,author_rule_policy:AUTHOR_RULE_POLICY,signature_policy:SIGNATURE_POLICY,review_policy:REVIEW_POLICY,edge_review_policy:EDGE_REVIEW_POLICY,insufficient_policy:INSUFFICIENT_POLICY,
      review_tolerance_policy:REVIEW_TOLERANCE_POLICY,review_tolerance_max:p.reviewToleranceMax,review_trigger_positions:reviewPositions,review_trigger_count:reviewPositions.length,policy_retained_for_review_tolerance:toleranceRetained,
      remaining_review_policy:REMAINING_REVIEW_POLICY,policy_excluded_for_remaining_review:remainingReviewExcluded,
      evidence_category:evidenceCategory,evidence_action:evidenceAction,evidence_reason:evidenceReason,policy_excluded_for_insufficient_evidence:insufficientExcluded,
      excluded_position_ids:excluded,analysis_sample_count:sampleCount,required_background_samples:p.minBackgroundSamples,qualified_background_rules:qualified.map(([name])=>name),
      coating_rule_confirmed:coatingTriggers.length>=p.minBackgroundSamples,classification_basis:remainingReviewExcluded?'author_defined_remaining_review_exclusion':toleranceRetained?'author_defined_review_trigger_tolerance':insufficientExcluded?'author_defined_insufficient_evidence_exclusion':'author_defined_spatial_rule',chemical_source_independently_validated:false,
      core_enriched_positions:innerEnriched.map(s=>s.id),edge_enriched_positions:edgeEnriched.map(s=>s.id),
      center_enriched_positions:centerEnriched.map(s=>s.id),edge_center_dominated_positions:centerDominatedEdges.map(s=>s.id),edge_center_supported_positions:centerSupportedEdges.map(s=>s.id),
      edge_review_positions:edgeReview.map(s=>s.id),edge_dominant_positions:edgeDominant.map(s=>s.id),edge_center_unresolved_positions:edgeUnresolved.map(s=>s.id),
      first_edge_comparison_position:firstEdge?.id||'',first_edge_center_mean:firstEdge?.center.mean??null,first_edge_mean:firstEdge?.innerPeak.mean??null,
      first_edge_center_ratio:firstEdge?ratio(firstEdge.innerPeak.mean,firstEdge.center.mean):null,first_edge_center_zero:firstEdge?.center.mean===0,
      first_background_trigger_position:firstTrigger?.id||'',background_trigger_positions:triggerIds,background_candidate_types:types.filter(([,hits])=>hits.length).map(([name])=>name),
      outside_trigger_positions:outsideTriggers.map(s=>s.id),coating_trigger_positions:coatingTriggers.map(s=>s.id),ring_trigger_positions:ringTriggers.map(s=>s.id),diffuse_trigger_positions:diffuseTriggers.map(s=>s.id),suppressed_trigger_positions:suppressedTriggers.map(s=>s.id),
      first_trigger_center:firstTrigger?.center.mean??null,first_trigger_rim:firstTrigger?.rim.mean??null,first_trigger_outer:firstTrigger?.outer.mean??null,
      first_trigger_outer_center_ratio:firstTrigger?ratio(firstTrigger.outer.mean,firstTrigger.center.mean):null,first_trigger_center_zero:firstTrigger?.center.mean===0,first_trigger_outer_positive_fraction:firstTrigger?.outer.positiveFraction??null,
      outside_response_floor:outsideFloor,feature_peak_radial_mean:peakRadialMean,extra_inside_enrichment_does_not_veto:Boolean(selected),first_trigger_blank_1_similarity:firstSimilarities[0],first_trigger_blank_2_similarity:firstSimilarities[1],
      background_reference_mode:disagreement?'lower_blank_on_disagreement':'two_blanks',background_reference_positions:references.map(b=>b.id),blank_excluded_positions:ignoredBlankIds,
      blank_amplitude_definition:BLANK_AMPLITUDE_DEFINITION,blank_1_amplitude:blankScales[0],blank_2_amplitude:blankScales[1],blank_selected_amplitude:disagreement?blankScales[lowerIndex]:null,blank_disagreement_threshold:p.blankAgreementMax,
      blank_amplitude_disagreement:disagreement,blank_agreement_ratio_state:agreementState,blank_agreement_ratio:agreement,
      ring_fraction:samples.length?samples.filter(matches.ring).length/samples.length:0,diffuse_fraction:samples.length?samples.filter(matches.diffuse).length/samples.length:0,suppressed_fraction:samples.length?samples.filter(matches.suppressed).length/samples.length:0,
      blank_1_core:blanks[0].core.mean,blank_2_core:blanks[1].core.mean,blank_1_outer:blanks[0].outer.mean,blank_2_outer:blanks[1].outer.mean,blank_1_similarity:e.similarities[0],blank_2_similarity:e.similarities[1],blank_pair_similarity:e.blankPairSimilarity,
      spot_core_mean:avg(spots.map(s=>s.core.mean)),spot_outer_mean:avg(spots.map(s=>s.outer.mean)),far_mean:far.mean,far_coverage:far.coverage,far_excludes_abnormal_position:excluded.length>0,
      protected_holes:innerEnriched.map(s=>s.id),usable_spots:usable.length,usable_samples:samples.length,scope:category==='background_coating_confirmed'?'rule_classified_coating_background':'spatial_rule_result',constant_in_samples:constant,
      donut_screening_complete:Boolean(donut),donut_trigger_positions:donutPositions,donut_multisector_positions:donutPositions,legacy_coffee_candidate:false,
      first_donut_position:firstDonut?.position_id||'',first_donut_inner_mm:firstDonut?.inner_mm??null,first_donut_outer_mm:firstDonut?.outer_mm??null,
      first_donut_center_mean:firstDonut?.center_mean??null,first_donut_ring_mean:firstDonut?.ring_mean??null,first_donut_supported_sectors:firstDonut?.supported_sectors??null,first_donut_sector_means:firstDonut?.sector_means||[]};
    return Radial.applyAuthorExclusion(a,t,Radial.assess(a,t,f,e,p,zone,diagnostic).decision);
  }
  function evaluate(a,t,p={}){parameters(p);return a.features.map((_,f)=>classify(a,t,f,p));}
  function effective(d,overrides={}){const o=overrides[d.feature_id];return o?{...d,action:o.action,manual_reason:o.reason,manual_timestamp:o.timestamp,manual:true}:d;}
  function counts(decisions,overrides={}){const out={retain:0,review:0,insufficient:0,exclude:0};decisions.forEach(d=>out[effective(d,overrides).action]++);return out;}
  function quote(v){if(v===null||v===undefined)return '';if(Array.isArray(v))v=v.join(';');let s=String(v);if(typeof v==='string'&&/^[=+\-@\t\r]/.test(s))s="'"+s;return /[",\r\n]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s;}
  function decisionsCSV(ds,overrides={}){const rows=ds.map(d=>effective(d,overrides)),fields=[...Object.keys(rows[0]||{}),'manual','manual_reason','manual_timestamp'].filter((v,i,a)=>a.indexOf(v)===i);return '\uFEFF'+fields.join(',')+'\r\n'+rows.map(r=>fields.map(k=>quote(r[k])).join(',')).join('\r\n')+'\r\n';}
  function matrixCSV(a,t,ds,overrides={},filtered=false){
    const indexes=a.features.map((_,i)=>i).filter(i=>!filtered||effective(ds[i],overrides).action==='retain');
    const lines=[['sample_id',...indexes.map(i=>`F${a.features[i].id}_mz_${a.features[i].mzText}`)].map(quote).join(',')];
    t.positions.forEach((p,r)=>{if(p.role!=='commercial'||isExcluded(t,p))return;const row=[p.user_label];for(const i of indexes){const k=r*a.features.length+i;row.push(a.stats.valid[k]?a.stats.sum[k]/a.stats.valid[k]:null);}lines.push(row.map(quote).join(','));});return '\uFEFF'+lines.join('\r\n')+'\r\n';
  }
  async function* spatialCSV(a,t){
    const fields=['feature_id','mz','position_id','bin','inner_mm','outer_mm','mean','sum','valid','zeros','expected','recorded','missing','coverage','positiveFraction'];yield '\uFEFF'+fields.join(',')+'\r\n';let lines=[];
    for(let f=0;f<a.features.length;f++){for(let group=0;group<a.spatial.groups.length;group++){const g=a.spatial.groups[group];if(g.position>=0&&isExcluded(t,t.positions[g.position]))continue;const z=g.position<0?evidence(a,t,f).far:zone(a,f,g.position,g.bin,g.bin);const row={feature_id:a.features[f].id,mz:a.features[f].mzText,...g,...z};lines.push(fields.map(k=>quote(row[k])).join(','));}if(lines.length>4000){yield lines.join('\r\n')+'\r\n';lines=[];}}if(lines.length)yield lines.join('\r\n')+'\r\n';
  }
  return {VERSION,BLANK_REFERENCE_POLICY,BLANK_AMPLITUDE_DEFINITION,TRIGGER_POLICY,AUTHOR_RULE_POLICY,SIGNATURE_POLICY,REVIEW_POLICY,EDGE_REVIEW_POLICY,REVIEW_TOLERANCE_POLICY,REMAINING_REVIEW_POLICY,INSUFFICIENT_POLICY,BINS,WIDTH,DEFAULTS,LABELS,parameters,excludedPositionIds,isExcluded,analysisSamples,reviewTriggerPositions,buildMasks,zone,profile,correlation,evidence,classify,evaluate,effective,counts,decisionsCSV,matrixCSV,spatialCSV,quote};
});
