import { test } from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {
  assignCompositionColors,
  createCompositionColorState,
} from "../src/lib/resource-composition-colors.ts";

const contributor=(id,colorIndex=0)=>({id,colorIndex});

const compositionCss=readFileSync(new URL("../src/resource-composition.css",import.meta.url),"utf8");
const paletteFrom=block=>Array.from(block.matchAll(/--composition-series-(\d+):\s*(#[\da-f]{6})/gi),
  match=>({slot:Number(match[1]),hex:match[2].toLowerCase()}));
const rgbOf=hex=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
const linear=value=>{
  value/=255;
  return value<=.04045?value/12.92:((value+.055)/1.055)**2.4;
};
const oklabOf=hex=>{
  const [r,g,b]=rgbOf(hex).map(linear);
  const l=Math.cbrt(.4122214708*r+.5363325363*g+.0514459929*b);
  const m=Math.cbrt(.2119034982*r+.6806995451*g+.1073969566*b);
  const s=Math.cbrt(.0883024619*r+.2817188376*g+.6299787005*b);
  return [
    .2104542553*l+.793617785*m-.0040720468*s,
    1.9779984951*l-2.428592205*m+.4505937099*s,
    .0259040371*l+.7827717662*m-.808675766*s,
  ];
};
const perceptualHue=hex=>{
  const [,a,b]=oklabOf(hex);
  return (Math.atan2(b,a)*180/Math.PI+360)%360;
};
const hueDistance=(a,b)=>{
  const difference=Math.abs(a-b)%360;
  return Math.min(difference,360-difference);
};
const HUES=[0,180,90,270,30,210,120,300,60,240,150,330];

const cssToken=(block,name)=>{
  const value=block.match(new RegExp(name+":\\s*([^;]+);"))?.[1]?.trim();
  assert.ok(value,"missing CSS token "+name);
  return value;
};
const rgbaOf=value=>{
  const match=value.match(/^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)$/i);
  assert.ok(match,"expected an rgba color token, got "+value);
  return {rgb:match.slice(1,4).map(Number),alpha:Number(match[4])};
};
const composite=(base,overlay)=>overlay.rgb.map((channel,index)=>
  Math.round(base[index]*(1-overlay.alpha)+channel*overlay.alpha));

test("light and dark palettes share matched perceptual lightness/chroma and the allocator hue slots",()=>{
  const lightBlock=compositionCss.match(/\.performance-composition\s*\{([^}]*)\}/)?.[1]??"";
  const darkBlock=compositionCss.match(/:root\[data-theme="dark"\]\s+\.performance-composition\s*\{([^}]*)\}/)?.[1]??"";
  const light=paletteFrom(lightBlock),dark=paletteFrom(darkBlock);
  for(const palette of [light,dark]){
    assert.deepEqual(palette.map(item=>item.slot),Array.from({length:12},(_,i)=>i+1));
    assert.equal(new Set(palette.map(item=>item.hex)).size,12);
    const labs=palette.map(({hex})=>oklabOf(hex));
    const lightness=labs.map(([l])=>l);
    const chroma=labs.map(([,a,b])=>Math.hypot(a,b));
    if(palette===light){
      assert(Math.min(...lightness)>=.795,
        "light-mode layer fills should stay bright on the white plotting surface");
      assert(Math.min(...chroma)>=.085,
        "light-mode fills should retain enough color to read as a cohesive stack");
    }
    assert(Math.max(...lightness)-Math.min(...lightness)<=.01,
      "stack bands should have equal perceptual visual weight");
    assert(Math.max(...chroma)-Math.min(...chroma)<=.01,
      "stack bands should have a consistent chroma");
    assert(chroma.every(value=>value>=.065),
      "categorical bands must remain perceptually chromatic, not gray");
    for(let i=0;i<palette.length;i++)
      assert(hueDistance(perceptualHue(palette[i].hex),HUES[i])<4,
        "palette slots must match the hue model used by the identity allocator");
  }
  assert.notDeepEqual(light.map(item=>item.hex),dark.map(item=>item.hex));
  for(const {hex} of light){
    const channels=rgbOf(hex);
    assert(channels.reduce((sum,value)=>sum+value,0)/3>=165);
  }
  for(let i=1;i<HUES.length;i++)
    assert(hueDistance(HUES[i-1],HUES[i])>=60,
      "neighbor-aware assignment needs a visibly separated slot order");
});

