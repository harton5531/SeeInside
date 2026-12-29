'use strict';

const fs = require('node:fs');
const { createCanvas, GlobalFonts } = require('@napi-rs/canvas');

const W = 1080, H = 1920, FPS = 30;
const SAFE_TOP = 240, SAFE_BOTTOM = 1550, SAFE_RIGHT_UI_X = 915, SAFE_RIGHT_UI_Y = 880;
const C = {
  space: ['#06090F', '#0B1220', '#070B13'],
  steel: ['#1A2332', '#2C394E', '#54657E', '#9FB2C9', '#DCE8F5'],
  brass: ['#6E4B18', '#B8822D', '#E6B35A', '#FFE3A3'],
  silver: ['#6D8299', '#A8BFD6', '#E3F0FC'],
  gold: '#F5A623', light: '#FFD27D', jam: '#FF574D', ice: '#CFE8FF',
  ink: '#060D17', paper: '#F6F2EA', muted: '#90A9C3',
};
const F = {
  serif: 'Songti SC', han: 'Hiragino Sans GB', sans: 'PingFang SC',
  mono: 'Menlo', latin: 'Avenir Next',
};

// Skia loads only face zero of a TTC. Select the bold face in a private
// in-memory copy. Keep the system collection and the user's fonts untouched.
function loadFace(file, index, family) {
  if (!file || !fs.existsSync(file)) return;
  const ttc = fs.readFileSync(file);
  if (ttc.toString('ascii', 0, 4) !== 'ttcf' || ttc.readUInt32BE(8) <= index) return;
  ttc.writeUInt32BE(ttc.readUInt32BE(12 + index * 4), 12);
  GlobalFonts.register(ttc);
  return GlobalFonts.families.some(f => f.family === family);
}
loadFace('/System/Library/Fonts/Hiragino Sans GB.ttc', 2, F.han);
if (!GlobalFonts.families.some(f => f.family === F.sans)) {
  const file = fs.globSync?.('/System/Library/AssetsV2/com_apple_MobileAsset_Font*/*.asset/AssetData/PingFang.ttc')[0];
  if (!loadFace(file, 11, F.sans)) F.sans = F.han;
}

function gradient(c, x, y, X, Y, colors) {
  const g = c.createLinearGradient(x, y, X, Y);
  colors.forEach((v, i) => Array.isArray(v) ? g.addColorStop(...v) : g.addColorStop(i/(colors.length-1), v));
  return g;
}
function paint(c, fill, stroke, width = 1) {
  if (fill) { c.fillStyle = fill; c.fill(); }
  if (stroke) { c.lineWidth = width; c.strokeStyle = stroke; c.stroke(); }
}
function box(c, x, y, w, h, r, fill, stroke, width) {
  c.beginPath(); c.roundRect(x, y, w, h, r); paint(c, fill, stroke, width);
}
function dot(c, x, y, r, fill, stroke, width) {
  c.beginPath(); c.arc(x, y, r, 0, Math.PI*2); paint(c, fill, stroke, width);
}
function line(c, xy, stroke, width = 1, dash = []) {
  c.beginPath(); c.moveTo(xy[0], xy[1]);
  for (let i = 2; i < xy.length; i += 2) c.lineTo(xy[i], xy[i+1]);
  if (dash.length) c.setLineDash(dash);
  paint(c, null, stroke, width);
  if (dash.length) c.setLineDash([]);
}
function glow(c, x, y, rx, ry, color, alpha = 1) {
  c.save(); c.translate(x, y); c.scale(rx, ry);
  const g = c.createRadialGradient(0,0,0,0,0,1);
  g.addColorStop(0,color); g.addColorStop(0.36,color+'88'); g.addColorStop(1,color+'00');
  c.globalAlpha *= alpha; c.fillStyle = g; c.fillRect(-1,-1,2,2); c.restore();
}
function font(c, size, face, weight) {
  c.font = weight+' '+size+'px "'+face+'", "'+F.han+'"';
}
function text(c, str, x, y, size, color = C.ice, face = F.han, align = 'center', weight = 700) {
  font(c, size, face, weight);
  c.textAlign = align;
  // A common typographic midline keeps mixed Chinese and numeric runs level.
  c.textBaseline = 'alphabetic'; c.fillStyle = color;
  c.fillText(str, x, y + size * (face === F.han || face === F.serif || face === F.sans ? .365 : .35));
}
function brackets(c, x, y, w, h, arm = 28, color = '#6A8EAA85', width = 2) {
  for (const sx of [-1,1]) for (const sy of [-1,1]) {
    const a = x + (sx < 0 ? w : 0), b = y + (sy < 0 ? h : 0);
    line(c,[a+arm*sx,b,a,b,a,b+arm*sy],color,width);
  }
}
const grids = new Map();
function drawBackground(c, w = W, h = H) {
  const id = w+'x'+h;
  if (!grids.has(id)) {
    const canvas = createCanvas(w,h), g = canvas.getContext('2d');
    g.fillStyle = gradient(g,0,0,0,h,C.space); g.fillRect(0,0,w,h);
    glow(g,w*.48,h*.47,w*.77,h*.45,'#1F4568',.36);
    for (let x = 0; x <= w; x += 40)
      line(g,[x+.5,0,x+.5,h], x%160 ? '#77AFF10D' : '#90C7FF1B');
    for (let y = 0; y <= h; y += 40) {
      line(g,[0,y+.5,w,y+.5], y%160 ? '#77AFF10D' : '#90C7FF1B');
      if (y%160 === 0) for (let x = 0; x <= w; x += 160) {
        line(g,[x-5,y+.5,x+6,y+.5],'#9DDCFF33'); line(g,[x+.5,y-5,x+.5,y+6],'#9DDCFF33');
      }
    }
    g.fillStyle = gradient(g,0,0,0,h,['#03070DB0','#03070D00','#03070D00','#03070D00','#03070DB0']);
    g.fillRect(0,0,w,h); grids.set(id,canvas);
  }
  c.drawImage(grids.get(id),0,0);
}

