'use strict';
// sd-images.e2e.js — the REAL app's 🎨 Images tab against a fake Forge (A1111 API)
// server and a folder of tiny synthetic .safetensors files: connect, status line,
// LoRA picker, Generate → picture saved with its settings, gallery, Library scan +
// edit, Start & install view. Screenshots go to SD_SHOT_DIR (or __screenshots__).
//   xvfb-run -a node test/e2e/sd-images.e2e.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { findWindow, makeAsserts, APP_DIR, SHOT_DIR, revealClick } = require('./helpers');
const { fakeA1111 } = require('../fixtures/fake-sd');

let electron;
try { electron = require('playwright')._electron; } catch (_) { console.error('needs playwright'); process.exit(2); }

function writeSafetensors(file, metadata) {
  const json = Buffer.from(JSON.stringify({ __metadata__: metadata, w: { dtype: 'F16', shape: [2], data_offsets: [0, 4] } }));
  const len = Buffer.alloc(8); len.writeBigUInt64LE(BigInt(json.length));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.concat([len, json, Buffer.from([1, 2, 3, 4])]));
}

async function main() {
  const { assert, state } = makeAsserts();
  const shotDir = process.env.SD_SHOT_DIR || SHOT_DIR;
  fs.mkdirSync(shotDir, { recursive: true });
  const shot = async (page, name) => { try { await page.screenshot({ path: path.join(shotDir, `${name}.png`) }); } catch (_) {} };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-'));
  const models = path.join(tmp, 'StabilityMatrix', 'Data', 'Models');
  writeSafetensors(path.join(models, 'Lora', 'odile_face.safetensors'), { ss_base_model_version: 'sd_v1', 'modelspec.trigger_phrase': 'odile woman' });
  writeSafetensors(path.join(models, 'Lora', 'xl_inkwash.safetensors'), { ss_base_model_version: 'sdxl_base_v1-0' });
  writeSafetensors(path.join(models, 'StableDiffusion', 'dreamshaper_8.safetensors'), { 'modelspec.architecture': 'stable-diffusion-v1' });
  { // a decoder-only "VAE" (TAESD-style): A1111 fails every picture with it (the case from the user's log)
    const json = Buffer.from(JSON.stringify({ __metadata__: {}, 'decoder.conv_in.weight': { dtype: 'F16', shape: [64, 4, 3, 3], data_offsets: [0, 4] } }));
    const len = Buffer.alloc(8); len.writeBigUInt64LE(BigInt(json.length));
    fs.mkdirSync(path.join(models, 'VAE'), { recursive: true });
    fs.writeFileSync(path.join(models, 'VAE', 'taesd_decoder.safetensors'), Buffer.concat([len, json, Buffer.from([1, 2, 3, 4])]));
  }
  const forge = await fakeA1111({ flavor: 'forge', loraFile: path.join(models, 'Lora', 'odile_face.safetensors'), badVae: 'taesd_decoder', tabs: true });
  // 🧩 Add-ons: a Forge folder as Stability Matrix lays it out, and a fake git (test/fixtures/fake-git.js)
  const forgeDir = path.join(tmp, 'StabilityMatrix', 'Data', 'Packages', 'stable-diffusion-webui-forge');
  for (const d of ['modules', 'modules_forge', 'extensions', path.join('extensions-builtin', 'sd_forge_controlnet')]) fs.mkdirSync(path.join(forgeDir, d), { recursive: true });
  fs.writeFileSync(path.join(forgeDir, 'launch.py'), '# fake forge');
  const gitWrapper = path.join(tmp, 'git');
  fs.writeFileSync(gitWrapper, `#!/bin/sh\nexec "${process.execPath}" "${path.join(__dirname, '..', 'fixtures', 'fake-git.js')}" "$@"\n`);
  fs.chmodSync(gitWrapper, 0o755);
  const userData = path.join(tmp, 'userdata');
  let file = null; // the picture the test makes (removed afterwards)
  const t0 = Date.now() - 1000;
  const app = await electron.launch({
    args: ['.', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', `--user-data-dir=${userData}`],
    cwd: APP_DIR,
    env: Object.assign({}, process.env, { AUTOINJECTOR_AKOWE_SERVER: '0', AUTOINJECTOR_SD_MODEL_DIRS: models, AUTOINJECTOR_SD_HOME: path.join(tmp, 'sdhome'), AUTOINJECTOR_SD_AUTOSTART: '0', AUTOINJECTOR_GIT: gitWrapper, FAKE_GIT_LOG: path.join(tmp, 'git.log') }),
  });
  try {
    const c = await findWindow(app, '#tab-app-images', 40000);
    assert(!!c, 'the control panel shows the 🎨 Images tab');
    if (!c) throw new Error('no window');
    await c.click('#tab-app-images');
    await c.waitForSelector('#images-tab:not([hidden])', { timeout: 10000 });
    assert(await c.evaluate(() => document.body.dataset.appTab === 'images'), 'the Images tab opens');
    await c.waitForFunction(() => /Not connected yet/.test(document.getElementById('sd-hint').textContent), null, { timeout: 10000 }).catch(() => {});
    await shot(c, '01-images-not-connected');

    await c.fill('#sd-url', forge.base);
    await c.click('#btn-sd-connect');
    await c.waitForFunction(() => /Connected to Forge/.test(document.getElementById('sd-status-text').textContent), null, { timeout: 15000 }).catch(() => {});
    const statusText = await c.textContent('#sd-status-text');
    assert(/✔ Connected to Forge on :\d+ — model dreamshaper_8/.test(statusText), `status line: "${statusText}"`);
    await c.waitForFunction(() => document.getElementById('sd-checkpoint').options.length > 1, null, { timeout: 10000 }).catch(() => {});
    assert((await c.$$eval('#sd-checkpoint option', (o) => o.length)) === 3, 'checkpoints listed from the SD app');

    await c.fill('#sd-prompt', 'portrait of a ferry captain, lantern light');
    await c.fill('#sd-lora-search', 'odile');
    await c.waitForSelector('.sd-sugg', { timeout: 10000 }).catch(() => {});
    const sug = await c.$('.sd-sugg');
    assert(!!sug, 'the LoRA picker suggests odile_face');
    if (sug) await sug.dispatchEvent('mousedown');
    await c.waitForSelector('.sd-chip', { timeout: 5000 }).catch(() => {});
    assert((await c.$$('.sd-chip')).length === 1, 'a LoRA chip was added');
    await shot(c, '02-images-generate-form');
    await c.click('#btn-sd-generate');
    await c.waitForFunction(() => /saved/.test(document.getElementById('sd-msg').textContent), null, { timeout: 20000 }).catch(() => {});
    const msg = await c.textContent('#sd-msg');
    assert(/1 picture saved/.test(msg), `Generate → "${msg.split('\n')[0]}"`);
    assert(/<lora:odile_face:0\.8>/.test(forge.state.lastTxt2img && forge.state.lastTxt2img.prompt), 'the WebUI received the prompt with <lora:odile_face:0.8>');
    const src = await c.getAttribute('#sd-preview', 'src');
    file = decodeURIComponent(new URL(src).pathname).replace(/^\/([A-Za-z]:)/, '$1');
    assert(fs.existsSync(file) && fs.existsSync(file.replace(/\.png$/, '.json')), 'the PNG and its settings sidecar are in the images/ folder');
    const rec = JSON.parse(fs.readFileSync(file.replace(/\.png$/, '.json'), 'utf8'));
    assert(rec.prompt.startsWith('portrait of a ferry captain') && rec.loras[0].name === 'odile_face' && rec.backend === 'a1111', 'the recorded settings let the picture be remade');
    await c.waitForFunction(() => document.querySelectorAll('#sd-gallery img').length > 0, null, { timeout: 5000 }).catch(() => {});
    assert((await c.$$('#sd-gallery img')).length >= 1, 'the gallery shows it');
    await shot(c, '03-images-result');

    // ---- PR #128: an SDXL checkpoint → its own size + DPM++ 2M/Karras + a default negative; a LoRA from the 🧩 browser
    await c.selectOption('#sd-checkpoint', 'juggernautXL_v9.safetensors [c9e3e68f89]');
    await c.waitForFunction(() => document.getElementById('sd-family').textContent === 'SDXL', null, { timeout: 5000 }).catch(() => {});
    assert(await c.textContent('#sd-family') === 'SDXL', 'choosing juggernautXL shows the SDXL badge');
    const xlSize = await c.evaluate(() => `${document.getElementById('sd-width').value}x${document.getElementById('sd-height').value}`);
    assert(['832x1216', '1024x1024', '1216x832'].includes(xlSize), `the size jumps to an SDXL size (${xlSize})`);
    await c.click('.sd-chip[data-name="odile_face"] button[aria-label="Remove odile_face"]');
    await c.click('#btn-sd-lora-browser');
    await c.waitForSelector('#sd-ld-grid .sd-ldcard[data-name="xl_ink"]', { timeout: 5000 }).catch(() => {});
    assert((await c.$$('#sd-ld-grid .sd-ldcard')).length >= 2, 'the 🧩 LoRA browser lists the LoRAs as cards');
    assert(/SDXL/.test(await c.textContent('#sd-ld-grid .sd-ldcard[data-name="xl_ink"] .sd-badge').catch(() => '')), 'xl_ink\'s card says SDXL (from its metadata)');
    await shot(c, '03d-images-lora-browser');
    await c.click('#sd-ld-grid .sd-ldcard[data-name="xl_ink"]');
    await c.click('#btn-sd-ld-close');
    await c.click('#sd-style-row [data-style="photo"]');
    await c.click('#btn-sd-generate');
    await c.waitForFunction(() => /saved/.test(document.getElementById('sd-msg').textContent) && !document.getElementById('btn-sd-generate').disabled, null, { timeout: 20000 }).catch(() => {});
    const xb = forge.state.lastTxt2img || {};
    assert(`${xb.width}x${xb.height}` === xlSize && xb.sampler_name === 'DPM++ 2M' && xb.scheduler === 'Karras' && xb.cfg_scale === 5.5 && xb.steps === 28, `Forge got SDXL settings: ${xb.width}×${xb.height}, ${xb.sampler_name} ${xb.scheduler}, ${xb.steps} steps, CFG ${xb.cfg_scale}`);
    assert(/<lora:xl_ink:0\.8>/.test(xb.prompt || '') && /RAW photo/.test(xb.prompt || '') && /lowres/.test(xb.negative_prompt || '') && /cartoon/.test(xb.negative_prompt || ''), 'the LoRA (<lora:xl_ink:0.8>), the Photo-real words and the default negative reach Forge');
    assert(/SDXL/.test(await c.textContent('#sd-preview-info')), 'the result says which checkpoint (SDXL) made it');
    await shot(c, '03e-images-sdxl-result');
    await c.click('#sd-style-row [data-style="photo"]');
    await c.click('.sd-chip[data-name="xl_ink"] button[aria-label="Remove xl_ink"]');
    await c.selectOption('#sd-checkpoint', 'dreamshaper_8.safetensors [879db523c3]');

    // ---- more settings: hires fix, then a real inpaint with the mask brush
    await revealClick(c, '#sd-sec-hires > summary');
    await c.check('#sd-hr-on');
    await c.fill('#sd-hr-scale', '1.5');
    await c.waitForFunction(() => [...document.getElementById('sd-hr-upscaler').options].some((o) => o.value === 'R-ESRGAN 4x+'), null, { timeout: 10000 }).catch(() => {});
    await c.selectOption('#sd-hr-upscaler', 'R-ESRGAN 4x+').catch(() => {});
    await c.click('#btn-sd-generate');
    await c.waitForFunction(() => /saved/.test(document.getElementById('sd-msg').textContent) && !document.getElementById('btn-sd-generate').disabled, null, { timeout: 20000 }).catch(() => {});
    const hb = forge.state.lastTxt2img || {};
    assert(hb.enable_hr === true && hb.hr_scale === 1.5 && hb.hr_upscaler === 'R-ESRGAN 4x+', `hires fix reaches Forge (enable_hr ${hb.enable_hr}, hr_scale ${hb.hr_scale}, hr_upscaler ${hb.hr_upscaler})`);
    await c.uncheck('#sd-hr-on');
    await revealClick(c, '#sd-sec-img2img > summary');
    await c.selectOption('#sd-i2i-mode', 'inpaint');
    await c.click('#btn-sd-i2i-current');
    await c.waitForFunction(() => { const i = document.getElementById('sd-i2i-img'); return i.complete && i.naturalWidth > 0 && document.getElementById('sd-mask-canvas').width === i.naturalWidth; }, null, { timeout: 10000 }).catch(() => {});
    await shot(c, '03b-images-inpaint-mask');
    // the canvas sits inside 🧰 Advanced picture settings — scroll it into view the way a person would
    await c.$eval('#sd-mask-canvas', (el) => el.scrollIntoView({ block: 'center' }));
    await c.waitForTimeout(200);
    const box = await c.$eval('#sd-mask-canvas', (el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
    await c.mouse.move(box.x + box.w * 0.3, box.y + box.h * 0.3);
    await c.mouse.down();
    await c.mouse.move(box.x + box.w * 0.6, box.y + box.h * 0.6, { steps: 5 });
    await c.mouse.up();
    await c.selectOption('#sd-ip-fill', 'latent noise');
    await c.click('#btn-sd-generate');
    await c.waitForFunction(() => /saved/.test(document.getElementById('sd-msg').textContent) && !document.getElementById('btn-sd-generate').disabled, null, { timeout: 20000 }).catch(() => {});
    const ib = forge.state.lastTxt2img || {};
    assert(forge.state.lastPath === '/sdapi/v1/img2img' && ib.init_images && ib.init_images[0] && ib.mask && ib.inpainting_fill === 2, `inpaint reaches Forge's /img2img with the picture, a mask and the fill (${forge.state.lastPath})`);
    let maskOk = false;
    try { const buf = Buffer.from(ib.mask, 'base64'); maskOk = buf.subarray(1, 4).toString() === 'PNG' && buf.length > 60; } catch (_) {}
    assert(maskOk, 'the brushed mask arrives as a real PNG');
    await c.selectOption('#sd-i2i-mode', '');
    await revealClick(c, '#sd-sec-adv > summary');
    await c.fill('#sd-opt-key', 'CLIP_stop_at_last_layers');
    await c.fill('#sd-opt-value', '2');
    await c.click('#btn-sd-opt-set');
    await c.waitForFunction(() => /is now 2/.test(document.getElementById('sd-opt-msg').textContent), null, { timeout: 10000 }).catch(() => {});
    assert(forge.state.options.CLIP_stop_at_last_layers === 2, 'Advanced → settings menu: Set changes the option in Forge');
    const caps = await c.evaluate(() => window.api.sd.capabilities());
    assert(caps && caps.ok && caps.backend === 'a1111' && caps.operations.some((o) => o.name === 'images.inpaint' && o.supported) && caps.operations.length > 40, `capabilities() over IPC: ${caps && caps.operations ? caps.operations.length : 0} operations for the connected Forge`);
    await shot(c, '03c-images-advanced');

    await c.click('#sd-sub-library');
    await c.click('#btn-sd-lib-scan');
    // Wait for the cards this check looks for, not just "3 cards": the scan fills the list in steps, and reading it
    // after the first 3 arrived missed one of them on a busy CI runner (7 of 8 listed, PR #105).
    await c.waitForFunction(() => { const t = [...document.querySelectorAll('.sd-libcard .sd-nm')].map((e) => e.textContent).join('\n'); return /odile_face/.test(t) && /xl_inkwash/.test(t) && /dreamshaper_8/.test(t); }, null, { timeout: 15000 }).catch(() => {});
    const names = await c.$$eval('.sd-libcard .sd-nm', (els) => els.map((e) => e.textContent));
    assert(names.some((n) => /odile_face/.test(n)) && names.some((n) => /xl_inkwash/.test(n)) && names.some((n) => /dreamshaper_8/.test(n)), `the library lists the synthetic models (${names.length})`);
    const xlCard = await c.$('.sd-libcard[data-compat="hard"]');
    assert(!!xlCard, 'the SDXL LoRA is flagged as the wrong base for the SD1.5 checkpoint');
    await c.click('.sd-libcard[data-id="lora:odile_face"]');
    await c.waitForSelector('#sd-lib-editor:not([hidden])', { timeout: 5000 }).catch(() => {});
    await c.fill('#sd-ed-tags', 'face, heroine');
    await c.click('#btn-sd-ed-save');
    await c.waitForFunction(() => /Saved/.test(document.getElementById('sd-ed-msg').textContent), null, { timeout: 5000 }).catch(() => {});
    assert(/Saved/.test(await c.textContent('#sd-ed-msg')), 'tags saved in the library');
    const libJson = JSON.parse(fs.readFileSync(path.join(userData, 'sd-library.json'), 'utf8'));
    assert(libJson.user['lora:odile_face'] && libJson.user['lora:odile_face'].tags.includes('heroine'), 'stored in AutoInjector\'s own sd-library.json');
    await shot(c, '04-images-library');

    await revealClick(c, '#sd-sub-locks');
    await c.fill('#sd-lk-character', 'Odile');
    await c.fill('#sd-lk-loras', 'odile_face:0.75');
    await c.fill('#sd-lk-prompt', 'short silver hair, navy wool coat');
    await c.click('#btn-sd-lk-save');
    await c.waitForSelector('.sd-lockitem', { timeout: 5000 }).catch(() => {});
    assert((await c.$$('.sd-lockitem')).length === 1, 'a character lock was saved');
    await shot(c, '05-images-locks');

    // ---- a VAE that can't be loaded: labelled in the dropdown, a red box with the fix, one click fixes it
    await c.click('#sd-sub-generate');
    if (!(await c.$eval('#sd-sec-more', (d) => d.open))) await c.click('#sd-sec-more > summary'); // the VAE is under ⚙ More settings (PR #128)
    const vaeLabel = await c.$eval('#sd-vae', (sel) => { const o = [...sel.options].find((x) => x.value === 'taesd_decoder'); return o ? o.textContent : ''; });
    assert(/not a full VAE/.test(vaeLabel), `the VAE dropdown flags the decoder-only file ("${vaeLabel}")`);
    await c.selectOption('#sd-vae', 'taesd_decoder');
    assert(/decoder-only/.test(await c.textContent('#sd-vae-warn')), 'picking it shows a warning under the dropdown');
    await c.click('#btn-sd-generate');
    await c.waitForSelector('#sd-error:not([hidden])', { timeout: 20000 }).catch(() => {});
    const errMsg = await c.textContent('#sd-error-msg');
    assert(/The VAE you picked \(“taesd_decoder”\) can't be loaded/.test(errMsg), `the red box explains the 500: "${errMsg.slice(0, 90)}…"`);
    assert(/AutoencoderKL/.test(await c.textContent('#sd-error-raw')), 'details hold what Forge said');
    await shot(c, '05b-images-vae-error');
    const optsBefore = forge.state.optionsSet.length;
    await c.click('#sd-error-actions button[data-fix="vae-automatic"]');
    await c.waitForFunction(() => /saved/.test(document.getElementById('sd-msg').textContent) && !document.getElementById('btn-sd-generate').disabled, null, { timeout: 20000 }).catch(() => {});
    assert(/VAE is now Automatic/.test(await c.textContent('#sd-msg')) && await c.$eval('#sd-error', (e) => e.hidden) && (await c.inputValue('#sd-vae')) === '', '"Use Automatic VAE and retry" → the picture is made, the box goes away, the form says Automatic');
    assert(forge.state.optionsSet.slice(optsBefore).some((o) => o.sd_vae === 'Automatic') && forge.state.options.sd_vae === 'Automatic', 'Forge\'s own sd_vae setting is Automatic now');

    // ---- 🧩 Add-ons: point it at the Forge folder, install one (fake git), see "restart", the re-check, Remove,
    //      and Forge's own Extensions page in an in-app window with its Extensions tab clicked
    const fr = await c.evaluate((d) => window.api.sd.addonsFolder(d), forgeDir);
    assert(fr && fr.ok && fr.kind === 'forge', `the Forge folder is remembered (${fr && fr.message})`);
    await revealClick(c, '#sd-sub-addons');
    await c.waitForSelector('#sd-ao-catalog .sd-ao-item[data-id="regional-prompter"]', { timeout: 15000 }).catch(() => {});
    assert(/built in/.test(await c.textContent('#sd-ao-catalog .sd-ao-item[data-id="controlnet"]').catch(() => '')), 'ControlNet shows as built into Forge');
    assert(/extensions/.test(await c.textContent('#sd-ao-where')), 'the panel shows Forge\'s add-ons folder');
    await shot(c, '06a-images-addons');
    await c.click('#sd-ao-catalog .sd-ao-item[data-id="regional-prompter"] button[data-install]');
    await c.waitForFunction(() => /is installed/.test(document.getElementById('sd-ao-msg').textContent), null, { timeout: 30000 }).catch(() => {});
    assert(/✔ Regional Prompter is installed/.test(await c.textContent('#sd-ao-msg')), `Install → "${(await c.textContent('#sd-ao-msg')).split('\n')[0]}"`);
    const rpDir = path.join(forgeDir, 'extensions', 'sd-webui-regional-prompter');
    assert(fs.existsSync(path.join(rpDir, '.git', 'config')) && !fs.existsSync(path.join(rpDir, 'RAN_INSTALL_PY')), 'it was cloned into Forge\'s extensions folder (its code not run)');
    assert(/restart Forge/.test(await c.textContent('#sd-ao-catalog .sd-ao-item[data-id="regional-prompter"]')) && await c.$eval('#sd-ao-restart', (e) => !e.hidden), 'Forge doesn\'t list it yet → "restart Forge to turn it on"');
    assert(/restart it in Stability Matrix/.test(await c.textContent('#sd-ao-restart-note')), 'Forge wasn\'t started here → restart it in Stability Matrix');
    await shot(c, '06b-images-addons-installed');
    forge.state.extensions.push({ name: 'sd-webui-regional-prompter', remote: 'https://github.com/hako-mikan/sd-webui-regional-prompter.git', enabled: true });
    await c.click('#btn-sd-ao-refresh');
    await c.waitForFunction(() => /✔ installed/.test(document.querySelector('#sd-ao-catalog .sd-ao-item[data-id="regional-prompter"]').textContent), null, { timeout: 15000 }).catch(() => {});
    assert(/✔ installed/.test(await c.textContent('#sd-ao-catalog .sd-ao-item[data-id="regional-prompter"]')), 'after the restart, ↻ Check again → ✔ installed');
    await c.evaluate(() => { window.confirm = () => true; });
    await c.click('#sd-ao-installed .sd-ao-item[data-name="sd-webui-regional-prompter"] button:has-text("Remove")');
    await c.waitForFunction(() => /_removed/.test(document.getElementById('sd-ao-msg').textContent), null, { timeout: 15000 }).catch(() => {});
    assert(!fs.existsSync(rpDir) && fs.readdirSync(path.join(forgeDir, '_removed')).some((n) => /^sd-webui-regional-prompter-/.test(n)), 'Remove → moved to the _removed folder');
    await c.click('#btn-sd-ao-openpage');
    const extWin = await findWindow(app, '#fake-ext-tab[data-clicked="1"]', 30000);
    assert(!!extWin, 'Open Forge\'s own Extensions page → an in-app window with its Extensions tab clicked');
    if (extWin) { await shot(extWin, '06c-forge-extensions-window'); }
    await c.waitForFunction(() => /Extensions page/.test(document.getElementById('sd-ao-msg').textContent), null, { timeout: 10000 }).catch(() => {});

    await c.click('#sd-sub-setup');
    await c.waitForFunction(() => document.getElementById('sd-install-check').textContent.length > 10, null, { timeout: 15000 }).catch(() => {});
    assert(/free/.test(await c.textContent('#sd-install-check')), 'Start & install shows the disk-space check');
    await shot(c, '06-images-setup');
  } finally {
    await app.close().catch(() => {});
    await forge.close();
    if (file) for (const f of [file, file.replace(/\.png$/, '.json')]) { try { fs.unlinkSync(f); } catch (_) {} }
    if (file) { // and the other pictures this run made (hires, inpaint)
      const dir = path.dirname(file);
      try { for (const n of fs.readdirSync(dir)) { const f = path.join(dir, n); if (/^(sd|img2img|inpaint|upscale)-.*\.(png|json)$/.test(n) && fs.statSync(f).mtimeMs >= t0) fs.unlinkSync(f); } } catch (_) {}
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`\n${state.passed} passed, ${state.failed} failed`);
  process.exit(state.failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
