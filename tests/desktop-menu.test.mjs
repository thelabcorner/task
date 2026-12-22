import assert from "node:assert/strict";
import {test} from "node:test";
import {
  positionMenu,positionSubmenu,positionDropdown,menuOrigin,nextMenuIndex,matchMenuTypeahead,
} from "../src/lib/desktop-menu.ts";

test("viewport collision fits every corner and gracefully handles oversized panels",()=>{
  for(const [x,y] of [[0,0],[1598,0],[0,898],[1598,898],[800,450]]){
    const p=positionMenu(x,y,252,310,1600,900);
    assert(p.left>=8&&p.top>=8&&p.left+252<=1592&&p.top+310<=892);
  }
  const small=positionMenu(900,900,400,500,240,200);
  assert.equal(small.left,8);
  assert.equal(small.top,8);
  assert.deepEqual(positionMenu(Number.NaN,Number.POSITIVE_INFINITY,40,40,260,260),
    {left:8,top:8,side:"right"});
});
test("submenu flips toward available space and never clips narrow windows",()=>{
  const left=positionSubmenu({left:1200,top:720,width:250,height:27},235,270,1440,900);
  assert.equal(left.side,"left");
  assert(left.left>=8&&left.left+235<=1432);
  assert(left.top>=8&&left.top+270<=892);
  const right=positionSubmenu({left:40,top:70,width:240,height:27},260,190,1440,900);
  assert.equal(right.side,"right");
  assert(right.left>=280);
  const tiny=positionSubmenu({left:18,top:45,width:160,height:27},260,250,240,200);
  assert(tiny.left>=8&&tiny.top>=8);
});
test("keyboard context menus anchor beside the focused row rather than at the origin",()=>{
  assert.deepEqual(menuOrigin(0,0,{left:320,top:210,width:400,height:28}),{x:344,y:224});
  assert.deepEqual(menuOrigin(0,0,null),{x:0,y:0});
  assert.deepEqual(menuOrigin(18,20,{left:320,top:210,width:400,height:28}),{x:18,y:20});
});
test("settings choice menu aligns with the trigger and flips above near the bottom",()=>{
  const anchor={left:820,top:120,width:180,height:28};
  assert.deepEqual(positionDropdown(anchor,196,100,1024,768),{left:804,top:152,side:"right"});
  assert.equal(positionDropdown({...anchor,top:720},196,100,1024,768).top,616);
  const tiny=positionDropdown({left:45,top:80,width:140,height:28},220,250,190,180);
  assert.equal(tiny.left,8);
  assert.equal(tiny.top,8);
});
test("keyboard navigation skips disabled actions and supports wrap without infinite loops",()=>{
  const enabled=[false,true,false,true];
  assert.equal(nextMenuIndex(-1,enabled,1),1);
  assert.equal(nextMenuIndex(1,enabled,1),3);
  assert.equal(nextMenuIndex(3,enabled,1),1);
  assert.equal(nextMenuIndex(1,enabled,-1),3);
  assert.equal(nextMenuIndex(-1,[false,false],1),-1);
  assert.equal(nextMenuIndex(0,[],1),-1);
});
test("typeahead matches only enabled actions after the current focus",()=>{
  const names=["Copy process","Inspect","Copy PID","Terminate"];
  const available=[true,true,false,true];
  assert.equal(matchMenuTypeahead(names,available,"cop",0),0);
  assert.equal(matchMenuTypeahead(names,available,"termin",1),3);
  assert.equal(matchMenuTypeahead(names,available,"copy p",0),0);
  assert.equal(matchMenuTypeahead(names,available,"xyz",0),-1);
});
