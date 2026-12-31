// Inspect the original analogue outputs only, directly from RMEdiy's meter topics.
// No other channel is a reference. No mixer writes or audio capture.
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
const host = "127.0.0.1:3333";
const sources = new Set();
const note = tm => {
  const feed = tm?.rms_feed;
  if (feed) sources.add(JSON.stringify({device:tm.device,live:feed.live,post:feed.post_fx,meters:feed.levels?"Remote":"OSC"}));
};
const status = async () => {
  const res = await fetch("http://"+host+"/api/status", {signal:AbortSignal.timeout(5000)});
  if(!res.ok) throw Error("Status HTTP "+res.status);
  note((await res.json()).totalmix);
};
await status();
const keys = Array.from({length:8},(_,i)=>"out/"+i);
const all = keys.map(()=>({pre:[],rms:[],meters:[],holds:[]}));
const ws = new WebSocket("ws://"+host+"/ws?delta=1");
let start, closed=false;
ws.onclose=()=>{closed=true};
ws.onmessage = e => {
  const {type,data}=JSON.parse(e.data);
  if(type==="status") note(data?.totalmix);
  const t=performance.now()-start;
  if(!Number.isFinite(t)||t>=30000||!Object.hasOwn(all[0],type)||!data) return;
  keys.forEach((key,i)=>{
    const v=data[key];
    const scalar=type==="meters"||type==="holds";
    if(scalar ? Number.isFinite(v) : Array.isArray(v)) {
      all[i][type].push({t,peak:scalar?v:v[1],avg:scalar?null:v[0]});
    }
  });
};
try {
  await once(ws,"open",{signal:AbortSignal.timeout(5000)});
  ws.send(JSON.stringify({shown:{pre:true,rms:true}}));
  await sleep(2500);
  start=performance.now();
  await sleep(30000);
  if(closed) throw Error("Connection interrupted");
} finally {ws.close()}
await status();
console.log("30 seconds, direct output meters only", [...sources]);
const source=JSON.parse([...sources][0]||"{}");
if(sources.size!==1||!source.live||!source.post) throw Error("Source unavailable or changed");
const valid = v=>Number.isFinite(v)&&v > -90;
const changes = (a,k)=>a.filter((v,i)=>i>0 && valid(v[k]) && valid(a[i-1][k]) && v[k]!==a[i-1][k]).length;
function median(x) {
  if(!x.length) return "-";
  x.sort((a,b)=>a-b);
  return x[Math.floor(x.length/2)].toFixed(2);
}
// Time to first decrease after the most recent increase. Exclude signal loss.
function drops(a){
  const durations=[];
  let rise;
  for(let i=1;i<a.length;i++){
    const prev=a[i-1],next=a[i];
    if(!valid(prev.peak)||!valid(next.peak)||next.t-prev.t>175) rise=undefined;
    else if(next.peak>prev.peak) rise=next.t;
    else if(next.peak<prev.peak && rise!==undefined){
      durations.push((next.t-rise)/1000);
      rise=undefined;
    }
  }
  return [durations.length,median(durations)];
}
const windows=[100,250,500,1000,1500,2000,2500,3000];
// Compare each held POST peak only with the same output's own live POST levels.
function errors(rms,meters,duration){
  const diff=[];
  let left=0,right=0;
  for(const {t,peak} of rms){
    while(left<meters.length && meters[left].t<t-duration) left++;
    while(right<meters.length && meters[right].t<=t) right++;
    if(t<3100 || !valid(peak) || left>=right) continue;
    let high=-Infinity;
    for(let i=left;i<right;i++) high=Math.max(high,meters[i].peak);
    if(valid(high)) diff.push(Math.abs(high-peak));
  }
  return median(diff);
}
if(!all.some(({pre,rms,meters})=>pre.length&&rms.length&&meters.length)) throw Error("Missing meter stream");
// Only compare values where both Remote peaks are stable around the OSC observation
// and differ enough to tell the two processing points apart.
function compareTaps(pre,rms,holds){
  const stable=(a,t)=>{
    const v=a.filter(f=>Math.abs(f.t-t)<140);
    if(v.length<4 || v[0].t>t-65 || v.at(-1).t<t+65 || !valid(v[0].peak)) return null;
    return v.every(f=>f.peak===v[0].peak)?v[0].peak:null;
  };
  const before=[],after=[];
  for(const {t,peak} of holds){
    if(!valid(peak))continue;
    const x=stable(pre,t),y=stable(rms,t);
    if(x===null||y===null||Math.abs(x-y)<1) continue;
    before.push(Math.abs(peak-x));
    after.push(Math.abs(peak-y));
  }
  return [before.length,median(before),median(after)];
}
for(const [i,{pre,rms,meters,holds}] of all.entries()){
  console.log(keys[i],"frames Pre/Post/live",pre.length,rms.length,meters.length,
    "changes Pre RMS/peak, Post RMS/peak, live peak",changes(pre,"avg"),changes(pre,"peak"),changes(rms,"avg"),changes(rms,"peak"),changes(meters,"peak"),
    "| Pre, Post rise-to-fall count/median s",drops(pre),drops(rms));
  if(source.meters==="OSC") console.log("Post held vs OSC maximum, median abs dB at",windows.join("/"),"ms",windows.map(ms=>errors(rms,meters,ms)).join("/"));
  console.log("OSC hold snapshots/changes",holds.length,changes(holds,"peak"),"stable n/median distance Pre/Post dB",compareTaps(pre,rms,holds));
}
