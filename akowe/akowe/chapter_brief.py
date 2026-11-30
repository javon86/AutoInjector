"""The writing brief of one chapter: what the C02 writer (and the editor) get besides the outline and the C01 context.

* ``pov``: the narrator / point-of-view character — name, who they are, their planned backstory (A01 identity,
  background, role and FACT facts) and the instruction that the name and at least one planned detail reach the page
  (P11-lite: in the first book the narrator's planned name and backstory never appeared).
* ``voice_cards`` / ``other_voices``: the voice cards (P17) and the sheet essentials (P7) of the characters present in
  this chapter (POV, the scene cards' characters, names the outline chapter mentions; all characters when none can be
  told), bounded by ``characters.voice_brief`` (full cards for at most 4, one line each for the rest, a hard size).
* ``scene_cards``: the chapter's scene cards (P8) when they were made for this outline revision.
* ``planned_details``: outline facts of this chapter that concern a character (planned names and details).
* ``story_rules`` (P9): the story-rules ledger entries this chapter needs (hard rules and protected mysteries first,
  then beliefs / things seen to happen its plan mentions), bounded by ``story_rules.chapter_rules``.
* ``world_texture`` (P10): a few world details (the ones its scene cards use first), each with what it can cause.
* ``must_show`` (P11): "must reach the page" details of the character sheets assigned to this chapter.
* ``story_beats`` (📐 story_shape.py): "this chapter must deliver the story beat …" when the author chose a story
  shape and a beat falls in this chapter.
* ``story_stage`` (📚 story_kind.py): the stage of the book's kind of story this chapter serves ("This chapter
  serves the stage “The nightmare” of this Overcoming the Monster story (chapters 9–11) …") and the kind's promise.
* ``promises`` (📜 promise_ledger.py): the set-ups this chapter must plant and the payoffs that fall due here.
* ``voice_notes`` (🗣 voice_test.py) / ``subtext_note`` (💬 subtext_check.py): characters of this chapter whose
  dialogue read alike in the chapters already written, and a note when earlier dialogue said feelings outright.
* 🎬 ``ending_brief`` / ``facts_to_cite`` (ending_writer.py, ⚡ runs): the ending checklist of the last and the climax
  chapter, and the established facts (with their chapters) this chapter's plan relies on.
* ``scope`` (🧭 scope_guard.py) and ``who_knows`` (🤫 knowledge_grid.py): the characters and places this chapter's plan
  uses (late in the book: nothing new may start), and who knows each secret at this point / what stays hidden.
* ``story_choices`` (P12): the author's style choices (and the ending-state matrix in the last chapter).
* ``length`` (P15): the chapter's word target, scenes and words per scene, and whether it is written scene by scene.
* ``narrator_style`` (P25): the author's own style card (style_card.py) when the book writes in the author's style
  — or, without a card, the book's own narrator voice chosen at the start of a ⚡ run (``auto: true``, human_voice.py).
* ✍ ``human_voice`` (human_voice.py): what never to write (the best-known AI phrases, clichés and patterns, built from
  ai_tells.json), the craft rules (vary sentence length, concrete details, subtext, messy dialogue, end on action or
  image, no repeated gestures) and this book's own repeat offenders so far (no AI), ≤ 1 900 characters.
* 🧠 ``quality_lessons`` (quality_history.py): the author's lessons from the last books, the editor categories that
  scored low in this book's earlier chapters, an avoid-list (similes, phrases and plain-word tics already used), the
  tide and day facts so far with any clock contradiction (must_fix) and the reading-level floor, ≤ 1 400 characters.
* ``character_details`` (B5): accepted Character Forge dossier fields with only the letters the chapter needs (E; A on
  a character's first appearance; F / M when the plan reads like a fight / powers), ≤ 2 500 characters
  (``forge.chapter_brief``).

* ``character_mode`` (character_mode.py): how the story treats the characters (character-led / balanced / plot-led),
  always, with one rule.
* ``world_details`` / ``fixed_details`` (⏱ story_details.py): the accepted details of the places, items and magic this
  chapter names, and the 🔒 details earlier chapters already used (they must match). ``meta.detail_refs`` lists every
  dossier part the brief carried (locked once the chapter is approved).

* 🧠 ``needed_details`` / ``earlier_moments`` / ``needs_list`` (needs_list.py, smart memory): when the chapter's scene
  cards carry a needs list, the writer gets exactly the listed Book Bible sections of the listed records (accepted
  values, each with its code), short passages of the earlier chapters it names, and only the ledger sections it asks
  for — instead of ``character_details`` / ``world_details`` / ``fixed_details`` and the whole ledger. The always-on
  parts stay. Without a needs list: everything as before (keyword guessing). ``meta["smart_memory"]`` (when built with
  ``measure``): the brief's size against the old way's.

P14: a book made with parts of the pipeline switched off (pipeline.py: scenes / voices / rules / planned) gets no
scene cards / voice cards / story rules and texture / must-show details here, even when such data exists.
* ``rules``: how to use all of this, in plain sentences.
* Section 7 (continuity.py): ``physical_state`` (P32), ``character_state`` (P35) at the end of the earlier chapters
  (approved tracked state only), ``two_readings`` of the protected mysteries (P33) and ``version_changes`` of a rerun /
  variant (P34); bounded to about 3 500 characters, one rule each. Off when the pipeline's scenes switch is off.
  📒 story_ledger.py adds ``previous_chapter_end`` (the last ~1 500 characters of the chapter before),
  ``story_so_far`` (a few lines per chapter, older ones compressed) and ``story_ledger`` (injuries, items, who is
  alive, where everyone is, names, time, travel, who knows what, relationships, numbers — the people in THIS chapter
  first), each with its own budget.
* ``series_state`` (📚 series.py): in book 2+ of a series, each present character as the book before left them (looks,
  belongings, abilities, relationships, status), ≤ 2 400 characters.
* ``story_map`` (🗺 story_map.py): the approved (✔) and locked (🔒, on the page) connections of the characters in this
  chapter and of the places / items / groups its plan names, each with its link code (L12), in three tiers (both ends
  here, then 🔒, then ✔), ≤ 1 400 characters; what did not fit is listed as cut (H13).

Prompt budget of the brief (characters of JSON): voice cards ≤ 7 000, scene cards ≤ 6 × ~1 500, story rules ≤ 2 500,
world texture ≤ 1 200, must-show ≤ 5 × 160, story choices ≤ 1 600, length ≤ 400 — about 22 000 at most, typically
6 000–10 000.

Pure reads of the store (records and companion settings); never calls an AI, never raises (a missing brief must never
stop a chapter from being written).
"""
from __future__ import annotations

