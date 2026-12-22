import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {Activity} from 'lucide-react';

const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const script=readFileSync(new URL('../public/task-boot-theme.js',import.meta.url),'utf8');
const dark=['#18181b','#222226','#fafafa','#80b5ee'];
const light=['#ffffff','#fafafa','#09090b','#3578bd'];
const tokens=['background','header-surface','foreground','task-accent'];
const custom=['#112233','#223344','#ddeeff','#ffcc00'];
const metadata={palettes:{dark,light,nord:custom},tokens};
const workspace=theme=>JSON.stringify({version:1,preferences:{theme}});
const library=colors=>JSON.stringify({version:1,themes:[{id:'custom-test',name:'Test',mode:'dark',colors}]});
function restore(storage,meta=metadata){
  const result={};
  runInNewContext(script,{localStorage:{getItem:k=>storage[k]??null},document:{
    querySelector:()=>({content:JSON.stringify(meta)}),documentElement:{style:{setProperty:(k,v)=>result[k]=v}}
  }});
  return Object.values(result);
}
test('canonical mark is immediately visible, text-free and reduced-motion safe',()=>{
  const d=renderToStaticMarkup(createElement(Activity)).match(/<path d="([^"]+)"/)[1];
  assert.equal(html.split('d="'+d+'"').length-1,2);
  assert.match(html,/#task-boot-status svg\{width:36px;height:36px;display:block\}/);
  assert.match(html,/stroke-dasharray:31 69;animation:task-boot-chase 1\.45s linear infinite/);
  assert.match(html,/prefers-reduced-motion:reduce/);
  assert.doesNotMatch(html,/<span>Starting Task<\/span>/);
});
test('built-in selection follows workspace precedence and legacy fallback',()=>{
  assert.deepEqual(restore({}),dark);
  assert.deepEqual(restore({'task.theme':'light'}),light);
  assert.deepEqual(restore({'task.theme':'light','task.workspace.v1':workspace('nord')}),custom);
  assert.deepEqual(restore({'task.theme':'light','task.workspace.v1':'broken'}),light);
  assert.deepEqual(restore({'task.workspace.v1':workspace('unknown')}),dark);
});
test('custom themes require valid complete hex tokens; broken preferences fail safely',()=>{
  const colors=Object.fromEntries(tokens.map((t,i)=>[t,custom[i]]));
  const storage={'task.workspace.v1':workspace('custom-test'),'task.custom-themes.v1':library(colors)};
  assert.deepEqual(restore(storage),custom);
  assert.deepEqual(restore({...storage,'task.custom-themes.v1':library({...colors,foreground:'url(foo)'})}),dark);
  assert.deepEqual(restore({...storage,'task.custom-themes.v1':'bad json'}),dark);
  assert.deepEqual(restore({'task.workspace.v1':workspace('constructor')}),dark);
});