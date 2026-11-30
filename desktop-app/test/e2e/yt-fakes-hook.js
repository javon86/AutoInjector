'use strict';
// yt-fakes-hook.js — TEST ONLY, loaded into the app's main process by test/e2e/youtube.e2e.js (app.evaluate,
// right after the launch): require('./yt-media') / require('./yt-upload') get the stand-ins from
// test/fixtures/yt-fakes.js (real tiny ffmpeg files), because those two parts live on other branches.
require('../fixtures/yt-fakes').install(require('module'), { withUpload: process.env.YT_E2E_UPLOAD === '1' });
