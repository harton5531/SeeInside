'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createCanvas } = require('@napi-rs/canvas');
const { W,H,FPS,C,F,gradient,paint,box,dot,line,glow,text,brackets,drawBackground,
  drawHeader,drawSubtitle,drawCaliper,drawTag,brand } = require('../../../engine/theme/blueprint.cjs');
const timeline = require('../04_audio/timestamps.json');
const { badge } = require('../01_brief.json');

const PI = Math.PI, TAU = 2*PI;
const clamp = x => Math.max(0,Math.min(1,x));
const ramp = (x,a,b) => clamp((x-a)/(b-a));
const smooth = x => x*x*(3-2*x);
const ease = (x,a,b) => smooth(ramp(x,a,b));
const mix = (a,b,t) => a+(b-a)*t;
const pulse = t => .5-.5*Math.cos(TAU*t);

const scenes = timeline.sentences.map(s => ({
  ...s, cue: Object.fromEntries(s.sfx_cues.map(e => [e.type,e.at_progress])),
}));
if (FPS !== timeline.fps || timeline.total_frames !== Math.round(timeline.total_duration*FPS))
  throw new Error('Invalid frame clock');

// All dimensions are in longitudinal section coordinates at 1:1 render scale.
const X = [290,404,518,632,746];
const SHEAR = 868, FLOOR = 1134, CAP = 537, DRIVER = 164, HALF = 30;
const PX_PER_MM = 40, DEPTH = [2,4,3,2,5];
const WRONG = DEPTH.map((d,i) => d + [0,1,0,-1,0][i]);
const seat = d => 970 + d*(PX_PER_MM/2);
const TIP = 848, TRAVEL = 860;

function bladeProfile(depths) {
  const heights = depths.map(seat);
  const nodes = [[211,978],[235,978]];
  heights.forEach((y,i) => {
    const x = X[i];
    // A very shallow V on the bearing land settles exactly at the stop.
    nodes.push([x-6,y-1.5],[x,y],[x+6,y-1.5]);
    if (i < X.length-1) {
      const peak = Math.min(y,heights[i+1])-14;
      nodes.push([x+54,peak],[x+60,peak]);
    }
  });
  nodes.push([776,heights[4]-15],[TIP,FLOOR]);
  return nodes;
}
function keyTopY(u, profile) {
  if (u < profile[0][0] || u > TIP) return FLOOR;
  for (let i=1;i<profile.length;i++) {
    const [x,y] = profile[i], [a,b] = profile[i-1];
    if (u <= x) return mix(b,y,(u-a)/(x-a));
  }
  return FLOOR;
}
function keyBladeTopAt(pinX,keyX,profile) {
  return keyTopY(pinX-keyX, profile);
}
function mechanism({ depth=DEPTH, cuts=depth, insertion=1 } = {}) {
  const keyX = (insertion-1)*TRAVEL;
  const profile = bladeProfile(cuts);
  const stacks = X.map((x,i) => {
    const contact = keyBladeTopAt(x,keyX,profile);
    const length = seat(depth[i])-SHEAR;
    return { x, contact, seam:contact-length, length };
  });
  return { keyX,profile,stacks };
}

// Enumerate legal designs, not alternate keys for the same cylinder.
function enumerate(prefix = []) {
  if (prefix.length === 5) return [prefix];
  const valid = [];
  for (let d=1;d<=6;d++)
    if (!prefix.length || Math.abs(d-prefix.at(-1))<=4) valid.push(...enumerate([...prefix,d]));
  return valid;
}
const codes = enumerate();
const sequence = [DEPTH,...Array.from({length:14},(_,i) => codes[(1453+i*2341)%codes.length]),DEPTH];
const tickAt = i => .20 + i*.046;
function matrixDepth(p) {
  const i = Math.min(sequence.length-2,Math.max(0,Math.floor((p-tickAt(0))/.046)));
  return sequence[i].map((v,j) => mix(v,sequence[i+1][j],ease(p,tickAt(i),tickAt(i)+.033)));
}

function strokes(s) {
  if (s.id === 's07') return [{ a:s.cue.key_slide,b:.90,cuts:WRONG,first:s.cue.pin_clicks_5 }];
  if (s.id === 's10') return [
    { a:s.cue.key_slide,b:.21,cuts:WRONG,reverse:true },
    { a:.215,b:s.cue.shear_ignite,cuts:DEPTH,first:s.cue.pin_clicks_5 },
  ];
  return [];
}
// Reach chamber one at the storyboard's group cue. Join the free approach
// and loaded stroke with equal velocities, decelerating into the shoulder.
function insertionAt(p,{a,b,reverse,first}) {
  if(reverse) return 1-ease(p,a,b);
  const contact=1-(TIP-X[0])/TRAVEL;
  const velocity=1.28*(1-contact)/(b-first);
  if (p<first) {
    const q=ramp(p,a,first);
    return contact*smooth(q)+velocity*(first-a)*q*q*(q-1);
  }
  const q=ramp(p,first,b);
  return mix(contact,1,q+.28*q*(1-q));
}
function eventProgress(stroke, keyX) {
  let lo=stroke.a, hi=stroke.b;
  for (let i=0;i<32;i++) {
    const p = (lo+hi)/2;
    const left = (insertionAt(p,stroke)-1)*TRAVEL < keyX;
    if (left !== Boolean(stroke.reverse)) lo=p; else hi=p;
  }
  return hi;
}

