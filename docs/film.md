# Short films (experimental)

`film.ts` turns a **story idea** or a **screenplay** (in any language) into a short-film plan: screenplay, characters
with looks and voices, locations, reference pictures, shots and one MiniMax H3 reference-to-video request per clip. It is a
separate pipeline next to the music-video one (`index.ts`) and shares only the LLM client, the settings, the renderer and a
few helpers with it. Films live in `films/<id>/`, not in `projects/`.

**Status: experimental, the whole way runs.** From an idea or a screenplay to a finished film: reference pictures and clips are
rendered with ComfyUI (the model speaks the dialogue and makes its own sound) and assembled into `<id>.mp4`, with subtitles, matched
levels and an optional score. What a finished clip says is for you to listen to - nothing checks it automatically (see [Design
decisions](#design-decisions)).

## Quick start

Needs [Bun](https://bun.com) and an LLM server - the same one as the music-video pipeline (`bun run setup llm`, see the
[README](../README.md#setup)). Rendering the pictures also needs a ComfyUI server (`bun run setup render`).

| Command | What it does |
|---------|--------------|
| `bun install` | once |
| `bun run setup llm` | once: connect the LLM server |
| `bun run film:init` | create a film: idea or screenplay, style, length, language, resolution |
| `bun run film:replace-character [film-id]` | wizard: swap a character's reference picture for your own (or one that came out wrong) and update its description - see [Replacing a character](#replacing-a-character) |
| `bun film.ts <film-id>` | run all steps; finished steps are cached, an edited input redoes what depends on it |
| `bun film.ts <film-id> --redo=cast` | redo a step and everything built on it (several: `--redo=outline,screenplay`) |
| `bun film.ts <film-id> --render=images` | also render the reference pictures of the characters and locations with ComfyUI |
| `bun film.ts <film-id> --render=videos [--only=clip-005,clip-006]` | render the clips (all, or only some - try one first) |
| `bun film.ts <film-id> --render=videos --only=clip-005 --again` | render the named clips **again with a new seed** (every one is GPU time; `--only` is required): the old version is put away in `old/attempts/`. A clip that goes on from the last frame of one of them is named - it is not rendered again unless you name it too |
| `bun film.ts <film-id> --render=final [--only=clip-005,clip-006]` | assemble `films/<id>/<id>.mp4` from the rendered clips; with `--only` a try-out, `<id>-partial.mp4`. `--render=all` = images, then videos, then the film |
| `bun run film:check-joins <film-id> [--only=clip-005]` | the cuts within a scene, checked by a model that reads pictures - see [Checking the cuts](#checking-the-cuts) |
| `bun run film:gallery` | `films/index.html`: every film on one page - the film to watch, cast and places, links to the shot list and the screenplay |
| `bun run film:migrate <film-id> <copy-of-the-old-film-folder> [--apply]` | after a changed plan (renumbered clips): clips whose prompt is the same keep their video under the new number. Without `--apply` only the result is shown |
| `bun test` | tests for the pure parts (`lib/film/film.test.ts`) |
| `bun film.ts <film-id> --llm-model=… --llm-url=… --llm-key=… --comfy=http://a:8188,…` | another LLM / ComfyUI servers for this run only |

`bun run film <film-id>` is the same as `bun film.ts <film-id>`. Typical session: `film:init` → `bun film.ts <id>` → read
`films/<id>/screenplay.fountain` and the clip prompts → edit `project.json` if something is off → `bun film.ts <id>
--render=images`.

## Creating a film

```bash
bun run film:init
```

The wizard asks for the film id, whether you start from an idea or a screenplay (typed, or read from a file), a visual
style (typed, from a file, or from the built-in list), the target length of an idea, and optionally the dialogue
language and the image and video resolution. It writes `films/<id>/` and prints the command to run it.

An idea is free text: title and tone, who is in it, what happens. The outline step plans the scenes from it:

```
# input/idea.txt
The Last Rehearsal - a quiet two-minute short film, realistic, night.

Vyvian, a rock singer in her late thirties with long silver-white hair, still in her stage costume, comes back at night
to the old Aurora Theatre, where she played her first show twenty years ago. Tomorrow it will be torn down.
Emil, the old stage manager (seventies, grey cardigan, a ring of keys), lets her in through the side door. They walk the
backstage corridor and talk: she was so nervous that night she threw up behind the curtain.
```

A screenplay in Fountain (title page, sluglines, cues in capitals, parentheticals - the second one after a line is the script's own translation). What its lines must say so the film shows it - events with their cause, dialogue in its own letters - is in [screenplay-guide.md](screenplay-guide.md); give that page to an LLM that writes or edits one:

```
# input/screenplay.txt
Title: Blackwood
Language: en

EXT. BLACKWOOD FOREST - DAY

LEO (32), in pristine outdoor gear, holds a phone up to the sky. No signal.

LEO
(muttering)
Great.

EXT. STONE CLEARING - DUSK

A woman sorts blackened roots on a flat stone. She does not turn.

@MORWENNA
(in archaic French)
Tu tardes.
(You're late.)
```

By hand: `films/<id>/input/idea.txt` **or** `input/screenplay.txt` (the screenplay wins if both exist), optionally
`input/style.txt` and `config.json`. `style.txt` holds style tags or a sentence (e.g.
`noir, cyberpunk, rain-soaked 35mm`). Without it the look brief chooses the look from the film's genre, tone and
setting - live action, unless the story asks for another medium. Edit or replace it and the look is redone.

A `screenplay.txt` in **Fountain** is read by code, not by the model, so no line can be dropped, reworded or given to
another speaker. Read: title page (`Title:`, `Language:`), sluglines (`INT.` `EXT.` `INT./EXT.` `I/E`, forced with `.`),
character cues in capitals or forced with `@` (with `(V.O.)` `(O.S.)` `(O.C.)` `(CONT'D)`), parentheticals before a line
(delivery) and after it (the script's own translation), action (also forced with `!`). Left out: transitions, notes
`[[...]]`, boneyard `/* */`, sections and synopses. The model then only annotates place and time in English, the
language of each line and its delivery, and tidies the action lines. Free text, dual dialogue (`^`) and text before the
first slugline are not Fountain for this reader: the model structures them as before, and the source is checked in both
directions (a lost line stops the run, `--allow-import-gaps` goes on anyway).

## Steps

| # | Step (`--redo=`) | What it does | Built on |
|---|------------------|--------------|----------|
| 1 | `brief`      | Title, dialogue language, logline, genre, tone, setting | – |
| 2 | `outline`    | Idea only: characters (look and voice) and scenes with planned seconds | brief |
| 3 | `screenplay` | Idea: writes the script from the outline. Screenplay: structures it - **every line of dialogue is checked against the source** and asked again if the model reworded one | brief, outline |
| 3b | `scriptNotes` | What the script contradicts itself in. The pipeline's own script (an idea) is repaired in up to 2 rounds; a handed-in screenplay is only reported - it is the writer's - unless `--fix-script` asks for the repair (up to 3 rounds) | screenplay |
| 4 | `cast`       | Characters (aliases = every cue the script uses, look, voice, voice-only for a narrator) and locations; every speaker and slugline must resolve. Extras, crowds and ghosts are scene description, not characters | screenplay |
| 5 | `summary`    | Short summary, for the look design | screenplay |
| 6 | `lookBrief`  | The film look - extends `style.txt` | summary |
| 7 | `characterLooks`, `characterDescriptions` | Krea 2 prompt per character who is seen, and the description without the picture's pose and background for the clip prompts | cast, lookBrief |
| 8 | `locationLooks`, `locationDescriptions` | the same for the locations | cast, lookBrief, summary |
| 8c | `locationViews` | Only with `"locationViews": true`: the floor plan and the five views of every location sheet, designed for the place - see [Location views](#location-views) | cast, locationLooks, screenplay |
| 8d | `props` | The things the story names that people handle and that come back (at most six), each with a look put together from the thing alone - see [Props](#props) | screenplay, cast |
| 9 | `coverage`   | Every scene broken into shots (framing, camera, who is in it, action, which dialogue lines). The answer is checked: every line in exactly one shot, in order | screenplay, cast, lookBrief, locationViews, props, characterDescriptions, locationDescriptions |
| 10 | –           | Shots packed into clips of ≤ ~9.3 s, then the H3 requests - built deterministically, never cached: `output/clips/clip-001.json …`, `output/timeline.json`, `output/timeline-plan.edl` (the planned edit decision list for an editor: DaVinci Resolve, Premiere, … - the clips cut as the assembled film cuts them) | coverage |
| 10a | –          | Only with `--render=…` and `sequenceSheets`: once a location's sheet is rendered, a vision model reads what each of its five views shows (`sheetViews`), and the LLM chooses the view of every shot (`shotViews`) - cached in `project.json`, see [Location views](#location-views) | coverage, rendered sheets |
| 11 | –           | Reference pictures and clips rendered with ComfyUI (only with `--render=images` / `--render=videos`). A clip that starts on the last frame of the one before waits for it, those render one after the other | |
| 12a | `subtitles` | Only with `--render=final` and `"subtitles": "en"` (a language code) in config.json: every line that is not in that language, translated | screenplay |
| 12 | –           | The film: every clip cut to exactly its frames and joined, with the sound the model made for it and a 20 ms fade at each cut (only with `--render=final`) | |

Steps 6-8 use the music-video pipeline's look prompts unchanged; the script's own description of a character is passed in
as a fact the picture has to show. The original screenplay is also given to the cast step, because a character list
("ELIAN (30s): …") does not survive the structuring.

`films/<id>/screenplay.fountain` is written on every run: the screenplay in [Fountain](https://fountain.io), readable
in any screenwriting tool. The pipeline works on `project.json` - to change the script, edit it there and run again (the
steps built on it are redone).

Dialogue is never translated or reworded: a screenplay keeps its language, an idea is told in `dialogueLanguage`
(default: the language of the idea). The prompts, descriptions and sluglines are English.

The run prints a rough running time and clip count (about 2.5 spoken words per second, ~3 s per action) - a guess, to
compare with the target before anything expensive is rendered.

Flags beyond the quick start: `--fix-script` (repair a handed-in screenplay, see 3b), `--refresh=pictures,clips`
(render the pictures and clips made from an older plan again - the old ones go to `old/attempts/`), `--strict` (the
film refuses such stale clips instead of listing them), `--scenes=s6,s7` with `--redo=coverage` (only these scenes are planned
again - the shots of the others and their rendered clips stay), `--allow-import-gaps` (see [Creating a film](#creating-a-film)),
`--dry-run` (what the run would redo and render, with an estimate - nothing is done; with `--render=…` it counts the renders), `--review` (stop after
the outline, the screenplay, the cast and the look when one was just generated: accept, edit in `$EDITOR`, generate again or stop),
`--debug` (the stack trace of a failure) and the `--llm-*` / `--comfy=` overrides of the [README](../README.md#setup).

Where a film stands - steps done or redone by the next run, pictures and clips missing or stale, the next command - and one clip on one screen
(its scene, its shots as planned, its dialogue, pictures, render state and prompt):

```bash
bun run status <film-id> --film
bun run inspect <film-id> clip-010 --film
```

## Clips and prompts

A clip is at most ~9.3 s (the video model renders 5 + 17·k frames) and never spans two scenes; a shot is never split, so
no line of dialogue is cut in two. A shot lasts at least the time to speak its lines (estimated).

The request of a clip is the [full-reference format](minimax-h3-video-prompt-writing-guide.md): the location is
`<Subject 1>`, the characters in its shots are `<Subject 2>` and up, each defined by the `<Picture N>` with the same
number. Dialogue is written into the shot as `<Subject 2> (S1) says in a young man's low, hoarse voice, <d>[German] …</d>`;
an off-screen speaker and a voice-over (lips closed) have their own forms, and everyone else in the frame keeps their
mouth closed. Speaker ids are numbered per clip, in the order of the spoken lines. The scene's ambience goes into
`overall_soundscape`, `non_diegetic_music` is `N/A`.

**Staging.** The shot planning writes for every scene the fixed arrangement of the people - where they are, in what posture, what they wear and hold - and every clip of the scene carries it in its prompt; the shots must keep to it. Without it, every clip draws the posture again (a man lying in the crater, sitting at its rim, lying again, with the uniform open, closed ...). **No speech without a line:** every shot without a line of dialogue says that nobody speaks, and the soundscape excludes speech apart from the dialogue - the video model otherwise makes up speech for people it shows. A clip with dialogue keeps all frames the model rendered, the last word of a line often falls behind the planned end, and the time planned for a line is generous (the model starts about a second into the shot).

**Fewer, better shots.** The shot planner is told that a shot shows something new (never a second shot of what an earlier one shows; atmosphere is one shot) and is given the most shots a scene has material for (one per block of action of the screenplay, one per two lines of dialogue - counted from its structure, not from its text, which differs between languages). It also reads the script of every scene and says whether anyone is in it (`people` - a character, a creature, people said in general words) and whether the script itself has voices in it that are not numbered lines (`voices` - whispers, a chant, a spell). A scene that is only a place becomes one shot without people; where the script has voices, they stay, wordless and indistinct; everywhere else every shot without a line says that nobody speaks. Nothing here is guessed from word lists - understanding is the language model's job, and what a finished clip says is for you to listen to (Whisper is too brittle to build on, and too slow without a GPU). The few checks in code only count (too many shots: asked again once, then kept with a warning). `output/shotlist.md` is the plan to read: scene by scene the staging, the shots with who is in them, what happens and what is said, and the clip of each shot. Duplicate shots that say the same in other words are best seen there.

A clip whose first shot goes on in the same take as the one before starts on that clip's last frame (`startsFrom`, `<Picture N>`
as its first frame) - `continuity` in the config. That frame is the last one the film really shows of the clip before (for a clip with
dialogue every frame the model rendered), and the assembly leaves out the first frame of the continuing clip - it is the same picture and
would stand twice and stutter. The frame is only the pinned first frame (`pinStartFrame`) - not a reference picture as well, and the
prompt has no `<Picture N>` for it: the same image twice made the model blend it in a second time, shifted.

**It is off by default** (`"continuity": "never"`: every clip is its own cut). **Side effect: the picture drifts, and the next clip starts
on the drift.** A continuing clip starts on the last frame of the clip before it, so whatever that clip did to the picture is the starting
point of the next one. In a still, locked-off shot (a person at a mirror, almost no movement) the model has little to follow and tends to
re-draw the picture: a faint double of the head and of the reflection, patches of the set that slide, a black patch at an edge, an object
that was not there. Such a clip is clean in its first frame and worse every second - and the clip after it starts on that last frame and
keeps it. Continuity suits shots with real movement (a walk, a reveal) and not a held pose. If a continuing clip looks wrong, render it
again with another seed before the ones after it, or set `"continuity": "never"` again.

**Long lines.** A shot never speaks more than a clip holds (~10 s). A line that takes longer - one character with a long speech - is spoken
over several shots that go on in the same take, cut at the ends of its sentences (a sentence that is too long on its own at a word break).
The words are never changed: the parts, joined, are the line. `shotlist.md` marks them.

**Delivery.** The shot planning writes for every line how it is spoken - feeling, stress, pauses - read from the situation in the script
(a parenthetical in the script wins); it goes into the `says in …` phrase next to the voice. Never "flat" or "monotone": the video model
reads such words out. If the script's heading for a scene names a framing ("CLOSE UP - ANUBIS"), that is the framing of its shot.

**Who is named.** A character the text of a clip names without giving the model their picture is drawn from the name alone - a stranger.
So a clip names only its characters: the staging and soundscape sentences about others are left out, and the shot planning is asked (once)
to keep others out of a shot's action.

**Cameras.** The film look gives the camera its character, not one movement for every shot: no two shots in a row move the same way, and a
cut is a new position, never the setup of an earlier shot again.

**Fights.** A scene the planner reads as a fast action sequence (a fight or duel of any kind, a battle, a chase) may have up to six shots
of 2-4 seconds, planned as choreography: the people act on each other, a thrown power or weapon is shown by what it does to the other one.
A screenplay written from an idea gets fights as an exchange of 3-6 beats; a screenplay that is handed in is used as it is - a fight in one
sentence stays one shot.

**States of a character.** A character who looks different for a stretch of the film (wounded, disguised, covered in mud) has
`states` in the cast: the cast step lists them only where the script changes the look (at most two). Every state gets a picture of its
own, made after the normal picture. With `sequenceSheets` (the default) its sheet is made from the normal picture's anchor: the video
starts on it, holds it for one shot (the lead-in, not part of the sheet), and from the hard cut after it shows the six views of the sheet
with the change (`change` of the state) - the face and build come from the anchor itself, also for a character from the library. A new
anchor of the normal picture makes the look stale. Without sequence sheets a state is drawn from the normal picture's prompt with only the
change applied and with the same seed. The shot planning says per shot which look a character is in; a clip uses the picture of the look its character is in
when they first appear in it. Not set in a film planned before - `--redo=cast` makes them.

## Checking the cuts

A cut within a scene goes to another camera position, and every clip is drawn by itself: people can come out in another posture, other
clothes or with something else in the hand than in the clip before - the staging of the scene asks for the same, but only says it.
`bun run film:check-joins <film-id>` gives a model that reads pictures (`bun run setup vision`) the last frame the film uses of a clip and
the first frame of the next one, with the scene's staging, and asks what differs across the cut. A clip that goes on from the one before
is skipped: it starts on that frame. Camera angle, framing and a small movement are no difference.

It only reports: the differences per cut, and the command to render the flagged clips again (`--render=videos --only=... --again`). A
model's judgement on two pictures is a reason to look, not to spend a render. The answers are kept in `output/join-check.json` - a cut is
asked again only when one of its frames or the staging changed, or with `--again`. `--only=clip-005` checks the cuts into these clips.
In the workspace it is **Check cuts** on the timeline: a cut that does not fit marks the clip after it, as long as both clips are the
files it was asked on.

## Replacing a character

A reference picture that came out wrong, or a character you have drawn yourself or carry over from another project:

```bash
bun run film:replace-character          # asks which film, which character, and for the new picture
```

The wizard keeps the old picture in `films/<id>/old/`, saves yours as the character's picture (any image format), clears what was built from the old
one (with `sequenceSheets`: the sheet's video and frames), lets a vision-capable LLM describe the new picture for the clip prompts (or you type
it), names the clips that were already rendered with the old picture - they are not touched, delete the ones you want redone - and offers to
render the new reference sheet. It is the film counterpart of `bun run replace-character`.

## The asset library and casting.json

A film takes characters and places from the [asset library](../README.md#the-asset-library) the way a music video does - the
same code (`lib/casting.ts`). After the cast step the film writes `films/<id>/casting.json` once, every character that is seen
and every place `"project:<id>"`; from then on it is yours:

```json
{"characters": {"morwenna": "library:vyvian-singer", "leo": "project:leo"}, "locations": {"hut": "library:stone-hut"}}
```

- The cast in `project.json` can hold other looks of a character (`states`, see above). The cast step writes them; its format, as in `project.json`:

  ```json
  {"id": "vyvian", "states": [{"id": "soaked", "name": "soaked", "change": "Her hair hangs flat, dark and dripping; her costume is soaked and glistening.", "from": 3}]}
  ```

  `from` is the number of the scene (1 = the first) in which the look first shows.
- A `"library:<id>"` role gets its own editable copy of the library picture, sheet and description. Its previous pictures go to `old/attempts`.
- Selecting a different library asset in `casting.json` copies the new description and names the cached steps to redo.
  character state looks and descriptions are included because they were derived from the base character look.
- A new selection requires the source asset in the library. An existing project copy works independently. A narrator's voice has no picture and no entry.
- Back to `"project:"`: the library pictures are put away, `bun film.ts <id> --redo=characterLooks` (or `locationLooks`)
  writes its own look again, `--render=images` draws it.
- The other looks of a library character (wounded, disguised) start on the library's anchor (see the states of a character above).
  Without `sequenceSheets` they are drawn from the library's description - the face may differ from the library picture (a warning
  says so). With `locationViews` a library place keeps the library's sheet, not views
  designed for the film (a warning as well).

Into the library from a film: `bun run export-asset <film-id> <id> --film [--as=<library id>]` - a character, a place, or a
character in one of its other looks (`leo--wasted`), with its pictures and the description the clips use.

## config.json

All optional:

```json
{"dialogueLanguage": "auto", "targetDuration": 90, "seed": -1, "imageResolution": -1, "videoResolution": -1, "videoAspect": "16:9", "imageWorkflow": "krea2-image", "videoWorkflow": "h3-ref2video-film-prism-2pass", "sequenceSheets": true, "locationViews": false, "continuity": "never", "contextFrames": 0, "leakRetries": 0, "qaRetries": 0, "finalFps": 24, "interpolationModel": "rife_v4.26_heavy.safetensors", "finish": false, "subtitles": "script", "burnSubtitles": false, "levelMatching": true, "scoreVolume": -14, "llm": {}}
```

| Field | Values |
|-------|--------|
| `dialogueLanguage` | `"auto"` = the language of the idea, or a code like `"de"`. Ignored for a screenplay |
| `targetDuration`   | seconds of film, at least 10; `-1` = as long as the story needs. An idea is developed for it, and the shots of every scene are planned to it (each scene gets its share, by the length of its script). A **screenplay** is only planned to a length when this is written in `config.json` - without it the shot planning decides freely, and a script of ~140 s easily becomes 240 s |
| `imageWorkflow`, `videoWorkflow` | the workflow file in `comfy/workflows/` (without `.ts`) that renders the pictures and the clips - exactly one each, as in the music-video projects (see [custom workflows](custom-workflows.md)). The film's clips use `h3-ref2video-film-prism-2pass` by default (the two passes with the PRISM checkpoint); every film workflow takes pictures only, no audio goes in. A video workflow for the film takes that file's options (`FilmVideoWorkflowOptions`); the name of the workflow that made a clip is in its `.json`. `h3-ref2video-film-beta` is the same graph without the turbo LoRA (res_multistep, beta, 20 steps - about 2.5 times slower, follows the prompt more closely, e.g. for held shots): `"videoWorkflow": "h3-ref2video-film-beta"`; copy it to experiment. `h3-ref2video-film-2pass` renders the clips in the two passes of the music video's `h3-ref2video-2pass` (the same code, `comfy/h3-two-pass.ts`): the base model at a quarter of the pixels, the latent x2, a short refine - sharp clips at 2 MP (`videoResolution` -1) without the ghosting of one pass at that size; the sound is the model's own, as in the other film workflows: `"videoWorkflow": "h3-ref2video-film-2pass"` |
| `sequenceSheets`   | `true` (default) = every picture is a multi-angle reference sheet (a short turnaround video, sampled and composited), `false` = one plain picture each - much cheaper |
| `locationViews`    | `false` (default). `true` = the five views of every location sheet are **designed** for the place and its story: a step (`locationViews`) writes the floor plan and the views (the reverse - what lies behind the camera of the first view -, the two sides, a wide view), the sheet's video cuts to them, and every shot says which view is its background (`placeView`). For conversations where a reverse shot has to show the other side of the place. Needs `sequenceSheets`; adds to the clip prompts, so only for a film planned with it - switch it on, delete the location pictures (`assets/locations/*`, `assets/sequence/locations/*`) and `--redo=locationViews,coverage` |
| `continuity`       | `"never"` (default) = every clip is its own cut, `"auto"` = clips go on from the last frame of the one before where the shot planning marked a take that goes on, `"scene"` = every clip of a scene but its first does (people keep their posture and clothes from clip to clip, but the clips of a scene render one after the other). A clip goes on from the one before only where the picture goes on: its first shot is the same take (`continues`) or - with `"scene"` - the same framing from the same place. Where the plan cuts to another setup it is a plain cut with no context frames: a clip that starts on the frames of the one before cannot make that cut, the video model rebuilt the place in the middle of the clip (people swapping sides, a person twice). Off by default: the picture drifts from clip to clip and the next one starts on the drift - see the paragraph above |
| `contextFrames`    | `0` (default) = a continuing clip starts on the last frame of the clip before, `22` or `39` (5 + 17·k) = on that many of its last frames: the motion goes on, not only the pose. Rendered that much longer, the head cut off again and the colors matched to the clip before - as in the music video. Needs `continuity` `"auto"` or `"scene"` |
| `leakRetries`      | `0` (default) = off; a clip that came out as the reference pictures lined up on their grey studio backdrop is put away in `old/leaks/` and rendered again with another seed, up to this many times (needs `"seed": -1`) - as in the music video |
| `qaRetries`        | `0` (default) = off; a clip with black frames or a picture that stands still is rendered again with a derived seed and the better take kept, the other in `old/qa/` - every clip is measured and a jump where the plan has no cut is said, as in the music video ([docs/comfyui.md](comfyui.md)) |
| `finish`           | `false` (default); `true` or an object like `{"colorMatch": 0.5, "grain": 3}` = a finished copy `<id>-finished.mp4` next to the film: the clips matched to one reference (`colorMatch`, `colorReference` a clip id like `"clip-004"`), a light grade, CAS sharpen and film grain - exactly as in the music video, see [Finishing](../README.md#finishing-finish); each field is set on its own on **Settings** or with `bun run config <id> --film --set=finish.grain=3` |
| `finalFps`, `interpolationModel` | `24` (default) = off; `48` or `60` = a second film `<id>-<fps>fps.mp4`: every clip interpolated shot by shot on ComfyUI (as in the music video), the sound and the score taken over from the 24 fps film. With `finish` it gets its finished copy too |
| `subtitles`        | `"script"` (default) = the translations the screenplay has under its lines (in brackets, they are kept as `translation`), `"off"`, or a language code like `"en"`: every line in another language is translated into it (a step, cached) |
| `burnSubtitles`    | `false` (default) = the subtitles are a track of the mp4 that the player switches on, `true` = burned into the picture (always visible, for players that do not show a track - messengers, uploads; the video is encoded once more) |
| `levelMatching`    | `true` (default) = every clip's sound is brought towards -20 LUFS, at most 9 dB either way - the model makes each clip's level on its own |
| `scoreVolume`      | dB under the film's own sound for a score (-40 to 0, default -14) |
| `seed`, `imageResolution`, `videoResolution`, `videoAspect`, `llm` | as in the music-video [config.json](../README.md#configjson) - `videoAspect` (`"16:9"` default, `"9:16"`, `"12:5"`, ...) is the shape of the clips |

## Subtitles and score

`--render=final` also writes `<id>.srt` and adds it to the mp4 as a subtitle track (switch it on in the player); with `"burnSubtitles": true` they are burned into the picture instead (white with a dark outline at the bottom; the video is encoded once more, the sound is copied). The text is the translation of a
line: `"subtitles": "script"` uses the translations the screenplay itself has, a language code translates every line in another language
(the screenplay's own translations are not used then). The timing is **an estimate** - a clip starts a line about a second into its shot
and speaks it at the planned speed - right to about a second; nothing listens to the clips. A line cut over several clips is one cue.

A score: put an audio file into `films/<id>/input/` as `score.mp3` (or .wav, .flac, .m4a, .ogg) before `--render=final`. It is looped or cut to
the film, mixed in at `scoreVolume`, and ducks under the dialogue (sidechain compressor). The film is made once more with the score, so the
file can be exchanged and `--render=final` run again; a score is not generated.

The order of `--render=final`: the clips joined, the score, then the finished copy (`finish`) and the film at `finalFps` with its
own finished copy - and the subtitles last, into every one of these films (burned in after the grade and the grain, the text stays clean).

## Location views

Without designed views (the default) a clip is still given the one view of its place that its shots are in, not the whole sheet:
once a location's sheet is rendered, a vision-capable model reads what each of its five views shows - where the camera stands and
what it looks toward (`sheetViews` in `project.json`, read again when the sheet changes) - and the LLM chooses the view of every
shot from them (`shotViews`, chosen again when the shots change). Given the whole sheet, the video model took its first view as
the background whatever the shot's camera said. A sheet rendered in the same run gets its views before the clips are rendered.
A clip with a view describes its place by what that view shows, not by the description of the hero picture: written from where
the hero picture looks ("the seats beyond the stage edge"), it won over a view from the seats, and the video model turned round.
It needs a model that surely reads pictures: a vision model of its own (`bun run setup vision`), or a text model the server says
takes pictures. Without one - or with a server that does not say - nothing is asked (a text model handed a picture it cannot see
makes up the views), one note says so, and the clips are given the whole sheet as before.

With `"locationViews": true` the five views of a location's reference sheet are designed for the place (a floor plan, then: the picture itself, the reverse, the two sides, a wide view) and every shot names the view that is its background. The clip gets that **one view** as the picture of the place (frame 0-4 of the sheet video, `assets/sequence/locations/<id>/frames/`), never the sheet itself - the video model shows a grid of views back. A shot that looks from another view says so in words ("that side is not in the picture"). The sheet's video model cuts to the views it is told about - but it cannot know what the other side of a place holds, so the reverse is only roughly right.

## Props

A thing the story names that people handle and that comes back - an umbrella, a key, a letter - gets a picture of its own
(`props` in `project.json`, step 8d, `assets/props/<id>.png`). Without it the video model drew the thing anew in every clip:
another canopy, another handle. The LLM reads the script and lists at most six props; their look is put together from fields of
the thing alone (shape, colour, material), so where it stands or who holds it never ends up in its picture. What someone wears
all film long stays in their picture, a fixed feature of a place in the place's.

The shot planning is told the props and names the ones in the picture of every shot; a clip that shows a prop gets its picture as a
reference, after the place and the people - when there is no room left, the prop is drawn from the words alone, with a warning.
A film planned before has props after its next run, but its shots name them only once they are planned again
(`--redo=coverage --scenes=…`).

## Design decisions

- **No TTS and no audio references.** The video model speaks the dialogue itself: it is written into the clip prompt as
  `<d>[Language] …</d>` with a speaker id and a voice description per character (`FilmCharacter.voice`).
- **Cast and locations are references**, as in the music-video pipeline.
- **The clips have their own workflow**, `comfy/workflows/h3-ref2video-film.ts`: pictures only. Like ComfyUI's own MiniMax H3 template it samples the empty video+audio latent that `MiniMaxH3ReferenceToVideo` returns and decodes it twice (video VAE, audio VAE) - the sound, speech included, comes from the model.
- **No word lists, no Whisper.** What the script means - who is in a scene, whether a shot is a fight, how a line is spoken - is read by the language model and
  written down as fields; the code only counts and compares names from the cast. What a finished clip says is for you to listen to: Whisper is
  too brittle to build on and too slow without a GPU. `--again --only=<clips>` renders a clip once more with a new seed.
- The music-video pipeline, its prompts and `lib/project.ts` are not touched - `lib/film/` has its own store, config,
  prompts and clip builder. The look prompts (`lookBriefPrompt`, `characterLookPrompt`, ...) and the `Renderer` are imported.

## What's next

1. A generated score (the music-video pipeline can make music)
2. Tests for the parts that need servers (LLM, ComfyUI)

A video without a readable JSON sidecar is incomplete, rather than implicitly user-owned. Rendering preserves it in `old/attempts` and regenerates it. For an intentionally supplied video, write `<video>.json` with `{"source":"user","pinned":true}`. Explicitly restoring an old sidecar-less take records that choice automatically.
Assembly writes `output/timeline.edl` from the actual cuts, including extra dialogue frames and continuation trimming. Planning leaves this assembled EDL intact.