import json
import logging

from . import characters as chars_mod
from . import brief_cuts
from . import needs_list
from . import scenes as scenes_mod

log = logging.getLogger("akowe.chapter_brief")

MAX_PLANNED = 10
RULES = {
    "scenes": ("Write the chapter scene by scene from context.writing_brief.scene_cards, in order: show each scene's "
               "place and time; every character present pushes for their own goal (the hidden agenda stays hidden — "
               "show it in what they do, avoid or bargain for); the obstacle from the world really gets in the way and "
               "costs something; the change happens; the 'unsaid' stays unsaid (never stated by a character or the "
               "narrator)."),
    "voices": ("Dialogue: every character talks as their voice card says (context.writing_brief.voice_cards: rhythm, "
               "register, vocabulary, favourite phrases, habits, how they talk under pressure, what they talk around, how they "
               "deflect a question); "
               "never give two characters the same calm, explaining register; nobody uses their never_words; nobody "
               "announces their feelings. With the names hidden, a reader should still know who speaks."),
    "pov": ("The point-of-view character is context.writing_brief.pov: use their name on the page (in dialogue or "
            "narration) and let at least one planned detail of their backstory (pov.backstory) show in this chapter "
            "when it fits — through action or memory, not a summary."),
    "main": ("The book's ONE main character (the protagonist) is context.writing_brief.main_character: write their "
             "name exactly as given (never a different spelling or a new name), keep them the centre of the book, and "
             "when main_character.in_this_chapter is true they are in this chapter on the page."),
    "planned": ("Planned details in context.writing_brief.planned_details belong in this chapter: make them reach "
                "the page."),
    "story_rules": ("Story rules (context.writing_brief.story_rules): never break a hard rule and keep every rule "
                    "inside its scope and limits — an exception the story uses must stay within the stated limits; a "
                    "belief stays what a character believes (the narrator never confirms it as fact, even when a later "
                    "scene needs it); something seen to happen is shown, its cause is not explained; a protected "
                    "mystery stays unexplained (nobody explains it, not even the narrator)."),
    "must_show": ("These details must reach the page in this chapter (context.writing_brief.must_show): show each one "
                  "through action, dialogue or memory — a name must be written on the page."),
    "character_details": ("Character details (context.writing_brief.character_details) are the author's approved "
                          "Character Forge facts this chapter needs (appearance on a first appearance, fighting, "
                          "powers and their limits, essential on-page details): keep every one exactly; show them "
                          "through action and description, never as a list."),
}


def _clip(v, n: int = 300) -> str:
    return " ".join(str(v or "").split())[:n]


def _chapter_item(outline: dict, chapter_id: str) -> dict | None:
    for it in (outline.get("data") or {}).get("chapters") or []:
        for f in it.get("facts") or []:
            if isinstance(f, dict) and f.get("predicate") == "plan.item_id" and f.get("value") == chapter_id \
                    and f.get("subject_id") == chapter_id:
                return it
    return None


