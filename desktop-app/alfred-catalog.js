'use strict';
/*
 * alfred-catalog.js — "❓ Everything I can do": the list his side panel shows, grouped for a person, built
 * from the SAME fixed registries Alfred uses (alfred-tools.js publicList() + alfred-app-actions.js ACTIONS),
 * so it never promises something he cannot do. Each item: a one-line plain description and an example
 * request ("▶ Try it" puts it in his input box). Read-only; main serves it on `alfred:catalog`.
 */
const registry = require('./alfred-tools');
const appActions = require('./alfred-app-actions');

const GROUPS = [
  { id: 'books', icon: '📖', title: 'Books' },
  { id: 'characters', icon: '🧑', title: 'Characters & world' },
  { id: 'pictures', icon: '🎨', title: 'Pictures & covers' },
  { id: 'video', icon: '🎬', title: 'Video' },
  { id: 'youtube', icon: '📺', title: 'YouTube channel' },
  { id: 'avatars', icon: '🧑‍🎨', title: 'Avatars' },
  { id: 'ais', icon: '💬', title: 'The three AIs' },
  { id: 'brain', icon: '🧠', title: 'His AI & setup' },
  { id: 'files', icon: '📁', title: 'Files & folders' },
  { id: 'app', icon: '⚙', title: 'App settings & tools' },
];

