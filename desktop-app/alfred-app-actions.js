'use strict';
/*
 * alfred-app-actions.js — the rest of AutoInjector as a FIXED catalog of direct controls for 🎩 Alfred.
 *
 * Every user-facing thing the control panel / tabs / menus can do is an IPC channel in main.js. Each
 * entry below names one capability, the channel it calls, a JSON schema for its arguments, whether it
 * changes something (→ "I will" card) and an example (used by the coverage test). Alfred reaches them
 * through two tools in alfred-tools.js: `app_info` (read-only entries) and `app_control` (the rest).
 * Channels that must NOT be driven by an AI (secrets, window chrome, free command execution …) are in
 * EXCLUDED with the reason. test/alfred-coverage.test.js fails when a channel is in neither list.
 *
 * Entry: { id, channel, title, changes, allowAlways?, args (properties), required?, call(a) -> ipc args,
 *          example, local? } — `local` = handled inside Alfred (no IPC), e.g. switching the visible tab.
 */
const S = ['chatgpt', 'claude', 'gemini'];
const site = { type: 'string', enum: S };
const sites = { type: 'array', items: { type: 'string', enum: S }, maxItems: 3 };
const text = (n) => ({ type: 'string', minLength: 1, maxLength: n || 4000 });
const opt = (n) => ({ type: 'string', maxLength: n || 400 });
const pass = { type: 'object', 'x-passthrough': true, description: 'Settings to change (only the keys you name)' };

const ACTIONS = [];
function A(id, channel, o) {
  ACTIONS.push(Object.freeze({
    id, channel, title: o.t, changes: !!o.c, allowAlways: !!o.aa, args: o.a || {}, required: o.r || [],
    call: o.call || (Object.keys(o.a || {}).length ? (a) => [a] : () => []), example: o.ex || {}, local: o.local || null,
    feature: o.f || null,
  }));
}

// ---- 💬 the three AIs: sending, routing, relay ----------------------------------------------------------
A('send.forward', 'send:forward', { t: 'Forward an AI\'s last reply to other AIs', c: true, a: { source: site, targets: sites }, r: ['source', 'targets'], ex: { source: 'claude', targets: ['gemini'] } });
A('send.regenerate', 'send:regenerate', { t: 'Ask an AI to regenerate its last answer', c: true, a: { site }, r: ['site'], call: (a) => [a.site], ex: { site: 'chatgpt' } });
A('routing.set', 'routing:set', { t: 'Turn forwarding from one AI to another on/off', c: true, aa: true, a: { source: site, target: site, enabled: { type: 'boolean' } }, r: ['source', 'target', 'enabled'], ex: { source: 'claude', target: 'gemini', enabled: true } });
A('routing.pause_all', 'routing:pause-all', { t: 'Pause all forwarding', c: true, aa: true });
A('routing.stop_all', 'routing:stop-all', { t: 'Stop all forwarding', c: true, aa: true });
A('routing.auto_all', 'routing:auto-all', { t: 'Turn on Auto forwarding for all AIs', c: true });
A('relay.silence', 'relay:silence', { t: 'Stop the AIs talking (silence the relay)', c: true, aa: true });
A('relay.hop_limit', 'relay:hop-limit', { t: 'Set the AI-to-AI hop limit', c: true, aa: true, a: { max: { type: 'integer', minimum: 0, maximum: 100 } }, r: ['max'], ex: { max: 6 } });
A('participants.set', 'participants:set', { t: 'Make an AI active / inactive', c: true, a: { site, enabled: { type: 'boolean' } }, r: ['site', 'enabled'], ex: { site: 'gemini', enabled: false } });
A('roles.set', 'roles:set', { t: 'Give an AI a role to play', c: true, aa: true, a: { site, role: opt(400) }, r: ['site', 'role'], ex: { site: 'claude', role: 'a strict editor' } });
A('health.check', 'health:check', { t: 'Check one AI pane now', c: false, a: { site }, r: ['site'], ex: { site: 'claude' } });
A('health.get', 'health:get', { t: 'AI pane health lights', c: false });
A('health.status', 'health:status', { t: 'Is anything wrong? What the 🩺 health watch found (his brain/Ollama, free disk, Stable Diffusion, Akọwe\'s server, AI panes, logs folder) and the fix for each', c: false, a: { fresh: { type: 'boolean', description: 'look again now (cheap local checks)' } } });
A('health.fix', 'health:fix', { t: 'Apply the one-click fix for a problem the health watch found', c: true, a: { code: text(80) }, r: ['code'], ex: { code: 'brain-ollama-down' } });
A('sites.list', 'site:list', { t: 'The AI panes and their state', c: false });
A('site.reload', 'site:reload', { t: 'Reload an AI pane', c: true, aa: true, a: { site }, r: ['site'], call: (a) => [a.site], ex: { site: 'gemini' } });
A('downloads.list', 'downloads:list', { t: 'Files the AIs gave you to download: what is coming in, what came in and where it is saved', c: false });
A('downloads.open_folder', 'downloads:open', { t: 'Open the folder where an AI\'s downloads are saved', c: true, aa: true, a: { site }, ex: { site: 'claude' } });
A('sites.new_chat_all', 'sites:new-chat-all', { t: 'Start a new chat in every AI pane', c: true });
// 💾 / 📂 saved states (save-state.js): the chat each pane is on + the set-up, under a name, on this PC
A('saves.list', 'savestate:list', { t: 'The saved states (💾 Save state): name, when it was saved, which AIs had a chat, the book', c: false });
A('saves.save', 'savestate:save', { t: 'Save state under a name: the chat each AI pane is on, a copy of their recent replies, and the set-up (Compose box, Active AIs, tab, pane sizes, relay, sequence, the open book). replace: true replaces a save with the same name', c: true, aa: true, a: { name: text(80), replace: { type: 'boolean' } }, r: ['name'], ex: { name: 'Salt Keeper ch 12' } });
A('saves.load', 'savestate:load', { t: 'Load a saved state by its name: all three AI panes go to their saved chats (this changes what is on screen) and the set-up is put back. If something is working (a book run, a picture, a video) it refuses and says what — only pass anyway: true after the user said to load it anyway', c: true, a: { name: text(200), anyway: { type: 'boolean' } }, r: ['name'], ex: { name: 'Salt Keeper ch 12' } });
A('saves.rename', 'savestate:rename', { t: 'Rename a saved state (id = its current name or id)', c: true, aa: true, a: { id: text(200), name: text(80) }, r: ['id', 'name'], ex: { id: 'Salt Keeper ch 12', name: 'Salt Keeper chapter 12' } });
A('saves.delete', 'savestate:delete', { t: 'Delete a saved state for good (by its name)', c: true, a: { name: text(200) }, r: ['name'], ex: { name: 'Salt Keeper ch 12' } });
A('site.zoom', 'site:zoom', { t: 'Zoom an AI pane', c: true, aa: true, a: { site, factor: { type: 'number', minimum: 0.25, maximum: 3 } }, r: ['site', 'factor'], ex: { site: 'chatgpt', factor: 0.9 } });
A('transcript.clear', 'transcript:clear', { t: 'Clear the transcript', c: true });
A('transcript.toggle_pin', 'transcript:toggle-pin', { t: 'Pin / unpin a transcript message', c: true, aa: true, a: { id: { type: 'integer', minimum: 0 } }, r: ['id'], call: (a) => [a.id], ex: { id: 1 } });
A('state.get', 'state:get', { t: 'The whole app state (settings, transcript, log)', c: false });
A('ledger.trace_report', 'trace:report', { t: 'Relay Trace report (where every message went)', c: false, call: () => [{}] });
A('ledger.trace_save', 'trace:report', { t: 'Save the Relay Trace report to the logs folder', c: true, aa: true, call: () => [{ save: true }] });
A('ledger.trace_reset', 'trace:report', { t: 'Reset the Relay Trace', c: true, call: () => [{ reset: true }] });

// ---- 🎭 House Rules, sequences, prompts -----------------------------------------------------------------
A('houserule.start', 'houserule:start', { t: 'Start a House Rule (debate, brainstorm, roundtable …)', c: true, a: { mode: opt(40), topic: text(2000), rounds: { type: 'integer', minimum: 1, maximum: 50 } }, r: ['mode', 'topic'], ex: { mode: 'debate', topic: 'Is the lighthouse haunted?', rounds: 2 } });
A('houserule.stop', 'houserule:stop', { t: 'Stop the House Rule', c: true, aa: true });
A('houserule.pause', 'houserule:pause', { t: 'Pause the House Rule', c: true, aa: true });
A('houserule.resume', 'houserule:resume', { t: 'Resume the House Rule', c: true });
A('houserule.wrap_up', 'houserule:wrap-up-brainstorm', { t: 'Wrap up the brainstorm', c: true });
A('sequence.run', 'sequence:run', { t: 'Run a Prompt Sequence', c: true, a: { steps: { type: 'array', maxItems: 30, items: { type: 'object', required: ['target', 'text'], properties: { target: { type: 'string', enum: S.concat(['all']) }, text: text(4000) }, additionalProperties: false } } }, r: ['steps'], ex: { steps: [{ target: 'claude', text: 'Outline chapter 1' }] } });
A('sequence.stop', 'sequence:stop', { t: 'Stop the Prompt Sequence', c: true, aa: true });
A('sequence.open_editor', 'sequence:open', { t: 'Open the Prompt Sequence editor', c: true, aa: true });
A('prompts.save', 'prompts:save', { t: 'Save a prompt in the Prompt Library', c: true, a: { id: { type: 'integer', minimum: 0 }, name: text(200), text: text(8000) }, r: ['name', 'text'], ex: { name: 'Chapter check', text: 'Check this chapter for continuity.' } });
A('prompts.delete', 'prompts:delete', { t: 'Delete a prompt from the library', c: true, a: { id: { type: 'integer', minimum: 0 } }, r: ['id'], call: (a) => [a.id], ex: { id: 3 } });
A('prompts.send', 'prompts:send', { t: 'Send a library prompt to the AIs', c: true, a: { text: text(8000) }, r: ['text'], ex: { text: 'Hello all' } });
A('prompts.open_editor', 'prompts:open-editor', { t: 'Open the prompt editor', c: true, aa: true, a: { id: { type: 'integer', minimum: 0 } }, call: (a) => [a.id], ex: { id: 1 } });

// ---- 🧪 tests and checks ---------------------------------------------------------------------------------
A('selftest.run', 'selftest:run', { t: 'Self-test one AI pane', c: true, aa: true, a: { site }, r: ['site'], ex: { site: 'claude' } });
A('tuner.run', 'tuner:run', { t: 'Run the Tuner (whole relay test)', c: true });
A('brigade.run', 'brigade:run', { t: 'Run the relay check (Bucket Brigade)', c: true });
A('brigade.stop', 'brigade:stop', { t: 'Stop the relay check', c: true, aa: true });
A('featuretest.run', 'featuretest:run', { t: 'Run the Feature Test', c: true });
A('featuretest.stop', 'featuretest:stop', { t: 'Stop the Feature Test', c: true, aa: true });
A('featuretest.open_report', 'featuretest:open-report', { t: 'Open the Feature Test report', c: true, aa: true, a: { file: opt(1000) }, r: ['file'], ex: { file: 'feature-test.txt' } });
A('mediatest.run', 'mediatest:run', { t: '🩺 Test pictures & video: one press checks Forge, FramePack, a trailer, my picture/video tools and Akọwe\'s picture routes, and saves one report (quick = nothing is made, about 10 s; full = one tiny picture, clip and trailer)', c: true, a: { mode: { type: 'string', enum: ['quick', 'full'] }, chatgpt_picture: { type: 'boolean' }, unload: { type: 'boolean' } }, call: (a) => [{ mode: a.mode || 'quick', chatgptPicture: !!a.chatgpt_picture, unload: a.unload !== false }], ex: { mode: 'quick' } });
A('mediatest.stop', 'mediatest:stop', { t: 'Stop the pictures & video self-test', c: true, aa: true });
A('mediatest.status', 'mediatest:status', { t: 'The pictures & video self-test: running now, and the last report (every step ✅/⚠️/❌, the error and what to try)', c: false });
A('mediatest.copy', 'mediatest:copy', { t: 'Copy the last pictures & video self-test report to the clipboard', c: true, aa: true });
A('mediatest.open_report', 'mediatest:open-report', { t: 'Open the last pictures & video self-test report', c: true, aa: true });
A('butler.selfcheck', 'butler:selfcheck', { t: 'System Check (what the butler can do)', c: false });
A('butler.capability_test', 'butler:capability-test', { t: 'Test all capabilities (really runs them)', c: true });
A('butler.install_missing', 'butler:install-missing', { t: 'Install what is missing', c: true });
A('butler.send_intro', 'butler:send-intro', { t: 'Send the butler\'s introduction to the AIs', c: true, a: { targets: sites }, ex: { targets: ['claude'] } });

// ---- 🤵 the butler / manager ------------------------------------------------------------------------------
A('manager.start_task', 'manager:start-task', { t: 'Give the butler a managed task', c: true, a: { userRequest: text(6000), mode: { type: 'string', enum: ['auto', 'self', 'delegate'] } }, r: ['userRequest'], ex: { userRequest: 'Compare three openings for chapter 1', mode: 'delegate' } });
A('manager.pause', 'manager:pause', { t: 'Pause the butler\'s task', c: true, aa: true });
A('manager.resume', 'manager:resume', { t: 'Resume the butler\'s task', c: true });
A('manager.stop', 'manager:stop', { t: 'Stop the butler\'s task', c: true, aa: true });
A('manager.approve', 'manager:approve', { t: 'Approve the butler\'s waiting step', c: true });
A('manager.reject', 'manager:reject', { t: 'Reject the butler\'s waiting step', c: true, a: { reason: opt(400) }, ex: { reason: 'not now' } });
A('manager.configure', 'manager:configure-provider', { t: 'Change the butler\'s AI settings (never the key)', c: true, a: { provider: { type: 'string', enum: ['runpod-serverless', 'runpod-pod', 'openai-compatible'] }, endpoint: opt(400), model: opt(200), tier: { type: 'integer', minimum: 1, maximum: 4 }, timeoutMs: { type: 'integer', minimum: 1000, maximum: 600000 }, podId: opt(200), approvalMode: { type: 'boolean' }, maximumTurns: { type: 'integer', minimum: 1, maximum: 1000 }, costLimit: { type: 'number', minimum: 0 } }, ex: { model: 'qwen2.5:7b', tier: 2 } });
A('manager.test_connection', 'manager:test-connection', { t: 'Test the butler\'s AI connection', c: false });
A('manager.get_state', 'manager:get-state', { t: 'The butler\'s task state and log', c: false });
A('butler.chat', 'butler:chat', { t: 'Talk to the butler\'s model', c: false, a: { message: text(4000) }, r: ['message'], ex: { message: 'hello' } });
A('tools.list', 'tools:list', { t: 'The butler\'s tool list', c: false });
// 🧰 tool servers (MCP) the user added — reading and using their tools is mcp_tools / mcp_call; these are the list
// and Start / Stop / Remove (never "always allowed": starting one runs the program the user added)
A('mcp.servers', 'mcp:list', { t: 'The tool servers (MCP): each one\'s status (connected · N tools / the error) and tools', c: false });
A('mcp.start', 'mcp:start', { t: 'Start a tool server the user added (runs its program / connects to its address)', c: true, a: { id: text(60) }, r: ['id'], ex: { id: 'files' } });
A('mcp.stop', 'mcp:stop', { t: 'Stop a tool server', c: true, a: { id: text(60) }, r: ['id'], ex: { id: 'files' } });
A('mcp.remove', 'mcp:remove', { t: 'Remove a tool server from the list (its saved keys too)', c: true, a: { id: text(60) }, r: ['id'], ex: { id: 'files' } });
A('memory.summary', 'memory:summary', { t: 'What the butler remembers (summary)', c: false });
A('memory.search', 'memory:search', { t: 'Search the butler\'s memory', c: false, a: { query: text(400) }, r: ['query'], ex: { query: 'lighthouse' } });