def _forge_details(store, pid, branch, outline, chapter_id, present, cs, texts, scenes_on: bool = True,
                   used: dict | None = None) -> list:
    """🗂 B5: the Character Forge letters each present character needs here — E always, A on their first appearance
    (no earlier outline chapter or its scene cards mention them), F / M when the chapter's plan reads like a fight /
    powers. Only accepted dossier fields; the voice card and sheet parts (V, P) are already in voice_cards. Never
    raises."""
    try:
        from . import forge  # noqa: PLC0415
        from .book_path import BookPath  # noqa: PLC0415
        order = [c["chapter_id"] for c in BookPath.outline_chapters(None, outline)]
        earlier = order[:order.index(chapter_id)] if chapter_id in order else []
        seen = set()
        for cid in earlier:
            it = _chapter_item(outline, cid) or {}
            facts = [f for f in it.get("facts") or [] if isinstance(f, dict)]
            t = [str(it.get("summary") or "")] + [str(f.get("value")) for f in facts if isinstance(f.get("value"), str)]
            ids = [f.get("subject_id") for f in facts] + [f.get("value") for f in facts if isinstance(f.get("value"), str)]
            entry = scenes_mod.get_entry(store, pid, branch, outline["record_id"], cid)
            cards = scenes_mod.brief_cards(entry) if scenes_on and scenes_mod.usable(entry, outline) else []
            names = [n for c in cards for n in (c.get("characters") or [])] + \
                [g.get("character") for c in cards for g in (c.get("goals") or [])]
            seen |= {c["record_id"] for c in chars_mod.present_in(cs, *t, *[n for n in names if n], ids=ids)}
        letters = {c["record_id"]: forge.letters_for(texts, c["record_id"] not in seen) for c in present}
        out = forge.chapter_brief(store, pid, branch, present, letters)
        if used is not None:  # ⏱ which dossier fields the chapter relies on (locked once it is approved)
            by_label = {}
            for k, f in forge.FIELDS.items():
                by_label.setdefault(f["label"], k)
            rid_of = {c["name"]: c["record_id"] for c in present}
            for o in out:
                rid = rid_of.get(o.get("name"))
                if rid:
                    used[rid] = [by_label[lab] for lab in o.get("details") or {} if lab in by_label]
        return out
    except Exception:  # noqa: BLE001 - a brief is best effort
        log.exception("character details for the brief failed")
        return []


def _pov_view(c: dict) -> dict:
    attrs = c.get("attributes") or {}
    backstory = [_clip(attrs[k]) for k in ("background", "identity", "goals") if isinstance(attrs.get(k), str)
                 and attrs[k].strip()]
    backstory += [f"{f.get('predicate')}: {_clip(f.get('value'), 160)}" for f in c.get("facts") or []
                  if f.get("assertion_type") == "FACT" and f.get("predicate") != "entity.name"
                  and f.get("subject_id") == c["subject_id"]][:6]
    return {"name": c["name"], "id": c["subject_id"], "role": _clip(attrs.get("role"), 200),
            "backstory": backstory[:8]}


def _main_character(store, pid, branch, cs: list, present: list, pov) -> tuple[dict, str] | None:
    """★ ({name, id, story_role, in_this_chapter, is_pov}, record_id) of the book's ONE main character (the stored
    protagonist tag, story_roles), or None when the book has none yet. Never raises."""
    try:
        from . import story_roles  # noqa: PLC0415
        prot = story_roles.protagonist_of(store, pid, branch)
        if prot is None:
            return None
        c = next((x for x in cs if x["record_id"] == prot["record_id"]), None)
        rid = prot["record_id"]
        return ({"name": prot["name"], "id": prot.get("subject_id"), "story_role": story_roles.PROTAGONIST,
                 "in_this_chapter": any(x["record_id"] == rid for x in present),
                 "is_pov": bool(pov and pov["record_id"] == rid),
                 **({"role": _clip((c.get("attributes") or {}).get("role"), 200)} if c else {})}, rid)
    except Exception:  # noqa: BLE001
        log.exception("could not find the main character for the chapter brief")
        return None


