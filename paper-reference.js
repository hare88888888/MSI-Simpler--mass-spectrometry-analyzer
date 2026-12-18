/* Read-only bindings for the archived slide. Ratings are applied only after all
   blocks of the TXT have passed the original per-chunk SHA-256 checks. */
'use strict';
const PaperReference = (() => {
  const sha256 = '7c72d704cc2cde72ca4fb0288759b2565ba3893eb1e51f8e58c76677d218f71d';
  const mismatch = 'This file does not match the complete paper slide. Use the original TXT in Example_Data or choose Automatic model for other files.';
  async function checkedJSON(path, digest) {
    const response = await fetch(path, {cache:'no-store'});
    if (!response.ok) throw new Error('Missing reference file: ' + path + '. Restore the complete software package.');
    const bytes = await response.arrayBuffer();
    if (await MSICore.sha256(bytes) !== digest) {
      throw new Error('Reference integrity check failed for ' + path + '. No paper decisions were applied.');
    }
    return JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(bytes));
  }
  async function prepare(file, template, signature, chunkBytes) {
    const doc = await checkedJSON('paper-reference.json', sha256);
    const [trusted, grid] = await Promise.all([
      checkedJSON('paper-input-signature.json', doc.signatureSha256),
      checkedJSON('template-20241016.json', doc.templateSha256)
    ]);
    if (doc.schema !== 'msi-simpler-slide-reference-v1' ||
        trusted.sha256 !== doc.sourceSha256 || trusted.chunkBytes !== chunkBytes ||
        Math.ceil(trusted.size / chunkBytes) !== trusted.chunks.length ||
        JSON.stringify(signature) !== JSON.stringify(trusted)) {
      throw new Error('The input signature does not match the archived reference.');
    }
    if (file.size !== trusted.size) throw new Error(mismatch);
    if (JSON.stringify(template) !== JSON.stringify(grid)) {
      throw new Error('The paper reference requires the bundled slide 1 plate template.');
    }
    const {records, ...metadata} = doc;
    const byId = new Map();
    for (const [id, mz, action, category, reason] of records) {
      if (!Number.isSafeInteger(id) || id < 1 || byId.has(id) || !(Number(mz) > 0) ||
          !['retain','exclude'].includes(action) || !category || !reason) {
        throw new Error('Invalid or repeated feature in paper reference.');
      }
      byId.set(id, {mz, action, category, reason});
    }
    return {byId, metadata:{...metadata, referenceFileSha256:sha256}};
  }
  function bind(ref, aggregate, positions) {
    if (!aggregate.source.verifiedAgainstReferenceChunks ||
        aggregate.source.observed_full_file_sha256 !== ref.metadata.sourceSha256 ||
        aggregate.recordedPixels !== ref.metadata.pixels || positions.samples.length !== ref.metadata.wells ||
        aggregate.features.length !== ref.byId.size || aggregate.totalHeaderFeatures !== ref.byId.size) {
      throw new Error(mismatch);
    }
    const used = new Set();
    return aggregate.features.map(f => {
      const row = ref.byId.get(f.id);
      if (!row || used.has(f.id) || row.mz !== f.mzText) throw new Error('Feature ID or m/z mismatch. ' + mismatch);
      used.add(f.id);
      return row;
    });
  }
  return {prepare, bind, mismatch};
})();