function getAudioEvents() {
  const events = [];
  for (const s of scenes) {
    function add(type,p,chamber) {
      const time = +(s.start + p*s.duration).toFixed(6);
      events.push(chamber ? {time,type,chamber} : {time,type});
    }
    for (const {type,at_progress} of s.sfx_cues) {
      if (!['pin_clicks_5','key_slide','matrix_ticks'].includes(type)) add(type,at_progress);
    }
    for (const stroke of strokes(s)) {
      add(stroke.reverse?'key_withdraw':'key_slide',stroke.a);
      const profile = bladeProfile(stroke.cuts);
      X.forEach((x,i) => {
        // A distinct click on first contact, a lighter tick at each crest.
        if (!stroke.reverse) add('pin_click',eventProgress(stroke,x-TIP),i+1);
        for (let j=1;j<profile.length-1;j++) {
          const [u,y] = profile[j];
          if (u>x && profile[j-1][1]>y && profile[j+1][1]>=y)
            add('pin_ramp',eventProgress(stroke,x-u),i+1);
        }
      });
      if (!stroke.reverse) add('key_stop',stroke.b);
    }
    if (s.id==='s12') for (let i=0;i<sequence.length-1;i++) add('matrix_ticks',tickAt(i));
  }
  return events.sort((a,b)=>a.time-b.time);
}

function polygon(c,points,fill,stroke,width) {
  c.beginPath(); points.forEach(([x,y],i)=>i?c.lineTo(x,y):c.moveTo(x,y));
  c.closePath(); paint(c,fill,stroke,width);
}
function arc(c,x,y,r,start,end,color,width) {
  c.beginPath(); c.arc(x,y,r,start,end); paint(c,null,color,width);
}
function arrow(c,x,y,angle,size,color) {
  c.save(); c.translate(x,y); c.rotate(angle);
  polygon(c,[[0,0],[-size,-size*.54],[-size*.79,0],[-size,size*.54]],color);
  c.restore();
}
function screw(c,x,y,r,angle=0) {
  dot(c,x,y,r+3,'#030811','#90AFC877',1);
  dot(c,x,y,r,gradient(c,x,y-r,x,y+r,['#CEDAE9','#536982','#26384A']),'#9EB3CC77');
  c.save(); c.translate(x,y); c.rotate(angle);
  line(c,[-r*.73,1,r*.73,1],'#ADC3DF',3); line(c,[-r*.73,0,r*.73,0],C.ink,3);
  c.restore();
}
const brightBrass = ['#714816','#E7AB4C','#FFEBBA','#EFBA67','#CA8D30','#92611B','#F8CE80'];
const brightSteel = ['#465D74','#A8BFD6','#E3F0FC','#ABC5DF','#7C99B6','#536D86','#A8BFD6'];
function grain(c,x,y,w,h) {
  // Clip to the currently selected metal silhouette, with deterministic grain.
  c.save(); c.clip();
  for (let j=3;j<h;j+=4) {
    const a=(j*37%97)/97;
    c.fillStyle=j%3?'#FFFFFF19':'#26140017';
    c.fillRect(x+w*a*.63,y+j,w*(.45-a*.08),.85);
  }
  c.restore();
}
function pin(c,x,top,bottom,r,isBrass=false,cone=isBrass,round=false) {
  const length = bottom-top;
  const shoulder = bottom-Math.min(length*.67,r*(round?1.3:2.38));
  c.beginPath();
  if (cone) {
    c.moveTo(x-r,top); c.lineTo(x+r,top); c.lineTo(x+r,shoulder-6);
    c.quadraticCurveTo(x+r,shoulder,x+r-3,shoulder+7);
    if(round) {
      c.lineTo(x+21,bottom-12);
      c.bezierCurveTo(x+13,bottom+4,x-13,bottom+4,x-21,bottom-12);
    } else {
      // Steeper than the maximum bitting slope on both sides of the apex.
      c.lineTo(x,bottom);
    }
    c.lineTo(x-r+3,shoulder+7); c.quadraticCurveTo(x-r,shoulder,x-r,shoulder-6); c.closePath();
  } else c.roundRect(x-r,top,2*r,length,2);
  paint(c,gradient(c,x-r,0,x+r,0,isBrass ? brightBrass : brightSteel));
  grain(c,x-r,top,2*r,length);
  c.save(); c.clip();
  line(c,[x-r,top+1.4,x+r,top+1.4],isBrass?'#FFF3C7':'#F4FBFF',2.8);
  if (!cone) {
    line(c,[x-r,bottom-2,x+r,bottom-2],'#435773',4);
    line(c,[x-r,bottom-4.8,x+r,bottom-4.8],'#D1E7FA',1.5);
  }
  for (const dy of [9,15]) line(c,[x-r,top+dy,x+r,top+dy],'#17243747',1.4);
  line(c,[x-r*.52,top+20,x-r*.52,cone?shoulder:bottom-9],'#FFFFFF75',1.5);
  c.restore();
}
function spring(c,x,top,bottom,r=22,n=7) {
  const rise = (bottom-top)/n, w = Math.min(6.5,rise*.63);
  // Project a helix in two passes so the near turns occlude the far turns.
  for (const front of [false,true]) {
    const g = gradient(c,x-r,0,x+r,0,front?brightSteel:['#607B98','#253447','#45617E']);
    for (let i=0;i<n;i++) {
      const y = top+rise*i;
      c.beginPath();
      const d=front?1:-1, a=y+(front?0:rise/2), b=a+rise/2;
      c.moveTo(x-d*r,a);
      c.bezierCurveTo(x-d*r,a+rise*.16,x+d*r,b-rise*.16,x+d*r,b);
      paint(c,null,C.ink,w+2); paint(c,null,g,w);
      if (front) paint(c,null,'#F2FAFF7A',1.35);
    }
  }
  for (const y of [top,bottom]) line(c,[x-r-1,y,x+r+1,y],C.silver[1],3);
}
function hatch(c,x,y,w,h,step=13) {
  c.save(); c.beginPath(); c.rect(x,y,w,h); c.clip();
  c.beginPath();
  for(let k=0;k<w+h;k+=step) { c.moveTo(x+k,y); c.lineTo(x+k-h,y+h); }
  paint(c,null,'#AFD7FF28',1.4); c.restore();
}