// ---- 🗄 lockers, terminal, database, files ----------------------------------------------------------------
// f: 'lockers' — hidden from Alfred (his tool list, app_help, "Everything I can do") while the 📁 AI lockers are
// switched off, which is the default (lockers-switch.js; main.js calls setFeature('lockers', on)).
A('lockers.status', 'lockers:status', { f: 'lockers', t: 'AI lockers status', c: false });
A('lockers.list', 'lockers:list', { f: 'lockers', t: 'Files in an AI\'s locker', c: false, a: { site }, r: ['site'], ex: { site: 'claude' } });
A('lockers.read', 'lockers:read', { f: 'lockers', t: 'Read a file from an AI\'s locker', c: false, a: { site, rel: text(500) }, r: ['site', 'rel'], ex: { site: 'claude', rel: 'notes.txt' } });
A('lockers.attach', 'lockers:attach', { f: 'lockers', t: 'Attach a locker file to AIs\' chats', c: true, a: { site, rel: text(500), targets: sites }, r: ['site', 'rel', 'targets'], ex: { site: 'claude', rel: 'notes.txt', targets: ['gemini'] } });
A('lockers.open', 'lockers:open', { f: 'lockers', t: 'Open the lockers folder', c: true, aa: true });
A('terminal.state', 'terminal:state', { t: 'Command Prompt connection state', c: false });
A('terminal.start', 'terminal:start', { t: 'Start the Command Prompt connection', c: true });
A('terminal.stop', 'terminal:stop', { t: 'Stop / restart the Command Prompt connection', c: true, aa: true, a: { restart: { type: 'boolean' } }, ex: { restart: false } });
A('terminal.clear', 'terminal:clear', { t: 'Clear the terminal output', c: true, aa: true });
A('terminal.reject', 'terminal:reject', { t: 'Reject a command an AI asked to run', c: true, aa: true, a: { id: opt(80), reason: opt(300) }, r: ['id'], ex: { id: 'cmd-1', reason: 'no' } });
A('terminal.send_output', 'terminal:send-output', { t: 'Send the terminal output to AIs', c: true, a: { targets: sites }, r: ['targets'], ex: { targets: ['claude'] } });
A('db.status', 'db:status', { t: 'Shared database status', c: false });
A('db.recent_messages', 'db:recent-messages', { t: 'Recent messages from the database', c: false, a: { limit: { type: 'integer', minimum: 1, maximum: 200 } }, call: (a) => [a.limit || 20], ex: { limit: 5 } });
A('models.info', 'models:info', { t: 'Downloaded models (the "stuff and thing" folder): how many files each model folder has (checkpoints, LoRAs, VAEs, ControlNet, upscalers, detectors, FramePack…)', c: false });
A('models.open', 'models:open', { t: 'Open the models / content folder', c: true, aa: true, a: { category: opt(40) }, ex: { category: 'llm' } });
A('logs.extract_options', 'logs:extract-options', { t: 'Log extract choices (books, ranges)', c: false });
A('logs.extract_preview', 'logs:extract-preview', { t: 'Preview a log extract', c: false, a: { scope: { type: 'string', enum: ['book', 'time', 'everything'] }, bookId: opt(80), preset: opt(20) }, ex: { scope: 'time', preset: 'day' } });
A('logs.download_all', 'logs:download-all', { t: 'Gather all logs into one folder', c: true, aa: true });
A('logs.tags', 'logs:tags', { t: 'Activity log categories', c: false });
A('feed.history', 'feed:history', { t: 'AI feed history', c: false });
A('feed.open', 'feed:open', { t: 'Open the AI Feed window', c: true, aa: true });

// ---- ⚙ setup, models, voice, image/video settings, endpoints, GPU ------------------------------------------
A('setup.list', 'setup:list', { t: 'What can be installed', c: false });
A('setup.detect', 'setup:detect', { t: 'Detect what is installed', c: false });
A('setup.install', 'setup:install', { t: 'Install a component (fixed list: Open Interpreter, voice, a local model …)', c: true, a: { target: opt(60), model: opt(120) }, r: ['target'], ex: { target: 'open-interpreter' } });
A('setup.auto', 'setup:auto', { t: 'Install everything recommended', c: true, a: { model: opt(120) }, ex: {} });
A('wizard.open', 'wizard:open', { t: 'Open the Setup Wizard (local AI, installs). Pictures and videos are set up in the 🎨 Images / 🎬 Video tabs — use wizard.open_app_tab or ui.show_tab', c: true, aa: true, a: { tab: { type: 'string', enum: ['localai', 'advanced'] } }, ex: { tab: 'advanced' } });
A('wizard.open_app_tab', 'wizard:open-app-tab', { t: 'Close the Setup Wizard and show a main-window tab (🎨 Images, 🎬 Video, 📖 Akọwe, 🤖 AutoInjector)', c: false, a: { tab: { type: 'string', enum: ['main', 'akowe', 'images', 'video'] } }, r: ['tab'], ex: { tab: 'images' } });
A('wizard.catalog', 'wizard:catalog', { t: 'Setup Wizard catalog', c: false });
A('ollama.detect', 'ollama:detect', { t: 'Is Ollama installed?', c: false });
A('ollama.list', 'ollama:list', { t: 'Local models installed in Ollama', c: false, a: { endpoint: opt(300) }, call: (a) => [a.endpoint || undefined] });
A('ollama.recommended', 'ollama:recommended', { t: 'Recommended local models for a graphics card', c: false, a: { vramGB: { type: 'number', minimum: 0, maximum: 200 }, uncensored: { type: 'boolean' } }, ex: { vramGB: 8 } });
A('ollama.pull', 'ollama:pull', { t: 'Download a local model (ollama pull)', c: true, a: { model: text(120) }, r: ['model'], call: (a) => [a.model], ex: { model: 'qwen2.5:7b' } });
A('ollama.managed_status', 'ollama:managed-status', { t: 'The app\'s own Ollama', c: false });
A('ollama.migrate', 'ollama:migrate', { t: 'Move downloaded models into "stuff and thing"', c: true });
// ---- 🎩 his own AI: one-button setup, the check, the model finder (llm-setup.js / model-catalog.js) ---------
A('llm.status', 'llm:status', { t: 'His AI: Ollama, the server, installed models, the model he uses', c: false });
A('llm.hardware', 'llm:hardware', { t: 'This PC\'s graphics card and memory (what models fit)', c: false, a: { fresh: { type: 'boolean' } } });
A('llm.check', 'llm:check', { t: 'Check everything for his AI (installed, running, model answers, tools, fit)', c: false, a: { quick: { type: 'boolean' } } });
A('llm.fix', 'llm:fix', { t: 'Fix one problem the check found', c: true, a: { action: { type: 'string', enum: ['install', 'start', 'stop', 'use', 'butler-use', 'download-recommended', 'setup'] }, model: opt(200) }, r: ['action'], ex: { action: 'start' } });
A('llm.setup_all', 'llm:setup-all', { t: 'Set up his AI with one button (install Ollama, start it, download the best model that fits, use it, check)', c: true, a: { uncensored: { type: 'boolean' } }, ex: { uncensored: false } });
A('llm.start_alfred', 'llm:start-alfred', { t: 'Start his AI with what is already downloaded (no download): Ollama, the model, loaded', c: true, aa: true });
A('llm.scan', 'llm:scan', { t: 'Find what is already installed: Ollama, model folders, models, .gguf files from other apps', c: false });
A('llm.use_store', 'llm:use-store', { t: 'Use an Ollama model folder that already has models (no download)', c: true, a: { dir: text(1000) }, r: ['dir'], ex: { dir: '/home/me/.ollama/models' } });
A('llm.import_gguf', 'llm:import-gguf', { t: 'Add a .gguf model file another app downloaded into Ollama (no download)', c: true, a: { file: text(1000), name: opt(60) }, r: ['file'], ex: { file: '/home/me/Downloads/model.gguf', name: 'my-model' } });
A('folders.map', 'folders:map', { t: 'Where everything is kept (one tidy list: "stuff and thing", ComfyUI, models, settings…)', c: false });
A('folders.open', 'folders:open', { t: 'Open one of the folders in the "where everything is" list', c: true, aa: true, a: { path: text(1000) }, r: ['path'], ex: { path: '/home/me/AutoInjector/stuff and thing' } });
A('folders.move_comfy', 'folders:move-comfy', { t: 'Move an older ComfyUI (and its models) into "stuff and thing" (the app restarts)', c: true });
A('content.roots', 'content:roots', { t: 'Where your downloads are kept ("stuff and thing"), and earlier AutoInjector folders that also have downloads', c: false, a: { fresh: { type: 'boolean' } } });
A('content.use_root', 'content:use-root', { t: 'Keep downloads in another AutoInjector folder (the app restarts)', c: true, a: { root: text(1000) }, r: ['root'], ex: { root: '/home/me/Documents/git/AutoInjector' } });
A('llm.install_ollama', 'llm:install-ollama', { t: 'Install Ollama', c: true });
A('llm.start', 'llm:start', { t: 'Start Ollama', c: true, aa: true });
A('llm.stop', 'llm:stop', { t: 'Stop the app\'s Ollama', c: true, aa: true });
A('llm.search', 'llm:search', { t: 'Find models on the Ollama library and Hugging Face, rated for this PC', c: false, a: { query: opt(200), sources: { type: 'array', maxItems: 2, items: { type: 'string', enum: ['ollama', 'hf'] } }, uncensored: { type: 'boolean' }, toolsOnly: { type: 'boolean' } }, call: (a) => [a.query || '', { sources: a.sources, uncensored: !!a.uncensored, toolsOnly: !!a.toolsOnly }], ex: { query: 'qwen', uncensored: true } });
A('llm.uncensored', 'llm:uncensored', { t: 'Find uncensored models (Ollama library + Hugging Face: abliterated, Dolphin, Hermes…), each rated for this PC with the size that fits and a tool-use hint', c: false, a: { sources: { type: 'array', maxItems: 2, items: { type: 'string', enum: ['ollama', 'hf'] } } }, ex: {} });
A('llm.write_test', 'llm:write-test', { t: '🧪 What will it write? Run six short fiction probes on a model on this PC and score what it writes, softens or refuses', c: true, a: { name: text(300) }, r: ['name'], ex: { name: 'dolphin3:8b' } });
A('llm.write_tests', 'llm:write-tests', { t: 'The saved 🧪 "What will it write?" results (per model)', c: false, a: { name: opt(300) }, ex: {} });
A('llm.curated', 'llm:curated', { t: 'Recommended models for this PC (works offline)', c: false, a: { uncensored: { type: 'boolean' } }, ex: { uncensored: true } });
A('llm.hf_files', 'llm:hf-files', { t: 'The sizes (quantizations) of a Hugging Face model and which fit', c: false, a: { repo: text(300) }, r: ['repo'], call: (a) => [a.repo], ex: { repo: 'bartowski/Qwen2.5-7B-Instruct-GGUF' } });
A('llm.pull', 'llm:pull', { t: 'Download a model (only ones that fit this PC)', c: true, a: { pullName: text(300), sizeBytes: { type: 'number', minimum: 0 } }, r: ['pullName'], call: (a) => [a.pullName, { sizeBytes: a.sizeBytes }], ex: { pullName: 'qwen2.5:7b' } });
A('llm.cancel', 'llm:cancel', { t: 'Stop the download / install', c: true, aa: true });
A('llm.remove', 'llm:remove', { t: 'Delete a downloaded model', c: true, a: { name: text(300) }, r: ['name'], call: (a) => [a.name], ex: { name: 'llama3.2:1b' } });
A('llm.use', 'llm:use', { t: 'Make a model his AI (and the Butler\'s)', c: true, a: { name: text(300), alsoButler: { type: 'boolean' } }, r: ['name'], ex: { name: 'qwen2.5:7b' } });
A('voice.status', 'voice:status', { t: 'Voice status', c: false });
A('voice.check', 'voice:check', { t: 'Check the voice service', c: false });
A('voice.configure', 'voice:configure', { t: 'Change voice settings', c: true, a: { settings: pass }, r: ['settings'], call: (a) => [a.settings], ex: { settings: { enabled: true } } });
A('voice.speak', 'voice:speak', { t: 'Say something out loud', c: true, aa: true, a: { text: text(2000), who: opt(40) }, r: ['text'], ex: { text: 'Good evening.' } });
A('voice.redownload', 'voice:redownload', { t: 'Re-download the voice file (when it is damaged or incomplete)', c: true, ex: {} });
A('voice.replies', 'voice:replies', { t: "One AI's replies, numbered, with their first words (what the 🔊 ◀ ▶ buttons step through)", c: false, a: { site: { type: 'string', enum: ['chatgpt', 'claude', 'gemini'] } }, r: ['site'], ex: { site: 'claude' } });
A('voice.reply_text', 'voice:reply-text', { t: 'The full text of one reply, by its id from voice.replies', c: false, a: { id: { type: 'integer', minimum: 1 } }, r: ['id'], ex: { id: 1 } });
A('voice.piper_voices', 'voice:piper-voices', { t: 'The piper voices on this PC and which speaker uses which by default', c: false });
A('voice.catalog', 'voice:catalog', { t: 'The recommended free read-aloud voices (downloaded or not, size) and whether the best-quality Kokoro voice is installed', c: false });
A('voice.download', 'voice:download', { t: 'Download one recommended free voice (by its id from voice.catalog) into models/voice', c: true, a: { id: text(80) }, r: ['id'], ex: { id: 'en_US-ryan-high' } });
A('voice.download_cancel', 'voice:download-cancel', { t: 'Stop a voice download (it carries on later from where it stopped)', c: true, aa: true, a: { id: text(80) }, r: ['id'], ex: { id: 'en_US-ryan-high' } });
A('voice.install_best', 'voice:kokoro-install', { t: 'Install the optional best-quality voice (Kokoro, about 350 MB)', c: true, ex: {} });
A('voice.listen', 'voice:listen', { t: 'Listen with the microphone', c: true, a: { seconds: { type: 'integer', minimum: 1, maximum: 60 } }, ex: { seconds: 5 } });
A('image.status', 'image:status', { t: 'Image generator settings', c: false });
A('image.configure', 'image:configure', { t: 'Change image generator settings', c: true, a: { settings: pass }, r: ['settings'], call: (a) => [a.settings], ex: { settings: { steps: 25 } } });
A('video.configure', 'video:configure', { t: 'Change video generator settings', c: true, a: { settings: pass }, r: ['settings'], call: (a) => [a.settings], ex: { settings: { frames: 24 } } });
A('endpoints.presets', 'endpoints:presets', { t: 'Known addresses for image/video servers', c: false, a: { kind: { type: 'string', enum: ['image', 'video'] } }, ex: { kind: 'image' } });
A('endpoints.detect', 'endpoints:detect', { t: 'Find a running image/video server', c: false, a: { kind: { type: 'string', enum: ['image', 'video'] } }, ex: { kind: 'image' } });
A('endpoints.test', 'endpoints:test', { t: 'Test an address', c: false, a: { url: text(400) }, r: ['url'], ex: { url: 'http://127.0.0.1:7860' } });
A('gpu.info', 'gpu:info', { t: 'Graphics card use', c: false });

// ---- 🔧 self-repair, picker ---------------------------------------------------------------------------------
A('selfrepair.status', 'selfrepair:status', { t: 'Self-repair state of the AIs', c: false });
A('selfrepair.teach_start', 'selfrepair:teach-start', { t: 'Start the number teach for an AI', c: true, a: { site }, r: ['site'], ex: { site: 'gemini' } });
A('selfrepair.teach_cancel', 'selfrepair:teach-cancel', { t: 'Cancel the number teach', c: true, aa: true, a: { site }, r: ['site'], ex: { site: 'gemini' } });
A('selfrepair.reload', 'selfrepair:reload', { t: 'Reload an AI pane and re-check it', c: true, aa: true, a: { site }, r: ['site'], ex: { site: 'gemini' } });
A('selfrepair.forget_learned', 'selfrepair:forget-learned', { t: 'Forget what self-repair learned about an AI page', c: true, a: { site }, r: ['site'], ex: { site: 'gemini' } });
A('selfrepair.settings', 'selfrepair:settings', { t: 'Check-in settings (every N minutes, at start, ask the AI to carry on after a check-in)', c: true, aa: true, a: { intervalMin: { type: 'integer', minimum: 0, maximum: 1440 }, startup: { type: 'boolean' }, carryOn: { type: 'boolean' } }, ex: { intervalMin: 30 } });
A('attention.settings', 'attention:settings', { t: 'Desktop notifications when a book needs you (on/off, with a sound)', c: true, aa: true, a: { notify: { type: 'boolean' }, sound: { type: 'boolean' } }, ex: { sound: false } });
A('attention.test', 'attention:test', { t: 'Show a test desktop notification', c: true, aa: true });
A('akowe.fresh_chat_settings', 'akowe:fresh-chat-settings', { t: 'How often Akọwe gets a fresh chat in each AI (every N requests / about N characters; 0 = never by that)', c: true, aa: true, a: { everyRequests: { type: 'integer', minimum: 0, maximum: 500 }, everyChars: { type: 'integer', minimum: 0, maximum: 50000000 } }, ex: { everyRequests: 15 } });
A('picker.status', 'picker:status', { t: '🎯 picker state for an AI', c: false, a: { site }, r: ['site'], ex: { site: 'claude' } });
A('picker.start', 'picker:start', { t: '🎯 Start pointing at a part of an AI page (you point)', c: true, a: { site, role: { type: 'string', enum: ['input', 'send', 'assistant'] } }, r: ['site', 'role'], ex: { site: 'claude', role: 'input' } });
A('picker.cancel', 'picker:cancel', { t: '🎯 Cancel pointing', c: true, aa: true, a: { site }, r: ['site'], ex: { site: 'claude' } });
A('picker.save', 'picker:save', { t: '🎯 Save what you pointed at', c: true, a: { site, role: { type: 'string', enum: ['input', 'send', 'assistant'] } }, r: ['site', 'role'], ex: { site: 'claude', role: 'input' } });
A('picker.clear', 'picker:clear', { t: '🎯 Clear a saved part', c: true, a: { site, role: { type: 'string', enum: ['input', 'send', 'assistant'] } }, r: ['site', 'role'], ex: { site: 'claude', role: 'input' } });
A('picker.test', 'picker:test', { t: '🎯 Test the saved parts', c: true, aa: true, a: { site }, r: ['site'], ex: { site: 'claude' } });
A('picker.force', 'picker:force', { t: '🎯 "Use it anyway": take the reply pick that looked like your own message', c: true, a: { site, role: { type: 'string', enum: ['assistant'] } }, r: ['site'], ex: { site: 'claude', role: 'assistant' } });
A('picker.forget_all', 'picker:forget-all', { t: '↺ Forget everything taught (🎯 / 🔢) and learned for an AI — back to the built-in reader', c: true, a: { site }, r: ['site'], ex: { site: 'claude' } });
A('picker.undo_retire', 'picker:undo-retire', { t: '↺ Undo: bring back a saved part AutoInjector forgot as out of date (the built-in one worked)', c: true, a: { site, role: { type: 'string', enum: ['input', 'send', 'assistant', 'user', 'image'] } }, r: ['site'], ex: { site: 'chatgpt', role: 'send' } });
A('picker.page_structure', 'picker:page-structure', { t: '📋 Copy how an AI page is built (tags and counts only, no message text) to the clipboard', c: true, aa: true, a: { site }, r: ['site'], ex: { site: 'claude' } });
A('selector.clear', 'selector:clear', { t: 'Clear a hand-picked selector', c: true, a: { site, role: opt(20) }, r: ['site', 'role'], ex: { site: 'claude', role: 'input' } });