function brand(c, badge, x, y, size = 28) {
  c.save(); c.translate(x,y); c.scale(size/28,size/28);
  brackets(c,0,-16,32,32,9,C.gold,3);
  dot(c,16,0,9,null,C.light,2); dot(c,16,0,3,C.light);
  text(c,badge,48,0,28,C.paper,F.latin,'left');
  c.restore();
}

function drawHeader(c, badge, headline, accent = '', note = '') {
  brand(c,badge,82,270);
  line(c,[341,270,note?578:888,270],'#6889A85C',1.5);
  if (note) text(c,note,827,270,25,C.muted,F.sans,'right',600);
  for (let i=0;i<5;i++) line(c,[853+i*9,275,858+i*9,265],i===4?C.gold:C.muted,2);
  const runs = [];
  const pos = accent ? headline.indexOf(accent) : -1;
  if (pos < 0) runs.push([headline,C.paper]);
  else runs.push([headline.slice(0,pos),C.paper],[accent,C.light],[headline.slice(pos+accent.length),C.paper]);
  font(c,67,F.han,700);
  const size = Math.min(67, 816*67/c.measureText(headline).width);
  let x = 79;
  for (const [str,color] of runs) {
    text(c,str,x,350,size,color,F.han,'left');
    x += c.measureText(str).width;
  }
}
function drawSubtitle(c, lines) {
  if (!lines?.length) return;
  const size = 41, step = 58, y = 1464, h = 76 + step*(lines.length-1);
  font(c,size,F.han,700);
  const w = Math.min(800,Math.max(...lines.map(s => c.measureText(s).width))+72);
  box(c,490-w/2,y-h/2,w,h,29,'#020710D9','#ACCFF329',1.5);
  lines.forEach((s,i) => {
    const scale = Math.min(1,(w-44)/c.measureText(s).width);
    text(c,s,490,y+(i-(lines.length-1)/2)*step,size*scale,C.paper);
  });
}
function drawCaliper(c, x, y1, y2, label, color = C.light) {
  const top = Math.min(y1,y2), bottom = Math.max(y1,y2);
  for (const [y,d] of [[top,-1],[bottom,1]]) {
    line(c,[x-18,y,x+17,y],color,2);
    line(c,[x,y,x,y+26*d],color,2);
    line(c,[x-5,y+10*d,x,y,x+5,y+10*d],color,3);
  }
  line(c,[x,top,x,bottom],color,1.5);
  if (label) {
    font(c,25,F.mono,400);
    const w = c.measureText(label).width+28;
    const left = x+w+29 > SAFE_RIGHT_UI_X ? x-w-25 : x+25;
    box(c,left,(top+bottom)/2-23,w,46,9,C.ink,color,1.5);
    text(c,label,left+w/2,(top+bottom)/2,25,color,F.mono,'center',400);
  }
}
function drawTag(c, x, y, str, color = C.ice) {
  font(c,28,F.sans,600);
  const width = c.measureText(str).width+62;
  box(c,x-width/2,y-26,width,52,14,'#09111EF5',color+'99',1.6);
  dot(c,x-width/2+23,y,5,color);
  text(c,str,x+10,y,28,color,F.sans,'center',600);
}

module.exports = { W,H,FPS,SAFE_TOP,SAFE_BOTTOM,SAFE_RIGHT_UI_X,SAFE_RIGHT_UI_Y,C,F,
  gradient,paint,box,dot,line,glow,text,brackets,drawBackground,brand,
  drawHeader,drawSubtitle,drawCaliper,drawTag };