// The shell and bore walls never move relative to the shear interface.
function housing(c) {
  const slab = gradient(c,188,480,877,936,['#506783','#233347','#172337','#384F69','#172739']);
  glow(c,535,852,368,530,'#5DA7EB',.13);
  box(c,211,499,665,708,32,'#0A101C','#87A7C492',2);
  box(c,214,494,659,371,25,slab,'#A8C7E4',2.5);
  box(c,224,504,639,352,16,null,'#B7DAFF5C',1.5);
  hatch(c,227,536,632,317);
  for(const x of [236,850]) {
    screw(c,x,522,8,x*.13);
    line(c,[x,552,x,822],'#102031',7);
    line(c,[x+4,552,x+4,822],'#98B4D2A8',1.5);
    screw(c,x,841,8,x*.25);
  }
  // Turned plug, lower wall of the fixed shell, and left shoulder stop.
  box(c,211,SHEAR+3,661,304,8,gradient(c,0,868,0,1175,
    ['#8298AC','#3A5268','#23354C','#4A6580','#1F324B','#152337','#536580']),'#C2D8EC',2);
  hatch(c,223,880,630,76,11);
  box(c,211,1179,662,31,9,slab,'#8CAAC4',1.6);
  hatch(c,224,1182,627,24);
  box(c,197,873,32,297,4,gradient(c,197,0,229,0,C.steel),'#B3CFE5',1.5);
  for (const x of X) {
    box(c,x-41,520,82,449,9,'#516983','#93B3CE',1.4);
    box(c,x-37,526,74,453,5,gradient(c,x-37,0,x+37,0,
      ['#02050A','#101F2D','#09111D','#01050A']),'#0C1724',2);
    line(c,[x,540,x,963],'#90B7DB4D',1,[11,8,2,8]);
    box(c,x-44,510,88,26,5,gradient(c,0,510,0,536,
      ['#CDDDEA','#718AA0','#34445D','#6B829B']),'#040B14',2);
    line(c,[x-31,518,x+31,518],'#C8E2F3',2);
    for(let a=-25;a<=25;a+=10) line(c,[x+a,523,x+a,532],'#0F1926AA',2);
    for (const d of [-1,1]) {
      line(c,[x+d*39,546,x+d*39,855],'#DDEEFF77',1.7);
      line(c,[x+d*39,882,x+d*39,955],'#DDEEFF77',1.7);
    }
  }
  // Open keyway. It is continuous through the flange and each chamber.
  box(c,195,959,666,FLOOR-959,3,'#030810');
  line(c,[196,FLOOR+1,861,FLOOR+1,861,959,800,959],'#AAC9DFA6',2);
  for (let j=0;j<=54;j++) {
    const x=238+j*11;
    line(c,[x,1166,x,1166-(j%5?6:14)],j%5?'#B5CCE78C':C.ice,1.5);
  }
  line(c,[788,541,788,852],'#9FBFDC91',2);
  for(let j=0;j<30;j++) {
    const y=552+j*9;
    line(c,[800,y,800+(j%5===0?18:9),y],'#B6CDE57A',1.5);
  }
}
function bow(c,fill) {
  const vertices = [[40,986],[69,955],[143,955],[175,987],[175,1119],
    [144,1151],[69,1151],[40,1120]];
  polygon(c,vertices,fill,C.brass[3],2.5);
  grain(c,40,954,138,198);
  polygon(c,[[51,991],[74,967],[138,967],[164,993],[164,1114],[138,1138],[74,1138],[51,1115]],
    null,'#6E450DC0',3);
  box(c,63,1004,40,97,18,'#090F1A','#754C13',5);
  box(c,66,1006,34,93,16,null,C.light,1.5);
  for (let i=0;i<3;i++) {
    line(c,[121+i*12,1012,121+i*12,1091],'#775111',4);
    line(c,[123+i*12,1011,123+i*12,1091],'#FFE6AB',2);
  }
}
function key(c,keyX,profile) {
  if (keyX + TIP < 2) return;
  c.save(); c.translate(keyX,0);
  const fill = gradient(c,0,950,0,1152,[
    [0,'#8A5B20'],[.16,'#FFD786'],[.39,'#D5993D'],[.67,'#FFE3A3'],
    [.79,'#E9B75D'],[.87,'#905814'],[.95,'#E6B35A'],[1,'#78521D']]);
  polygon(c,[[153,989],[197,989],[197,978],...profile,[197,FLOOR],[153,1116]],fill);
  grain(c,151,971,697,164);
  c.save(); c.clip();
  line(c,profile.flat(),'#FFF2C3',6);
  line(c,[197,1132,847,1132],'#FFE6A8',3);
  box(c,224,1100,622,17,8,gradient(c,0,1100,0,1117,
    ['#885111','#A06A24','#F1BF6D','#FFF2C5']));
  box(c,228,1102,590,5,2,'#653E1175');
  c.restore();
  box(c,164,963,33,180,4,gradient(c,164,0,197,0,brightBrass),'#FFD993',1.5);
  bow(c,fill); c.restore();
}
function shear(c,strength=0,flash=0,stacks=[]) {
  if (!strength) {
    line(c,[183,SHEAR,892,SHEAR],C.ink,6);
    line(c,[183,SHEAR,892,SHEAR],C.ice,2.5,[15,10]); return;
  }
  glow(c,537,SHEAR,370,27+flash*35,C.gold,.45*strength);
  line(c,[179,SHEAR,892,SHEAR],'#FFAB2844',15*strength);
  line(c,[179,SHEAR,892,SHEAR],C.gold,5*strength);
  line(c,[178,SHEAR,893,SHEAR],'#FFF6DF',1.6*strength);
  for (const { x,seam } of stacks) {
    if (Math.abs(seam-SHEAR)>.001) continue;
    glow(c,x,SHEAR,47,32,C.gold,.46*strength);
    dot(c,x,SHEAR,3.6*strength,'#FFFDE2');
    if (flash>0) {
      c.save(); c.globalAlpha *= flash;
      for (const d of [-1,1]) for(let j=-1;j<=1;j++) {
        const dist=(1-flash)*72+7, dy=1-.15*Math.abs(j);
        line(c,[x+j*dist*.54,SHEAR+d*dist*dy,x+j*(dist+21)*.54,SHEAR+d*(dist+21)*dy],C.light,2);
      }
      c.restore();
    }
  }
}
function blocker(c,x,seam,intensity) {
  const y=Math.min(seam,SHEAR), h=Math.abs(seam-SHEAR);
  c.save(); c.globalAlpha *= intensity;
  glow(c,x,y+h/2,94,67,C.jam,.87);
  box(c,x-HALF,y,2*HALF,h,1,'#FF574D69',C.jam,3);
  brackets(c,x-40,y-9,80,h+18,14,C.jam,5);
  c.restore();
}
function diagram(c,m,{beam=0,flash=0,focus=-1,jams=[],red=1,numbers=true}={}) {
  housing(c);
  key(c,m.keyX,m.profile);
  m.stacks.forEach(({x,seam,contact},i) => {
    spring(c,x,CAP,seam-DRIVER);
    pin(c,x,seam-DRIVER,seam,HALF);
    pin(c,x,seam,contact,HALF,true);
    if (numbers) {
      const selected = focus===i || jams.includes(i);
      const hue = focus===i ? C.light : (selected ? C.jam : C.ice);
      if (selected) glow(c,x,451,55,49,hue,.35);
      dot(c,x,451,23,selected?'#2A211B':'#0C1A29',selected?hue:'#5C7993',2);
      text(c,String(i+1),x,451,27,hue,F.mono);
      line(c,[x,476,x,493],hue,1.5);
    }
  });
  shear(c,beam,flash,m.stacks);
  for(const i of jams) blocker(c,X[i],m.stacks[i].seam,red);
}

