'use strict';
/*
 * yt-notices.js — 🎩 Alfred's 📺 YouTube notices (rule-based, no AI call).
 *
 * The YouTube pipeline / scheduler (core) broadcasts on the channel `yt-episode` (also accepted: `yt`):
 *   { type: 'review' | 'uploaded' | 'scheduled' | 'published' | 'failed',
 *     episode: { id, topic, meta: { title }, publish_at, youtube: { url } },
 *     channel: { name }?,                        the YouTube-tab channel the episode belongs to
 *     error: { code, message, retryAt? }? }      for 'failed' (yt-upload.js result codes)
 * alfred.js turns each into one notice: "episode ready to review", "uploaded / scheduled for <time>",
 * "upload failed — what to do". Every notice about an episode carries ref `yt:<episode id>`, so a newer one
 * greys out the older ones (the panel shows what is true now).
 */
const TYPES = ['review', 'uploaded', 'scheduled', 'published', 'failed'];

/** What to do after a failed upload, by yt-upload.js error code (plain words). */
const WHAT_TO_DO = {
  QUOTA_EXCEEDED: (e) => `Nothing to do — today's YouTube allowance is used up; I'll try again after midnight Pacific time${e.retryAt ? ` (${when(e.retryAt)} your time)` : ''}.`,
  UPLOAD_LIMIT: () => 'Nothing to do — YouTube lifts the channel\'s upload limit by itself; I\'ll try again in about 24 hours.',
  RATE_LIMIT: () => 'Nothing to do — I\'ll try again in a few minutes.',
  YOUTUBE_DOWN: () => 'Nothing to do — YouTube had a problem on its side; I\'ll try again a bit later.',
  NETWORK: () => 'Check the internet connection. The upload carries on from where it stopped next time.',
  RECONNECT: () => 'Press 🔗 Connect YouTube in the 📺 YouTube tab (or ask me to connect YouTube) and sign in again.',
  NOT_CONNECTED: () => 'Press 🔗 Connect YouTube in the 📺 YouTube tab (or ask me to connect YouTube).',
  NOT_SET_UP: () => 'The episode is saved for a manual upload (Export only). To upload automatically, paste your own Google Cloud OAuth client in the 📺 YouTube tab → Connect.',
  PERMISSION: () => 'Connect YouTube again and tick every box on Google\'s page.',
  API_OFF: () => 'Turn on "YouTube Data API v3" in your Google Cloud project (APIs & Services → Library), then retry the upload.',
  NO_CHANNEL: () => 'Create a YouTube channel at youtube.com with the same Google account, then connect again.',
  BAD_PUBLISH_TIME: () => 'Pick a later publish time for this episode (ask me "schedule it for …"), then retry.',
  BAD_METADATA: () => 'Edit the title / description / tags in the 📺 YouTube tab → Review, then approve it again.',
  NO_TITLE: () => 'Edit the title in the 📺 YouTube tab → Review, then approve it again.',
  BAD_VIDEO: () => 'Remake the video (🔁 Assemble) for this episode, then approve it again.',
  NO_VIDEO: () => 'Remake the video (🔁 Assemble) for this episode, then approve it again.',
  UPLOAD_EXPIRED: () => 'Retry the upload a bit later from the 📺 YouTube tab.',
};

function when(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return String(iso || '').slice(0, 40);
  try { return new Date(t).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); } catch (_) { return new Date(t).toISOString(); }
}
const clip = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);

/** payload → { key, ref, text, force } or null (not a YouTube episode event). */
function noticeFor(payload) {
  const p = payload || {};
  const type = String(p.type || '');
  const ep = p.episode || {};
  if (!TYPES.includes(type) || !ep.id) return null;
  const title = clip((ep.meta && ep.meta.title) || ep.topic || 'the next episode', 100);
  const ch = p.channel && p.channel.name ? ` (${clip(p.channel.name, 60)})` : '';
  const name = `“${title}”${ch}`;
  const ref = `yt:${clip(ep.id, 80)}`;
  const url = ep.youtube && /^https:\/\/(youtu\.be|www\.youtube\.com)\//.test(String(ep.youtube.url || '')) ? ` ${ep.youtube.url}` : '';
  if (type === 'review') {
    return { key: `yt:review:${ep.id}`, ref, force: true,
      text: `📺 ${name} is ready for you to check${ep.publish_at ? ` (planned for ${when(ep.publish_at)})` : ''} — watch it in the 📺 YouTube tab → Review, then ✔ approve, ✏ edit or 🔁 remake a part. Or ask me to approve it.` };
  }
  if (type === 'scheduled') {
    return { key: `yt:scheduled:${ep.id}`, ref, force: true,
      text: `📺 ${name} is uploaded and scheduled for ${when(ep.publish_at)} — YouTube publishes it then by itself.${url}` };
  }
  if (type === 'uploaded') {
    return { key: `yt:uploaded:${ep.id}`, ref, force: true, text: `📺 ${name} is uploaded to YouTube (private for now).${url}` };
  }
  if (type === 'published') {
    return { key: `yt:published:${ep.id}`, ref, force: false, text: `📺 ${name} is live on YouTube.${url}` };
  }
  const e = p.error || {};
  const code = /^[A-Z_]{2,40}$/.test(String(e.code || '')) ? e.code : '';
  const what = WHAT_TO_DO[code] ? WHAT_TO_DO[code](e) : 'Open the 📺 YouTube tab → the episode and press 🔁 Retry upload (or ask me to retry it).';
  const why = clip(String(e.message || '').split(/(?<=[.!?])\s/)[0], 240); // the first sentence: what went wrong
  return { key: `yt:failed:${ep.id}:${code || 'x'}`, ref, force: false,
    text: `📺 The upload of ${name} failed${why ? `: ${why.replace(/[.\s]+$/, '')}.` : '.'} What to do: ${what}` };
}

const CHANNELS = ['yt-episode', 'yt'];
module.exports = { noticeFor, WHAT_TO_DO, CHANNELS, TYPES };