// Tools → group (default: by the tool's own group) and an example request in plain words.
const TOOL_GROUP = {
  edit_character: 'characters', add_world_detail: 'characters', character_dossier: 'characters', forge_character: 'characters',
  approve_dossier: 'characters', edit_dossier: 'characters', make_character_art: 'characters', create_dossier: 'characters',
  check_dossier: 'characters', character_locks: 'characters',
  book_pictures: 'pictures', set_art_style: 'pictures', illustrate: 'pictures', edit_picture: 'pictures', book_map: 'pictures',
  book_cover: 'pictures', design_cover: 'pictures', make_cover_art: 'pictures',
  images: 'pictures', sd_call: 'pictures', video: 'video', ais: 'ais', files: 'files', code: 'app',
};
const TOOL_EXAMPLE = {
  book_status: "What's the status of my book?",
  list_books: 'Which books do I have?',
  start_book: 'Make a book for me: a lighthouse keeper finds a door under the sea.',
  pause_run: 'Pause the book run.',
  resume_run: 'Continue my book — resume the "Make a book for me" run.',
  cancel_run: 'Cancel the book run.',
  edit_profile: 'Change my book\'s genre to cosy mystery.',
  edit_character: 'Make Mara\'s voice card say she speaks in short, dry sentences.',
  add_story_rule: 'Add a story rule: magic always costs a memory.',
  add_world_detail: 'Add a world detail: the harbour town is called Saltmere.',
  rewrite_chapter: 'Ask for a rewrite of chapter 2 with more tension.',
  open_akowe_page: 'Open the characters page of my book.',
  character_dossier: 'Show me Mara\'s character dossier.',
  forge_character: 'Invent the rest of Mara\'s dossier.',
  approve_dossier: 'Approve all of Mara\'s proposals.',
  edit_dossier: 'In Mara\'s dossier, set her eye colour to grey.',
  make_character_art: 'Make Mara\'s portrait.',
  create_dossier: 'Start a character dossier for Mara, the lighthouse keeper.',
  check_dossier: 'Check Mara\'s dossier against the chapters.',
  book_pictures: 'Which chapters of my book have pictures?',
  set_art_style: 'Set the book\'s art style to soft watercolour.',
  illustrate: 'Illustrate chapter 1 of my book.',
  edit_picture: 'Change the caption of the first picture in chapter 1.',
  book_map: 'Make the map for my book.',
  book_cover: 'How does my book cover look now?',
  design_cover: 'Design my cover: dark blue background, gold title.',
  make_cover_art: 'Make the cover art: a lighthouse in a storm.',
  make_book_report: 'Make the book report.',
  save_book: 'Save my book.',
  generate_image: 'Make a picture of a lighthouse at dusk.',
  list_images: 'Show me my latest pictures.',
  image_generator_status: 'Is the picture maker running?',
  start_image_generator: 'Start Stable Diffusion.',
  stop_image_generator: 'Stop Stable Diffusion.',
  find_models: 'Find a watercolour LoRA in my model library.',
  character_locks: 'Which character locks do I have?',
  sd_call: 'Make 4 pictures of a castle, 768×512, 30 steps.',
  video_status: 'Is video making set up?',
  generate_video: 'Make a short video of waves hitting a lighthouse.',
  video_call: 'Bring my latest picture to life as a short clip.',
  send_to_ai: 'Send "Good morning!" to all three AIs.',
  ask_ai: 'Get a prompt from ChatGPT for a dragon picture and make it more dramatic.',
  read_latest_reply: 'What did Gemini answer last?',
  ai_health: 'Are the three AIs working?',
  run_checkin: 'Check on the three AIs now.',
  list_outputs: 'What files has the app made lately?',
  open_output: 'Open the last picture you made.',
  export_logs: 'Save today\'s logs to a file.',
  run_code: 'Use Open Interpreter to count the words in my book export.',
  app_help: 'What app controls are there for routing?',
};
// Plain words where the tool's own description is written for the AI rather than for you.
const TOOL_SAY = {
  sd_call: 'Any picture setting the 🎨 Images tab has: size, steps, sampler, model, LoRAs, several at once, picture-to-picture, upscale; saved recipes; "judge this picture", "make it better", "make 4 and pick the best", remake it exactly.',
  video_call: 'Any 🎬 Video tab control: make a clip from words, bring a picture to life, models, progress, cancel.',
  open_akowe_page: 'Show a page of your book in the 📖 Akọwe tab (checklist, report, scene grid, journal, world, characters, pictures, cover).',
  character_dossier: 'Read a character\'s dossier: what is filled in, what is proposed, the portrait and the views.',
  make_character_art: 'Draw a character: the portrait, the ten reference views, a turnaround sheet, or a short moving clip.',
  create_dossier: 'Start a dossier for a character, an item, a place or a magic system.',
  edit_picture: 'Change one book picture: caption, where it sits in the chapter, which candidate is used, or remove it.',
  book_cover: 'Read the cover design: template, texts, colours, art and the print settings.',
  design_cover: 'Change the cover: template, title / author texts, colours, back-cover blurb, print size.',
  make_cover_art: 'Make the cover picture (the designer adds the lettering).',
  app_help: 'Explain what one of the app\'s controls does and what it needs.',
};
// App controls whose example reads better as a request (default: the title + the example's words).
const ACTION_EXAMPLE = {
  'yt.status': 'Is YouTube connected, and how many uploads are left today?',
  'yt.week': 'What\'s coming on my YouTube channel this week?',
  'yt.review': 'Which videos are waiting for me to check?',
  'yt.episodes': 'Show the episodes of my Ocean Facts channel.',
  'yt.channels': 'Which YouTube channels have I set up?',
  'yt.channel_save': 'Make a YouTube channel about ocean animals: Shorts, Mon/Wed/Fri at 17:00, show me first.',
  'yt.plan': 'Plan the next episodes of my Ocean Facts channel.',
  'yt.drop': 'Drop the squid episode.',
  'yt.make': 'Make an episode about why octopuses have three hearts.',
  'yt.facts': 'Which claims in the octopus video have no source?',
  'yt.series_make': 'Make a 3-part series about the deep sea on Ocean Facts.',
  'yt.pronounce_save': 'Teach the narrator to say Nguyen as "win".',
  'yt.story_save': 'Turn my Lighthouse channel into a story told one Short at a time.',
  'yt.debate_make': 'Make a debate video: cats make better pets than dogs.',
  'yt.remix': 'Redo my best video as a Short.',
  'yt.step': 'Make the thumbnail of the next episode again.',
  'yt.approve': 'Approve Monday\'s video.',
  'yt.remake': 'Remake the thumbnail of Monday\'s video with bigger text.',
  'yt.schedule': 'Publish the octopus video on Friday at 17:00 instead.',
  'yt.connect': 'Connect my YouTube channel.',
  'yt.disconnect': 'Disconnect YouTube.',
  'yt.insight': 'What have my YouTube numbers taught us so far?',
  'yt.insight_refresh': 'Get the latest numbers from YouTube.',
  'yt.dashboard': 'How healthy is my YouTube channel?',
  'yt.trends': 'Any timely ideas for my channel?',
  'yt.insight_settings': 'Let research also look at popular YouTube videos.',
  'yt.ab_test': 'Test the second thumbnail on the octopus video.',
  'yt.research': 'Research the topic of the next episode first.',
  'yt.trends_scan': 'Look for what is trending in my niche now.',
  'yt.trend_use': 'Yes, make that timely one.',
  'av.list': 'Which avatars do I have?',
  'av.show': 'Show me Mara\'s avatar.',
  'av.create': 'Make an avatar called Mara: a tall lighthouse keeper with red hair and a scar.',
  'av.edit': 'Give Mara\'s avatar the goal "find her brother".',
  'av.remove': 'Delete the Mara avatar.',
  'av.plan': 'Make me an avatar of a tired lighthouse keeper with dry humour — plan it with the three AIs.',
  'av.plan_status': 'How is the avatar plan going?',
  'av.refs_make': 'Make face pictures for Mara so I can pick her face.',
  'av.ref_set': 'Use the second picture as Mara\'s main face.',
  'av.render': 'Show Mara in a yellow rain coat on a stormy harbour.',
  'av.check': 'Is that new picture still Mara?',
  'av.preset_save': 'Save "yellow rain coat, rubber boots" as Mara\'s storm gear.',
  'av.preset_remove': 'Remove Mara\'s storm gear outfit.',
  'av.capabilities': 'How does the app keep an avatar\'s face the same?',
  'av.book_preview': 'What would change if I put Mara in The Salt Keeper?',
  'av.to_book': 'Put Mara in my book The Salt Keeper.',
  'av.book_characters': 'Which characters of my book could become avatars?',
  'av.from_book': 'Make an avatar of Tobi from my book.',
  'av.youtube_preview': 'What would change if Mara hosts Night Tales?',
  'av.to_youtube': 'Make Mara the host of my Night Tales channel.',
  'av.animate': 'Animate the harbour picture of Mara.',
  'av.status': 'What is the Avatars tab working on?',
  'av.templates': 'Which avatar templates are there?',
  'av.start': 'Start a villain avatar from the template.',
  'av.surprise_ideas': 'Give me some random ideas for an avatar.',
  'av.surprise': 'Surprise me with a new avatar.',
  'av.progress': 'What is still missing on Mara\'s avatar?',
  'av.fill_gaps': 'Fill in Mara\'s empty fields with AI.',
  'av.words': 'How would you split "Mara in a red raincoat on a rainy pier, laughing" into a picture?',
  'av.words_render': 'Draw Mara in a red raincoat on a rainy pier, laughing, close-up.',
  'av.again': 'Make that last picture of Mara again, but at night.',
  'av.drop': 'Use this photo of a coat as an outfit for Mara.',
  'av.interview': 'Ask Mara what she is afraid of.',
  'av.interview_keep': 'Keep that fear she mentioned in her profile.',
  'av.voices': 'Which voices can Mara have?',
  'av.voice_set': 'Give Mara the gentle storyteller voice.',
  'av.voice_sample': 'Let me hear how Mara sounds.',
  'av.talk': 'Make a short clip of Mara saying "Storm\'s coming".',
  'av.picks': 'Let the three AIs pick Mara\'s best picture.',
  'av.card': 'Make a trading card of Mara.',
  'av.story_spark': 'Give me short story ideas starring Mara and Bram.',
  'av.story_make': 'Make the first story idea in Akọwe.',
  'av.stories': 'Which short stories have my avatars been in?',
};
const SKIP_TOOLS = new Set(['app_info', 'app_control']); // their actions are listed one by one below

