# 🧑‍🎨 Avatars

<!-- The lead merges core's sections (channels, shapes, events) with this one. -->

## Look — keeping the same person

`av-look.js` is the identity engine: the same face, the same person, in any outfit, pose or place. It has no
Electron in it; everything comes in through `deps`:

```
deps = { sd, comfyBase, library, judge, faceSimilarity, root | dirOf, log, a1111Base, timeoutMs }
  sd          sd-studio.js (requestFrom, status) — the 🎨 Images engine (Forge / A1111 / reForge / SD.Next)
  comfyBase   the ComfyUI address (string or function) — av-look builds and runs its own graphs there
  library     sd-library.js — the 🎨 character locks
  judge       { compare(ref, img) } (two pictures) or { judge(img, opts) } / a function (the 🧑‍⚖️ judge service)
  root        the app's avatars folder (files go to <root>/<id>/refs and <root>/<id>/renders), or dirOf(avatar)
```

| Call | Returns |
|---|---|
| `capabilities(deps, {avatar})` | `{method, label, backend, available:[…], missing:[{method, what, why, install, oneClick?, extra?}], extras:{pose, pose_from_photo, face_fix, face_check}, notes}` |
| `makeReferences(avatar, {count, views, upload:{path, consent}}, deps)` | `[paths]` in `refs/` (candidates; the user marks one main) |
| `render(avatar, {outfit, pose, place, expression, camera, lighting, style, aspect, pose_image, seed, check, reroll, face_fix}, deps)` | `{ok, path, method, label, seed, same, rerolled, notes}` in `renders/` (+ a `.json` sidecar) |
| `samePerson(avatar, imagePath, deps)` | `{score 0..1 \| null, ok true\|false\|null, by:'face'\|'judge'\|'none', banded?}` |
| `lockFor(avatar, deps)` / `syncLock(avatar, deps)` | the 🎨 lock object / the saved lock (store its id in `look.lock_id`) |

Failures throw an `Error` with `.code` and a plain-words `.message` (e.g. `NO_CONSENT`, `SD_NOT_CONNECTED`, `NO_LOOK`,
`BAD_IMAGE`, `BAD_ASPECT`, ComfyUI codes). `outfit` / `pose` / `place` take a preset id or name from the avatar's
wardrobe / poses / places, or free text. `aspect`: 1:1, 2:3 (default), 3:2, 3:4, 4:3, 9:16, 16:9.
`camera`: close-up, portrait, half, full, or free text.

### The methods, strongest first

The strongest one that is really installed is used. ComfyUI's live `/object_info` decides — a node it does not
list is never used, every graph is validated before it is queued (`yt-comfy.js` `newGraph` / `validateGraph`, now
exported for reuse).

| Method | Where | Nodes / units used |
|---|---|---|
| InstantID | ComfyUI, SDXL only | InstantIDModelLoader, InstantIDFaceAnalysis, ControlNetLoader (InstantID), ApplyInstantID |
| PuLID | ComfyUI, SDXL only | PulidModelLoader, PulidEvaClipLoader, PulidInsightFaceLoader, ApplyPulid |
| IP-Adapter FaceID | ComfyUI | IPAdapterUnifiedLoaderFaceID (FACEID PLUS V2 …), IPAdapterFaceID |
| IP-Adapter Plus Face | ComfyUI | IPAdapterUnifiedLoader (PLUS FACE), IPAdapterAdvanced |
| ControlNet face reference | Forge / A1111 | an InstantID (SDXL) / FaceID Plus / FaceID / CLIP IP-Adapter unit — names from the WebUI's own `/controlnet` lists |
| img2img | any | the reference picture as the start (denoise 0.6) |
| seed | any | the lock's seed and words only |

On top, when installed: an openpose ControlNet from a pose picture (ComfyUI: ControlNetLoader +
ControlNetApplyAdvanced, the picture read by OpenposePreprocessor / DWPreprocessor; A1111: an openpose unit), and a
face pass (ComfyUI Impact Pack FaceDetailer + UltralyticsDetectorProvider; A1111 ADetailer). The prompt is the
lock's trigger words, then the never-changing identity facts (`identity_text`, then the face / eyes / hair / skin /
markings / physique fields), then expression, outfit, pose, place, camera, lighting, style. Clothing and accessories
of the profile are left out (the outfit replaces them).

### What to install (exact names)

- **InstantID** — custom node `ComfyUI_InstantID` (cubiq). `ip-adapter.bin` (InstantX/InstantID) → `models/instantid/`;
  the InstantID ControlNet (`diffusion_pytorch_model.safetensors`, ControlNetModel folder of InstantX/InstantID, renamed
  so its name has "instantid") → `models/controlnet/`; antelopev2 → `models/insightface/models/antelopev2/`; Python
  `insightface` + `onnxruntime(-gpu)`. SDXL checkpoints only.
