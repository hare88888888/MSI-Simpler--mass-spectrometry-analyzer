'use strict';
importScripts('isotope-core.js');
self.onmessage=e=>{try{const result=MSIIsotope.group(e.data.matrix,e.data.options,p=>self.postMessage({type:'progress',...p}));self.postMessage({type:'complete',result});}catch(error){self.postMessage({type:'error',message:error.message});}};