function actionGroup(id) {
  const p = id.split('.')[0];
  if (/^(send|routing|relay|participants|roles|sites|site|transcript|ledger|houserule|sequence|prompts|selftest|tuner|brigade|featuretest|feed)$/.test(p)) return 'ais';
  if (id === 'health.check' || id === 'health.get') return 'ais';
  if (/^(health|llm|ollama|setup|wizard|voice|endpoints|gpu)$/.test(p)) return 'brain';
  if (/^(lockers|db|models|logs|folders|content)$/.test(p)) return 'files';
  if (/^(akowe|akowe_server|akowe_view)$/.test(p)) return 'books';
  if (/^(image|sd|sdlib)$/.test(p)) return 'pictures';
  if (p === 'video') return 'video';
  if (p === 'yt') return 'youtube';
  if (p === 'av') return 'avatars';
  return 'app';
}
const SITE_WORD = { chatgpt: 'ChatGPT', claude: 'Claude', gemini: 'Gemini' };
function exampleWords(ex) {
  const parts = [];
  for (const [k, v] of Object.entries(ex || {})) {
    if (v == null || typeof v === 'object' && !Array.isArray(v)) continue;
    const w = Array.isArray(v) ? v.map((x) => SITE_WORD[x] || x).join(' and ') : typeof v === 'boolean' ? `${k} ${v ? 'on' : 'off'}` : (SITE_WORD[v] || String(v));
    if (w) parts.push(w);
  }
  return parts.join(', ').slice(0, 120);
}
function firstSentence(t) {
  const s = String(t || '').replace(/\s+/g, ' ').replace(/\be\.g\./g, 'e.g').replace(/\bi\.e\./g, 'i.e').trim();
  const m = s.match(/^(.{20,}?[.!?])(\s|$)/);
  const out = m ? m[1] : s;
  return out.length > 170 ? `${out.slice(0, 167)}…` : out;
}
const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
const plainTitle = (t) => cap(String(t || '').replace(/^Character Forge: /, '').replace(/^Book pictures: /, 'Pictures: ').replace(/^Book cover: /, 'Cover: '));

