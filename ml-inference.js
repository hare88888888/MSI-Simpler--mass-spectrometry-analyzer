(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.MSIML=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){'use strict';
  function predict(model,row){if(row.length!==model.features.length)throw new Error('Expected the full '+model.features.length+' spatial features');let score=model.baseline;for(const tree of model.trees){let i=0;while(!tree[i][4]){const n=tree[i],raw=row[n[0]],value=Number.isFinite(raw)?raw:model.impute_median[n[0]];i=Number.isFinite(value)?value<=n[1]?n[2]:n[3]:n[6]?n[2]:n[3];}score+=tree[i][5];}return score>=0?1/(1+Math.exp(-score)):Math.exp(score)/(1+Math.exp(score));}
  return {predict};
});
