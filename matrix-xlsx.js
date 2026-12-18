/* Values-only OOXML reader. Local files only; no formula evaluation or external links. */
(function(root){'use strict';
  const xml=text=>{const d=new DOMParser().parseFromString(text,'application/xml');if(d.getElementsByTagName('parsererror').length)throw new Error('Invalid Excel XML');return d;};
  const nodes=(e,name)=>Array.from(e.getElementsByTagNameNS('*',name));
  function path(base,target){if(target.startsWith('/'))return target.slice(1);const a=base.split('/');a.pop();for(const s of target.split('/')){if(s==='..')a.pop();else if(s&&s!=='.')a.push(s);}if(a.some(s=>s==='..'))throw new Error('Invalid relationship path');return a.join('/');}
  async function read(buffer,onProgress=()=>{}){
    if(!root.JSZip)throw new Error('The Excel reader is not loaded; refresh the page');const zip=await JSZip.loadAsync(buffer,{checkCRC32:true});
    async function doc(name){const f=zip.file(name);if(!f)throw new Error('Missing Excel part: '+name);if(f._data?.uncompressedSize>220*1024*1024)throw new Error('The Excel worksheet is too large; export a CSV and import that');return xml(await f.async('string'));}
    onProgress('Reading the workbook');const book=await doc('xl/workbook.xml'),rels=await doc('xl/_rels/workbook.xml.rels'),sheets=nodes(book,'sheet');
    if(!sheets.length)throw new Error('The workbook contains no worksheet');const first=sheets[0],rid=first.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships','id'),rel=nodes(rels,'Relationship').find(n=>n.getAttribute('Id')===rid);
    if(!rel||rel.getAttribute('TargetMode')==='External')throw new Error('External worksheets are not supported');
    const strings=zip.file('xl/sharedStrings.xml')?nodes(await doc('xl/sharedStrings.xml'),'si').map(e=>nodes(e,'t').map(t=>t.textContent).join('')):[];
    onProgress('Reading the first worksheet: '+first.getAttribute('name'));const sheet=await doc(path('xl/workbook.xml',rel.getAttribute('Target'))),rows=[];
    for(const row of nodes(sheet,'row')){const out=[];for(const c of nodes(row,'c')){const ref=/^([A-Z]+)\d+$/.exec(c.getAttribute('r')||'');if(!ref)throw new Error('Missing cell reference');let col=0;for(const ch of ref[1])col=col*26+ch.charCodeAt(0)-64;const t=c.getAttribute('t'),v=nodes(c,'v')[0]?.textContent;let value;
        if(t==='e')throw new Error('Excel error cell: '+c.getAttribute('r'));
        if(t==='s'){value=strings[Number(v)];if(value===undefined)throw new Error('Invalid shared-string index');}
        else if(t==='inlineStr')value=nodes(c,'t').map(t=>t.textContent).join('');
        else if(v!==undefined)value=t==='str'?v:Number(v);
        else{if(nodes(c,'f').length)throw new Error('Formula has no stored value: '+c.getAttribute('r')+'; recalculate and save in Excel, or export a numeric CSV');value=null;}
        out[col-1]=value;
      }rows.push(out);}
    return {rows,sheet:first.getAttribute('name'),sheetCount:sheets.length};
  }
  root.MSIMatrixXLSX={read};
})(globalThis);