// ---- 📖 Akọwe connection / server / view -------------------------------------------------------------------
A('akowe.status', 'akowe:status', { t: 'Akọwe bridge / connection status', c: false, call: () => [{ panelOpen: false }] });
A('akowe.diagnostics', 'akowe:diagnostics', { t: 'Akọwe diagnostics (safe text)', c: false, call: () => [{}] });
A('akowe.copy_diagnostics', 'akowe:copy-diagnostics', { t: 'Copy Akọwe diagnostics to the clipboard', c: true, aa: true, call: () => [{}] });
A('akowe.set_bridge', 'akowe:set-enabled', { t: 'Turn the Akọwe bridge on/off', c: true, a: { enabled: { type: 'boolean' } }, r: ['enabled'], ex: { enabled: true } });
A('akowe.connect', 'akowe:connect', { t: '🔗 Connect Akọwe', c: true, aa: true });
A('akowe.start_app', 'akowe:start-app', { t: 'Start Akọwe', c: true, aa: true });
A('akowe.linktest_run', 'akowe:linktest-run', { t: 'Run the Akọwe link test', c: true });
A('akowe.linktest_stop', 'akowe:linktest-stop', { t: 'Stop the Akọwe link test', c: true, aa: true });
A('akowe.linktest_report', 'akowe:linktest-open-report', { t: 'Open the Akọwe link-test report', c: true, aa: true, a: { file: opt(1000) }, r: ['file'], ex: { file: 'akowe-link-test.txt' } });
A('akowe_server.status', 'akowe-server:status', { t: 'Akọwe server status', c: false });
A('akowe_server.retry', 'akowe-server:retry', { t: 'Start / restart Akọwe\'s server', c: true, aa: true });
A('akowe_server.autostart', 'akowe-server:set-autostart', { t: 'Start Akọwe with AutoInjector on/off', c: true, a: { on: { type: 'boolean' } }, r: ['on'], ex: { on: true } });
A('akowe_server.open_log', 'akowe-server:open-log', { t: 'Open Akọwe\'s server log', c: true, aa: true });
A('akowe_server.get_python', 'akowe-server:get-python', { t: 'Open the Python download page', c: true, aa: true });
A('akowe_view.reload', 'akowe-view:reload', { t: 'Reload the Akọwe tab', c: true, aa: true });
A('akowe_view.pop_out', 'akowe-view:pop-out', { t: 'Pop Akọwe out into its own window', c: true, aa: true });
A('akowe_view.dock', 'akowe-view:dock', { t: 'Bring Akọwe back into the tab', c: true, aa: true });

// ---- 🎨 Images tab extras (the main generate/library calls go through sd_call / sd-api) ---------------------
A('sd.lists', 'sd:lists', { t: 'Checkpoints, samplers, VAEs, LoRAs the SD app lists', c: false });
A('sd.model_check', 'sd:model-check', { t: 'Has the SD app a picture model loaded? (if not: where your models are and how to point it there)', c: false });
A('sd.restart_with_models', 'sd:restart-with-models', { t: 'Restart Forge with my models ("stuff and thing" model folders, or --ckpt-dir the folder they are in)', c: true });
A('sd.settings', 'sd:settings', { t: 'Change the Images tab defaults (size, steps, sampler, checkpoint …)', c: true, a: { patch: pass }, r: ['patch'], ex: { patch: { steps: 30 } } });
A('sd.record', 'sd:record', { t: 'The settings a picture was made with', c: false, a: { path: text(1000) }, r: ['path'], ex: { path: '/out/images/sd-1.png' } });
A('sd.open_images_folder', 'sd:open-images-folder', { t: 'Open the images folder', c: true, aa: true });
A('sd.open_workflows_folder', 'sd:open-workflows-folder', { t: 'Open the ComfyUI workflows folder ("stuff and thing"/workflows)', c: true, aa: true });
A('sd.comfy_use_stuff', 'sd:comfy-use-stuff', { t: 'Let ComfyUI (AutoInjector\'s own and Stability Matrix\'s) use the models in "stuff and thing" (adds an autoinjector_stuff section to its extra_model_paths.yaml, keeps the rest)', c: true, a: { id: opt(200) }, ex: {} });
A('sd.open_ui', 'sd:open-ui', { t: 'Open the Stable Diffusion app\'s own page', c: true, aa: true });
A('sd.show_file', 'sd:show-file', { t: 'Show a picture in its folder', c: true, aa: true, a: { path: text(1000) }, r: ['path'], ex: { path: '/out/images/sd-1.png' } });
A('sd.open_log', 'sd:open-log', { t: 'Open the Stable Diffusion log', c: true, aa: true });
A('sd.set_autostart', 'sd:set-autostart', { t: 'Start Stable Diffusion with AutoInjector on/off', c: true, a: { on: { type: 'boolean' } }, r: ['on'], ex: { on: false } });
A('sd.open_install_folder', 'sd:open-install-folder', { t: 'Open the Stable Diffusion install folder', c: true, aa: true });
A('sd.start_cpu', 'sd:start-cpu', { t: 'Start ComfyUI on the processor (slow, but works on any PC) — when it crashes on the graphics card', c: true, a: { id: opt(300) }, ex: { id: 'portable:comfyui' } });
A('sd.use_other_build', 'sd:use-other-build', { t: 'Use the other ComfyUI build (switches to, or downloads, the other portable build for this graphics card, then starts it)', c: true });
// 🧩 Add-ons (PR #126): Alfred lists them and installs one from the curated list (never a pasted link — that asks the user).
A('sd.addons', 'sd:addons', { t: 'Add-ons (extensions) in the SD app: what is installed, and the useful ones (ADetailer, Regional Prompter, …) with their state', c: false });
A('sd.addons_install', 'sd:addons-install', { t: 'Install an add-on from the curated list into the SD app (files only; restart the app afterwards)', c: true, a: { id: { type: 'string', enum: ['adetailer', 'controlnet', 'regional-prompter', 'dynamic-prompts', 'tiled-diffusion', 'ultimate-upscale', 'comfyui-manager', 'impact-pack', 'controlnet-aux'] } }, r: ['id'], ex: { id: 'adetailer' } });
A('sd.addons_restart', 'sd:addons-restart', { t: 'Restart the SD app AutoInjector started, so new add-ons load', c: true });
A('sd.addons_open_page', 'sd:addons-open-page', { t: 'Open the SD app\'s own Extensions page in a window', c: true, aa: true });
A('sdlib.update', 'sdlib:update', { t: 'Edit a library entry (tags, ★, notes, base, weight, triggers)', c: true, a: { id: text(300), patch: pass }, r: ['id', 'patch'], ex: { id: 'lora:odile_face', patch: { favorite: true } } });
A('sdlib.folders', 'sdlib:folders', { t: 'Library model folders', c: false });
A('sdlib.add_folder', 'sdlib:add-folder', { t: 'Add a models folder to the library', c: true, a: { path: text(1000), kind: { type: 'string', enum: ['checkpoint', 'lora', 'vae', 'embedding', 'auto'] } }, r: ['path'], ex: { path: 'C:/StabilityMatrix/Data/Models' } });
A('sdlib.remove_folder', 'sdlib:remove-folder', { t: 'Remove a models folder from the library', c: true, a: { path: text(1000) }, r: ['path'], ex: { path: 'C:/old/Models' } });
A('sdlib.collection', 'sdlib:collection', { t: 'Add / rename / delete a library collection', c: true, a: { op: { type: 'string', enum: ['add', 'rename', 'delete'] }, name: text(120), to: opt(120) }, r: ['op', 'name'], ex: { op: 'add', name: 'Faces' } });
A('sdlib.save_lock', 'sdlib:save-lock', { t: 'Save a character lock', c: true, a: { lock: { type: 'object', required: ['character'], properties: { id: opt(80), character: text(120), book: opt(200), loras: { type: 'array', maxItems: 8, items: { type: 'object', required: ['name'], properties: { name: text(200), weight: { type: 'number' } }, additionalProperties: false } }, triggerWords: { type: 'array', maxItems: 30, items: { type: 'string', maxLength: 80 } }, prompt: opt(2000), negative: opt(2000), checkpoint: opt(200), seed: { type: 'integer' }, width: { type: 'integer', minimum: 64, maximum: 4096 }, height: { type: 'integer', minimum: 64, maximum: 4096 }, notes: opt(2000) }, additionalProperties: false } }, r: ['lock'], ex: { lock: { character: 'Odile', loras: [{ name: 'odile_face', weight: 0.8 }], prompt: 'red hair' } } });
A('sdlib.delete_lock', 'sdlib:delete-lock', { t: 'Delete a character lock', c: true, a: { id: text(80) }, r: ['id'], ex: { id: 'lock-1' } });
// ---- 🎬 Video tab extras (generate / animate / models / install go through video_call / video-api) ------------
A('video.open_folder', 'video:open-folder', { t: 'Open the videos folder', c: true, aa: true });
A('video.show_file', 'video:show-file', { t: 'Show a video in its folder', c: true, aa: true, a: { path: text(1000) }, r: ['path'], ex: { path: '/out/videos/video-1.mp4' } });
A('sdlib.check', 'sdlib:check', { t: 'Check LoRAs fit a checkpoint', c: false, a: { loras: { type: 'array', maxItems: 8, items: { type: 'object', required: ['name'], properties: { name: text(200), weight: { type: 'number' } }, additionalProperties: false } }, checkpoint: opt(200) }, ex: { loras: [{ name: 'odile_face' }], checkpoint: 'dreamshaper_8' } });