// Insertion and rotation are orthogonal. The curved arrow at the face
// indicates torque without rotating a longitudinal section in its own plane.
function torque(c,progress,jammed,x=813,y=1048) {
  const color=jammed?C.jam:C.light;
  const end=.27+progress*.95;
  c.save(); c.translate(x,y); c.scale(.64,1);
  arc(c,0,0,116,-1.22,end,C.ink,18);
  arc(c,0,0,116,-1.22,end,color,9);
  arrow(c,116*Math.cos(end),116*Math.sin(end),end+PI/2,31,color);
  c.restore();
}
function shake(c,seconds,power=1) {
  if (seconds<0) return;
  const d=Math.exp(-seconds*6)*Math.sin(seconds*77)*power;
  c.translate(490+13*d,891); c.rotate(.012*d); c.translate(-490,-891);
}
function leader(c,pts,color=C.ice) {
  line(c,pts,C.ink,5); line(c,pts,color,2);
  dot(c,pts[0],pts[1],5,color,C.ink,1.5);
}
function verdict(c,x,y,label,ok,scale=1) {
  const hue=ok?C.light:C.jam;
  c.save(); c.translate(x,y); c.scale(scale,scale);
  const w=label.length*38+99;
  box(c,-w/2,-37,w,74,12,'#070F1DF5',hue,3);
  text(c,label,-23,0,37,hue);
  const a=w/2-40;
  if(ok) line(c,[a-14,-2,a-3,11,a+16,-13],hue,6);
  else for (const d of [-1,1]) line(c,[a-12,12*d,a+12,-12*d],hue,6);
  c.restore();
}
function correctProfile(c,i) {
  const x=X[i], ref=bladeProfile(DEPTH);
  c.save(); c.beginPath(); c.rect(x-57,945,114,166); c.clip();
  line(c,ref.flat(),'#241808',5,[8,5]);
  line(c,ref.flat(),'#FFF4CB',3,[8,5]); c.restore();
}
function measure(c,m,i,cover=false) {
  const x=X[i], a=seat(DEPTH[i]), b=m.stacks[i].contact;
  correctProfile(c,i);
  for (const y of [a,b]) line(c,[x,y,x+52,y],C.light,2,[5,4]);
  c.save(); c.shadowColor=C.ink; c.shadowBlur=5;
  drawCaliper(c,x+50,a,b,'',C.paper);
  c.restore();
  const y=1289;
  line(c,[x+50,Math.max(a,b)+25,x+50,y-43],C.ink,6);
  line(c,[x+50,Math.max(a,b)+25,x+50,y-43],C.light,2);
  box(c,x-116,y-42,332,84,13,'#131513',C.gold,2.5);
  text(c,cover?'Δ 0.5 mm':'Δ = 0.5 mm',x+50,y,42,C.light,F.mono);
}