/** The grouped list. opts.interpreter: include Open Interpreter (only when it is turned on). */
function build(opts = {}) {
  const by = new Map(GROUPS.map((g) => [g.id, []]));
  for (const t of registry.publicList({ interpreter: !!opts.interpreter })) {
    if (SKIP_TOOLS.has(t.name)) continue;
    const g = TOOL_GROUP[t.name] || TOOL_GROUP[t.group] || (by.has(t.group) ? t.group : 'app');
    by.get(g).push({ id: t.name, kind: 'tool', title: plainTitle(t.title), say: TOOL_SAY[t.name] || firstSentence(t.description), example: TOOL_EXAMPLE[t.name] || `${t.title}.`, changes: !!t.changes });
  }
  for (const a of appActions.visible()) { // a switched-off feature (the 📁 AI lockers, by default) is not listed
    const words = exampleWords(a.example);
    by.get(actionGroup(a.id)).push({ id: a.id, kind: 'control', title: a.title, say: `${a.title}${a.changes ? '' : ' (just looks)'}.`, example: ACTION_EXAMPLE[a.id] || `${a.title}${words ? ` — ${words}` : ''}.`, changes: !!a.changes });
  }
  const groups = GROUPS.map((g) => Object.assign({}, g, { items: by.get(g.id) })).filter((g) => g.items.length);
  return { ok: true, groups, count: groups.reduce((n, g) => n + g.items.length, 0) };
}

module.exports = { build, GROUPS, TOOL_EXAMPLE };