// ---- 📺 YouTube: channels, episodes, the review queue, the schedule, the connection (yt-*.js; channels in main.js)
// Every channel gets ONE object. Read-only ones run directly; anything that makes, changes, schedules or connects
// asks first (never "always allowed" for approve / schedule / connect: those publish to the user's channel).
const ytId = { type: 'string', minLength: 1, maxLength: 120 };
const ytStep = { type: 'string', enum: ['next', 'idea', 'script', 'voice', 'visuals', 'assemble', 'thumbnail', 'metadata', 'upload'] };
const ytWhen = { type: 'string', minLength: 10, maxLength: 40, description: 'ISO date-time, e.g. 2026-12-07T17:00:00+01:00' };
const ytOne = (a) => [a || {}];
// an episode's own controls: the id under both names (yt-main.js reads `id`; the brief's episode_id is kept too)
const ytEp = (extra) => (a) => [Object.assign({ id: a.episode_id }, a, extra || {})];
A('yt.status', 'yt:status', { t: '📺 YouTube: is it connected (which channel), today\'s upload allowance (quota) left and when it resets, the scheduler, what is uploading / waiting', c: false, call: ytOne });
A('yt.channels', 'yt:channels', { t: '📺 The YouTube channels set up in the 📺 tab and their profiles (niche, format, voice, style, cadence, approval mode)', c: false, call: ytOne });
A('yt.episodes', 'yt:episodes', { t: '📺 The episodes of a channel (or all): topic, title, step / state, publish time, YouTube link, errors', c: false, a: { channel_id: opt(120), state: opt(40), limit: { type: 'integer', minimum: 1, maximum: 200 } }, call: ytOne, ex: { channel_id: 'ch-1', state: 'review' } });
A('yt.review', 'yt:review', { t: '📺 The review queue: episodes waiting for the user to check (video, thumbnail, title, description, tags)', c: false, a: { channel_id: opt(120) }, call: ytOne, ex: { channel_id: 'ch-1' } });
A('yt.week', 'yt:schedule', { t: '📺 What\'s coming: the publishing calendar for the next days (no episode_id = read only)', c: false, a: { channel_id: opt(120), days: { type: 'integer', minimum: 1, maximum: 60 }, from: ytWhen }, call: (a) => [Object.assign({ days: (a && a.days) || 7 }, a && a.channel_id ? { channel_id: a.channel_id } : {}, a && a.from ? { from: a.from } : {})], ex: { days: 7 } });
A('yt.channel_save', 'yt:channel-save', { t: '📺 Create or edit a YouTube channel profile: name, niche, topics, audience, tone, format (shorts / long), length, language, voice, picture style, music, cadence (days + time), approval mode (review = "Show me first", auto = "Publish for me"), made for kids, playlist. id = edit that channel', c: true, a: { id: opt(120), name: opt(120), settings: pass }, call: (a) => [Object.assign({}, (a && a.settings) || {}, a && a.id ? { id: a.id } : {}, a && a.name ? { name: a.name } : {})], ex: { name: 'Ocean Facts', settings: { niche: 'ocean animals', format: 'shorts', cadence: { days: ['mon', 'wed', 'fri'], time: '17:00' }, approval: 'review' } } });
A('yt.plan', 'yt:schedule', { t: '📺 Plan the next episodes of a channel ahead of its cadence (fresh topics, no repeats; the scheduler makes them when the PC is idle)', c: true, aa: true, a: { channel_id: opt(120) }, call: (a) => [Object.assign({ action: 'plan' }, a && a.channel_id ? { channel_id: a.channel_id } : {})], ex: { channel_id: 'ch-1' } });
A('yt.make', 'yt:episode-make', { t: '📺 Make an episode now (script → voice → pictures → video → thumbnail → title/description), it then waits in the review queue. topic optional (else a fresh one)', c: true, a: { channel_id: ytId, topic: opt(300) }, r: ['channel_id'], call: ytOne, ex: { channel_id: 'ch-1', topic: 'Why octopuses have three hearts' } });
A('yt.step', 'yt:episode-step', { t: '📺 Run (or re-run) one step of an episode: idea, script, voice, visuals, assemble, thumbnail, metadata, upload (next = carry on to the review)', c: true, a: { episode_id: ytId, step: ytStep }, r: ['episode_id', 'step'], call: ytEp(), ex: { episode_id: 'ep-1', step: 'thumbnail' } });
A('yt.approve', 'yt:approve', { t: '📺 Approve an episode from the review queue: it is uploaded (private) and YouTube publishes it at its time (publish_at = a different time). Only after the user said so', c: true, a: { episode_id: ytId, publish_at: ytWhen, meta: { type: 'object', 'x-passthrough': true, description: 'changes to save first: title, description, tags, category, madeForKids, syntheticMedia, playlist' }, thumbnail: { type: 'integer', minimum: 0, maximum: 9 } }, r: ['episode_id'], call: ytEp({ by: 'alfred' }), ex: { episode_id: 'ep-1' } });
A('yt.drop', 'yt:episode-step', { t: '📺 Drop an episode (✖ — it is not made or uploaded; its topic is not used again)', c: true, a: { episode_id: ytId }, r: ['episode_id'], call: ytEp({ step: 'drop' }), ex: { episode_id: 'ep-1' } });
A('yt.remake', 'yt:remake', { t: '📺 Remake a part of an episode (script, voice, visuals, video, thumbnail, metadata) with an optional note on what to change; it comes back to the review queue', c: true, a: { episode_id: ytId, part: { type: 'string', enum: ['script', 'voice', 'visuals', 'video', 'thumbnail', 'metadata'] }, note: opt(1000), scene: { type: 'integer', minimum: 0, maximum: 200, description: 'with part visuals: only this scene\'s picture (0 = the first)' } }, r: ['episode_id', 'part'], call: ytEp(), ex: { episode_id: 'ep-1', part: 'thumbnail', note: 'bigger title text' } });
A('yt.schedule', 'yt:episode-step', { t: '📺 Set (or change) when an episode is published', c: true, a: { episode_id: ytId, publish_at: ytWhen }, r: ['episode_id', 'publish_at'], call: ytEp({ step: 'edit' }), ex: { episode_id: 'ep-1', publish_at: '2026-12-07T17:00:00Z' } });
A('yt.connect', 'yt:connect', { t: '📺 Connect YouTube: opens Google\'s sign-in page in the browser for the user to sign in (uses the OAuth client the user pasted in the 📺 tab — never asks for it)', c: true, call: ytOne });
A('yt.disconnect', 'yt:disconnect', { t: '📺 Disconnect YouTube (the sign-in is revoked; finished episodes are then saved for a manual upload)', c: true, call: ytOne });
// 📈 Insight (yt-insight.js): the channel's own numbers → lessons, A/B tests, topic research, the trend radar, the
// health dashboard. Look-ups run directly (reading the numbers costs no upload allowance); anything that changes a
// live video, spends search allowance, uses an AI pane or makes an episode asks first.
const ytCh = (a) => [Object.assign({}, a || {})];
A('yt.insight', 'yt:insight', { t: '📈 What a channel\'s own YouTube numbers teach (lessons with the numbers behind them: length, hook / where viewers leave, titles, publish time, best and weakest topics), each video\'s views / % watched, A/B tests, research notes and the trend radar. Explain the lessons in plain words', c: false, a: { channel_id: opt(120) }, call: ytCh, ex: { channel_id: 'ch-1' } });
A('yt.insight_refresh', 'yt:insight-refresh', { t: '📈 Get the latest numbers from YouTube Analytics now (views, watch time, % watched, retention) and work out the lessons again — needs YouTube connected', c: false, a: { channel_id: opt(120) }, call: ytCh, ex: { channel_id: 'ch-1' } });
A('yt.dashboard', 'yt:dashboard', { t: '📈 The channel health dashboard: subscribers, last 28 days (views, watch time, % watched, subscribers), each channel\'s health (good / watch / act) with alerts (failed, waiting for review, empty slots, not connected…), next slot, last upload, top videos, lessons, A/B tests, timely ideas, quota', c: false, a: { channel_id: opt(120) }, call: ytCh, ex: { channel_id: 'ch-1' } });
A('yt.trends', 'yt:trends', { t: '📈 The trend radar of a channel: timely episode ideas found (topic, why now, until when, source)', c: false, a: { channel_id: opt(120) }, call: ytCh, ex: { channel_id: 'ch-1' } });
A('yt.insight_settings', 'yt:insight-settings', { t: '📈 Change a channel\'s Insight settings: learn {enabled, feed_scripts, auto_length, refresh_hours}, ab {enabled, auto, kind: thumbnail|title|both, window_hours}, research {enabled, source: ai|api|both, api_per_day}, trends {enabled, source, every_hours, region, propose}, dashboard {days}', c: true, a: { channel_id: ytId, settings: pass }, r: ['channel_id', 'settings'], call: ytCh, ex: { channel_id: 'ch-1', settings: { research: { source: 'both' } } } });
A('yt.ab_test', 'yt:abtest', { t: '📈 Start or stop a thumbnail / title A/B test on a PUBLISHED video (it switches the live video between two versions every few hours for 2 days, then keeps the one with more views per hour — an honest proxy: YouTube gives apps no click-through rate). title_b = the second title (else an AI writes one). Only after the user said so', c: true, a: { episode_id: ytId, action: { type: 'string', enum: ['start', 'stop'] }, kind: { type: 'string', enum: ['thumbnail', 'title', 'both'] }, title_b: opt(100) }, r: ['episode_id'], call: ytEp({ by: 'alfred' }), ex: { episode_id: 'ep-1', action: 'start', kind: 'thumbnail' } });
A('yt.research', 'yt:research', { t: '📈 Research an episode\'s topic now (an AI pane that browses: facts with sources, fresh angles, what viewers ask, myths to avoid; source api/both also looks at popular YouTube videos — 100 units a search); the notes go into its script', c: true, a: { episode_id: ytId, source: { type: 'string', enum: ['ai', 'api', 'both'] } }, r: ['episode_id'], call: ytEp(), ex: { episode_id: 'ep-1', source: 'ai' } });
A('yt.trends_scan', 'yt:trends-scan', { t: '📈 Look for timely episode ideas for a channel now (news / events / what is popular this week in its niche)', c: true, a: { channel_id: ytId, source: { type: 'string', enum: ['ai', 'api', 'both'] } }, r: ['channel_id'], call: ytCh, ex: { channel_id: 'ch-1' } });
A('yt.trend_use', 'yt:trend-use', { t: '📈 Make an episode from a timely idea on the radar (action make — only after the user said yes) or dismiss it', c: true, a: { channel_id: ytId, key: text(80), action: { type: 'string', enum: ['make', 'dismiss'] }, topic: opt(300), publish_at: ytWhen }, r: ['channel_id', 'key', 'action'], call: ytCh, ex: { channel_id: 'ch-1', key: 'tr-abc-0', action: 'make' } });
// 📺 the content features (yt-content.js): 🔎 facts · 🧩 series · 🗣 pronunciation · 📖 story · ⚖ debate · ♻ remix
const ytChId = { type: 'string', minLength: 1, maxLength: 120 };
const ytSite = { type: 'string', enum: ['chatgpt', 'claude', 'gemini'] };
A('yt.facts', 'yt:facts', { t: '📺 🔎 The fact check of an episode: each claim in the script, supported / unsupported / unsure, with its source link', c: false, a: { episode_id: ytId }, r: ['episode_id'], call: ytEp(), ex: { episode_id: 'ep-1' } });
A('yt.facts_check', 'yt:facts', { t: '📺 🔎 Check an episode\'s facts again now (an AI lists the claims and finds sources; the links are opened to see they work)', c: true, a: { episode_id: ytId }, r: ['episode_id'], call: ytEp({ recheck: true }), ex: { episode_id: 'ep-1' } });
A('yt.facts_mark', 'yt:facts', { t: '📺 🔎 Correct one claim of the fact check (index from yt.facts): mark it supported / unsupported / unsure, give a better source link, or remove it', c: true, a: { episode_id: ytId, index: { type: 'integer', minimum: 0, maximum: 40 }, verdict: { type: 'string', enum: ['supported', 'unsupported', 'unsure'] }, url: opt(500), source_title: opt(150), remove: { type: 'boolean' } }, r: ['episode_id', 'index'], call: ytEp(), ex: { episode_id: 'ep-1', index: 0, verdict: 'supported', url: 'https://en.wikipedia.org/wiki/Octopus' } });
A('yt.series', 'yt:series', { t: '📺 🧩 A channel\'s series (multi-part): the parts, their topics, states and links, and the playlist', c: false, a: { channel_id: ytChId }, r: ['channel_id'], call: ytOne, ex: { channel_id: 'ch-1' } });
A('yt.series_make', 'yt:series', { t: '📺 🧩 Make a series of 2–12 parts ("Part N of M", a recap and a tease of the next part, the next-part end card, one playlist); the AI plans the part topics unless you give them; the parts fill the next slots in order', c: true, a: { channel_id: ytChId, title: text(90), topic: opt(500), parts: { type: 'integer', minimum: 2, maximum: 12 }, topics: { type: 'array', maxItems: 12, items: { type: 'string', maxLength: 200 } }, playlist: opt(150) }, r: ['channel_id', 'title', 'parts'], call: (a) => [{ channel_id: a.channel_id, create: { title: a.title, topic: a.topic, parts: a.parts, topics: a.topics, playlist: a.playlist } }], ex: { channel_id: 'ch-1', title: 'The deep sea', parts: 3 } });
A('yt.pronounce', 'yt:pronounce', { t: '📺 🗣 A channel\'s pronunciation dictionary (word → how the voice says it); with text: how the voice will read that text', c: false, a: { channel_id: ytChId, text: opt(3000) }, r: ['channel_id'], call: ytOne, ex: { channel_id: 'ch-1', text: 'Nguyen loves GIFs' } });
A('yt.pronounce_save', 'yt:pronounce', { t: '📺 🗣 Save a channel\'s pronunciation dictionary (the whole list: [{word, say}]) and/or turn it on / off; used for every voice made from then on', c: true, a: { channel_id: ytChId, words: { type: 'array', maxItems: 300, items: { type: 'object', required: ['word', 'say'], properties: { word: text(60), say: text(120) }, additionalProperties: false } }, on: { type: 'boolean' } }, r: ['channel_id'], call: ytOne, ex: { channel_id: 'ch-1', words: [{ word: 'Nguyen', say: 'win' }] } });
A('yt.story', 'yt:story', { t: '📺 📖 A story channel\'s story bible: premise, characters, setting, rules, what each episode told and how it ended, and the linked Akọwe book\'s story map', c: false, a: { channel_id: ytChId }, r: ['channel_id'], call: ytOne, ex: { channel_id: 'ch-1' } });
A('yt.story_save', 'yt:story', { t: '📺 📖 Turn a channel into a serialized story told one ~60 s Short per slot, or edit its story bible (title, premise, characters, setting, rules, a linked Akọwe book id)', c: true, a: { channel_id: ytChId, on: { type: 'boolean' }, title: opt(150), premise: opt(2000), characters: opt(3000), setting: opt(1500), rules: opt(1500), akowe_project: opt(80) }, r: ['channel_id'], call: (a) => { const save = Object.assign({}, a); delete save.channel_id; return [{ channel_id: a.channel_id, save }]; }, ex: { channel_id: 'ch-1', on: true, title: 'The Lighthouse Keeper', premise: 'A keeper finds a door under the lighthouse.' } });
A('yt.debate', 'yt:debate', { t: '📺 ⚖ A channel\'s debate set-up: which AI argues for, against, and judges, their voices, the rounds', c: false, a: { channel_id: ytChId }, r: ['channel_id'], call: ytOne, ex: { channel_id: 'ch-1' } });
A('yt.debate_make', 'yt:debate', { t: '📺 ⚖ Make a debate video now: two AI panes argue the motion in two voices (each answering the other — the AI-to-AI relay), a third judges; it then waits in the review queue', c: true, a: { channel_id: ytChId, topic: text(200), a: ytSite, b: ytSite, judge: ytSite, rounds: { type: 'integer', minimum: 1, maximum: 4 } }, r: ['channel_id', 'topic'], call: ytOne, ex: { channel_id: 'ch-1', topic: 'Cats make better pets than dogs' } });
A('yt.remix_candidates', 'yt:remix', { t: '📺 ♻ The channel\'s videos on YouTube, best first (by views when YouTube is connected), and which ones were already remixed', c: false, a: { channel_id: opt(120) }, call: ytOne, ex: { channel_id: 'ch-1' } });
A('yt.remix', 'yt:remix', { t: '📺 ♻ Remix a video that did well: mode part2 = a Part 2 that goes further (links back), short = the best point redone as a Short; it then waits in the review queue', c: true, a: { episode_id: ytId, mode: { type: 'string', enum: ['part2', 'short'] }, channel_id: opt(120) }, r: ['episode_id', 'mode'], call: ytEp(), ex: { episode_id: 'ep-1', mode: 'short' } });
// ✂ 🎨 🧑 💬 the media extras (yt-media-extras.js): look-ups run directly, every change asks first
const ytCards = { type: 'array', maxItems: 200, description: 'one list per scene: [[{ kind: number|quote|place, text, sub, at: 0–1 (when, as a share of the scene\'s narration) }], …]; [] = no card in that scene', items: { type: 'array', maxItems: 3, items: { type: 'object', properties: { kind: { type: 'string', enum: ['number', 'quote', 'place'] }, text: opt(160), sub: opt(40), at: { type: 'number', minimum: 0, maximum: 1 } }, additionalProperties: false } } };
A('yt.shorts_plan', 'yt:shorts', { t: '📺 ✂ The best moments of a long episode to re-cut as Shorts (whole scenes, 15–58 s, the strongest hook first) — only shows them, makes nothing', c: false, a: { episode_id: ytId, count: { type: 'integer', minimum: 1, maximum: 5 } }, r: ['episode_id'], call: ytEp({ plan: true }), ex: { episode_id: 'ep-1' } });
A('yt.shorts_make', 'yt:shorts', { t: '📺 ✂ Make 3–5 Shorts from a long episode: its best moments made again from its own narration and pictures, re-framed 9:16 with captions; each waits in the review queue (nothing is uploaded)', c: true, a: { episode_id: ytId, count: { type: 'integer', minimum: 1, maximum: 5 } }, r: ['episode_id'], call: ytEp(), ex: { episode_id: 'ep-1', count: 3 } });
A('yt.brand', 'yt:brand', { t: '📺 🎨 A channel\'s brand kit (logo, corner, font, colours, intro sting, watermark) and what is wrong with it', c: false, a: { channel_id: opt(120) }, call: ytOne, ex: { channel_id: 'ch-1' } });
A('yt.brand_save', 'yt:brand', { t: '📺 🎨 Change a channel\'s brand kit (only the keys named): enabled, logo (a file path the user gave), corner (top-right …), size (0.04–0.3 of the width), opacity, watermark, on_thumbnails, font_file, accent / text colours (#RRGGBB), intro_sting (a video or picture file), sting_seconds — used on every new video and thumbnail', c: true, a: { channel_id: ytId, brand: pass }, r: ['channel_id', 'brand'], call: ytOne, ex: { channel_id: 'ch-1', brand: { enabled: true, accent: '#00B4D8', corner: 'bottom-right' } } });
A('yt.host', 'yt:host', { t: '📺 🧑 A channel\'s recurring AI host: look, character lock, seed, reference picture, which scenes, animated or still, on thumbnails — and what is missing', c: false, a: { channel_id: opt(120) }, call: ytOne, ex: { channel_id: 'ch-1' } });
A('yt.host_save', 'yt:host', { t: '📺 🧑 Change a channel\'s recurring host (only the keys named): enabled, name, look (a made-up character, never a real person), character_lock, seed, appears (intro_outro / intro / every_n / all), every_n, animate, in_thumbnail', c: true, a: { channel_id: ytId, host: pass }, r: ['channel_id', 'host'], call: ytOne, ex: { channel_id: 'ch-1', host: { enabled: true, look: 'a friendly cartoon octopus with round glasses', appears: 'intro_outro' } } });
A('yt.host_test', 'yt:host', { t: '📺 🧑 Make two test pictures of the host (same lock and seed, two settings) to check the face holds — uses Stable Diffusion', c: true, a: { channel_id: ytId }, r: ['channel_id'], call: (a) => [{ channel_id: a.channel_id, test: true }], ex: { channel_id: 'ch-1' } });
// 🪪 the channel profile (yt-profile.js): about the channel, the host, key facts (the continuity every script keeps to), sister channels
A('yt.profile', 'yt:profile', { t: '📺 🪪 A channel\'s profile: the About text, tagline, niche, audience and age profile (made for kids, what to avoid), tone, language; the host (name, look, who they are, how they talk, catchphrases, never says, voice, the main reference picture); the key facts every script keeps to; the sister channels and what they share', c: false, a: { channel_id: opt(120) }, call: ytOne, ex: { channel_id: 'ch-1' } });
A('yt.profile_save', 'yt:profile-save', { t: '📺 🪪 Change a channel\'s profile (only the keys named): name, niche, audience, tone, language, voice, made_for_kids, about { description (YouTube\'s About text, ≤ 1000 characters — the user pastes it in YouTube Studio), tagline, age_min, age_max, rating (kids / teens / general / adults), avoid [] }, host { name, look (a made-up character, never a real person), who, personality, speech, catchphrases [], never_says [] }, share { host, facts: own / shared }, continuity (warn / block)', c: true, a: { channel_id: ytId, profile: pass }, r: ['channel_id', 'profile'], call: (a) => [{ channel_id: a.channel_id, profile: a.profile }], ex: { channel_id: 'ch-1', profile: { about: { tagline: 'Ocean facts in 60 seconds', age_min: 8, age_max: 14 } } } });
A('yt.fact_add', 'yt:profile-fact', { t: '📺 🪪 Remember a key fact for a channel (its continuity: the host\'s backstory, a recurring name, a channel rule, a running joke, something an episode said — episode_id = from that episode); every new script keeps to it and the review flags a script that goes against it', c: true, a: { channel_id: ytId, text: text(300), kind: { type: 'string', enum: ['backstory', 'name', 'rule', 'joke', 'said', 'other'] }, episode_id: opt(120) }, r: ['channel_id', 'text'], call: (a) => [{ channel_id: a.channel_id, add: { text: a.text, kind: a.kind, episode_id: a.episode_id } }], ex: { channel_id: 'ch-1', text: 'Captain Nova grew up on a lighthouse', kind: 'backstory' } });
A('yt.sister_link', 'yt:profile-sister', { t: '📺 🪪 Link two channels as sisters (relation language = the same channel in another language — 🌍 its re-voiced copies go there; spinoff; other) and say what they share (share { host, facts: shared / own }); unlink: true removes the link', c: true, a: { channel_id: ytId, sister_id: ytId, relation: { type: 'string', enum: ['language', 'spinoff', 'other'] }, lang: opt(12), share: pass, unlink: { type: 'boolean' } }, r: ['channel_id', 'sister_id'], call: ytOne, ex: { channel_id: 'ch-1', sister_id: 'ch-2', relation: 'language', lang: 'es', share: { host: 'shared', facts: 'shared' } } });
A('yt.profile_copy', 'yt:profile-copy', { t: '📺 🪪 duplicate = a new (paused) channel started from this profile (as_sister links them); export = the profile + host pictures saved as profile.json in the channel\'s export folder; import = a channel made from such a file (file = its path; into = load it into that channel instead)', c: true, a: { channel_id: opt(120), action: { type: 'string', enum: ['duplicate', 'export', 'import'] }, name: opt(100), as_sister: { type: 'boolean' }, relation: { type: 'string', enum: ['language', 'spinoff', 'other'] }, lang: opt(12), file: opt(1000), into: opt(120) }, r: ['action'], call: ytOne, ex: { channel_id: 'ch-1', action: 'duplicate', name: 'Ocean Facts ES', as_sister: true, relation: 'language', lang: 'es' } });
A('yt.cards', 'yt:cards', { t: '📺 💬 An episode\'s key-moment cards (numbers, quotes, place labels per scene) and when each shows in the video', c: false, a: { episode_id: ytId }, r: ['episode_id'], call: ytEp(), ex: { episode_id: 'ep-1' } });
A('yt.cards_save', 'yt:cards', { t: '📺 💬 Set an episode\'s key-moment cards (replaces the automatic ones); remake = put the video together again with them', c: true, a: { episode_id: ytId, cards: ytCards, remake: { type: 'boolean' } }, r: ['episode_id', 'cards'], call: ytEp(), ex: { episode_id: 'ep-1', cards: [[{ kind: 'number', text: '11,000 m', sub: 'deep', at: 0.4 }], []], remake: false } });
// 🧩 ComfyUI workflows per channel (yt-comfy.js): the pictures and clips through graphs AutoInjector builds from the user's ComfyUI
const ytWfKind = { type: 'string', enum: ['picture', 'host', 'clip', 'thumbnail'] };
A('yt.workflows', 'yt:workflows', { t: '📺 🧩 A channel\'s ComfyUI workflows: whether pictures and clips are made with them or the current way, each built workflow (scene pictures, host pictures with the same face, clips, thumbnail) — its nodes, the models it uses, its parameters, notes on what is missing, its settings — whether ComfyUI is running, and what to install in ComfyUI for each part', c: false, a: { channel_id: opt(120) }, call: ytOne, ex: { channel_id: 'ch-1' } });
A('yt.workflows_rebuild', 'yt:workflows-rebuild', { t: '📺 🧩 Build a channel\'s ComfyUI workflows again from what ComfyUI has now (after the user installed nodes or models; ComfyUI must be running). Edited copies are replaced. kinds = only these', c: true, a: { channel_id: ytChId, kinds: { type: 'array', maxItems: 4, items: ytWfKind } }, r: ['channel_id'], call: ytOne, ex: { channel_id: 'ch-1' } });
A('yt.workflow_set', 'yt:workflow-set', { t: '📺 🧩 Change a channel\'s ComfyUI workflows: use = "comfy" (ComfyUI workflows) or "current" (the current way); kind + overrides = { sampler, scheduler, steps, cfg, denoise, upscale } for that workflow (null clears one); kind + import_file = a .json the user edited in ComfyUI (Export (API)) — refused in plain words if its parameters no longer fit; kind + reset = back to the built workflow', c: true, a: { channel_id: ytChId, use: { type: 'string', enum: ['comfy', 'current'] }, kind: ytWfKind, overrides: pass, import_file: opt(1000), reset: { type: 'boolean' } }, r: ['channel_id'], call: ytOne, ex: { channel_id: 'ch-1', kind: 'picture', overrides: { steps: 30, upscale: true } } });
// 📖 Book → channel (yt-book.js): the user's Akọwe books become episodes (trailer, the story in 60 s, chapter 1 read aloud, character spotlights, stories of a collection)
const ytKind = { type: 'string', enum: ['next', 'trailer', 'story60', 'chapter', 'spotlight', 'tale'] };
A('yt.books', 'yt:book', { t: '📖📺 The Akọwe books a channel can use, or (channel_id) what that channel can make from its book and what it already made. The book and "feed the channel from the book" are channel settings (yt.channel_save settings.book: { project_id, kinds, feed, collection, trailer: auto|make|scripted, spoilers, characters })', c: false, a: { channel_id: opt(120) }, call: ytOne, ex: { channel_id: 'ch-1' } });
A('yt.book_make', 'yt:book-make', { t: '📖📺 Make an episode from the channel\'s book now (kind: next | trailer | story60 | chapter + chapter/part | spotlight + character | tale + chapter); it waits in the review queue', c: true, a: { channel_id: ytId, kind: ytKind, chapter: { type: 'integer', minimum: 1, maximum: 500 }, part: { type: 'integer', minimum: 1, maximum: 100 }, character: opt(120), project_id: opt(120) }, r: ['channel_id'], call: ytOne, ex: { channel_id: 'ch-1', kind: 'spotlight', character: 'Mara' } });
// 🌍 languages (yt-lang.js): translated titles/descriptions (localizations), caption tracks, sister channels with a re-voiced copy — YouTube's API cannot add a dubbed audio track
A('yt.languages', 'yt:lang', { t: '🌍📺 Translations of an episode (episode_id: each language\'s title, subtitles, sister copy, errors) or of a channel\'s episodes; what YouTube allows. Languages are channel settings (yt.channel_save settings.languages: { targets, localize, captions, original_captions, auto, sisters: { es: channel id } })', c: false, a: { episode_id: opt(120), channel_id: opt(120) }, call: (a) => [Object.assign({}, a && a.episode_id ? { id: a.episode_id } : {}, a && a.channel_id ? { channel_id: a.channel_id } : {})], ex: { episode_id: 'ep-1' } });
A('yt.translate', 'yt:lang-run', { t: '🌍📺 An episode in other languages: action translate (AI translates the title, description and narration; subtitles made), push (send the translated titles + subtitles to the video on YouTube — quota: 50 + 400 per subtitle track), sister (start a re-voiced copy on that language\'s sister channel; it waits in review)', c: true, a: { episode_id: ytId, action: { type: 'string', enum: ['translate', 'push', 'sister'] }, lang: opt(12), langs: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 12 } } }, r: ['episode_id', 'action'], call: ytEp(), ex: { episode_id: 'ep-1', action: 'translate', langs: ['es', 'fr'] } });
// 💬 pinned comment & reply drafts (yt-engage.js): reading and drafting never post anything; posting is the user's
// approval (never "always allowed"); YouTube's API cannot pin — the user pins with one click on the link given
const ytCommentKind = { type: 'string', enum: ['pinned', 'reply'] };
A('yt.comments', 'yt:comments', { t: '📺 💬 Comments: per episode the pinned-comment draft (and whether it is approved / posted, its link to pin it) and the reply drafts under viewers\' comments; episode_id = one episode, channel_id = one channel', c: false, a: { episode_id: opt(120), channel_id: opt(120) }, call: (a) => [Object.assign({}, a && a.channel_id ? { channel_id: a.channel_id } : {}, a && a.episode_id ? { id: a.episode_id } : {})], ex: { channel_id: 'ch-1' } });
A('yt.comment_draft', 'yt:comment-draft', { t: '📺 💬 Draft (nothing is posted): kind "pinned" = write the pinned comment for an episode (note = what to change); kind "replies" = read the new comments under a public video and draft a reply to each', c: true, aa: true, a: { episode_id: ytId, kind: { type: 'string', enum: ['pinned', 'replies'] }, note: opt(500), force: { type: 'boolean' } }, r: ['episode_id'], call: ytEp(), ex: { episode_id: 'ep-1', kind: 'pinned', note: 'ask which animal they want next' } });
A('yt.comment_post', 'yt:comment-post', { t: '📺 💬 Post on YouTube — only after the user approved it: kind "pinned" posts the pinned comment (now if the video is public, else when it goes public; the user then pins it in one click), kind "reply" posts one reply draft (reply_id). text = the final words if changed', c: true, a: { episode_id: ytId, kind: ytCommentKind, reply_id: opt(40), text: opt(2000) }, r: ['episode_id', 'kind'], call: ytEp({ by: 'alfred' }), ex: { episode_id: 'ep-1', kind: 'pinned' } });
A('yt.comment_edit', 'yt:comment-update', { t: '📺 💬 Change a draft without posting it: new text, or skip = no pinned comment / no reply for that one', c: true, a: { episode_id: ytId, kind: ytCommentKind, reply_id: opt(40), text: opt(2000), skip: { type: 'boolean' }, unapprove: { type: 'boolean' } }, r: ['episode_id', 'kind'], call: ytEp(), ex: { episode_id: 'ep-1', kind: 'pinned', text: 'Which ocean animal should we cover next?' } });
A('yt.engage_settings', 'yt:engage-settings', { t: '📺 💬📱 A channel\'s comment and phone settings: pinned-comment drafts on/off, reply drafts on/off, how often comments are read, how far back, replies per day, which AI writes, the style; what the phone app shows and notifies', c: false, a: { channel_id: ytId }, r: ['channel_id'], call: ytOne, ex: { channel_id: 'ch-1' } });
A('yt.engage_settings_save', 'yt:engage-settings', { t: '📺 💬📱 Change a channel\'s comment / phone settings: settings = { comments: { pinned, replies, check_hours, days_back, max_replies_per_day, writer, style }, phone: { show, notify_ready, notify_failed } } (only the keys to change)', c: true, a: { channel_id: ytId, settings: pass }, r: ['channel_id', 'settings'], call: ytOne, ex: { channel_id: 'ch-1', settings: { comments: { max_replies_per_day: 10 } } } });