def build(store, pid: str, branch: str, outline: dict | None, chapter_id: str, *, use_needs: bool = True,
          measure: bool = False) -> tuple[dict | None, dict]:
    """(brief or None, meta) for one outline chapter. meta = numbers and IDs only (stored with the chapter).
    🧠 ``use_needs``: follow the chapter's needs list when it has one (needs_list.py); ``measure``: also build the
    old way and put both sizes in ``meta["smart_memory"]``."""
    meta = {"characters": [], "voice_cards": 0, "summarized": False, "scene_cards": None, "pov": None, "chars": 0}
    try:
        if not outline or not isinstance(outline.get("data"), dict):
            return None, meta
        from . import pipeline as pipeline_mod  # noqa: PLC0415
        flags = pipeline_mod.of_store(store, pid)  # P14: a book made with parts of the pipeline switched off
        item = _chapter_item(outline, chapter_id) or {}
        facts = [f for f in item.get("facts") or [] if isinstance(f, dict)]
        fv = {f.get("predicate"): f.get("value") for f in facts if f.get("subject_id") == chapter_id}
        cs = chars_mod.canon_characters(store, pid, branch, approved_only=True) or \
            chars_mod.canon_characters(store, pid, branch)
        pov_id = fv.get("plan.pov_id")
        pov = next((c for c in cs if pov_id and pov_id in (c["subject_id"], c["record_id"])), None)
        if pov is None and isinstance(pov_id, str) and pov_id:
            from . import story_roles  # noqa: PLC0415
            pov = story_roles.find(cs, pov_id)  # a misspelt / name-like POV ("odille-marsh", "O. Marsh")
        entry = scenes_mod.get_entry(store, pid, branch, outline["record_id"], chapter_id)
        cards = scenes_mod.brief_cards(entry) if scenes_mod.usable(entry, outline) and flags["scenes"] else []
        names = [n for c in cards for n in (c.get("characters") or [])] + \
            [g.get("character") for c in cards for g in (c.get("goals") or [])]
        texts = [str(fv.get("plan.objective") or ""), str(item.get("summary") or "")] + \
            [str(f.get("value")) for f in facts if isinstance(f.get("value"), str)]
        ids = [pov_id] + [f.get("subject_id") for f in facts] + \
            [v for f in facts for v in (f.get("value") if isinstance(f.get("value"), list) else [f.get("value")])
             if isinstance(v, str)]
        present = chars_mod.present_in(cs, *texts, *[n for n in names if n], ids=ids)
        if pov and pov not in present:
            present.insert(0, pov)
        if not present:
            present = list(cs)
        vb = chars_mod.voice_brief(store, pid, branch, present, first=pov["record_id"] if pov else None) \
            if flags["voices"] else {"cards": [], "others": [], "summarized": False}
        char_ids = {c["subject_id"] for c in cs} | {c["record_id"] for c in cs}
        planned, cut = [], []  # cut: H13 — what did not fit, said in plain words (brief_cuts.py)
        for f in facts:
            if f.get("subject_id") == chapter_id and str(f.get("predicate") or "").startswith("plan."):
                continue
            if f.get("subject_id") in char_ids or str(f.get("predicate") or "").startswith("entity."):
                planned.append(f"{f.get('subject_id')} {f.get('predicate')}: {_clip(f.get('value'), 200)}")
        brief_cuts.note(cut, "planned details", planned[MAX_PLANNED:])
        planned = planned[:MAX_PLANNED]
        if vb.get("summarized"):
            cut.append("voice cards: shortened to their essentials (too many characters for full cards)"
                       + (f" — one line only for {', '.join(vb['short'][:6])}" if vb.get("short") else ""))
        brief = {"pov": _pov_view(pov) if pov else None, "voice_cards": vb["cards"], "other_voices": vb["others"],
                 "scene_cards": cards, "planned_details": planned}
        main = _main_character(store, pid, branch, cs, present, pov)  # ★ every chapter knows who the book is about
        if main:
            brief["main_character"] = main[0]
            meta["protagonist"] = main[1]
        used: dict = {}
        # 🧠 smart memory: the chapter's needs list (made with its scene cards) says exactly which Book Bible
        # sections the writer gets; without one (older books / plans) the keyword guessing below, as before
        needs = None
        if use_needs and flags["voices"]:
            needs = needs_list.of_chapter(store, pid, branch, outline, chapter_id)
        if needs:
            from .book_path import BookPath  # noqa: PLC0415
            order_ = [c["chapter_id"] for c in BookPath.outline_chapters(None, outline)]
            number = order_.index(chapter_id) + 1 if chapter_id in order_ else None
            nb = needs_list.brief_parts(store, pid, branch, needs, number=number, cut=cut)
            details = []
            if nb["details"]:
                brief["needed_details"] = nb["details"]
            if nb["earlier"]:
                brief["earlier_moments"] = nb["earlier"]
            brief["needs_list"] = nb["line"]
            meta["needs"] = {"line": nb["line"], "empty": nb["empty"][:12], "earlier": len(nb["earlier"]),
                             "records": len(nb["details"])}
            refs = dict(nb["refs"])
        else:
            details = _forge_details(store, pid, branch, outline, chapter_id, present, cs, texts, flags["scenes"],
                                     used=used) if flags["voices"] else []
            if details:  # 🗂 B5: approved dossier fields with only the letters this chapter needs (≤ 2 500 chars)
                brief["character_details"] = details
            refs = {f"character:{rid}": keys for rid, keys in used.items() if keys}
        from . import character_mode  # noqa: PLC0415 - 🧑 ⚖ 🗺 how the story treats the characters
        cmode = character_mode.of_store(store, pid)
        brief["character_mode"] = character_mode.brief(cmode)
        world, fixed = [], []
        if flags["voices"] and not needs:  # ⏱ story_details.py: places / items / magic, and the 🔒 fixed parts
            from . import story_details  # noqa: PLC0415
            wused: dict = {}
            world = story_details.world_brief(store, pid, branch, outline, chapter_id, used=wused)
            refs.update({k: v for k, v in wused.items() if v})
            fixed = story_details.fixed_details(store, pid, branch, [c["record_id"] for c in present])
            if world:
                brief["world_details"] = world
            if fixed:
                brief["fixed_details"] = fixed
        extra = _section4(store, pid, branch, outline, chapter_id, cards, texts)
        cut += [c for c in extra.pop("_cut", []) if (flags["rules"] or not c.startswith("story rules"))
                and (flags["planned"] or not c.startswith("must-show"))]  # switched off is not "cut"
        if cut:
            meta["cut"] = cut
        if not flags["rules"]:
            extra.pop("story_rules", None)
            extra.pop("magic_rules", None)
            extra.pop("world_texture", None)
        if not flags["planned"]:
            extra.pop("must_show", None)
        if needs and not needs_list.world_wanted(needs, "world_texture"):
            extra.pop("world_texture", None)  # 🧠 world details (W55) only when the needs list asks for them
        brief.update({k: v for k, v in extra.items() if v})
        try:  # 📐 the story beat(s) of the author's story shape this chapter must deliver
            from . import story_shape  # noqa: PLC0415
            beats = story_shape.writer_brief(store, pid, branch, outline, chapter_id)
        except Exception:  # noqa: BLE001
            log.exception("could not add the story beats to the brief")
            beats = []
        if beats:
            brief["story_beats"] = beats
        try:  # 📚 the stage of the book's kind of story this chapter serves
            from . import story_kind  # noqa: PLC0415
            stages = story_kind.writer_brief(store, pid, branch, outline, chapter_id)
        except Exception:  # noqa: BLE001
            log.exception("could not add the story stage to the brief")
            stages = []
        if stages:
            brief["story_stage"] = stages
        try:  # 📜 the promise ledger: what this chapter plants and which payoffs are due here
            from . import promise_ledger  # noqa: PLC0415
            promises = promise_ledger.writer_brief(store, pid, branch, outline, chapter_id)
        except Exception:  # noqa: BLE001
            log.exception("could not add the promises to the brief")
            promises = []
        if promises:
            brief["promises"] = promises
        try:  # 🔢 running tallies: the counts the story set up so far, what was lost, what did not add up
            from . import tallies  # noqa: PLC0415
            tally = tallies.writer_brief(store, pid, branch, outline, chapter_id)
        except Exception:  # noqa: BLE001
            log.exception("could not add the running tallies to the brief")
            tally = None
        if tally:
            brief["running_tallies"] = tally
        try:  # 🗣 voices that read alike on the page so far / 💬 lines that said too much (voice_test, subtext_check)
            from . import subtext_check, voice_test  # noqa: PLC0415
            vnotes = voice_test.writer_brief(store, pid, branch, [c["name"] for c in present])
            snote = subtext_check.writer_brief(store, pid, branch, chapter_id)
        except Exception:  # noqa: BLE001
            log.exception("could not add the voice / subtext notes to the brief")
            vnotes, snote = [], None
        if vnotes:
            brief["voice_notes"] = vnotes
        if snote:
            brief["subtext_note"] = snote
        length = _length(store, pid, outline)
        if length:
            brief["length"] = length
        rules = []
        if cards:
            rules.append(RULES["scenes"])
        if vb["cards"] or vb["others"]:
            rules.append(RULES["voices"])
        if pov:
            rules.append(RULES["pov"])
        if main:
            rules.append(RULES["main"])
        if planned:
            rules.append(RULES["planned"])
        if brief.get("story_rules"):
            rules.append(RULES["story_rules"])
        if brief.get("magic_rules"):
            from .magic_rules import WRITER_RULE as MAGIC_RULE  # noqa: PLC0415
            rules.append(MAGIC_RULE)
        if brief.get("world_texture"):
            from .texture import RULE as TEXTURE_RULE  # noqa: PLC0415
            rules.append(TEXTURE_RULE)
        if brief.get("must_show"):
            rules.append(RULES["must_show"])
        if brief.get("story_beats"):
            rules.append(story_shape.WRITER_RULE)
        if brief.get("story_stage"):
            rules.append(story_kind.WRITER_RULE)
        if brief.get("promises"):
            rules.append(promise_ledger.WRITER_RULE)
        if brief.get("running_tallies"):
            from .tallies import RULE as TALLY_RULE  # noqa: PLC0415
            rules.append(TALLY_RULE)
        if brief.get("voice_notes"):
            rules.append(voice_test.WRITER_RULE)
        if brief.get("subtext_note"):
            rules.append(subtext_check.WRITER_RULE)
        if brief.get("character_details"):
            rules.append(RULES["character_details"])
        if brief.get("needed_details"):
            rules.append(needs_list.RULE)
        if brief.get("earlier_moments"):
            rules.append(needs_list.EARLIER_RULE)
        if world:
            rules.append(story_details.WORLD_RULE)
        if fixed:
            rules.append(story_details.FIXED_RULE)
        rules.append(character_mode.writer_rule(cmode))
        trade = _trade_terms(store, pid, branch, texts + [json.dumps(cards, ensure_ascii=False)])  # P31
        if trade:
            from .terms import RULE as TERMS_RULE  # noqa: PLC0415
            brief["trade_terms"] = trade
            rules.append(TERMS_RULE)
        rules += extra.get("choice_rules") or []
        try:  # 📚 a later book of a series: each character as the previous book left them
            from . import series as series_mod  # noqa: PLC0415
            sstate, _n = series_mod.writer_brief(store, pid, branch, [c["record_id"] for c in present])
        except Exception:  # noqa: BLE001
            log.exception("series state of chapter %s", chapter_id)
            sstate = []
        if sstate:
            brief["series_state"] = sstate
            rules.append(series_mod.BRIEF_RULE)
        try:  # 📚 …and each place, item and group as the previous book left them (series_world.py)
            from . import series as series_mod  # noqa: PLC0415
            sworld = series_mod.world_brief(store, pid, branch)
        except Exception:  # noqa: BLE001
            log.exception("series world of chapter %s", chapter_id)
            sworld = []
        if sworld:
            brief["series_world"] = sworld
            rules.append(series_mod.WORLD_RULE)
        # Section 7 (P32-P35): continuity tracked from the earlier chapters (continuity.py; never raises)
        if flags["scenes"]:
            from . import continuity  # noqa: PLC0415
            from .book_path import BookPath  # noqa: PLC0415
            cont = continuity.section(store, pid, branch, [c["chapter_id"] for c in BookPath.outline_chapters(
                None, outline)], chapter_id, [c["name"] for c in present], cut=cut)
            rules += cont.pop("continuity_rules", [])
            brief.update(cont)
            if needs:  # 🧠 only the running-notes sections the needs list asked for (the story so far stays)
                needs_list.filter_ledger(brief, needs)
            if cut:  # H13: the continuity part's own cuts join the ⚠️ "what was cut" list (brief_cuts.py)
                meta["cut"] = cut
        try:  # 🗺 the story map's approved / 🔒 locked connections of the people and places in this chapter
            from . import story_map  # noqa: PLC0415
            from .book_path import BookPath  # noqa: PLC0415
            order_m = [c["chapter_id"] for c in BookPath.outline_chapters(None, outline)]
            smap = story_map.brief(store, pid, branch, [c["name"] for c in present],
                                   order_m.index(chapter_id) + 1 if chapter_id in order_m else None, cut,
                                   texts + [json.dumps(cards, ensure_ascii=False)])
        except Exception:  # noqa: BLE001
            log.exception("story map of chapter %s", chapter_id)
            smap = []
        if smap:
            brief["story_map"] = smap
            rules.append(story_map.RULE)
            if cut:
                meta["cut"] = cut
        if length:
            from . import lengths as lengths_mod  # noqa: PLC0415
            rules.append(lengths_mod.rule(length))
        brief.pop("choice_rules", None)
        style = _narrator_style(store, pid)  # P25 (Section 7c): the author's own narrating style, when chosen
        if style:  # ✍ or the book's own narrator voice, chosen at the start of a ⚡ run (human_voice.py)
            from .human_voice import rule_for  # noqa: PLC0415
            brief["narrator_style"] = style
            rules.append(rule_for(style))
        hv = _human_voice(store, pid, branch, outline, chapter_id, cut)  # ✍ never write these; this book's repeats
        if hv:
            from .human_voice import RULE as HV_RULE  # noqa: PLC0415
            brief["human_voice"] = hv
            rules.append(HV_RULE)
            meta["human_voice"] = {"chars": len(json.dumps(hv, ensure_ascii=False)),
                                   "own": len(hv.get("this_book_so_far") or [])}
            if cut:
                meta["cut"] = cut
        from . import quality_history  # noqa: PLC0415 - 🧠 lessons: last books, this book so far, avoid, clock
        ql = quality_history.brief_block(store, pid, branch, outline, chapter_id, cut)
        if ql:
            brief["quality_lessons"] = ql
            rules.append(quality_history.BRIEF_RULE)
            meta["quality_lessons"] = {"chars": len(json.dumps(ql, ensure_ascii=False)),
                                       "parts": sorted(ql)}
            if cut:
                meta["cut"] = cut
        try:  # 📊 the whole-book budgets over in the chapters before; their over-used similes out of what it rereads
            from . import book_budgets  # noqa: PLC0415
            bb = book_budgets.writer_block(store, pid, branch, outline, chapter_id, cut)
            if bb:
                brief["book_budgets"] = bb
                rules.append(book_budgets.BRIEF_RULE)
                if cut:
                    meta["cut"] = cut
            if book_budgets.reread_filter(brief, store, pid, branch, outline, chapter_id):
                rules.append(book_budgets.REREAD_RULE)
                meta["reread_filtered"] = True
        except Exception:  # noqa: BLE001
            log.exception("book budgets of chapter %s", chapter_id)
        try:  # 🤫 before the point a reader may work out the twist: do not confirm or over-signal it
            from . import twist_guard  # noqa: PLC0415
            from .book_path import BookPath  # noqa: PLC0415
            order_t = [c["chapter_id"] for c in BookPath.outline_chapters(None, outline)]
            tg = twist_guard.writer_block(store, pid, branch, order_t.index(chapter_id) + 1
                                          if chapter_id in order_t else None, len(order_t))
        except Exception:  # noqa: BLE001
            log.exception("twist guard of chapter %s", chapter_id)
            tg = None
        if tg:
            brief["twist_guard"] = tg
            rules.append(twist_guard.WRITER_RULE)
            meta["twist_guard"] = {"until": tg["may_be_worked_out_from_chapter"], "secrets": len(tg["secrets"])}
        try:  # 🧭 scope guard + 🤫 who knows what at this point of the story (scope_guard.py, knowledge_grid.py)
            from . import knowledge_grid, scope_guard  # noqa: PLC0415
            scope = scope_guard.writer_block(store, pid, branch, outline, chapter_id)
            who_knows = knowledge_grid.writer_block(store, pid, branch, outline, chapter_id)
        except Exception:  # noqa: BLE001
            log.exception("scope / who knows what of chapter %s", chapter_id)
            scope, who_knows = None, []
        if scope:
            brief["scope"] = scope
            rules.append(scope_guard.WRITER_RULE)
            meta["scope"] = {"late": scope["late_in_book"]}
        if who_knows:
            brief["who_knows"] = who_knows
            rules.append(knowledge_grid.WRITER_RULE)
            meta["who_knows"] = len(who_knows)
        try:  # 🗳 the writers' room's decision for this chapter (a ⚡ run's pick; writers_room.py)
            from . import writers_room  # noqa: PLC0415
            room = writers_room.chapter_decision(store, pid, branch, chapter_id)
        except Exception:  # noqa: BLE001
            log.exception("writers' room decision of chapter %s", chapter_id)
            room = None
        if room:
            brief["writers_room"] = room
            rules.append(writers_room.BRIEF_RULE)
        try:  # ✍ the first page chosen from two drafts (a ⚡ run's chapter 1; first_page.py)
            from . import first_page  # noqa: PLC0415
            fp = first_page.brief_block(store, pid, branch, chapter_id)
        except Exception:  # noqa: BLE001
            log.exception("first page of chapter %s", chapter_id)
            fp = None
        if fp:
            brief["first_page"] = fp
            rules.append(first_page.BRIEF_RULE)
        try:  # 🎬 the ending checklist (last / climax chapter) and the facts this chapter relies on (ending_writer.py)
            from . import ending_writer  # noqa: PLC0415
            ew, ew_rules = ending_writer.writer_parts(store, pid, branch, outline, chapter_id,
                                                      texts + [json.dumps(cards, ensure_ascii=False)],
                                                      needs=bool(needs))
        except Exception:  # noqa: BLE001
            log.exception("ending writer of chapter %s", chapter_id)
            ew, ew_rules = {}, []
        brief.update(ew)
        rules += ew_rules
        brief["rules"] = rules
        if not (ew or cards or vb["cards"] or vb["others"] or pov or planned or room or fp or extra.get("story_rules")
                or extra.get("world_texture") or extra.get("story_choices") or length or style
                or brief.get("character_details") or main or world or fixed or brief.get("needed_details")
                or brief.get("earlier_moments") or brief.get("story_beats") or brief.get("story_stage") or brief.get("promises")
                or (tg and tg["secrets"] != [twist_guard.GENERIC])  # 🤫 real secrets alone make a brief
                or any(k in brief for k in ("physical_state", "character_state", "two_readings", "version_changes",
                                            "previous_chapter_end", "story_so_far", "story_ledger",
                                            "series_state", "series_world", "story_map"))):
            return None, meta
        meta.update(characters=[c["record_id"] for c in present], voice_cards=len(vb["cards"]),
                    other_voices=len(vb["others"]), summarized=vb["summarized"],
                    scene_cards={"version": entry["version"], "status": entry.get("status"), "scenes": len(cards)}
                    if cards else None, pov=pov["record_id"] if pov else None,
                    story_rules=len(brief.get("story_rules") or []), texture=len(brief.get("world_texture") or []),
                    must_show=len(brief.get("must_show") or []), story_beats=len(beats) or None,
                    story_stage=len(stages) or None, promises=len(promises) or None, choices=bool(brief.get("story_choices")),
                    length={k: length[k] for k in ("target_words", "scenes", "scene_by_scene")} if length else None,
                    pipeline=None if all(flags.values()) else {k: v for k, v in flags.items()},
                    continuity=[k for k in ("physical_state", "character_state", "two_readings", "version_changes",
                                            "previous_chapter_end", "story_so_far", "story_ledger")
                                if k in brief] or None,
                    narrator_style=bool(style), series_state=len(brief.get("series_state") or []) or None,
                    story_map=len(brief.get("story_map") or []) or None,
                    detail_refs=refs or None, character_mode=cmode,
                    chars=len(json.dumps(brief, ensure_ascii=False)))
        if needs and measure:  # 🧠 how big the old way (keyword guessing) would have been, for the size metric
            old, _m = build(store, pid, branch, outline, chapter_id, use_needs=False)
            old_n = len(json.dumps(old, ensure_ascii=False)) if old else 0
            meta["smart_memory"] = {"chars": meta["chars"], "old_chars": old_n,
                                    "saved_pct": round(100 * (old_n - meta["chars"]) / old_n) if old_n else 0}
        return brief, meta
    except Exception:  # noqa: BLE001 - a brief is help for the writer, never a reason to fail the chapter
        log.exception("could not build the writing brief of chapter %s", chapter_id)
        return None, meta


