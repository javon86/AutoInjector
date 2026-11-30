'use strict';
// test/fixtures/yt-fakes.js — TEST-ONLY stand-ins for the two 📺 parts built on other branches, with the
// interfaces from the shared brief: yt-media.js (makeVoice / makeVisual / assembleVideo / makeThumbnails /
// probeMedia) and yt-upload.js (createYouTubeClient({ secrets, fetch, log, openExternal }) + exportOnly).
// The media stand-in makes REAL tiny files with the system ffmpeg when there is one (a sine-tone "voice", a
// coloured picture per scene, a playable H.264/AAC MP4, a JPEG thumbnail), so the 📺 tab's player has a real video.
// install(Module, { withMedia, withUpload }) makes require('./yt-media') / require('./yt-upload') return these, or
// behave as "not in this build" when switched off (only inside a test).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

function findFfmpeg() {
  for (const p of [process.env.AUTOINJECTOR_FFMPEG, '/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg'].filter(Boolean)) if (fs.existsSync(p)) return p;
  return null;
}
const FF = findFfmpeg();
const COLORS = ['0x1d4e89', '0x2a9d8f', '0xe9c46a', '0xf4a261', '0xe76f51', '0x264653'];
function ff(args) { execFileSync(FF, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { timeout: 60000 }); }

