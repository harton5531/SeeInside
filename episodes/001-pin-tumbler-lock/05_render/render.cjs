'use strict';

// Run "node render.cjs events", then "python3 mix.py", then "node render.cjs".
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createCanvas } = require('@napi-rs/canvas');
const { W, H, FPS } = require('../../../engine/theme/blueprint.cjs');
const { fps, total_frames: frames, total_duration: duration } = require('../04_audio/timestamps.json');
const { renderFrame, renderCover, getAudioEvents } = require('./sim.cjs');

const workers = 4;
const at = name => path.join(__dirname, name);
const timebase = ['-video_track_timescale', '30000', '-movie_timescale', '30000'];
const ffmpeg = ['-nostdin', '-v', 'error', '-xerror'];
const children = new Set();

function stop() {
  for (const child of children) {
    child.stdin?.destroy(); // Release FFmpeg if it's blocked reading a partial frame.
    child.kill();
  }
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);

async function checked(child) {
  children.add(child);
  try {
    const [code, signal] = await once(child, 'close');
    if (code !== 0) throw new Error(`${child.spawnfile} exited with ${signal || code}`);
  } finally {
    children.delete(child);
  }
}

async function encode(file, start, end) {
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  const encoder = spawn('ffmpeg', [
    ...ffmpeg, '-filter_threads', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba',
    '-video_size', `${W}x${H}`, '-framerate', String(fps), '-i', 'pipe:0', '-an',
    '-vf', 'scale=iw:ih:in_range=pc:out_color_matrix=bt709:out_range=tv,' +
      'format=yuv420p,setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709',
    '-c:v', 'libx264', '-threads', '2', '-preset', 'fast', '-crf', '16',
    '-profile:v', 'high', '-level:v', '4.1', '-pix_fmt', 'yuv420p',
    '-g', String(3 * fps), '-bf', '0', // Keep PTS monotonic even in packet order.
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    '-color_range', 'tv', ...timebase, file,
  ], { stdio: ['pipe', 'ignore', 'inherit'] });

  async function pipeFrames() {
    for (let i = start; i < end; i++) {
      ctx.save();
      renderFrame(ctx, i);
      ctx.restore();
      // data() aliases Skia's pixels. Wait for the complete write before redrawing.
      await new Promise((resolve, reject) => {
        encoder.stdin.write(canvas.data(), err => err ? reject(err) : resolve());
      });
    }
    encoder.stdin.end();
  }
  // The write callback rejects on a broken pipe. Handle the paired error event too.
  encoder.stdin.on('error', () => encoder.kill());
  try {
    await Promise.all([checked(encoder), pipeFrames()]);
    console.log(`Encoded frames ${start}–${end - 1}`);
  } finally {
    stop();
  }
}

async function render() {
  const master = at('master.wav');
  fs.accessSync(master, fs.constants.R_OK);
  const dir = fs.mkdtempSync(at('.segments-'));
  const temp = name => path.join(dir, name);
  const tasks = [];
  try {
    const cover = renderCover(1080, 1440);
    fs.writeFileSync(temp('cover_3x4.png'), cover.toBuffer('image/png'));
    const manifest = ['ffconcat version 1.0'];
    for (let i = 0; i < workers; i++) {
      const start = Math.floor(i * frames / workers);
      const end = Math.floor((i + 1) * frames / workers);
      const file = `part-${i}.mp4`;
      manifest.push(`file ${file}`, `duration ${((end - start) / fps).toFixed(9)}`);
      tasks.push(checked(spawn(process.execPath, [
        __filename, 'segment', temp(file), String(start), String(end),
      ], { stdio: 'inherit' })));
    }
    await Promise.all(tasks);
    fs.writeFileSync(temp('parts.ffconcat'), manifest.join('\n') + '\n');
    await checked(spawn('ffmpeg', [
      ...ffmpeg, '-f', 'concat', '-i', temp('parts.ffconcat'), '-i', master,
      '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', ...timebase,
      '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2',
      '-movflags', '+faststart', temp('draft.mp4'),
    ], { stdio: 'inherit' }));
    for (const name of ['cover_3x4.png', 'draft.mp4']) fs.renameSync(temp(name), at(name));
    console.log(`Rendered ${frames} frames (${duration} s) and cover to ${__dirname}`);
  } finally {
    stop();
    await Promise.allSettled(tasks);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function main([mode, file, start, end]) {
  if (fps !== FPS || frames !== Math.round(duration * fps)) throw new Error('Timing mismatch');
  if (mode === 'segment') return encode(file, Number(start), Number(end));
  if (mode === 'events') {
    const events = getAudioEvents();
    fs.writeFileSync(at('events.json'), JSON.stringify(events, null, 2) + '\n');
    console.log(`Wrote ${events.length} Foley cues to events.json`);
    return;
  }
  if (mode) throw new Error('Usage: node render.cjs [events]');
  await render();
}

main(process.argv.slice(2)).catch(err => {
  console.error(err);
  process.exitCode = 1;
});
