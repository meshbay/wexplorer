'use strict';
/**
 * Audio/video beyond what Chromium decodes. ffprobe tells us what a file
 * holds; if Chromium cannot play it, ffmpeg remuxes (codecs fine, container
 * not) or transcodes it into a fragmented MP4 (x264 + AAC) or, when x264 is
 * missing as on Fedora's ffmpeg-free, a WebM (VP8 + Opus), streamed on the fly.
 */

const { spawn } = require('node:child_process');
const { run, which } = require('./util');

// What Electron's Chromium (built with proprietary codecs) plays.
const NATIVE_VIDEO = new Set(['h264', 'vp8', 'vp9', 'av1', 'theora']);
const NATIVE_AUDIO = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac', 'pcm_s16le', 'pcm_s24le', 'pcm_s32le',
  'pcm_f32le', 'pcm_u8', 'pcm_s16be', 'pcm_mulaw', 'pcm_alaw']);
const NATIVE_CONTAINERS = ['mov', 'mp4', 'm4a', '3gp', 'webm', 'matroska', 'ogg', 'mp3', 'wav', 'flac', 'aac'];
// Codecs Chromium is known not to decode on Linux without platform support.
const KNOWN_BAD_VIDEO = new Set(['hevc', 'mpeg4', 'msmpeg4v1', 'msmpeg4v2', 'msmpeg4v3', 'wmv1', 'wmv2', 'wmv3',
  'vc1', 'mpeg1video', 'mpeg2video', 'h263', 'rv10', 'rv20', 'rv30', 'rv40', 'prores', 'dnxhd', 'mjpeg', 'flv1',
  'vp6', 'vp6f', 'cinepak', 'indeo5', 'svq3', 'dvvideo', 'huffyuv', 'ffv1']);

let encoders = null;
async function availableEncoders() {
  if (encoders) return encoders;
  encoders = new Set();
  if (!which('ffmpeg')) return encoders;
  const r = await run('ffmpeg', ['-hide_banner', '-encoders'], { timeout: 8000 });
  for (const line of r.stdout.split('\n')) {
    const m = line.match(/^\s[VAS][.A-Z]{5}\s+(\S+)/);
    if (m) encoders.add(m[1]);
  }
  return encoders;
}

function available() { return { ffmpeg: !!which('ffmpeg'), ffprobe: !!which('ffprobe') }; }

const probeCache = new Map();
async function probe(p) {
  if (!which('ffprobe')) return null;
  if (probeCache.has(p)) return probeCache.get(p);
  const r = await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', p], { timeout: 15000 });
  if (!r.ok) return null;
  let j;
  try { j = JSON.parse(r.stdout); } catch { return null; }
  const streams = (j.streams || []).map((s) => ({
    index: s.index,
    type: s.codec_type,
    codec: s.codec_name,
    profile: s.profile,
    width: s.width, height: s.height,
    fps: s.avg_frame_rate && s.avg_frame_rate !== '0/0' ? evalRate(s.avg_frame_rate) : null,
    channels: s.channels, sampleRate: s.sample_rate ? Number(s.sample_rate) : null,
    bitRate: s.bit_rate ? Number(s.bit_rate) : null,
    pixFmt: s.pix_fmt,
    cover: !!(s.disposition && s.disposition.attached_pic),
    language: s.tags && s.tags.language,
  }));
  const tags = {};
  for (const [k, v] of Object.entries((j.format && j.format.tags) || {})) tags[k.toLowerCase()] = v;
  const info = {
    format: j.format ? j.format.format_name : '',
    formatLong: j.format ? j.format.format_long_name : '',
    duration: j.format && j.format.duration ? Number(j.format.duration) : null,
    bitRate: j.format && j.format.bit_rate ? Number(j.format.bit_rate) : null,
    streams,
    tags,
    hasCover: streams.some((s) => s.cover),
  };
  if (probeCache.size > 200) probeCache.clear();
  probeCache.set(p, info);
  return info;
}

function evalRate(r) {
  const [a, b] = r.split('/').map(Number);
  return b ? a / b : a;
}