// Counterexamples use a short, single-piece pin with its own travel limit.
function singlePin(c,s,p) {
  const welded=s.id==='s03', x=395, y=855;
  const end=welded?s.cue.torque_jam:s.cue.unlock_cheap;
  const impact=(p-end)*s.duration;
  const bottom=welded?977:mix(1048,y,ease(p,.53,s.cue.pin_click_single));
  const angle=welded?0:ease(p,.71,end)*PI/2;
  const steel = gradient(c,210,0,583,0,['#566980','#2D4056','#162335','#425874','#1D3148']);
  c.save(); if(welded) shake(c,impact,1.3);
  box(c,218,475,352,376,26,steel,'#A9BFD5',2.5);
  box(c,229,486,330,353,15,null,'#A9C7E3A1',1.5);
  hatch(c,239,498,310,335);
  box(c,202,y+4,385,333,9,gradient(c,0,y,0,1188,C.steel.slice(0,4).reverse()),C.ice,2);
  hatch(c,218,y+15,352,113);
  box(c,x-59,507,118,560,9,C.ink,'#8AA5C0',3);
  box(c,x-64,496,128,23,5,gradient(c,0,496,0,519,C.steel.slice().reverse()),C.ice);
  box(c,200,welded?977:992,372,welded?158:122,3,'#030913');
  for (const a of [257,530]) for(const b of [520,816,1157]) screw(c,a,b,12,a*b);
  spring(c,x,521,bottom-240,36,7);
  pin(c,x,bottom-240,bottom,49);
  if (welded) {
    // One bearing land meets the bottom of the fixed pin without crossing it.
    const profile=[[211,988],[234,988],[308,1040],[387,993],[451,1032],
      [484,977],[646,977],[720,1059],[765,1039],[TIP,FLOOR]];
    c.save(); c.translate(86,0); c.scale(.55,1); key(c,0,profile); c.restore();
    for(const side of [-1,1]) {
      const a=x+side*52;
      glow(c,a,y,69,77,C.gold,.86);
      for(let k=-3;k<=3;k++) dot(c,a+3*Math.sin(k*5),y+k*10,11,
        gradient(c,a-8,y,a+9,y,['#A76828','#FFF4C5','#F3972C','#763816']),'#FFDD91');
    }
    if (impact>=0) blocker(c,x,y+44,.68+.32*pulse(impact*4));
    torque(c,ease(p,.22,end),impact>=0,545,1047);
  } else {
    const tip=mix(-26,x+30,ease(p,s.cue.wire_slide,.53));
    const wire=[-30,1063,tip-71,1063,tip-44,bottom+8,tip,bottom+8];
    line(c,wire,C.ink,19); line(c,wire,'#8CA5BE',14);
    line(c,wire.map((v,i)=>i%2?v-4:v),'#D8E7F7',4);
    if (p>.35) drawTag(c,131,1144,'扁铁丝',C.ice);
  }
  line(c,[127,y,644,y],welded?C.gold:C.light,3,[13,9]);
  drawTag(c,128,y-44,'剪切线',C.light);
  leader(c,[x+28,bottom-133,526,bottom-133,617,708,678,708]);
  drawTag(c,773,708,welded?'焊死跨线':'实心销',welded?C.light:C.ice);
  c.restore();

  if (!welded) {
    const a=749, b=1048;
    // End-on inset. The section stays fixed and the end face can now turn.
    dot(c,a,b,138,C.ink,'#A9C9E4',2);
    dot(c,a,b,119,steel,'#5B758B',3);
    for(let i=0;i<36;i++) {
      const t=i*TAU/36;
      line(c,[a+124*Math.cos(t),b+124*Math.sin(t),a+133*Math.cos(t),b+133*Math.sin(t)],C.muted,2);
    }
    c.save(); c.translate(a,b); c.rotate(angle);
    dot(c,0,0,88,gradient(c,0,-88,0,88,['#B8CBDC','#354B61','#172334']),'#09121B',6);
    box(c,-13,-47,26,95,8,'#060B11',C.ice,1.6);
    dot(c,0,-68,6,C.light);
    c.restore();
    arc(c,a,b,102,-PI/2,-PI/2+angle,C.gold,7);
    text(c,Math.round(angle*180/PI)+'°',a,873,43,C.light,F.mono);
  }
  if (p>=end-.01) verdict(c,484,1295,welded?'真钥匙也废':'一捅就开',false,
    1.2+.28*Math.exp(-Math.max(0,impact)*15));
  else drawTag(c,480,1295,welded?'真钥匙':'简化模型',C.muted);
}

function splitPin(c,s,p) {
  const x=453, y=868, cut=s.cue.laser_split, t=(p-cut)*s.duration;
  const sweep=ease(p,cut-.11,cut+.11), split=ease(p,cut+.06,cut+.23);
  const seam=29*split, z=mix(117,813,sweep);
  // Fine section marks and a circular alignment reticle.
  dot(c,x,y,306,null,'#9EC9E32D',1.5);
  for (let i=0;i<72;i++) {
    const a=i*TAU/72,r=i%6?299:287;
    line(c,[x+Math.cos(a)*r,y+Math.sin(a)*r,x+Math.cos(a)*306,y+Math.sin(a)*306],'#B9D9F561',2);
  }
  line(c,[x,436,x,1321],'#96C2D899',2,[16,11,3,11]);
  glow(c,x,y,320,466,'#72BBEF',.17);
  const half=79;
  pin(c,x,y-318-seam,y-seam,half);
  pin(c,x,y+seam,y+318+seam,half,false,true,true);
  c.save(); c.beginPath(); c.rect(0,y,z,430); c.clip();
  pin(c,x,y+seam,y+318+seam,half,true,true,true);
  c.restore();
  if (sweep<.43) {
    // Hide the machining lines at the future seam of the uncut pin.
    box(c,x-half,y-9,2*half,26,0,gradient(c,x-half,0,x+half,0,brightSteel));
  }
  if (sweep>0) {
    const shine=Math.exp(-Math.abs(t)*3);
    glow(c,x,y,370,29+shine*50,C.gold,.47+shine*.5);
    line(c,[132,y,z,y],C.gold,4+7*shine);
    line(c,[132,y,z,y],'#FFF8CF',2.5);
    if(sweep<1) {
      glow(c,z,y,102,108,C.gold,.98); dot(c,z,y,8,'#FFFBDB');
      for (let i=0;i<16;i++) {
        const a=(i*2.4+t), d=12+65*((t*4+i*.37)%1);
        line(c,[z+d*Math.cos(a),y+d*Math.sin(a),z+(d+13)*Math.cos(a),y+(d+13)*Math.sin(a)],C.light,2);
      }
    }
  }
  if (split>0) {
    c.save(); c.globalAlpha=split;
    for (const [yy,str,hue] of [[y-194,'上弹子',C.ice],[y,'分体接缝',C.light],[y+175,'下弹子',C.light]]) {
      leader(c,[510,yy,591,yy,628,yy-24,666,yy-24],hue);
      drawTag(c,752,yy-24,str,hue);
    }
    c.restore();
  }
}
function anatomy(c,s,p) {
  const open=ease(p,0,.26);
  c.save(); c.translate(155,136); c.scale(.84,.84);
  diagram(c,mechanism({insertion:0}));
  // Two opaque machined faces part to expose the five bores.
  for(const d of [-1,1]) {
    const w=335*(1-open);
    if (w<1) continue;
    const x=d<0?207:877-w;
    box(c,x,492,w,721,Math.min(16,w/2),gradient(c,x,0,x+w,0,C.steel.slice(0,4)),C.ice);
    if(w>45) for(let j=0;j<6;j++) line(c,[x+15,559+j*9,x+w-15,559+j*9],C.ink,3);
  }
  c.restore();
  const { stacks }=mechanism({insertion:0});
  const seam=136+.84*stacks[0].seam;
  const rows=[
    ['锁体',355,614,602,C.ice],['弹簧',398,716,708,C.ice],
    ['上弹子 (等长)',399,seam-70,844,C.ice],
    ['下弹子 (长短不一)',399,seam+44,1047,C.light],
    ['锁芯',513,1110,1194,C.ice],
  ];
  rows.forEach(([label,x,y,yy,hue],i)=>{
    c.save(); c.globalAlpha=ease(p,.12+i*.055,.21+i*.055);
    leader(c,[x,y,337,y,304,yy,280,yy],hue);
    text(c,label,268,yy,27,hue,F.han,'right'); c.restore();
  });
  // Trace the equal drivers and then the variable lower pins in narration order.
  const upper=p<.65;
  stacks.forEach(({x,seam,contact},i)=>{
    const q=ease(p,(upper?.34:.65)+i*.047,(upper?.395:.71)+i*.047);
    if (!q) return;
    const top=upper?seam-DRIVER:seam;
    c.save(); c.globalAlpha=q;
    brackets(c,155+.84*x-30,136+.84*top+3,60,
      .84*(upper?DRIVER:contact-seam)-6,10,upper?C.ice:C.light,3);
    c.restore();
  });
}

