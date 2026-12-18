/* Lossless complete pixel banks. Storage functions run only in a dedicated worker. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.MSIPixelCache=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const SCHEMA='msi-all-pixels-f64-v1',BANK_FEATURES=64,ROOT='msi-simpler-all-pixels-v1',MAX_BYTES=6*1024**3;
  const check=(ok,message)=>{if(!ok)throw new Error(message);};
  class Collector{
    initialize(features,grid){
      this.features=features.map(f=>({id:f.id,mzText:f.mzText}));this.capacity=grid.nx*grid.ny;this.banks=[];
      this.bytes=features.length*this.capacity*8;check(Number.isSafeInteger(this.bytes)&&this.bytes<=MAX_BYTES,'All pixels exceed the 6 GB memory budget of this build; split the data');
      for(let f=0;f<features.length;f+=BANK_FEATURES)this.banks.push(new Float64Array(Math.min(BANK_FEATURES,features.length-f)*this.capacity).fill(NaN));
    }
    set(f,row,value){check(row<this.capacity,'Pixel record outside the fixed grid');this.banks[f>>>6][(f&63)*this.capacity+row]=value;}
    get(f,rows){const start=(f&63)*this.capacity;return this.banks[f>>>6].subarray(start,start+rows);}
    descriptor(rows){return {schema:SCHEMA,bank_features:BANK_FEATURES,capacity:this.capacity,recorded_pixels:rows,features:this.features,bytes:this.bytes};}
  }
  function view(store,f){const start=(f%store.bank_features)*store.capacity;return store.banks[Math.floor(f/store.bank_features)].subarray(start,start+store.recorded_pixels);}
  function select(a,k,n){
    let left=0,right=n-1;
    while(left<right){const pivot=a[left+((right-left)>>>1)];let i=left,j=right;
      while(i<=j){while(a[i]<pivot)i++;while(a[j]>pivot)j--;if(i<=j){const v=a[i];a[i]=a[j];a[j]=v;i++;j--;}}
      if(k<=j)right=j;else if(k>=i)left=i;else break;
    }return a[k];
  }
  function displayMax(values,work=new Float64Array(values.length)){
    let count=0;for(const v of values)if(Number.isFinite(v)&&v>0)work[count++]=v;
    return count?select(work,Math.floor((count-1)*.99),count):1;
  }
  async function prepareMaxima(collector,rows,onProgress=()=>{}){
    const out=new Float64Array(collector.features.length),work=new Float64Array(rows);
    for(let f=0;f<out.length;f++){out[f]=displayMax(collector.get(f,rows),work);if(f%64===0){onProgress(f/out.length,f);await new Promise(resolve=>setTimeout(resolve,0));}}
    onProgress(1,out.length);return out;
  }
  async function numericHash(a,C,F){const bytes=F.fingerprintBytes(a,'');const start=4+new DataView(bytes.buffer,bytes.byteOffset,4).getUint32(0,true);return C.sha256(bytes.subarray(start));}
  async function scope(a,t,C,F){
    return {schema:SCHEMA,source_name:a.source.name,source_bytes:a.source.bytes,grid:t.grid,
      features:a.features.map(f=>[f.id,f.mzText]),recorded_pixels:a.recordedPixels,numeric_statistics_sha256:await numericHash(a,C,F)};
  }
  async function keyOf(scope,C){return C.sha256(JSON.stringify(scope));}
  async function storageRoot(test=false){check(navigator.storage?.getDirectory,'This browser cannot store the full image cache');return (await navigator.storage.getDirectory()).getDirectoryHandle(test?ROOT+'-tests':ROOT,{create:true});}
  async function readJSON(dir,name){return JSON.parse(await(await(await dir.getFileHandle(name)).getFile()).text());}
  async function writeJSON(dir,name,value){const file=await dir.getFileHandle(name,{create:true}),writer=await file.createWritable();try{await writer.write(JSON.stringify(value));await writer.close();}catch(error){await writer.abort().catch(()=>{});throw error;}}
  async function save(collector,rows,maxima,scope,C,onProgress=()=>{},test=false,fileDigest=null){
    const root=await storageRoot(test),key=await keyOf(scope,C),dirName='data-'+key.slice(0,16)+'-'+crypto.randomUUID(),dir=await root.getDirectoryHandle(dirName,{create:true});
    let access=null,published=false,previous=null;
    try{
      const estimate=await navigator.storage.estimate();check(!estimate.quota||estimate.quota-(estimate.usage||0)>collector.bytes+1024**2,'Browser storage is nearly full; images in memory remain available for this run');
      try{previous=await readJSON(root,'index-'+key+'.json');}catch{}
      access=await(await dir.getFileHandle('pixels.f64',{create:true})).createSyncAccessHandle();access.truncate(collector.bytes);
      const bankIndex=[];let offset=0;
      for(let b=0;b<collector.banks.length;b++){
        const values=collector.banks[b],bytes=new Uint8Array(values.buffer,values.byteOffset,values.byteLength);let written=0;
        while(written<bytes.length){const n=access.write(bytes.subarray(written),{at:offset+written});check(n>0,'Cache write made no progress');written+=n;}
        bankIndex.push({offset,bytes:bytes.length,length:values.length,sha256:await C.sha256(bytes)});offset+=bytes.length;onProgress(offset/collector.bytes,b+1);
      }
      check(access.getSize()===collector.bytes,'Full image cache size mismatch');access.flush();access.close();access=null;
      const manifest={...collector.descriptor(rows),scope,key,dir:dirName,complete:true,created:new Date().toISOString(),bank_index:bankIndex,
        display_maxima:Array.from(maxima),source_chunk_digest:fileDigest,meaning:'all original Float64 values; true zeros and missing NaN preserved; display percentile only'};
      await writeJSON(dir,'manifest.json',manifest);await writeJSON(root,'index-'+key+'.json',manifest);published=true;
      if(previous?.dir&&previous.dir!==dirName&&/^data-[a-f0-9]{16}-[a-f0-9-]+$/.test(previous.dir))await root.removeEntry(previous.dir,{recursive:true}).catch(()=>{});
      return manifest;
    }finally{if(access)access.close();if(!published)await root.removeEntry(dirName,{recursive:true}).catch(()=>{});}
  }
  async function restore(scope,C,onProgress=()=>{},test=false){
    let root,m;const key=await keyOf(scope,C);
    try{root=await storageRoot(test);m=await readJSON(root,'index-'+key+'.json');}catch(error){if(error.name==='NotFoundError'||error.message.includes('Cannot save'))return null;throw error;}
    check(m.complete&&m.schema===SCHEMA&&m.key===key&&JSON.stringify(m.scope)===JSON.stringify(scope),'The image cache does not match the current data');
    check(m.bank_features===BANK_FEATURES&&m.bank_index.length===Math.ceil(m.features.length/BANK_FEATURES)&&m.display_maxima.length===m.features.length,'Image cache index is incomplete');
    check(m.bytes<=MAX_BYTES&&m.recorded_pixels===scope.recorded_pixels&&m.capacity===scope.grid.nx*scope.grid.ny,'Image cache capacity mismatch');
    check(/^data-[a-f0-9]{16}-[a-f0-9-]+$/.test(m.dir),'Image cache directory is invalid');
    const dir=await root.getDirectoryHandle(m.dir),access=await(await dir.getFileHandle('pixels.f64')).createSyncAccessHandle(),banks=[];
    try{check(access.getSize()===m.bytes,'Image cache file is incomplete');let offset=0;
      for(let b=0;b<m.bank_index.length;b++){
        const item=m.bank_index[b],values=new Float64Array(item.length),bytes=new Uint8Array(values.buffer);check(item.offset===offset&&bytes.length===item.bytes,'Image cache shard index is invalid');let read=0;
        while(read<bytes.length){const n=access.read(bytes.subarray(read),{at:offset+read});check(n>0,'Image cache ended early');read+=n;}
        check(await C.sha256(bytes)===item.sha256,'Image cache failed its integrity check; import the TXT again');banks.push(values);offset+=bytes.length;onProgress(offset/m.bytes,b+1);
      }check(offset===m.bytes,'Image cache total size mismatch');
    }finally{access.close();}
    return {store:{...m,banks,display_maxima:Float64Array.from(m.display_maxima)},manifest:m};
  }
  return {SCHEMA,BANK_FEATURES,MAX_BYTES,Collector,view,displayMax,prepareMaxima,numericHash,scope,keyOf,save,restore};
});