def _human_voice(store, pid: str, branch: str, outline: dict, chapter_id: str, cut: list) -> dict | None:
    """✍ The "sounding human" block (human_voice.py): what never to write (from ai_tells.json), the craft rules and
    this book's own repeat offenders in the chapters before (no AI). Never raises."""
    try:
        from . import human_voice  # noqa: PLC0415
        earlier = human_voice.earlier_chapters(store, pid, branch, outline, chapter_id)
        return human_voice.brief(earlier, cut)
    except Exception:  # noqa: BLE001
        log.exception("could not add the sounding-human block to the brief")
        return None


def _narrator_style(store, pid: str) -> dict | None:
    """P25 (Section 7c): the style card of a book that writes in the author's own style (never raises)."""
    try:
        from . import style_card  # noqa: PLC0415
        return style_card.brief_for(store, pid)
    except Exception:  # noqa: BLE001
        log.exception("could not add the narrator style to the brief")
        return None


def _length(store, pid: str, outline: dict) -> dict | None:
    """P15: the chapter's word target, scenes and words per scene (from the book's length preset and the number of
    chapters in this outline). Never raises."""
    try:
        from . import lengths as lengths_mod  # noqa: PLC0415
        proj = store.project(pid)
        st = json.loads(proj["settings"] or "{}") if proj else {}
        if isinstance(st, dict) and (st.get("selftest") or st.get("workflow_test")):
            return None  # 🧪 Test everything / the workflow test: one call per chapter, as before (a smoke test)
        n = len((outline.get("data") or {}).get("chapters") or []) or None
        return lengths_mod.of_book(store, pid, n)
    except Exception:  # noqa: BLE001
        log.exception("could not add the length to the brief")
        return None