function loupe(c,m,i,factor,red,time) {
  if (factor<=0) return;
  const x=X[i], {seam,contact}=m.stacks[i];
  const a=i===1?682:333, b=811;
  c.save(); c.globalAlpha*=factor;
  // Leave an undimmed strip through the active bore, pin pair and key.
  box(c,32,489,x-79,737,12,'#0206109F');
  box(c,x+47,489,890-x-47,737,12,'#0206109F');
  brackets(c,x-47,501,94,630,22,C.light,3);
  correctProfile(c,i);
  const d=i===1?1:-1;
  line(c,[x+47*d,contact,a,b+166],C.light,2.5,[8,6]);
  line(c,[x+47*d,SHEAR,a,b-166],C.light,2.5,[8,6]);
  dot(c,a,b,198,'#060F1C',C.light,3);
  dot(c,a,b,189,null,'#7C9CB5',1.6);
  c.save(); c.beginPath(); c.arc(a,b,184,0,TAU); c.clip();
  const scale=mix(1.12,i===1?1.34:1.56,factor);
  c.translate(a,b); c.scale(scale,scale); c.translate(-x,-(contact+SHEAR)/2);
  housing(c); key(c,m.keyX,m.profile);
  pin(c,x,seam-DRIVER,seam,HALF); pin(c,x,seam,contact,HALF,true);
  shear(c); blocker(c,x,seam,red); correctProfile(c,i);
  // Put the scale inside the loupe, on the same vertical as the gap.
  const ref=seat(DEPTH[i]);
  for (const y of [ref,contact]) line(c,[x,y,x+40,y],'#FFF2CB',1.5,[4,2]);
  c.shadowColor=C.ink; c.shadowBlur=4;
  drawCaliper(c,x+38,ref,contact,'',C.paper);
  c.restore();
  // Show which side of the fixed boundary is invaded, without shifting a
  // seated pin or suggesting that the shear surface itself moves.
  const yy=b-76+d*8*pulse(time*1.2), xx=a-88;
  line(c,[xx,yy-34*d,xx,yy+23*d],C.ink,11);
  line(c,[xx,yy-34*d,xx,yy+23*d],C.jam,6);
  arrow(c,xx,yy+31*d,PI/2*d,21,C.jam);
  drawTag(c,a,560,i===1?'2号槽太深':'4号齿太高',C.light);
  c.restore();
}