const media = {
  calls: [],
  async makeVoice(scene, opts) {
    media.calls.push(['voice', opts.index]);
    const p = path.join(opts.dir, `voice-${String(opts.index + 1).padStart(2, '0')}.wav`);
    if (FF) ff(['-f', 'lavfi', '-i', `sine=frequency=${300 + opts.index * 80}:duration=1`, p]); else fs.writeFileSync(p, 'RIFF');
    return { ok: true, path: p, seconds: 1 };
  },
  async makeVisual(scene, opts) {
    media.calls.push(['visual', opts.index]);
    const p = path.join(opts.dir, `scene-${String(opts.index + 1).padStart(2, '0')}.png`);
    if (FF) ff(['-f', 'lavfi', '-i', `color=c=${COLORS[opts.index % COLORS.length]}:s=360x640:d=1`, '-frames:v', '1', p]); else fs.writeFileSync(p, 'PNG');
    return { ok: true, path: p, kind: 'picture' };
  },
  async assembleVideo(ep, opts) {
    media.calls.push(['assemble']);
    const out = path.join(opts.dir, 'video.mp4');
    if (!FF) { fs.writeFileSync(out, 'MP4'); return { ok: true, path: out, seconds: ep.files.voice.length }; }
    const list = path.join(opts.dir, 'parts.txt');
    const parts = ep.files.visuals.map((pic, i) => {
      const part = path.join(opts.dir, `part-${i}.mp4`);
      ff(['-loop', '1', '-i', pic, '-i', ep.files.voice[i], '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '30', '-c:a', 'aac', '-shortest', '-t', '1', part]);
      return part;
    });
    fs.writeFileSync(list, parts.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'));
    ff(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', out]);
    return { ok: true, path: out, seconds: parts.length };
  },
  async makeThumbnails(ep, opts) {
    media.calls.push(['thumbs']);
    return [0, 1].map((i) => {
      const p = path.join(opts.dir, `thumb-${i + 1}.jpg`);
      if (FF) ff(['-f', 'lavfi', '-i', `color=c=${COLORS[(i + 3) % COLORS.length]}:s=1280x720:d=1`, '-frames:v', '1', '-q:v', '4', p]); else fs.writeFileSync(p, 'JPG');
      return p;
    });
  },
  async probeMedia() { return { seconds: 2 }; },
};

const upload = {
  state: { connected: false, uploads: [], thumbs: [], playlists: [], quotaUsed: 0, failNext: null },
  createYouTubeClient({ secrets, log }) {
    const st = upload.state;
    return {
      async connect(o) { if (!o || !o.clientId) return { ok: false, error: 'NO_CLIENT', message: 'Paste your OAuth client ID first.' }; st.connected = true; if (secrets && secrets.set) secrets.set('refresh_token', 'r-token'); log('yt-upload', { step: 'connect' }); return { ok: true, connected: true, channel: { title: 'My test channel' } }; },
      async status() { return { connected: st.connected, channel: st.connected ? { title: 'My test channel' } : null }; },
      async disconnect() { st.connected = false; return { ok: true, connected: false }; },
      async upload(ep, { onProgress } = {}) {
        if (st.failNext) { const f = st.failNext; st.failNext = null; return f; }
        st.quotaUsed += 1600; onProgress && onProgress({ sent: 1, total: 1 });
        st.uploads.push({ id: ep.id, title: ep.meta.title, publishAt: ep.publish_at, synthetic: ep.meta.syntheticMedia });
        return { ok: true, video_id: `fake${st.uploads.length}`, url: `https://youtu.be/fake${st.uploads.length}` };
      },
      async setThumbnail(vid) { st.thumbs.push(vid); st.quotaUsed += 50; return { ok: true }; },
      async addToPlaylist(vid, name) { st.playlists.push([vid, name]); st.quotaUsed += 50; return { ok: true }; },
      async quota() { return { used: st.quotaUsed, limit: 10000 }; },
    };
  },
  exportOnly(ep, dir) { fs.mkdirSync(dir, { recursive: true }); fs.copyFileSync(ep.files.video, path.join(dir, 'video.mp4')); fs.writeFileSync(path.join(dir, 'metadata.json'), JSON.stringify(ep.meta)); return { ok: true, dir }; },
};

function install(Module, { withUpload = true, withMedia = true } = {}) {
  const orig = Module._load;
  Module._load = function (request) {
    if (request === './yt-media' || request === './yt-upload') {
      const want = request === './yt-media' ? withMedia : withUpload;
      if (want) return request === './yt-media' ? media : upload;
      // "not in this build", even where the real file exists (after the branches are merged)
      const e = new Error(`Cannot find module '${request}'`); e.code = 'MODULE_NOT_FOUND'; throw e;
    }
    return orig.apply(this, arguments);
  };
}

/** A fake AI pane: answers each YouTube prompt typed into it with the JSON the pipeline asks for. */
function answerYouTubePrompt(text, n) {
  // 📈 Insight (yt-research.js): topic research and the trend radar
  if (/You research a topic before the script/.test(text)) return JSON.stringify({ facts: [{ claim: 'The Eddystone lighthouse was rebuilt four times.', source: 'https://example.org/eddystone' }, { claim: 'Keepers wound the lamp clockwork every few hours.', source: '' }], angles: ['the keepers\' families'], questions: ['Did keepers live alone?'], avoid: ['the myth that all lighthouses are haunted'], covered: ['ghost stories'] });
  if (/Find what is timely RIGHT NOW/.test(text)) return JSON.stringify({ ideas: [{ topic: `Lighthouse day ${n}: the oldest working lighthouse`, why_now: 'National Lighthouse Day is this week.', until: '2099-01-01', source: 'https://example.org/lighthouse-day' }] });
  if (/Suggest \d+ fresh video topics/.test(text)) return JSON.stringify({ topics: [`Lighthouse ghosts ${n}`, `Lost lighthouses ${n}`] });
  if (/second reviewer/.test(text)) return JSON.stringify({ ok: true, hook_ok: true, length_ok: true, flagged_facts: ['The tallest lighthouse claim needs a source'], issues: [], scenes: [] });
  if (/title, description and tags/.test(text)) return JSON.stringify({ title: `Secrets of the lighthouse ${n}`, description: 'Three true stories from the keepers.', tags: ['lighthouse', 'history', 'sea'] });
  const v = 'ancient tower stands alone on the rocks while storms roll in and the keeper climbs every step to light the lamp before ships pass the reef at night'.split(' ');
  const scene = (i) => ({ narration: `${i === 1 ? 'What did the keeper see that night?' : `Part ${i}.`} ${v.map((w, k) => (k % (i + 2) === 0 ? `${w}${n}` : w)).join(' ')}.`, visual: `stormy lighthouse ${i}, oil painting`, onscreen: `Clue ${i}` });
  return JSON.stringify({ title: 'Lighthouse secrets', scenes: [scene(1), scene(2), scene(3)] });
}

module.exports = { media, upload, install, answerYouTubePrompt, FF };
