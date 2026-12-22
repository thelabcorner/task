import {readdirSync,readFileSync} from "node:fs";
import {join} from "node:path";
import {gzipSync,gunzipSync,brotliCompressSync,brotliDecompressSync,
  zstdCompressSync,zstdDecompressSync,constants} from "node:zlib";
import {performance} from "node:perf_hooks";
import assert from "node:assert/strict";
/** Fair numerical-byte comparison. Run after bench-middleout.exe <data-dir>
 * Output codec sizes compared on IDENTICAL raw 64-bit numeric series bytes;
 * middle-out exact value roundtrip must be verified by the C++ harness.
 */
const dir=process.argv[2];
if(!dir)throw new Error("Usage: node scripts/research/compare-middleout.mjs <benchmark-data-directory>");
const codecs=[
  {name:"gzip-1",encode:b=>gzipSync(b,{level:1}),decode:gunzipSync},
  {name:"brotli-4",encode:b=>brotliCompressSync(b,{params:{
    [constants.BROTLI_PARAM_QUALITY]:4,
  }}),decode:brotliDecompressSync},
  {name:"zstd-default",encode:zstdCompressSync,decode:zstdDecompressSync},
];
const tests=[];
for(const name of readdirSync(dir).filter(x=>x.endsWith(".raw")).sort()){
  const stem=name.slice(0,-4);
  const raw=readFileSync(join(dir,name));
  const middle=readFileSync(join(dir,stem+".middle"));
  const gorilla=readFileSync(join(dir,stem+".gorilla"));
  const gorilla8=readFileSync(join(dir,stem+".gorilla8"));
  const row={series:stem,rawBytes:raw.length,middleBytes:middle.length,
    gorillaBytes:gorilla.length,gorilla8Bytes:gorilla8.length,
    middleRatio:+(raw.length/middle.length).toFixed(3)};
  for(const codec of codecs){
    const start=performance.now();
    const result=codec.encode(raw);
    const encodeMs=performance.now()-start;
    assert(codec.decode(result).equals(raw));
    row[codec.name+"Bytes"]=result.length;
    row[codec.name+"EncodeMs"]=+encodeMs.toFixed(3);
  }
  const after=zstdCompressSync(middle);
  assert(zstdDecompressSync(after).equals(middle));
  row.middleZstdBytes=after.length;
  row.middleZstdRatio=+(raw.length/after.length).toFixed(3);
  for(const [name,encoded] of [["gorilla",gorilla],["gorilla8",gorilla8]]){
    const cascaded=zstdCompressSync(encoded);
    assert(zstdDecompressSync(cascaded).equals(encoded));
    row[name+"ZstdBytes"]=cascaded.length;
  }
  row.smallest=[...codecs.map(codec=>({
    name:codec.name,bytes:row[codec.name+"Bytes"]
  })),{name:"middle-out",bytes:middle.length},
    {name:"middle-out + zstd",bytes:after.length},
    {name:"gorilla",bytes:gorilla.length},
    {name:"gorilla8",bytes:gorilla8.length},
    {name:"gorilla + zstd",bytes:row.gorillaZstdBytes},
    {name:"gorilla8 + zstd",bytes:row.gorilla8ZstdBytes}
   ].sort((a,b)=>a.bytes-b.bytes)[0].name;
  tests.push(row);
}
console.log(JSON.stringify({status:"PASS",data:"SYNTHETIC numerical columns, not Task production",
  middleOutSource:"schizofreny/middle-out commit 0bbe73b5375b652ab3f355a2aa903b0e506979ac",
  baseline:"All codecs compared on the same numeric byte buffers",
  results:tests},null,2));