function fivePin(c,s,p,time) {
  const {id,cue}=s;
  const hook=id==='s01', rest=id==='s06', insert=id==='s07', low=id==='s08', high=id==='s09';
  const replace=id==='s10', closing=id==='s13';
  const jamTime=cue.torque_jam, hit=(p-jamTime)*s.duration;
  const locked=hit>=0, burst=locked?Math.exp(-hit*5):0;
  const focus=hook||low?1:high?3:-1;
  let motion={cuts:WRONG}, beam=0,flash=0, jams=[],red=.83+.17*pulse(time*2);
  if(rest) motion={insertion:0};
  if(insert||replace) {
    const actions=strokes(s), action=actions.find(a=>a.b>=p) || actions.at(-1);
    motion={insertion:insertionAt(p,action),cuts:action.cuts};
    if (replace && p>=cue.shear_ignite) {
      flash=1-ease((p-cue.shear_ignite)*s.duration,0,.55); beam=1+flash*.8;
    }
  }
  if (closing) { motion={}; beam=.63+pulse(time*.54)*.30; }
  if(hook&&locked || high&&p>=.78 || insert&&p>=.91) jams=[1,3];
  else if(low||high) {
    const when=low?cue.jam_alert_low:cue.jam_alert_high;
    red*=.38+.62*ease(p,when-.12,when);
    jams=[focus];
  }
  if(rest && p>.42) { jams=[0,1,2,3,4]; red*=ease(p,.42,.54); }
  if (burst) red=1;
  const m=mechanism(motion);
  c.save();
  if(locked) shake(c,hit);
  if(closing) {
    const zoom=1-.09*ease(p,0,1);
    c.translate(470,845); c.scale(zoom,zoom); c.translate(-470,-845);
  }
  diagram(c,m,{beam,flash,focus,jams,red,numbers:!closing});
  if (rest) {
    const q=pulse(time*1.1);
    for (const {x,seam} of m.stacks) {
      const y=seam-DRIVER-40+q*24;
      line(c,[x,y-66,x,y-12],C.ink,9); line(c,[x,y-66,x,y-12],C.light,5);
      arrow(c,x,y,PI/2,20,C.light);
    }
    line(c,[174,SHEAR,891,SHEAR],C.light,2+q*2,[15,10]);
    drawTag(c,132,SHEAR,'剪切线',C.light);
  }
  if (hook || rest || (high&&p>.7)) {
    torque(c,locked?.8+burst*.2:ease(p,hook?.12:jamTime-.18,jamTime),locked);
  }
  if(hook) {
    if (!locked) {
      glow(c,X[1],1034,95,115,C.gold,.17+.18*pulse(time));
      brackets(c,X[1]-46,672,92,427,19,C.light,3);
    }
    measure(c,m,1);
  }
  if(low||high) loupe(c,m,focus,ease(p,0,.12)*(high?1-ease(p,.68,.79):1),red,time);
  c.restore();

  if(hook) {
    if(locked) verdict(c,742,1289,'卡死',false,1+burst*.22);
  }
  if(rest && locked) verdict(c,493,1290,'跨线锁死',false);
  if (insert||replace&&!beam) {
    const wrong=insert||p<=.21;
    drawTag(c,474,1291,wrong?'错误钥匙':'正确钥匙',wrong?C.jam:C.light);
    const dir=replace&&p<=.21?-1:1;
    const x=474+dir*(136+35*ramp(motion.insertion,0,1));
    line(c,[x-38*dir,1291,x,1291],C.muted,3); arrow(c,x,1291,dir<0?PI:0,15,C.muted);
  }
  if(low||high) {
    text(c,'Δ = 0.5 mm',252,1292,32,C.light,F.mono);
    verdict(c,628,1291,locked?'双向卡死':low?'上弹子卡线':'下弹子卡线',false,1+burst*.13);
  }
  if(replace&&beam) verdict(c,487,1292,'剪切线对齐',true,1+flash*.15);
}


function endView(c,s,p) {
  const q=ease(p,s.cue.plug_rotate,s.cue.bolt_retract), angle=q*PI/2;
  const lit=p>=s.cue.bolt_retract, wave=ease(p,s.cue.bolt_retract,.96);
  const x=562, y=866, r=187;
  const intro=ease(p,0,.155), scale=mix(1,.345,intro);
  c.save(); c.translate(46*intro,291*intro); c.scale(scale,scale);
  diagram(c,mechanism(),{beam:1.35,numbers:false}); c.restore();
  if (p<.12) return;
  c.save(); c.globalAlpha=ease(p,.12,.19);
  text(c,'起转前 · 纵剖',210,740,25,C.muted,F.sans);
  line(c,[364,593,437,593,474,638],'#87A4BE',2,[6,7]);

  // Fixed shell, drilled at twelve o'clock. The plug is clipped to its OD,
  // so no part of the rotating stack can enter the driver's stationary bore.
  const steel=gradient(c,x-208,y-188,x+205,y+199,['#9AAFC4','#3B5268','#1B283C','#526983','#273848']);
  dot(c,x,y,227,steel,C.ice,2);
  box(c,x-70,449,140,223,16,steel,C.ice,2);
  box(c,x-35,466,70,212,6,C.ink,'#A8BCD1',2);
  box(c,x-49,454,98,21,5,gradient(c,x-49,0,x+49,0,brightSteel));
  spring(c,x,477,573,20,5);
  pin(c,x,573,y-r,28);
  for (const a of [.78,2.37,3.84,5.6]) screw(c,x+Math.cos(a)*207,y+Math.sin(a)*207,10,a);
  dot(c,x,y,r+3,C.ink,'#A9C7E7',1);
  c.save(); c.translate(x,y); c.rotate(angle);
  dot(c,0,0,r,gradient(c,-r,-r,r,r,['#7894B3','#2C4159','#111C2D','#536C83']));
  c.clip();
  for(const radius of [r-10,r-14,r-30,98]) dot(c,0,0,radius,null,'#C8E6FF4D',1.8);
  for(let k=0;k<60;k++) {
    const a=k*PI/30;
    line(c,[Math.cos(a)*155,Math.sin(a)*155,Math.cos(a)*(k%5?160:170),Math.sin(a)*(k%5?160:170)],C.muted,1.4);
  }
  box(c,-34,-r,68,r,2,C.ink,'#A3B8CB',2);
  const keyEnd=[[-25,-77],[25,-77],[25,-34],[11,-34],[11,-7],[26,-7],
    [26,87],[-21,87],[-21,41],[-7,41],[-7,16],[-25,16]];
  polygon(c,keyEnd,null,C.ink,18);
  pin(c,0,-r,-77,28,true);
  polygon(c,keyEnd,gradient(c,-26,0,26,0,brightBrass),C.light,2);
  line(c,[-11,-63,-11,-23],'#FFF5BF',4);
  for (const d of [-1,1]) screw(c,d*119,29,14,-.6);
  c.restore();
  dot(c,x,y,r,null,C.gold,3);
  glow(c,x,y-r,69,31,C.gold,.48);
  for (let j=0;j<=18;j++) {
    const a=-PI/2+PI*j/36, outer=j%3?253:267;
    if(j<3) continue;
    line(c,[x+242*Math.cos(a),y+242*Math.sin(a),x+outer*Math.cos(a),y+outer*Math.sin(a)],
      j<=q*18?C.light:C.muted,j%3?2:3);
  }
  text(c,'0°',668,572,26,C.muted,F.mono);
  text(c,'90°',849,828,26,C.muted,F.mono);
  arc(c,x,y,237,-PI/2,-PI/2+angle,C.gold,5);
  arrow(c,x+237*Math.sin(angle),y-237*Math.cos(angle),angle,21,C.light);
  text(c,Math.round(q*90)+'°',206,846,73,C.light,F.mono);
  leader(c,[x+6,529,689,529,725,493],C.ice);
  drawTag(c,802,483,'固定',C.ice);
  if(lit) {
    c.save(); c.globalAlpha=1-wave;
    dot(c,x,y,202+wave*97,null,C.light,5-3*wave); c.restore();
  }
  // Rear view of the same shaft. An eccentric pin slides in a vertical
  // yoke, converting the clockwise quarter turn to leftward bolt travel.
  const a=282,b=1209, arm=78, u=a-arm*Math.sin(angle), v=b+arm*Math.cos(angle);
  line(c,[405,1005,a,1112,a,b],C.muted,2,[8,7]);
  dot(c,a,b,105,C.ink,C.muted,2); dot(c,a,b,94,steel,'#090F19',3);
  box(c,475,b+7,346,92,12,steel,C.ice,2);
  hatch(c,480,b+15,332,76,10);
  box(c,809,b-4,19,113,3,steel,C.ice,2);
  box(c,u,b+25,613,55,7,gradient(c,0,b+25,0,b+80,
    ['#506077','#CDE0EC','#8FA4BE','#627A97','#263549']),C.ice,2);
  line(c,[u+10,b+63,u+608,b+63],'#D7E8FC99',2);
  box(c,u-19,b-20,38,118,15,'#112032',C.light,5);
  line(c,[a,b,u,v],C.ink,28); line(c,[a,b,u,v],C.gold,20);
  screw(c,a,b,17,angle); dot(c,u,v,10,C.light,C.ink,3);
  text(c,'尾翼',113,1206,29,C.ice);
  if(lit) verdict(c,670,1155,'锁舌缩回',true,.85);
  else {
    text(c,'锁舌',717,1155,30,C.ice);
    line(c,[681,1155,599,1155],C.light,3); arrow(c,589,1155,PI,17,C.light);
  }
  c.restore();
}
function matrix(c,p) {
  const depth=matrixDepth(p);
  const count=Math.round(mix(1,codes.length,ease(p,.07,.89)));
  c.save(); c.translate(48,183); c.scale(.9,.9);
  diagram(c,mechanism({depth}),{beam:.96,numbers:false});
  c.restore();
  text(c,'1~6 档',174,520,29,C.ice,F.han);
  for (let i=0;i<X.length;i++) {
    const x=48+X[i]*.9;
    const y=level=>446+level*27;
    line(c,[x-8,y(0),x-8,y(5)],'#85A4CA',2);
    for(let j=0;j<6;j++) line(c,[x-8,y(j),x+17,y(j)],C.muted,2);
    const h=y(depth[i]-1);
    glow(c,x,h,53,24,C.gold,.38);
    line(c,[x-13,h,x+23,h],C.light,6);
    arrow(c,x-17,h,0,14,C.light);
    line(c,[x-8,y(5)+8,x-8,619],'#91B7DF99',1.6,[4,6]);
    text(c,String(Math.round(depth[i])),x+36,h,26,C.light,F.mono);
  }
  text(c,count.toLocaleString('en-US'),319,1321,56,C.light,F.mono);
  text(c,'种有效齿形',543,1321,35,C.paper);
  text(c,'相邻差 ≤ 4 档',776,1323,23,C.muted,F.sans);
}