// 🤖 full coverage of the 📺 tab: the review editor, the scheduler settings, the host pictures (by path / gallery / 🧪
// test), the workflow export, removing a channel (always asks), and ✨ autofill + 🤖 Autopilot / 🗳 Round Table
// (yt-autofill.js, yt-autopilot.js). Switching Autopilot / Round Table on and its limits are the user's alone
// (yt:autopilot-set is EXCLUDED and refuses Alfred's calls).
const ytMeta = { type: 'object', additionalProperties: false, properties: { title: opt(100), description: opt(5000), tags: { type: 'array', maxItems: 40, items: { type: 'string', maxLength: 60 } }, category: opt(4), madeForKids: { type: 'boolean' }, syntheticMedia: { type: 'boolean' }, playlist: opt(150) } };
const ytScenes = { type: 'array', maxItems: 60, items: { type: 'object', required: ['narration'], additionalProperties: false, properties: { narration: text(3000), visual: opt(1500), onscreen: opt(200), speaker: opt(12) } } };
const ytSections = { type: 'array', maxItems: 10, items: { type: 'string', enum: ['channel', 'profile', 'host', 'facts', 'content', 'extras', 'workflows', 'languages', 'insight', 'comments'] } };
A('yt.edit', 'yt:episode-step', { t: '📺 ✏ Edit an episode in the review queue like the ✔ Review page: meta { title, description, tags, category, madeForKids, syntheticMedia, playlist }, thumbnail (index of the picked thumbnail), publish_at, topic (before the script), scenes (the script: [{ narration, visual, onscreen }] — changed scenes are made again)', c: true, a: { episode_id: ytId, meta: ytMeta, thumbnail: { type: 'integer', minimum: 0, maximum: 9 }, publish_at: ytWhen, topic: opt(200), scenes: ytScenes }, r: ['episode_id'], call: ytEp({ step: 'edit' }), ex: { episode_id: 'ep-1', meta: { title: 'Why octopuses have three hearts', tags: ['octopus', 'ocean'] }, thumbnail: 1 } });
A('yt.stop_making', 'yt:episode-step', { t: '📺 ⏹ Stop making an episode now (what is done is kept; it carries on later)', c: true, aa: true, a: { episode_id: ytId }, r: ['episode_id'], call: ytEp({ step: 'stop' }), ex: { episode_id: 'ep-1' } });
A('yt.open_folder', 'yt:episode-step', { t: '📺 📂 Open the folder of an episode (episode_id), a channel (channel_id) or the whole YouTube folder (nothing)', c: true, aa: true, a: { episode_id: opt(120), channel_id: opt(120) }, call: (a) => [Object.assign({ step: 'open' }, a && a.episode_id ? { id: a.episode_id } : {}, a && a.channel_id ? { channel_id: a.channel_id } : {})], ex: { channel_id: 'ch-1' } });
A('yt.settings_save', 'yt:schedule', { t: '📺 ⚙ The app-wide YouTube settings: scheduler { enabled, make_ahead_days, idle_only, idle_minutes, max_attempts }, judge_thumbnails (an AI judges the thumbnails)', c: true, a: { scheduler: { type: 'object', additionalProperties: false, properties: { enabled: { type: 'boolean' }, make_ahead_days: { type: 'integer', minimum: 0, maximum: 30 }, idle_only: { type: 'boolean' }, idle_minutes: { type: 'integer', minimum: 0, maximum: 240 }, max_attempts: { type: 'integer', minimum: 1, maximum: 10 } } }, judge_thumbnails: { type: 'boolean' } }, call: (a) => [{ settings: Object.assign({}, a.scheduler ? { scheduler: a.scheduler } : {}, a.judge_thumbnails !== undefined ? { judge_thumbnails: a.judge_thumbnails } : {}) }], ex: { scheduler: { make_ahead_days: 5, idle_only: true } } });
A('yt.run_now', 'yt:schedule', { t: '📺 ▶ Run one scheduler pass now (make what is due, upload what is approved)', c: true, call: () => [{ action: 'run' }] });
A('yt.channel_remove', 'yt:channel-save', { t: '📺 🗑 Remove a channel from the 📺 tab (its folder is kept, renamed; nothing on YouTube changes) — ALWAYS asks the user first, also on Autopilot', c: true, a: { channel_id: ytId }, r: ['channel_id'], call: (a) => [{ id: a.channel_id, remove: true }], ex: { channel_id: 'ch-1' } });
A('yt.host_picture', 'yt:profile-image', { t: '📺 🪪 The host\'s pictures: from = a picture file path (a 🎨 gallery picture or a 🧪 test picture — never a file the user did not name) to add (main: true = the ⭐ main picture); main = the picture id to make the main one ("" = none); remove = a picture id; test: true = make two 🧪 test pictures', c: true, a: { channel_id: ytId, from: opt(1000), main_picture: { type: 'boolean' }, main: { type: 'string', maxLength: 30 }, remove: opt(30), test: { type: 'boolean' } }, r: ['channel_id'], call: (a) => [a.from ? { channel_id: a.channel_id, add: { from: a.from, kind: /[\\/]host[\\/]test-\d+\./.test(a.from) ? 'test' : 'gallery', main: !!a.main_picture } } : a.test ? { channel_id: a.channel_id, test: true } : a.remove ? { channel_id: a.channel_id, remove: a.remove } : { channel_id: a.channel_id, main: a.main || '' }], ex: { channel_id: 'ch-1', test: true } });
A('yt.host_reference', 'yt:host', { t: '📺 🧑 Use one of the host\'s 🧪 test pictures (its file path from yt.host_test) as the face every host picture starts from', c: true, a: { channel_id: ytId, picture: text(1000) }, r: ['channel_id', 'picture'], call: (a) => [{ channel_id: a.channel_id, use_reference: a.picture }], ex: { channel_id: 'ch-1', picture: '/videos/ch-1/host/test-1.png' } });
A('yt.brand_preview', 'yt:brand', { t: '📺 🎨 Make two sample thumbnails with the channel\'s brand kit (to look at it)', c: true, aa: true, a: { channel_id: ytId }, r: ['channel_id'], call: (a) => [{ channel_id: a.channel_id, preview: true }], ex: { channel_id: 'ch-1' } });
A('yt.cards_reset', 'yt:cards', { t: '📺 💬 Put an episode\'s key-moment cards back to the automatic ones', c: true, a: { episode_id: ytId }, r: ['episode_id'], call: ytEp({ reset: true }), ex: { episode_id: 'ep-1' } });
A('yt.series_remove', 'yt:series', { t: '📺 🧩 Remove a series plan (its episodes stay)', c: true, a: { channel_id: ytChId, series_id: text(60) }, r: ['channel_id', 'series_id'], call: (a) => [{ channel_id: a.channel_id, id: a.series_id, remove: true }], ex: { channel_id: 'ch-1', series_id: 'sr-1' } });
A('yt.story_episode', 'yt:story', { t: '📺 📖 Correct what the story bible remembers of one episode: summary, cliffhanger, threads (open story threads)', c: true, a: { episode_id: ytId, summary: opt(1500), cliffhanger: opt(500), threads: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 200 } } }, r: ['episode_id'], call: ytOne, ex: { episode_id: 'ep-1', cliffhanger: 'The lamp goes dark.' } });
A('yt.ab_tests', 'yt:abtest', { t: '📈 The A/B tests of a channel (running and done, the winner and the numbers)', c: false, a: { channel_id: opt(120) }, call: (a) => [Object.assign({ action: 'list' }, a && a.channel_id ? { channel_id: a.channel_id } : {})], ex: { channel_id: 'ch-1' } });
A('yt.workflow_export', 'yt:workflow-export', { t: '📺 🧩 Save one of a channel\'s ComfyUI workflows as a file (to drop into ComfyUI) in the channel\'s comfy/export folder', c: true, aa: true, a: { channel_id: ytChId, kind: ytWfKind }, r: ['channel_id', 'kind'], call: ytOne, ex: { channel_id: 'ch-1', kind: 'picture' } });
A('yt.suggest', 'yt:autofill', { t: '✨📺 Ask the AIs to suggest a COMPLETE set-up for a channel (idea = a new channel about …, or channel_id = improve that one): channel form, profile (about, age, host persona), host + test pictures, key facts, content settings, brand / cards / Shorts, workflows, languages, insight, comments. Only things installed on this PC are picked (voices, recipes, character locks, fonts, the user\'s own music). Nothing is saved — it is a preview (diff per section) shown in the 📺 tab; apply it with yt.autofill_apply', c: true, a: { idea: opt(1500), channel_id: opt(120), note: opt(800) }, call: ytOne, ex: { idea: 'a channel about deep-sea creatures for teens' } });
A('yt.suggestion', 'yt:autofill', { t: '✨📺 Read a suggestion made by yt.suggest (its sections, what would change, the notes)', c: false, a: { suggestion_id: text(30) }, r: ['suggestion_id'], call: ytOne, ex: { suggestion_id: 'sg-0a1b2c3d4e' } });
A('yt.autofill_apply', 'yt:autofill-apply', { t: '✨📺 Apply a suggestion from yt.suggest (sections = only these; none = all): a new channel is made from it, or the channel is changed through the tab\'s own controls; the host gets 🧪 test pictures and the first becomes the main one (pictures: false = not now)', c: true, a: { suggestion_id: text(30), sections: ytSections, pictures: { type: 'boolean' } }, r: ['suggestion_id'], call: ytOne, ex: { suggestion_id: 'sg-0a1b2c3d4e', sections: ['channel', 'profile'] } });
A('yt.autopilot', 'yt:autopilot', { t: '🤖📺 Autopilot / Round Table: each channel\'s mode (Off / 🤖 Autopilot / 🗳 Round Table — only the user switches it on), today\'s counts and limits, and the activity log (what was changed, before → after, why, which AI suggested it, the votes, what can be undone)', c: false, a: { channel_id: opt(120), limit: { type: 'integer', minimum: 1, maximum: 400 } }, call: ytOne, ex: { channel_id: 'ch-1' } });
A('yt.autopilot_stop', 'yt:autopilot-stop', { t: '⏹🤖 Stop Autopilot / Round Table (one channel, or all with no channel_id): the mode goes Off, what it was making stops, Alfred asks first again. Do it at once when the user says "stop"', c: true, aa: true, a: { channel_id: opt(120) }, call: (a) => [Object.assign({ by: 'alfred' }, a && a.channel_id ? { channel_id: a.channel_id } : {})], ex: {} });
A('yt.autopilot_undo', 'yt:autopilot-undo', { t: '↩🤖 Undo one entry of the Autopilot activity log (settings back, an episode back, a remake\'s old version back, made episodes dropped). private: true = an uploaded video is set private (never deleted)', c: true, a: { channel_id: ytId, entry_id: text(30), private: { type: 'boolean' } }, r: ['channel_id', 'entry_id'], call: (a) => [Object.assign({ by: 'alfred' }, a)], ex: { channel_id: 'ch-1', entry_id: 'a-0a1b2c3d' } });

