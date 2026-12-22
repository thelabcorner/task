import test from "node:test";
import assert from "node:assert/strict";
import {boundedRecorderPane,PANE_DEFAULT} from "../src/lib/flight-recorder-pane-sizes.ts";

test("explorer/inspector widths remain bounded under excessive drag",()=>{
  assert.equal(boundedRecorderPane("signals",-500,1350,320),166);
  assert.equal(boundedRecorderPane("signals",9000,1350,320),348);
  assert.equal(boundedRecorderPane("inspector",9000,1350,212),468);
  assert.equal(boundedRecorderPane("inspector",-1,1350,212),258);
});
test("workbench center retains at least 300px at compact but resizable widths",()=>{
  for(const width of [891,910,1024,1200,1800]){
    const explorer=boundedRecorderPane("signals",340,width,285);
    const inspector=boundedRecorderPane("inspector",460,width,explorer);
    assert(width-explorer-inspector-8>=300,
      "timeline lost readable width "+width+": "+explorer+"/"+inspector);
  }
});
test("invalid saved width cannot leak NaN or infinity into CSS grid",()=>{
  assert.equal(boundedRecorderPane("signals",NaN,1200,320),166);
  assert.equal(boundedRecorderPane("inspector",Infinity,1200,212),258);
  assert.deepEqual(PANE_DEFAULT,{signals:212,inspector:320});
});