def _trade_terms(store, pid: str, branch: str, texts: list) -> list:
    """P31: verified trade terms (with notes), terms marked wrong (with what to write) and research-needed terms the
    plan mentions. Never raises."""
    try:
        from . import terms as terms_mod  # noqa: PLC0415
        return terms_mod.chapter_brief(terms_mod.get_entry(store, pid, branch), " ".join(t for t in texts if t))
    except Exception:  # noqa: BLE001 - guidance, never a reason to fail the chapter
        log.exception("could not add the trade terms to the brief")
        return []


def _section4(store, pid: str, branch: str, outline: dict, chapter_id: str, cards: list, texts: list) -> dict:
    """Story rules (P9), world texture (P10), must-show details (P11) and story choices (P12) for one chapter; each
    part is optional and never raises."""
    out = {}
    try:
        from . import story_choices, story_rules  # noqa: PLC0415
        from . import texture as texture_mod  # noqa: PLC0415
        from .book_path import BookPath  # noqa: PLC0415
        order = [c["chapter_id"] for c in BookPath.outline_chapters(None, outline)]
        last = bool(order) and order[-1] == chapter_id
        choices = story_choices.of_store(store, pid)
        card_text = " ".join(json.dumps(c, ensure_ascii=False) for c in cards or [])
        out["story_rules"] = story_rules.chapter_rules(story_rules.get_entry(store, pid, branch), *texts, card_text,
                                                       mystery_mode=story_choices.mystery_mode(choices), last=last)
        given = {r.get("rule") for r in out["story_rules"]}  # H13: say which rules did not fit
        brief_cuts.note(out.setdefault("_cut", []), "story rules",
                        [r["text"] for r in story_rules.active(story_rules.get_entry(store, pid, branch))
                         if r["text"] not in given])
        out["world_texture"] = texture_mod.chapter_brief(texture_mod.get_entry(store, pid, branch), cards, *texts)
        from . import magic_rules  # noqa: PLC0415 - ✨ the rules of the abilities in this chapter + the ledger
        out["magic_rules"] = magic_rules.brief_part(store, pid, branch, order.index(chapter_id) + 1 if chapter_id in
                                                    order else None, [*texts, card_text])
        out["story_choices"] = story_choices.brief(choices, ending=last)
        out["choice_rules"] = story_choices.rules(choices, ending=last)
    except Exception:  # noqa: BLE001 - guidance, never a reason to fail the chapter
        log.exception("could not add the story rules / texture / choices to the brief")
    try:
        from . import planned as planned_mod  # noqa: PLC0415
        shim = planned_mod.shim(store, pid, branch)
        assigned = planned_mod._must_show_assignment(store, pid, branch, planned_mod.chapters_info(shim, outline))
        every = [f"{who}: {it}" for who, it in assigned.get(chapter_id, [])]
        out["must_show"] = every[:planned_mod.MUST_SHOW_BRIEF]
        brief_cuts.note(out.setdefault("_cut", []), "must-show details", every[planned_mod.MUST_SHOW_BRIEF:])
    except Exception:  # noqa: BLE001
        log.exception("could not add the must-show details to the brief")
    return out