// ---- 🧑‍🎨 Avatars (av-main.js; the tab is the 🧑‍🎨 Avatars tab; AVATARS.md). An avatar = a character profile + a LOCKED look (face
// references + a 🎨 character lock) that keeps the same person in any outfit, pose and place, usable in a 📖 book, as a 📺 host,
// in 🎨 Images and 🎬 Video. Look-ups run directly; anything that changes or makes something asks first (the "I will" card).
const avId = { type: 'string', minLength: 1, maxLength: 80, description: 'the avatar (its id from av.list, or its name)' };
const avOne = (a) => [a || {}];
const avText = (n) => ({ type: 'string', maxLength: n || 600 });
const avViews = { type: 'array', items: { type: 'string', enum: ['front', 'three_quarter', 'side', 'back'] }, maxItems: 6 };
const avApply = { type: 'array', items: { type: 'string', maxLength: 80 }, maxItems: 60, description: 'the keys of the differences the USER ticked (from the preview) — never ones the user did not choose' };
A('av.list', 'av:list', { t: '🧑‍🎨 The avatars: name, role, how the look is kept (method), how many pictures, where each is used', c: false });
A('av.show', 'av:get', { t: '🧑‍🎨 One avatar in full: profile (identity, appearance, traits, background, goals, sheet, voice card, the never-changing identity), look (references, lock, seed, method), wardrobe / poses / places, gallery with same-person scores, where it is used', c: false, a: { id: avId }, r: ['id'], call: avOne, ex: { id: 'av-mara' } });
A('av.create', 'av:save', { t: '🧑‍🎨 Make a new avatar from the user\'s own words (name + any profile fields the user gave — the user\'s words are kept as theirs). For "plan it with the 3 AIs" use av.plan', c: true, a: { avatar: pass }, r: ['avatar'], call: (a) => [{ avatar: a.avatar }], ex: { avatar: { name: 'Mara', profile: { identity: { name: 'Mara', role: 'a lighthouse keeper' }, identity_text: 'tall, freckled, red hair, a thin scar over the left brow' } } } });
A('av.edit', 'av:save', { t: '🧑‍🎨 Change an avatar (only the keys named, e.g. profile.appearance.hair, wardrobe). Changing the identity (face / body facts, references, lock) offers to update the places it is used', c: true, a: { id: avId, changes: pass }, r: ['id', 'changes'], call: (a) => [{ avatar: Object.assign({}, a.changes, { id: a.id }) }], ex: { id: 'av-mara', changes: { profile: { goals: 'find her brother' } } } });
A('av.remove', 'av:remove', { t: '🧑‍🎨 Delete an avatar for good (its pictures too; books / channels that use it keep their copies)', c: true, a: { id: avId }, r: ['id'], call: avOne, ex: { id: 'av-mara' } });
A('av.plan', 'av:plan', { t: '🧠🧑‍🎨 Plan an avatar with the 3 AIs from the user\'s words (each AI pitches a full profile, then a blind vote or "merge the best of each"); uses AI answers, takes a minute — returns a job (av.plan_status). The user\'s own words always win', c: true, a: { input: text(4000), id: { type: 'string', maxLength: 80, description: 'plan into this existing avatar (optional)' }, mode: { type: 'string', enum: ['vote', 'merge'] } }, r: ['input'], call: avOne, ex: { input: 'a tired lighthouse keeper in her thirties, red hair, a scar, dry humour', mode: 'merge' } });
A('av.plan_status', 'av:plan-status', { t: '🧠🧑‍🎨 How a 3-AI avatar plan is going: the pitches side by side, the votes, the merged profile', c: false, a: { job_id: text(80) }, r: ['job_id'], call: avOne, ex: { job_id: 'plan-1' } });
A('av.refs_make', 'av:refs-make', { t: '🧑‍🎨 Make face reference candidates (front / three-quarter / side) for an avatar to pick its canonical face from — uses Stable Diffusion', c: true, a: { id: avId, count: { type: 'integer', minimum: 1, maximum: 8 }, views: avViews }, r: ['id'], call: avOne, ex: { id: 'av-mara', count: 4, views: ['front', 'three_quarter', 'side'] } });
A('av.ref_set', 'av:ref-set', { t: '🧑‍🎨 Keep a candidate picture (its file path from av.refs_make or the gallery — never a file the user did not name) as one of the avatar\'s face references (view; main: true = the main one), or remove: true to drop it. A real person\'s photo only when the user said it is them or they have permission', c: true, a: { id: avId, path: text(1000), view: { type: 'string', enum: ['front', 'three_quarter', 'side', 'back'] }, main: { type: 'boolean' }, remove: { type: 'boolean' } }, r: ['id', 'path'], call: avOne, ex: { id: 'av-mara', path: '/avatars/av-mara/refs/cand-2.png', view: 'front', main: true } });
A('av.render', 'av:render', { t: '🎨🧑‍🎨 A new picture of the avatar — same face, same person — in another outfit / pose / place (a saved preset name or free words), expression, camera (close-up, portrait, full body, angle), lighting / style, aspect; checked "same person?" and re-rolled once if not. Uses Stable Diffusion, returns a job', c: true, a: { id: avId, outfit: avText(), pose: avText(), place: avText(), expression: avText(200), camera: avText(200), lighting: avText(200), style: avText(300), aspect: { type: 'string', enum: ['portrait', 'square', 'landscape', '9:16', '16:9', '2:3', '3:2', '1:1'] } }, r: ['id'], call: avOne, ex: { id: 'av-mara', outfit: 'a yellow rain coat', pose: 'leaning on a railing', place: 'a stormy harbour at dusk', camera: 'full body' } });
A('av.check', 'av:same-check', { t: '🧑‍🎨 Check that a picture of the avatar is still the same person (face similarity where installed, else an AI judge — uses an AI answer); the score is saved with the picture', c: true, a: { id: avId, render_id: text(80) }, r: ['id', 'render_id'], call: avOne, ex: { id: 'av-mara', render_id: 'r-1' } });
A('av.preset_save', 'av:preset-save', { t: '🧑‍🎨 Save an outfit, pose or place as a reusable preset of an avatar', c: true, aa: true, a: { id: avId, kind: { type: 'string', enum: ['wardrobe', 'poses', 'places'] }, name: text(80), text: text(600) }, r: ['id', 'kind', 'name', 'text'], call: (a) => [{ id: a.id, kind: a.kind, preset: { name: a.name, text: a.text } }], ex: { id: 'av-mara', kind: 'wardrobe', name: 'storm gear', text: 'a yellow rain coat, rubber boots' } });
A('av.preset_remove', 'av:preset-remove', { t: '🧑‍🎨 Remove one of an avatar\'s saved outfits / poses / places', c: true, a: { id: avId, kind: { type: 'string', enum: ['wardrobe', 'poses', 'places'] }, preset_id: text(80) }, r: ['id', 'kind', 'preset_id'], call: avOne, ex: { id: 'av-mara', kind: 'wardrobe', preset_id: 'w-1' } });
A('av.capabilities', 'av:capabilities', { t: '🧑‍🎨 How this PC keeps a face the same (InstantID / PuLID / IP-Adapter FaceID / IP-Adapter / img2img / seed + lock), what is installed, and what to install for a better one', c: false });
A('av.book_preview', 'av:use-book', { t: '📖🧑‍🎨 Before putting an avatar in a book: what would be filled and which of the author\'s fields differ (nothing is written)', c: false, a: { id: avId, pid: text(200), branch: opt(60) }, r: ['id', 'pid'], call: (a) => [Object.assign({}, a, { preview: true })], ex: { id: 'av-mara', pid: 'p-salt' } });
A('av.to_book', 'av:use-book', { t: '📖🧑‍🎨 Put an avatar in an Akọwe book as a character (new, or the one with that name): record, sheet, voice card, dossier appearance, portrait / views, and the character lock under the book\'s name so the book\'s pictures keep the face. Fills only EMPTY fields; the author\'s text changes only for the keys in apply (ones the user ticked)', c: true, a: { id: avId, pid: text(200), branch: opt(60), apply: avApply, book_title: opt(200) }, r: ['id', 'pid'], call: avOne, ex: { id: 'av-mara', pid: 'p-salt' } });
A('av.book_characters', 'av:from-book', { t: '📖🧑‍🎨 The books (no pid) or a book\'s characters (pid) to bring one over as an avatar', c: false, a: { pid: opt(200), branch: opt(60) }, call: (a) => [Object.assign({}, a, a && a.pid ? { list: true } : {})], ex: { pid: 'p-salt' } });
A('av.from_book', 'av:from-book', { t: '📖🧑‍🎨 Bring a book\'s character over as a new avatar draft (record, sheet, voice card, dossier appearance, its pictures as references)', c: true, a: { pid: text(200), branch: opt(60), rid: text(120) }, r: ['pid', 'rid'], call: avOne, ex: { pid: 'p-salt', rid: 'A01-mara' } });
A('av.youtube_preview', 'av:use-youtube', { t: '📺🧑‍🎨 Before making an avatar a channel\'s host: what would be filled and what differs (nothing is changed)', c: false, a: { id: avId, channel_id: ytChId }, r: ['id', 'channel_id'], call: (a) => [Object.assign({}, a, { preview: true })], ex: { id: 'av-mara', channel_id: 'ch-1' } });
A('av.to_youtube', 'av:use-youtube', { t: '📺🧑‍🎨 Make an avatar a YouTube channel\'s recurring host: its look, character lock, seed and main reference picture (+ the 🪪 profile\'s who / personality / catchphrases). Fills only empty parts; the channel\'s own host changes only for the keys in apply (ones the user ticked)', c: true, a: { id: avId, channel_id: ytChId, apply: avApply }, r: ['id', 'channel_id'], call: avOne, ex: { id: 'av-mara', channel_id: 'ch-1' } });
A('av.animate', 'av:animate', { t: '🎬🧑‍🎨 Animate one of an avatar\'s pictures into a short clip (picture → video, with its lock and seed) — takes minutes', c: true, a: { id: avId, render_id: text(80), seconds: { type: 'number', minimum: 1, maximum: 10 }, prompt: avText(600) }, r: ['id', 'render_id'], call: avOne, ex: { id: 'av-mara', render_id: 'r-1', seconds: 4, prompt: 'she turns to the sea and smiles' } });
A('av.status', 'av:status', { t: '🧑‍🎨 What the Avatars tab is working on (plans, references, renders, checks, clips) — one job (job_id) or all', c: false, a: { job_id: opt(80) }, call: avOne, ex: { job_id: 'job-1' } });
// 🧑‍🎨 keep (av-keep.js): update everywhere, history & undo, the consistency check, back up & share, library tools
A('av.places', 'av:places', { t: '🔄🧑‍🎨 Where an avatar is used (📖 book characters, 📺 YouTube hosts, the 🎨 lock) and, after its face / identity / name changed, what updating each place would fill and which parts are written differently there (nothing is changed)', c: false, a: { id: avId, preview: { type: 'boolean' } }, r: ['id'], call: avOne, ex: { id: 'av-mara' } });
A('av.update_places', 'av:update-places', { t: '🔄🧑‍🎨 Update the places an avatar is used after its look changed: the places (keys from av.places), the differences to overwrite per place ONLY as the user ticked them (apply), lock: re-sync the 🎨 lock, rerender: pictures to make again with the new look; dismiss: true = leave them as they are. Returns a job', c: true, a: { id: avId, places: { type: 'array', items: { type: 'string', maxLength: 300 }, maxItems: 40 }, apply: { type: 'object', 'x-passthrough': true, description: '{ place key: [difference keys the USER ticked] }' }, lock: { type: 'boolean' }, rerender: { type: 'array', items: { type: 'string', maxLength: 80 }, maxItems: 12 }, dismiss: { type: 'boolean' } }, r: ['id'], call: avOne, ex: { id: 'av-mara', places: ['youtube:ch-1'], lock: true } });
A('av.history', 'av:history', { t: '🕘🧑‍🎨 An avatar\'s history: every profile / look / preset change, before → after, and who made it (you, ChatGPT, Claude, Gemini, the app)', c: false, a: { id: avId, limit: { type: 'integer', minimum: 1, maximum: 100 } }, r: ['id'], call: avOne, ex: { id: 'av-mara' } });
A('av.restore', 'av:history-restore', { t: '↩🧑‍🎨 Restore an earlier version of an avatar (v from av.history), or undo: true to go back one change (the restore is kept in the history too)', c: true, a: { id: avId, v: { type: 'integer', minimum: 0 }, undo: { type: 'boolean' } }, r: ['id'], call: avOne, ex: { id: 'av-mara', undo: true } });
A('av.consistency', 'av:consistency', { t: '🩺🧑‍🎨 Check an avatar for contradictions (age vs appearance, what never changes vs a field or a picture\'s words, the sheet vs the voice card, the linked book\'s canon): the app\'s own checks + one AI (ai: false = only the app\'s checks); nothing is changed', c: true, a: { id: avId, ai: { type: 'boolean' } }, r: ['id'], call: (a) => [Object.assign({ wait: true }, a)], ex: { id: 'av-mara', ai: false } });
A('av.consistency_fix', 'av:consistency-fix', { t: '🩺🧑‍🎨 Act on one item of the last consistency check (key from av.consistency): fix (puts in the suggested words, credited to whoever wrote them — only when the user chose it), ignore, or unignore; no key = the last check\'s list', c: true, a: { id: avId, key: text(40), action: { type: 'string', enum: ['fix', 'ignore', 'unignore'] } }, r: ['id'], call: avOne, ex: { id: 'av-mara', key: 'rule-0a1b2c3d4e', action: 'ignore' } });
A('av.export', 'av:export', { t: '📦🧑‍🎨 Back up one avatar (id), several (ids) or all (all: true) as a .avatar file (avatar, face references, pictures, lock, presets) in the avatars/.backups folder; renders: all / none / passed', c: true, aa: true, a: { id: opt(80), ids: { type: 'array', items: { type: 'string', maxLength: 80 }, maxItems: 200 }, all: { type: 'boolean' }, renders: { type: 'string', enum: ['all', 'none', 'passed'] } }, call: avOne, ex: { id: 'av-mara', renders: 'passed' } });
A('av.import', 'av:import', { t: '📥🧑‍🎨 Bring in a .avatar file (its full path, a file the user named) as NEW avatars — new ids, consent flags kept, nothing here overwritten', c: true, a: { file: text(1000) }, r: ['file'], call: avOne, ex: { file: 'C:/Users/me/Downloads/mara.avatar' } });
A('av.library', 'av:library', { t: '📚🧑‍🎨 Search and sort the avatars: words (q) in names, roles and profiles; a tag, a collection, only ⭐ favourites; sort by updated / name / created / renders / favorites', c: false, a: { q: opt(200), tag: opt(40), collection: opt(60), favorites: { type: 'boolean' }, sort: { type: 'string', enum: ['updated', 'name', 'created', 'renders', 'favorites'] } }, call: avOne, ex: { q: 'lighthouse', sort: 'name' } });
A('av.tag', 'av:meta-set', { t: '📚🧑‍🎨 Mark an avatar ⭐ favourite (or not), set its tags or its collection / folder', c: true, aa: true, a: { id: avId, favorite: { type: 'boolean' }, tags: { type: 'array', items: { type: 'string', maxLength: 40 }, maxItems: 30 }, collection: opt(60) }, r: ['id'], call: avOne, ex: { id: 'av-mara', favorite: true, tags: ['hero'] } });
A('av.gallery', 'av:gallery', { t: '🖼🧑‍🎨 An avatar\'s pictures filtered: outfit / pose / place words, min_score (0–100 same-person), passed: true, from / to dates, sort newest / oldest / score', c: false, a: { id: avId, outfit: opt(200), pose: opt(200), place: opt(200), min_score: { type: 'number', minimum: 0, maximum: 100 }, passed: { type: 'boolean' }, from: opt(30), to: opt(30), sort: { type: 'string', enum: ['newest', 'oldest', 'score'] } }, r: ['id'], call: avOne, ex: { id: 'av-mara', min_score: 60, sort: 'score' } });
A('av.render_remove', 'av:render-remove', { t: '🗑🧑‍🎨 Delete pictures of an avatar (render_ids), or keep_best: n = keep the n best same-person scores (of render_ids, or all) and remove the other scored ones; files go to avatars/.removed, pictures that could not be checked are kept', c: true, a: { id: avId, render_ids: { type: 'array', items: { type: 'string', maxLength: 80 }, maxItems: 500 }, keep_best: { type: 'integer', minimum: 1, maximum: 50 } }, r: ['id'], call: avOne, ex: { id: 'av-mara', keep_best: 3 } });
// 🗂 Sheets & tools (av-sheets-main.js): model sheet, expression sheet, lookbook, photo shoot, life stages, group scenes, clean-up
const avRender = { type: 'string', maxLength: 80, description: 'a picture of the avatar (its render id from av.show)' };
A('av.tools', 'av:tools', { t: '🗂🧑‍🎨 What the Sheets & tools can do on this PC: sheets (PNG / PDF), the palette, cut-out (which node / extension, else what to install), upscale, crop shapes, one real group scene vs a composite, life stages, and the avatar\'s photo shoots', c: false, a: { id: { type: 'string', maxLength: 80, description: 'the avatar (optional)' } }, call: avOne, ex: { id: 'av-mara' } });
A('av.model_sheet', 'av:model-sheet', { t: '🧾🧑‍🎨 A printable model sheet of an avatar (PNG + PDF): main face, turnaround views, expressions, outfits, colour palette, height / build, key facts. fill: true (default) first makes the missing turnaround views and a few expressions (Stable Diffusion, takes minutes) — returns a job', c: true, a: { id: avId, fill: { type: 'boolean' }, outfit: avText(120) }, r: ['id'], call: avOne, ex: { id: 'av-mara', fill: true } });
A('av.expressions', 'av:expressions', { t: '🙂🧑‍🎨 A 3×3 expression sheet of an avatar (the same face, nine feelings; faces made before are used again unless fresh) — uses Stable Diffusion, returns a job', c: true, a: { id: avId, expressions: { type: 'array', items: { type: 'string', maxLength: 60 }, maxItems: 9 }, outfit: avText(120), place: avText(), fresh: { type: 'boolean' } }, r: ['id'], call: avOne, ex: { id: 'av-mara', expressions: ['neutral', 'happy', 'sad', 'angry', 'surprised', 'afraid', 'disgusted', 'thoughtful', 'laughing'] } });
A('av.lookbook', 'av:lookbook', { t: '👗🧑‍🎨 An outfit lookbook (PNG + PDF): the avatar full body in every saved outfit (or the ones named) — uses Stable Diffusion, returns a job', c: true, a: { id: avId, outfits: { type: 'array', items: { type: 'string', maxLength: 80 }, maxItems: 24 }, pose: avText(), place: avText() }, r: ['id'], call: avOne, ex: { id: 'av-mara' } });
A('av.shoot_start', 'av:shoot-start', { t: '📸🧑‍🎨 Queue a photo shoot: outfits × places × poses (preset ids or words), a few tries each, the best by same-person score is the pick; runs one picture at a time while the PC is idle (idle_only, idle_minutes like the YouTube scheduler) and carries on after a restart', c: true, a: { id: avId, outfits: { type: 'array', items: avText(600), maxItems: 12 }, places: { type: 'array', items: avText(600), maxItems: 12 }, poses: { type: 'array', items: avText(600), maxItems: 12 }, tries: { type: 'integer', minimum: 1, maximum: 4 }, idle_only: { type: 'boolean' }, idle_minutes: { type: 'integer', minimum: 1, maximum: 240 } }, r: ['id'], call: avOne, ex: { id: 'av-mara', outfits: ['storm gear'], places: ['a rainy pier'], poses: ['laughing, looking at the sea'], tries: 2 } });
A('av.shoot_status', 'av:shoot-status', { t: '📸🧑‍🎨 How the photo shoots are going: done / total, waiting for the PC to be idle, the picks', c: false, a: { id: { type: 'string', maxLength: 80 }, shoot_id: opt(40) }, call: avOne, ex: { id: 'av-mara' } });
A('av.shoot_stop', 'av:shoot-stop', { t: '⏹📸 Stop a photo shoot (what was made is kept; resume carries on). remove: true takes a stopped / finished shoot off the list (its pictures stay). Do it at once when the user says stop', c: true, aa: true, a: { shoot_id: text(40), remove: { type: 'boolean' } }, r: ['shoot_id'], call: avOne, ex: { shoot_id: 'sh-0a1b2c3d' } });
A('av.shoot_resume', 'av:shoot-resume', { t: '▶📸 Resume a stopped photo shoot (retry_failed: make the ones that failed again)', c: true, a: { shoot_id: text(40), retry_failed: { type: 'boolean' } }, r: ['shoot_id'], call: avOne, ex: { shoot_id: 'sh-0a1b2c3d' } });
A('av.life_stages_preview', 'av:life-stages', { t: '👶🧓🧑‍🎨 Before making life stages: the words each stage would get (the identity kept, the age changed) — nothing is saved', c: false, a: { id: avId, stages: { type: 'array', items: { type: 'string', enum: ['child', 'teen', 'adult', 'elder'] }, maxItems: 4 } }, r: ['id'], call: (a) => [Object.assign({}, a, { preview: true })], ex: { id: 'av-mara', stages: ['child', 'elder'] } });
A('av.life_stages', 'av:life-stages', { t: '👶🧓🧑‍🎨 Make the same person as a child / teen / adult / elder: new avatars linked to the original, the identity kept and the age changed honestly in the words (face_ref: start from the original\'s face picture; render: a first portrait of each)', c: true, a: { id: avId, stages: { type: 'array', items: { type: 'string', enum: ['child', 'teen', 'adult', 'elder'] }, maxItems: 4 }, face_ref: { type: 'boolean' }, render: { type: 'boolean' } }, r: ['id', 'stages'], call: avOne, ex: { id: 'av-mara', stages: ['child', 'elder'] } });
A('av.group', 'av:group', { t: '👥🧑‍🎨 Two to four avatars in one picture: one real scene (ComfyUI, a face route per person) when installed, else each made alone and put side by side (and it says it is a composite). mode: auto | regional | composite — uses Stable Diffusion, returns a job', c: true, a: { ids: { type: 'array', items: { type: 'string', maxLength: 80 }, minItems: 2, maxItems: 4 }, scene: avText(), place: avText(), mode: { type: 'string', enum: ['auto', 'regional', 'composite'] } }, r: ['ids'], call: avOne, ex: { ids: ['av-mara', 'av-bram'], scene: 'sharing a laugh at a café table', place: 'a harbour café' } });
A('av.cutout', 'av:cutout', { t: '✂🧑‍🎨 Cut out one of an avatar\'s pictures: a see-through PNG next to it (needs a background-removal node / extension — av.tools says which or what to install)', c: true, a: { id: avId, render_id: avRender }, r: ['id', 'render_id'], call: avOne, ex: { id: 'av-mara', render_id: 'r-1' } });
A('av.upscale', 'av:upscale', { t: '⬆🧑‍🎨 Upscale one of an avatar\'s pictures with the 🎨 Images upscaler (a new picture next to it)', c: true, a: { id: avId, render_id: avRender, factor: { type: 'number', minimum: 1.5, maximum: 4 } }, r: ['id', 'render_id'], call: avOne, ex: { id: 'av-mara', render_id: 'r-1', factor: 2 } });
A('av.crop', 'av:crop', { t: '🔲🧑‍🎨 Crop one of an avatar\'s pictures for a use: 1:1 avatar picture, 9:16 phone wallpaper, 16:9 thumbnail (a new picture; the original stays)', c: true, aa: true, a: { id: avId, render_id: avRender, aspect: { type: 'string', enum: ['1:1', '9:16', '16:9'] } }, r: ['id', 'render_id', 'aspect'], call: avOne, ex: { id: 'av-mara', render_id: 'r-1', aspect: '1:1' } });
A('av.open', 'av:open', { t: '📂🧑‍🎨 Open one of an avatar\'s pictures, or a model sheet / lookbook\'s PDF (pdf: true), in the system viewer', c: false, a: { id: avId, render_id: avRender, pdf: { type: 'boolean' } }, r: ['id', 'render_id'], call: avOne, ex: { id: 'av-mara', render_id: 'r-1', pdf: true } });
// 🙂 the easy part (av-ease.js): templates, 🎲 surprise, steps / what's missing, plain words, again with…, drop a picture, interview
const avTpl = { type: 'string', enum: ['hero', 'villain', 'sidekick', 'youtube-host', 'mascot', 'childrens-book', 'realistic', 'anime', 'fantasy', 'sci-fi'] };
const avWho = { type: 'string', enum: ['claude', 'chatgpt', 'gemini', 'local'] };
A('av.templates', 'av:templates', { t: '🚀🧑‍🎨 The quick-start templates (hero, villain, sidekick, YouTube host, mascot, children\'s-book character, realistic person, anime, fantasy, sci-fi): what each starts from and its starter outfit / pose / place', c: false });
A('av.start', 'av:start', { t: '🚀🧑‍🎨 A new avatar from a quick-start template: the 3 AIs plan it from the template + the user\'s words (returns a job), or empty: true = only the template\'s starter outfit / pose / place (the user writes the rest)', c: true, a: { template: avTpl, text: opt(4000), mode: { type: 'string', enum: ['vote', 'merge'] }, empty: { type: 'boolean' }, name: opt(80) }, r: ['template'], call: avOne, ex: { template: 'villain', text: 'a retired opera singer who runs the city\'s water' } });
A('av.surprise_ideas', 'av:surprise', { t: '🎲🧑‍🎨 Surprise me — show a random seed of ideas for a new avatar first (who, where, a quirk, a look detail, a want, a genre); nothing is made. The same seed gives the same ideas', c: false, a: { seed: { type: 'integer', minimum: 1, maximum: 4294967295 } }, call: (a) => [Object.assign({}, a, { preview: true })], ex: { seed: 42 } });
A('av.surprise', 'av:surprise', { t: '🎲🧑‍🎨 Surprise me — the 3 AIs invent a new avatar from a random seed of ideas (seed from av.surprise_ideas to use the ideas the user saw; template optional); returns a job', c: true, a: { seed: { type: 'integer', minimum: 1, maximum: 4294967295 }, template: avTpl, mode: { type: 'string', enum: ['vote', 'merge'] } }, call: avOne, ex: { seed: 42 } });
A('av.progress', 'av:progress', { t: '🪜🧑‍🎨 Where an avatar is in the steps (Idea → Plan → Face → Looks → Use), what to do next, how complete its profile is and which fields are empty', c: false, a: { id: avId }, r: ['id'], call: avOne, ex: { id: 'av-mara' } });
A('av.fill_gaps', 'av:fill-gaps', { t: '✨🧑‍🎨 An AI fills only the EMPTY fields of an avatar\'s profile (nothing the user or another AI wrote changes; paths = only these fields); uses an AI answer, returns a job', c: true, a: { id: avId, paths: { type: 'array', items: { type: 'string', maxLength: 60 }, maxItems: 50 }, who: avWho }, r: ['id'], call: avOne, ex: { id: 'av-mara', paths: ['sheet.fear', 'voice.phrases'] } });
A('av.words', 'av:words', { t: '💬🧑‍🎨 Split a plain-words picture request ("Mara in a red raincoat on a rainy pier, laughing, close-up") into outfit / pose / place / expression / camera / lighting / style / shape — a preview, nothing is made (an AI answer, or simple rules when none is free)', c: false, a: { id: avId, text: text(1200) }, r: ['id', 'text'], call: (a) => [Object.assign({}, a, { render: false })], ex: { id: 'av-mara', text: 'in a red raincoat on a rainy pier, laughing, close-up' } });
A('av.words_render', 'av:words', { t: '💬🎨🧑‍🎨 Make a picture of the avatar from plain words (split into outfit / pose / place / expression / camera …, then rendered with the same face); returns a job', c: true, a: { id: avId, text: text(1200) }, r: ['id', 'text'], call: (a) => [Object.assign({}, a, { render: true })], ex: { id: 'av-mara', text: 'in a red raincoat on a rainy pier, laughing, close-up' } });
A('av.again', 'av:again', { t: '🔁🧑‍🎨 Make one of the avatar\'s pictures again with ONE thing changed (render_id from the gallery, or "last"): change = {outfit|pose|place|expression|camera|lighting|style|aspect: new value}, or text = the change in plain words ("at night"); returns a job', c: true, a: { id: avId, render_id: text(80), text: opt(600), change: { type: 'object', additionalProperties: { type: 'string', maxLength: 400 } } }, r: ['id', 'render_id'], call: avOne, ex: { id: 'av-mara', render_id: 'last', text: 'at night' } });
A('av.drop', 'av:drop', { t: '📥🧑‍🎨 Use a picture file the user named for an avatar: target pose = copy its pose (a pose preset), outfit / place = an AI describes it → a saved preset (or text = the user\'s own words), face = a face reference ONLY when the user said it is them or they have permission (consent: true)', c: true, a: { id: avId, target: { type: 'string', enum: ['pose', 'outfit', 'place', 'face'] }, file: text(1000), name: opt(80), text: opt(1200), consent: { type: 'boolean' }, view: { type: 'string', enum: ['front', 'three-quarter', 'side', 'body', 'other'] } }, r: ['id', 'target', 'file'], call: avOne, ex: { id: 'av-mara', target: 'outfit', file: 'C:/Users/me/Pictures/coat.jpg', name: 'green coat' } });
A('av.interview', 'av:interview', { t: '🎙🧑‍🎨 Ask the avatar a question — it answers in character (profile + voice card); new facts the answer reveals come back as suggestions (nothing is written). history = the earlier questions and answers', c: false, a: { id: avId, question: text(1000), history: { type: 'array', items: { type: 'object', properties: { q: { type: 'string', maxLength: 400 }, a: { type: 'string', maxLength: 700 } } }, maxItems: 8 }, who: avWho }, r: ['id', 'question'], call: avOne, ex: { id: 'av-mara', question: 'What are you afraid of?' } });
A('av.interview_keep', 'av:interview-keep', { t: '🎙🧑‍🎨 Keep ONE suggestion from av.interview the user chose (path + value + from = the AI that answered): fills an empty field or adds to a list; a field the user wrote is never changed', c: true, a: { id: avId, path: text(60), value: text(1200), from: avWho }, r: ['id', 'path', 'value'], call: avOne, ex: { id: 'av-mara', path: 'sheet.fear', value: 'deep water since the night the boat sank', from: 'claude' } });