test("visible contributor colors avoid modulo collisions and remain stable through reorder",()=>{
  const state=createCompositionColorState();
  // These IDs collided under the old (id * 7) % 12 assignment.
  const first=[contributor(4),contributor(16),contributor(28),contributor(40),
    contributor(52),contributor(64),contributor(76),contributor(88),contributor(100)];
  const assigned=assignCompositionColors(first,state);
  const colors=new Map(assigned.map(item=>[item.id,item.colorIndex]));
  assert.equal(new Set(colors.values()).size,first.length);
  const reordered=assignCompositionColors([...first].reverse(),state);
  for(const item of reordered)assert.equal(item.colorIndex,colors.get(item.id));
});

test("new visible contributors receive free colors without recoloring active identities",()=>{
  const state=createCompositionColorState();
  const initial=assignCompositionColors(Array.from({length:8},(_,i)=>contributor(i+1)),state);
  const prior=new Map(initial.map(item=>[item.id,item.colorIndex]));
  const updated=assignCompositionColors([...Array.from({length:7},(_,i)=>contributor(i+1)),
    contributor(9),contributor(10)],state);
  for(const item of updated.filter(item=>item.id<=7))
    assert.equal(item.colorIndex,prior.get(item.id));
  assert.equal(new Set(updated.map(item=>item.colorIndex)).size,updated.length);
});

test("new neighboring layers prefer widely separated palette hues",()=>{
  const hues=[0,180,90,270,30,210,120,300,60,240,150,330];
  const items=Array.from({length:9},(_,i)=>contributor("neighbor:"+i));
  const assigned=assignCompositionColors(items,createCompositionColorState());
  for(let i=1;i<assigned.length;i++){
    const difference=Math.abs(hues[assigned[i-1].colorIndex]-hues[assigned[i].colorIndex]);
    assert(Math.min(difference,360-difference)>=60,
      "adjacent stack colors should retain a clear hue distinction");
  }
});

test("neutral residual series keep semantic tokens and recent color history stays bounded",()=>{
  const state=createCompositionColorState();
  const assigned=assignCompositionColors([
    contributor("other",-1),contributor("unattributed",-2),contributor("app:a"),
  ],state);
  assert.deepEqual(assigned.map(item=>item.colorIndex),[-1,-2,assigned[2].colorIndex]);
  assert.equal(state.byIdentity.size,1);
  for(let i=1;i<=600;i++)assignCompositionColors([contributor("churn:"+i)],state);
  assert.equal(state.byIdentity.size,512,"identity churn must not grow the view cache without bound");
  const recentKey="string:churn:599";
  const recentColor=state.byIdentity.get(recentKey);
  assert.notEqual(recentColor,undefined);
  assert.equal(assignCompositionColors([contributor("churn:599")],state)[0].colorIndex,recentColor,
    "a recently demoted contributor keeps its color when it returns");
});


test("quality fills and hatches cannot turn any Composition series near black",()=>{
  const themes=[
    ["light",compositionCss.match(/\.performance-composition\s*\{([^}]*)\}/)?.[1]??"",80],
    ["dark",compositionCss.match(/:root\[data-theme="dark"\]\s+\.performance-composition\s*\{([^}]*)\}/)?.[1]??"",50],
  ];
  for(const [theme,block,minimum] of themes){
    const fill=rgbaOf(cssToken(block,"--composition-partial-fill"));
    const hatch=rgbaOf(cssToken(block,"--composition-partial-hatch"));
    const bases=[...paletteFrom(block).map(item=>item.hex),
      cssToken(block,"--composition-other"),cssToken(block,"--composition-unattributed")];
    for(const hex of bases){
      const marked=composite(composite(rgbOf(hex),fill),hatch);
      assert(Math.min(...marked)>=minimum,
        theme+" quality treatment must not make "+hex+" read as a black cutout");
    }
  }
});