/** Decide how to play. `native: true` means "try the file as is". */
async function plan(p) {
  const info = await probe(p);
  if (!info) return { native: true, reason: 'noprobe', info: null };
  const v = info.streams.find((s) => s.type === 'video' && !s.cover);
  const a = info.streams.find((s) => s.type === 'audio');
  const containerOk = info.format.split(',').some((f) => NATIVE_CONTAINERS.includes(f));
  const vOk = !v || NATIVE_VIDEO.has(v.codec);
  const aOk = !a || NATIVE_AUDIO.has(a.codec);
  // 10-bit H.264 (High 10) is not decoded by Chromium's software path.
  const v10 = v && v.codec === 'h264' && /10|422|444/.test(v.profile || '');
  if (containerOk && vOk && aOk && !v10) return { native: true, info };
  const canTranscode = which('ffmpeg');
  return {
    native: false,
    reason: !containerOk ? 'container' : !vOk || v10 ? 'video' : 'audio',
    knownBad: !!(v && KNOWN_BAD_VIDEO.has(v.codec)),
    canTranscode: !!canTranscode,
    info,
  };
}

/** Build the ffmpeg arguments for a playable stream of `p` starting at `start`. */
async function transcodeArgs(p, start, info) {
  const enc = await availableEncoders();
  const v = info && info.streams.find((s) => s.type === 'video' && !s.cover);
  const a = info && info.streams.find((s) => s.type === 'audio');
  const x264 = enc.has('libx264');
  const h264ok = v && v.codec === 'h264' && !/10|422|444/.test(v.profile || '');
  // MP4 when the video can be copied into it or x264 can encode it; WebM/VP8 otherwise.
  const useWebm = !!v && !x264 && !h264ok && v.codec !== 'av1';
  const container = useWebm ? 'webm' : 'mp4';
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
  if (start > 0) args.push('-ss', String(start));
  args.push('-i', p, '-map', '0:v:0?', '-map', '0:a:0?', '-sn', '-dn');
  if (v) {
    const copyV = container === 'mp4' ? h264ok || v.codec === 'av1'
      : ['vp8', 'vp9', 'av1'].includes(v.codec);
    if (copyV) args.push('-c:v', 'copy');
    else if (container === 'mp4') {
      args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
        '-vf', "scale='min(1920,iw)':-2", '-g', '50');
    } else {
      args.push('-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '3M',
        '-pix_fmt', 'yuv420p', '-vf', "scale='min(1920,iw)':-2", '-g', '50');
    }
  } else {
    args.push('-vn');
  }
  if (a) {
    const copyA = container === 'mp4' ? ['aac', 'mp3', 'opus', 'flac'].includes(a.codec) : ['opus', 'vorbis'].includes(a.codec);
    if (copyA) args.push('-c:a', 'copy');
    else if (container === 'mp4') args.push('-c:a', enc.has('aac') ? 'aac' : 'libfdk_aac', '-b:a', '192k', '-ac', '2');
    else args.push('-c:a', 'libopus', '-b:a', '128k', '-ac', '2');
  }
  if (container === 'mp4') args.push('-f', 'mp4', '-movflags', 'frag_keyframe+empty_moov+default_base_moof');
  else args.push('-f', 'webm');
  args.push('pipe:1');
  const audioOnly = !v;
  const type = `${audioOnly ? 'audio' : 'video'}/${container}`;
  return { args, type };
}

/** A web ReadableStream of the transcoded media; killing ffmpeg when cancelled. */
function streamProcess(cmd, args) {
  const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'] });
  let closed = false;
  return new ReadableStream({
    start(controller) {
      child.stdout.on('data', (chunk) => {
        if (closed) return;
        controller.enqueue(new Uint8Array(chunk));
        if (controller.desiredSize <= 0) child.stdout.pause();
      });
      child.stdout.on('end', () => { if (!closed) { closed = true; controller.close(); } });
      child.on('error', (e) => { if (!closed) { closed = true; controller.error(e); } });
    },
    pull() { child.stdout.resume(); },
    cancel() { closed = true; child.kill('SIGKILL'); },
  }, { highWaterMark: 32 });
}

async function coverArt(p) {
  if (!which('ffmpeg')) return null;
  const r = await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', p, '-an', '-map', '0:v:0',
    '-c:v', 'copy', '-frames:v', '1', '-f', 'image2pipe', 'pipe:1'], { encoding: 'buffer', timeout: 10000 });
  if (!r.ok || !r.stdout || !r.stdout.length) return null;
  const b = r.stdout;
  const type = b[0] === 0x89 ? 'image/png' : b[0] === 0xff ? 'image/jpeg' : 'application/octet-stream';
  return { data: b, type };
}

module.exports = { probe, plan, transcodeArgs, streamProcess, coverArt, available, availableEncoders };