// ---- 🪟 what the window shows (inside Alfred: no IPC) ---------------------------------------------------------
A('ui.show_tab', null, { t: 'Show a tab (🤖 AutoInjector, 📖 Akọwe, 🎨 Images, 🎬 Video, 📺 YouTube, 🧑‍🎨 Avatars)', c: false, local: 'showTab', a: { tab: { type: 'string', enum: ['main', 'akowe', 'images', 'video', 'youtube', 'avatars'] } }, r: ['tab'], ex: { tab: 'images' } });

/** Channels the AI must not drive — each with the reason. The coverage test checks every channel is
 *  either an ACTIONS entry, a direct Alfred tool (TOOL_CHANNELS), or here. */
const EXCLUDED = {
  // 🪪 the channel profile's pictures (yt-profile.js): Alfred makes host test pictures with yt.host_test and reads the main picture with yt.profile
  // 🤖 the user's own switch: Autopilot / Round Table on, its daily limits, the extra voter (the handler also refuses Alfred's calls)
  'yt:autopilot-set': 'switching 🤖 Autopilot / 🗳 Round Table on or off and its daily limits are the user\'s decision alone (📺 → 🤖 Autopilot) — Alfred can only stop it (yt.autopilot_stop)',
  'yt:autopilot-gate': 'internal: app_control asks it before each yt.* change whether the channel is in 🤖 Autopilot / 🗳 Round Table (then no card)',
  'yt:autopilot-run': 'internal: app_control runs a yt.* change through it while 🤖 Autopilot / 🗳 Round Table is on (the same handlers, plus the caps, the votes, the checks, the log and undo)',
  // 💳 OpenAI's paid image service (openai-image.js): money and an API key — the author's own decisions
  'sd:openai-status': 'the ⚙ OpenAI pictures box\'s own read — not a control',
  'sd:openai-settings': 'turns on a PAID picture service and stores the author\'s API key — never for Alfred',
  'sd:openai-check': 'checks the author\'s API key — the ⚙ OpenAI pictures box only',
  // ✅ EASE (ease-main.js): pop-ups for the user; Alfred has the same answers through 🩺 Check everything (health.status, llm.check)
  'ease:prefs': 'the panel\'s own "seen" list for the guided tours and the checklist — not a control',
  'ease:set-prefs': 'the panel saves "don\'t show again" / a tour seen — not a control',
  'ease:checklist': 'the ✅ Setup checklist pop-up for the user — Alfred checks the same things with health.status / llm.check',
  'ease:problems': 'the 🩺 Something\'s wrong? pop-up for the user — Alfred reads health.status',
  'ease:report': 'saves a support file for the user to send — Alfred can preview the same last-24-hours extract (logs.extract_preview)',
  'ease:report-show': 'shows the support file the user just made in its folder — not a control',
  'ease:fix': 'the pop-ups\' Fix it buttons run existing controls Alfred already has (akowe, llm, health.fix, participants)',
  'ease:guide': 'opens the user guide window for the user to read — not a control',
  'voice:transcribe': 'the control panel\'s 🎤 hands its recording (audio bytes) to the voice engine — Alfred listens with voice.listen',
  'voice:synthesize': 'returns a WAV for the control panel to play (🔊 read-aloud) — Alfred speaks with voice.speak',
  'voice:sample': 'returns a short recording for the 🔊 Voice box to play (▶ Sample) — not a control',
  'voice:kokoro-cancel': 'the ✕ on the Kokoro install in the 🔊 Voice box — Alfred stops a download with voice.download_cancel',
  'sd:addons-update': 'updates an add-on in the user\'s SD app (its code changes) — done by the user in 🎨 Images → 🧩 Add-ons',
  'sd:addons-remove': 'takes an add-on out of the user\'s SD app — done by the user in 🎨 Images → 🧩 Add-ons',
  'sd:addons-folder': 'a folder picker the user answers (which SD app folder add-ons go into)',
  'sd:addons-open-folder': 'opens Explorer on the add-ons folder — a window for the user, not a control',
  'logins:list': 'saved logins (usernames) — secrets stay with the user',
  'logins:save': 'stores a password — secrets stay with the user',
  'llm:hf-token': 'stores the Hugging Face token — secrets stay with the user',
  'logins:delete': 'saved logins — secrets stay with the user',
  'logins:fill': 'types a saved password into a page — secrets stay with the user',
  'akowe:copy-token': 'the Akọwe connection key — secret',
  'akowe:reveal-token': 'the Akọwe connection key — secret',
  'akowe:regenerate-token': 'replaces the Akọwe connection key (breaks pairing) — a security decision for the user',
  'phone:info': 'the phone link carries an access token — secret',
  'phone:set-lan': 'opens the app to the local network — a security setting left to the user',
  // 📱 the phone app (phone-main.js): pairing a phone is the owner's own decision
  'phoneapp:window': 'opens the 📱 Phone window — the owner\'s',
  'phoneapp:status': 'the 📱 Phone window\'s own read; it carries the pairing key — secret',
  'phoneapp:set-enabled': 'lets phones on the Wi-Fi connect — a security setting left to the owner',
  'phoneapp:new-key': 'un-pairs every phone — the owner\'s',
  'phoneapp:secure': 'puts the phone app on the owner\'s Tailscale network with https — a security setting left to the owner',
  'external:open': 'opens any web address — not a direct control (specific tools open their own pages)',
  'terminal:run': 'free command execution — Alfred has no free code; Open Interpreter (optional, confirm-first, exact code shown) is the only code path',
  'terminal:input': 'free command execution (typing into the shell) — see terminal:run',
  'terminal:approve': 'approves a command an AI asked to run — a decision that stays with the user',
  'terminal:settings': 'can turn on auto-approve of commands — a security setting left to the user',
  'mcp:add': 'adding a tool server means choosing a program to run (or an address to trust) and handing it keys — that choice stays with the user (⚙ More settings → 🧰 Tools)',
  'tools:run': 'the butler\'s tool runner includes run-command / install-package (free code) — Alfred\'s direct tools cover the safe ones',
  'selector:pick': 'legacy picker (superseded by the 🎯 picker:* actions Alfred has)',
  'site:inspect': 'opens developer tools — developer-only',
  'window:toggle-collapse': 'window chrome',
  'wizard-window:close': 'window chrome',
  'feed-window:close': 'window chrome',
  'prompt-editor:close': 'window chrome',
  'sequence-editor:close': 'window chrome',
  'panes:sync': 'internal layout sync (not a user action)',
  'ui:log': 'internal UI logging (not a user action)',
  'sd:extras': 'internal: the Images tab\'s one-call bundle (upscalers, ControlNet, ADetailer, styles, scripts, options, workflows); Alfred reads each through sd_call (sd.upscalers, sd.controlnet.*, sd.adetailer.models, sd.styles, sd.scripts, sd.options.get, sd.workflows.list)',
  'sd:form-report': 'internal: the 🎨 Images window tells AutoInjector what its form shows; Alfred reads it with sd_call images.form.get and changes it with images.form.set',
  'sd:capabilities': 'internal: Alfred reads sd-api capabilities() directly when he builds his sd_call method list and schemas (alfred-main.js sdMethodsOf)',
  'akowe-view:tab': 'internal: the tab tells main it is showing (Alfred uses ui.show_tab / open_akowe_page)',
  'akowe-host:status': 'internal: only Akọwe\'s own page in the 📖 tab may ask (its 🎯 Reconnect buttons); Alfred reads the AIs\' state with his health tools',
  'akowe-host:reconnect': 'internal: only Akọwe\'s own page in the 📖 tab may ask (🎯 Reconnect); Alfred starts the same 🔢 setup with the picker / self-repair actions',
  'video:capabilities': 'internal: Alfred reads video-api capabilities() directly when he builds his video_call method list and schemas',
  'video:trailer-pick-file': 'opens a file chooser for the person at the screen (music / a picture for a trailer shot) — Alfred passes the file path straight to trailer.make',
  'lockers:set-enabled': 'the ⚙ Advanced switch that brings back the hidden AI lockers (file commands for the web AIs) — only the person at the screen turns it on, never an AI',
  'savestate:view': 'the 📂 read-only viewer of a save\'s backup text, for the person at the screen (whole chat replies) — Alfred lists saves with saves.list and loads one with saves.load',
  'sequence:draft': 'internal: the 🧵 Sequence editor picks up the steps a loaded save put back',
  'video:framepack-choose-folder': 'opens a folder chooser for the person at the screen — Alfred sets the FramePack folder by path through video_call video.settings { framepackDir }',
};
/** IPC channels that a dedicated Alfred tool covers (alfred-tools.js). */
const TOOL_CHANNELS = {
  'send:compose': 'send_to_ai',
  'selfrepair:probe': 'run_checkin',
  'logs:extract-all': 'export_logs',
  'image:generate': 'generate_image',
  'video:generate': 'generate_video',
  'video:status': 'video_status',
  'akowe:open-url': 'open_akowe_page',
  'akowe:run-resume': 'resume_run', // the 📚 panel's ▶ Resume on a stopped Make-a-book run
  'sd:status': 'sd_call:images.status', 'sd:detect': 'sd_call:sd.detect', 'sd:connect': 'sd_call:sd.connect', 'sd:generate': 'sd_call:images.generate',
  'sd:test': 'sd_call:images.test', 'sd:fix-retry': 'sd_call:images.fixAndRetry', 'sd:progress': 'sd_call:images.progress', 'sd:cancel': 'sd_call:images.cancel', 'sd:gallery': 'sd_call:images.gallery',
  'sdlib:list': 'sd_call:library.find', 'sdlib:scan': 'sd_call:library.scan', 'sdlib:locks': 'sd_call:library.locks',
  'sd:targets': 'sd_call:sd.targets', 'sd:start': 'sd_call:sd.start', 'sd:stop': 'sd_call:sd.stop',
  'sd:install-check': 'sd_call:sd.install.check', 'sd:install': 'sd_call:sd.install.install', 'sd:install-model': 'sd_call:sd.install.downloadModel', 'sd:install-cancel': 'sd_call:sd.install.cancel',
  'sd:img2img': 'sd_call:images.img2img', 'sd:inpaint': 'sd_call:images.inpaint', 'sd:upscale': 'sd_call:images.upscale',
  'sd:options-get': 'sd_call:sd.options.get', 'sd:options-set': 'sd_call:sd.options.set', 'sd:interrupt': 'sd_call:sd.interrupt', 'sd:skip': 'sd_call:sd.skip',
  'sd:refresh': 'sd_call:sd.refresh', 'sd:memory': 'sd_call:sd.memory', 'sd:workflows': 'sd_call:sd.workflows.list', 'sd:workflow-get': 'sd_call:sd.workflows.get',
  'sd:workflow-save': 'sd_call:sd.workflows.save', 'sd:workflow-delete': 'sd_call:sd.workflows.delete', 'sd:workflow-run': 'sd_call:sd.workflows.run',
  // 🎨 the second engine (ChatGPT) + reference views / sheets: images.generate with engine / purpose / view is the same path as sd:request
  'sd:remake': 'sd_call:images.remake', 'sd:recipes': 'sd_call:images.recipes.list', 'sd:judge': 'sd_call:images.judge', 'sd:improve': 'sd_call:images.improve',
  'sd:improve-stop': 'sd_call:images.improveStop', 'sd:make-best': 'sd_call:images.makeBest', 'sd:judge-status': 'sd_call:images.judgeStatus', 'sd:judge-settings': 'sd_call:images.judgeSettings',
  'sd:request': 'sd_call:images.generate', 'sd:chatgpt-status': 'sd_call:images.chatgptStatus', 'sd:chatgpt-cancel': 'sd_call:images.chatgptCancel', 'sd:chatgpt-settings': 'sd_call:images.chatgptSettings', 'sd:quality': 'sd_call:images.qualitySettings',
  // 🎬 the Video tab → the video module API (video-api.js) through video_call
  'video:full-status': 'video_call:video.status', 'video:models': 'video_call:video.models', 'video:settings': 'video_call:video.settings',
  'video:generate-t2v': 'video_call:video.generate', 'video:animate': 'video_call:video.animate', 'video:progress': 'video_call:video.progress',
  'video:cancel': 'video_call:video.cancel', 'video:gallery': 'video_call:video.gallery', 'video:test': 'video_call:video.test',
  'video:install-check': 'video_call:video.install.check', 'video:install-model': 'video_call:video.install.downloadModel',
  'video:install-all': 'video_call:video.install.installAll', 'video:install-cancel': 'video_call:video.install.cancel',
  // 🎞 book trailers (video-trailer.js) — also make_trailer for a book through Akọwe
  'video:trailer-make': 'video_call:trailer.make', 'video:trailer-status': 'video_call:trailer.status', 'video:trailer-cancel': 'video_call:trailer.cancel',
  'video:trailer-list': 'video_call:trailer.list', 'video:trailer-plan': 'video_call:trailer.plan',
  // 🎞 FramePack (framepack.js): found / models, warm-up, unload, the 2-second test
  'video:record': 'video_call:video.record', 'video:remake': 'video_call:video.remake', 'video:recipes': 'video_call:video.recipes.list',
  'video:judge': 'video_call:video.judge', 'video:improve': 'video_call:video.improve', 'video:improve-final': 'video_call:video.improveFinal',
  'video:improve-stop': 'video_call:video.improveStop', 'video:make-best': 'video_call:video.makeBest', 'video:estimate': 'video_call:video.estimate',
  'video:judge-settings': 'video_call:video.judgeSettings',
  'video:framepack-status': 'video_call:video.framepack.status', 'video:framepack-load': 'video_call:video.framepack.load',
  'video:framepack-unload': 'video_call:video.framepack.unload', 'video:framepack-test': 'video_call:video.framepack.test',
};