const accents=['0.5 毫米','实心销','焊死','一刀切两段','五组','卡死','双向卡死','上弹子','下弹子','五道接缝','旋转解锁','密码矩阵'];
function renderFrame(c,frameIndex) {
  const t=frameIndex/FPS;
  const s=scenes.findLast(v=>t>=v.start) || scenes[0];
  const p=clamp((t-s.start)/s.duration);
  c.save();
  drawBackground(c);
  if (s.id==='s13') {
    brand(c,badge,259,331,63);
  } else {
    drawHeader(c,badge,s.visual_directive.headline,accents[scenes.indexOf(s)],
      s.id==='s01'?'经典五组黄铜弹子锁':'');
  }
  brackets(c,46,414,852,943,27,'#7BA3C26B',1.8);
  switch(s.id) {
    case 's02': case 's03': singlePin(c,s,p); break;
    case 's04': splitPin(c,s,p); break;
    case 's05': anatomy(c,s,p); break;
    case 's11': endView(c,s,p); break;
    case 's12': matrix(c,p); break;
    default: fivePin(c,s,p,t);
  }
  drawSubtitle(c,s.caption_lines);
  c.restore();
}

function renderCover(width=1080,height=1440) {
  const canvas=createCanvas(width,height), c=canvas.getContext('2d');
  c.scale(width/1080,height/1440);
  drawBackground(c,1080,1440);
  brand(c,badge,80,92,39);
  line(c,[429,92,990,92],'#96BCD783',2);
  text(c,'钥匙锯齿差',71,225,106,C.paper,F.han,'left');
  text(c,'半毫米',603,225,106,C.light,F.han,'left');
  text(c,'为什么死活拧不动？',71,348,100,C.paper,F.han,'left');
  brackets(c,52,454,976,912,37,'#9CC5DEB0',3);
  c.save(); c.translate(45,-3); c.scale(1.06,1);
  const model=mechanism({cuts:DEPTH.map((d,i)=>i===1?d+1:d)});
  diagram(c,model,{beam:1.24,focus:1,numbers:false});
  brackets(c,X[1]-45,673,90,421,17,C.light,3);
  measure(c,model,1,true);
  torque(c,.94,false);
  c.restore();
  return canvas;
}

module.exports={renderFrame,renderCover,getAudioEvents,mechanism,keyBladeTopAt,keyTopY};
if (require.main === module)
  fs.writeFileSync(path.join(__dirname,'events.json'),JSON.stringify(getAudioEvents(),null,2)+'\n');