- **PuLID** — custom node `PuLID_ComfyUI` (cubiq). `ip-adapter_pulid_sdxl_fp16.safetensors` → `models/pulid/`;
  EVA02-CLIP-L-14-336 downloads itself; antelopev2 as above; Python `facexlib insightface onnxruntime ftfy timm`. SDXL only.
- **IP-Adapter FaceID** — custom node `ComfyUI_IPAdapter_plus` (cubiq). `ip-adapter-faceid-plusv2_sd15.bin` (or `_sdxl.bin`)
  → `models/ipadapter/`; `ip-adapter-faceid-plusv2_sd15_lora.safetensors` → `models/loras/`;
  `CLIP-ViT-H-14-laion2B-s32B-b79K.safetensors` → `models/clip_vision/`; Python `insightface`.
- **IP-Adapter Plus Face** — the same custom node. `ip-adapter-plus-face_sd15.safetensors` or
  `ip-adapter-plus-face_sdxl_vit-h.safetensors` → `models/ipadapter/`; CLIP-ViT-H-14 → `models/clip_vision/`.
- **Forge / A1111** — ControlNet is built into Forge / reForge; A1111 needs `sd-webui-controlnet`. IP-Adapter models
  (`ip-adapter-faceid-plusv2_sd15.bin` + LoRA + `insightface`, or `ip-adapter-plus-face_sd15.safetensors`; for SDXL
  InstantID `ip-adapter_instant_id_sdxl.bin` + `control_instant_id_sdxl.safetensors`) → `models/ControlNet`.
- **Pose** — an openpose ControlNet model; ComfyUI also `comfyui_controlnet_aux` to read a pose from a photo.
- **Face pass** — ComfyUI `ComfyUI-Impact-Pack` + `ComfyUI-Impact-Subpack` + `face_yolov8m.pt` → `models/ultralytics/bbox/`;
  A1111 / Forge: ADetailer.
- **Face similarity** — custom node `ComfyUI_FaceAnalysis` (cubiq) with `insightface` (or dlib).

One click: every custom node above goes through the existing add-on installer (`sd-addons.js` `install(inst, {url})`
or a catalog id) — `missing[].oneClick` says which (`{kind:'addon', app, url|id}`). Model files have no one-click
install; the text names each file and its folder.

### References and consent

`makeReferences` makes candidates per view (front, three_quarter, side; `count` 1–4 each) from the identity text
with a neutral outfit and a plain background. Before a main reference exists they are plain pictures; after, new
views are anchored to the main one. An uploaded picture is taken **only** with `upload.consent === true` (the tick
"this is me / I have permission"); otherwise `NO_CONSENT` with plain words. Uploads get a sidecar noting the consent.

### Same person

`samePerson` order: an injected `faceSimilarity` → ComfyUI face analysis (FaceAnalysisModels + FaceEmbedDistance,
cosine distance; those nodes do not hand a number back through the API, so the check runs at thresholds and gives
a **band**: 0.8 / 0.6 pass, 0.4 / 0.2 fail, `banded: true`) → the AI judge (`compare` with both pictures when
provided; else the one-picture judge's "looks like the character" score against the written identity, 1–10 → 0..1,
pass ≥ 0.6) → `{score:null, ok:null, by:'none'}` with the reason (never a made-up score). `render` re-rolls once with
a new seed when `ok === false`, keeps the better picture and deletes the other.

### The lock in 🎨 Images / 🎬 Video / 📺 YouTube

`sd-library` locks may now carry `refs` (paths, main first, ≤ 6) and `identity_method` — only when given, so old
locks are byte-for-byte as before. `applyLock` adds `identity: {ref, refs, method}` when the lock has refs and the
caller gave no `initImage` (`scene.identity === false` turns it off). `sd-studio buildRequest` passes it on,
`image-provider` keeps it (paths only) and, at generate time:
- ComfyUI → `av-look.comfyGenerateWithIdentity`: the usual 🎨 graph, then the identity nodes put in front of every
  sampler that used the base model (InstantID also rewires the conditioning), validated; when not installed, the
  plain picture with a soft warning.
- Forge / A1111 → `av-look.a1111WithIdentity`: the face unit(s) added to `controlnet` (+ the FaceID LoRA when listed);
  when the WebUI can't, unchanged with a soft warning.

Logs (`av-look`): op, method, backend, codes, numbers — never profile text, prompts or paths.