// Optional features that can be switched off: their actions are hidden (and refused) while off.
const FEATURES = { lockers: false }; // 📁 AI lockers are hidden by default
function setFeature(name, on) { if (Object.prototype.hasOwnProperty.call(FEATURES, name)) FEATURES[name] = on === true; }
function featureOn(name) { return FEATURES[name] === true; }
function isAvailable(entry) { return !!entry && (!entry.feature || featureOn(entry.feature)); }
/** The actions Alfred can use right now (ACTIONS stays the full fixed list, e.g. for the coverage test). */
function visible() { return ACTIONS.filter(isAvailable); }
function get(id) { const e = ACTIONS.find((a) => a.id === id) || null; return isAvailable(e) ? e : null; }
function schemaOf(entry) { return { type: 'object', properties: entry.args, required: entry.required, additionalProperties: false }; }
/** Compact list for the AI: ids with their argument names (titles/schemas via the app_help tool). */
function catalogText(changes) {
  return visible().filter((a) => a.changes === !!changes).map((a) => `${a.id}${Object.keys(a.args).length ? `(${Object.keys(a.args).map((k) => (a.required.includes(k) ? k : `${k}?`)).join(',')})` : ''}`).join(' ');
}
/** Titles + argument schemas, for the app_help tool. */
function help(prefix) {
  const p = String(prefix || '');
  return visible().filter((a) => !p || a.id.startsWith(p)).map((a) => ({ action: a.id, tool: a.changes ? 'app_control' : 'app_info', title: a.title, args: a.args, required: a.required }));
}

module.exports = { ACTIONS, EXCLUDED, TOOL_CHANNELS, get, schemaOf, catalogText, help, visible, isAvailable, setFeature, featureOn, SITES: S };
