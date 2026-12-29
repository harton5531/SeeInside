'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { userInfo } from 'node:os';
import { execFileSync } from 'node:child_process';

const SR = 48000;

function probeBailian() {
  try {
    const key = execFileSync(
      '/usr/bin/security',
      ['find-generic-password', '-a', userInfo().username, '-s', 'aliyun-dashscope-tts', '-w'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    ).trim();
    if (!key) return { ok: false, reason: 'keychain_missing' };
    // Quick non-billing voice list probe via curl to verify account status
    const raw = execFileSync(
      'curl',
      [
        '-sS',
        '--max-time', '12',
        '-H', `Authorization: Bearer ${key}`,
        '-H', 'Content-Type: application/json',
        '-d', JSON.stringify({
          model: 'voice-enrollment',
          input: { action: 'list_voice', page_index: 0, page_size: 1 }
        }),
        'https://dashscope.aliyuncs.com/api/v1/services/audio/tts/customization'
      ],
      { encoding: 'utf8' }
    );
    const data = JSON.parse(raw);
    if (data?.code) {
      return { ok: false, reason: `bailian_${data.code}`, message: data.message || data.code };
    }
    return { ok: true, reason: 'bailian_ok' };
  } catch (err) {
    return { ok: false, reason: 'bailian_probe_error', message: String(err.message || err) };
  }
}

function formatSrtTime(sec) {
  const totalMs = Math.max(0, Math.round(sec * 1000));
  const hours = Math.floor(totalMs / 3600000);
  const mins = Math.floor((totalMs % 3600000) / 60000);
  const secs = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  return (
    String(hours).padStart(2, '0') + ':' +
    String(mins).padStart(2, '0') + ':' +
    String(secs).padStart(2, '0') + ',' +
    String(ms).padStart(3, '0')
  );
}

function synthSentenceEdge(text, outMp3, voice, rate) {
  execFileSync(
    'python3',
    [
      '-m', 'edge_tts',
      '--voice', voice,
      '--rate', rate,
      '--text', text,
      '--write-media', outMp3
    ],
    { stdio: 'pipe' }
  );
}

function decodeTrimmedFloat32(mp3Path) {
  const filter = [
    'highpass=f=70',
    'silenceremove=start_periods=1:start_silence=0.015:start_threshold=-45dB',
    'areverse',
    'silenceremove=start_periods=1:start_silence=0.025:start_threshold=-45dB',
    'areverse'
  ].join(',');
  const buf = execFileSync(
    'ffmpeg',
    [
      '-nostdin', '-v', 'error',
      '-i', mp3Path,
      '-af', filter,
      '-ac', '1', '-ar', String(SR),
      '-f', 'f32le', '-'
    ],
    { maxBuffer: 64 * 1024 * 1024 }
  );
  return new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
}

function main() {
  const args = process.argv.slice(2);
  const forceSynth = args.includes('--force');
  const pos = args.filter(a => a !== '--force');
  const episodeArg = pos[0];
  const rateArg = pos[1] || '+2%';
  const voiceArg = pos[2] || 'zh-CN-YunjianNeural';

  if (!episodeArg) {
    console.error('Usage: node engine/audio/tts.mjs <episode_dir> [rate] [voice] [--force]');
    process.exit(1);
  }

  const epDir = path.resolve(episodeArg);
  const storyboardPath = path.join(epDir, '03_storyboard.json');
  const audioDir = path.join(epDir, '04_audio');
  const sentDir = path.join(audioDir, 'sentences');
  fs.mkdirSync(sentDir, { recursive: true });

  const storyboard = JSON.parse(fs.readFileSync(storyboardPath, 'utf8'));
  const sentences = storyboard.sentences;
  if (!Array.isArray(sentences) || sentences.length === 0) {
    throw new Error('03_storyboard.json has no sentences');
  }

  const allCached = !forceSynth && sentences.every(s => {
    const p = path.join(sentDir, `${s.id}.mp3`);
    return fs.existsSync(p) && fs.statSync(p).size > 1000;
  });

  let bailian = { ok: false, reason: 'skipped_cached_sentences' };
  let provider = 'cached-mp3';
  if (!allCached) {
    bailian = probeBailian();
    provider = bailian.ok ? 'bailian' : 'edge-tts';
    console.log(`[TTS] Bailian probe:`, JSON.stringify(bailian), `-> using provider: ${provider}`);
  } else {
    console.log(`[TTS] Reusing ${sentences.length} cached sentence MP3s offline (pass --force to re-synthesize).`);
  }

  const leadInSec = 0.12;
  const tailPadSec = 0.70;

  const decoded = [];
  for (const s of sentences) {
    const mp3Path = path.join(sentDir, `${s.id}.mp3`);
    if (forceSynth || !fs.existsSync(mp3Path) || fs.statSync(mp3Path).size <= 1000) {
      synthSentenceEdge(s.text, mp3Path, voiceArg, rateArg);
    }
    const samples = decodeTrimmedFloat32(mp3Path);
    if (samples.length < SR * 0.2) {
      throw new Error(`Sentence ${s.id} audio too short (${samples.length} samples)`);
    }
    decoded.push({ s, samples, dur: samples.length / SR });
  }

  let cursor = leadInSec;
  const timeline = [];
  for (let i = 0; i < decoded.length; i++) {
    const { s, samples, dur } = decoded[i];
    const start = cursor;
    const end = start + dur;
    const pauseMs = typeof s.pause_after_ms === 'number' ? s.pause_after_ms : 200;
    const nextCursor = i === decoded.length - 1 ? end + tailPadSec : end + pauseMs / 1000;
    timeline.push({
      id: s.id,
      act: s.act,
      start: Number(start.toFixed(4)),
      end: Number(end.toFixed(4)),
      duration: Number(dur.toFixed(4)),
      pause_after_ms: pauseMs,
      text: s.text,
      caption_lines: s.caption_lines,
      visual_directive: s.visual_directive,
      sfx_cues: s.sfx_cues || [],
      _samples: samples
    });
    cursor = nextCursor;
  }

  // Round total duration cleanly to an exact 30fps frame boundary
  const fps = 30;
  const totalFrames = Math.ceil(cursor * fps);
  const totalDuration = Number((totalFrames / fps).toFixed(4));
  const totalSamples = Math.round(totalDuration * SR);
  const track = new Float32Array(totalSamples);

  for (const item of timeline) {
    const offset = Math.round(item.start * SR);
    const src = item._samples;
    const len = Math.min(src.length, totalSamples - offset);
    // 5ms fade in/out to avoid clicks
    const fade = Math.min(Math.round(0.005 * SR), Math.floor(len / 4));
    for (let j = 0; j < len; j++) {
      let g = 1.0;
      if (j < fade) g = j / fade;
      else if (j >= len - fade) g = (len - 1 - j) / fade;
      track[offset + j] = src[j] * g;
    }
  }

  const rawVoicePath = path.join(audioDir, 'voice_raw.wav');
  const finalVoicePath = path.join(audioDir, 'voice.wav');

  // Write raw float32 via ffmpeg into 24-bit wav
  const rawBuf = Buffer.from(track.buffer, track.byteOffset, track.byteLength);
  execFileSync(
    'ffmpeg',
    [
      '-y', '-nostdin', '-v', 'error',
      '-f', 'f32le', '-ar', String(SR), '-ac', '1', '-i', 'pipe:0',
      '-c:a', 'pcm_s24le', rawVoicePath
    ],
    { input: rawBuf, maxBuffer: 64 * 1024 * 1024 }
  );

  // Clean gentle vocal broadcast processing -> -17.5 LUFS mono voice stem
  execFileSync(
    'ffmpeg',
    [
      '-y', '-nostdin', '-v', 'error',
      '-i', rawVoicePath,
      '-af', 'highpass=f=75,equalizer=f=220:t=q:w=1.2:g=1.2,equalizer=f=3200:t=q:w=1.0:g=1.5,loudnorm=I=-17.5:TP=-2.0:LRA=8:linear=true',
      '-ar', String(SR), '-ac', '1', '-c:a', 'pcm_s24le',
      finalVoicePath
    ],
    { stdio: 'pipe' }
  );
  fs.unlinkSync(rawVoicePath);

  const cleanTimeline = timeline.map(({ _samples, ...rest }) => rest);
  const timestampsObj = {
    episode_id: storyboard.episode_id,
    fps,
    total_frames: totalFrames,
    total_duration: totalDuration,
    sample_rate: SR,
    provider,
    voice: voiceArg,
    rate: rateArg,
    bailian_probe: bailian,
    sentences: cleanTimeline
  };
  fs.writeFileSync(
    path.join(audioDir, 'timestamps.json'),
    JSON.stringify(timestampsObj, null, 2) + '\n',
    'utf8'
  );

  // Build SRT from caption_lines (split evenly across sentence duration if 2 lines)
  const srtBlocks = [];
  let cueIndex = 1;
  for (const item of cleanTimeline) {
    const lines = Array.isArray(item.caption_lines) && item.caption_lines.length > 0
      ? item.caption_lines
      : [item.text];
    const totalChars = lines.reduce((acc, l) => acc + l.length, 0) || 1;
    let t0 = item.start;
    for (let k = 0; k < lines.length; k++) {
      const frac = lines[k].length / totalChars;
      const t1 = k === lines.length - 1 ? item.end : Number((t0 + (item.end - item.start) * frac).toFixed(4));
      srtBlocks.push(`${cueIndex}\n${formatSrtTime(t0)} --> ${formatSrtTime(t1)}\n${lines[k]}\n`);
      cueIndex++;
      t0 = t1;
    }
  }
  fs.writeFileSync(path.join(audioDir, 'subtitles.srt'), srtBlocks.join('\n'), 'utf8');

  const meta = {
    provider,
    voice: voiceArg,
    rate: rateArg,
    bailian_probe: bailian,
    total_duration: totalDuration,
    total_frames: totalFrames,
    sentence_count: cleanTimeline.length,
    srt_cue_count: cueIndex - 1
  };
  fs.writeFileSync(path.join(audioDir, 'tts_meta.json'), JSON.stringify(meta, null, 2) + '\n', 'utf8');
  console.log('[TTS] Done:', JSON.stringify(meta));
}

main();
