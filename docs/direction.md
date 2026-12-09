# Direction after planning

Direction changes how an existing scene is played and filmed. Start with a planned project; no direction is required when creating it. The story, cast, reference looks, audio, dialogue and cut timing stay in place.

The original instruction is saved separately from generated shots. An edit-specific LLM call turns it into a proposal for the structured shot plan. It does not append competing sentences to a video prompt. The normal composition code builds the video prompt from the accepted plan.

## CLI first

```powershell
bun run direction demo
bun run direction demo --add="Mara dances occasionally in suitable instrumental passages" --scope=character:mara
bun run direction demo --preview
bun run direction demo --json
bun run direction demo --take

# The same in one call: save, preview, take.
bun run direction demo --add="Mara dances in place" --scope=shot:b3:shot2 --preview --take

# Who is in a shot and what each of them does, as the plan has it now.
bun run direction demo --show=b3:shot2
```

Saving a rule does not render or change the accepted performance. Preview asks the LLM; taking accepts the reviewed changes and builds the clip prompts again (the normal planning run, `bun index.ts demo` or `bun film.ts demo`; `--no-rebuild` leaves that out). Then render stale clips in the workspace or select clips with `--render=videos --only=...`. Old renders remain available.

## Direct edits

Some choices need no language model: take a person out of a shot, or set its size. They change the plan directly and build the clip prompts again at once.

```powershell
bun run direction demo --without=kael --scope=shot:b3:shot2
bun run direction demo --without=kael,mara --scope=shot:b3:shot2 --preview --take   # several at once, the words rewritten in the same call
bun run direction demo --with=mara --scope=shot:b3:shot1 --add="Mara walks in from the left" --preview --take   # into this one shot
bun run direction demo --without=kael --scope=beat:b3
bun run direction demo --size=close --scope=shot:b3:shot2   # wide, medium, close or extreme
bun run direction demo --unedit=<edit-id>
```

`--with` on a shot scope brings people of the cast into that one shot: the code puts them in the picture, and the preview gets a rule to write where they are and what they do (with `--add`, in your words). The proposal must keep them and give them a place; the other shots of the clip and the beat stay as they are. Someone taken out of that shot by an edit is simply put back. Once their place is taken, undoing the edit is refused: `--without` takes them out again. `--with` on beats or clips plans those beats again instead (below).

An edit applies to every shot its scope selects, like a rule. Whoever sings or plays in a shot - in a film, whoever speaks in it - is not taken out of it; the edit says so and leaves them. When the shot's words still name the person taken out ("{Kael} looks on"), the edit lists it and the next `--preview` gets a rule to write the shot without them: the code decides who is in the picture, the language model only rewrites the words. Several people out of one shot get one rule naming all of them, so one preview writes the shot once; words that named someone only in the part of another person taken out go with that part and need no rewrite. In the workspace, **Direct this shot** marks several people with **Take out** and takes them out together; if their names are left in the words, the proposal is asked right away instead of building the prompts twice.

Edits are kept apart from the plan. When the shots are planned again, the planner is told about them ("in shot 2, Kael is not in the picture") and the code enforces them on the new plan as well. An edit for a beat, a scene, a character, a time range or the project keeps applying; an edit for one shot waits to be bound again, like a shot rule, since a new plan has other shots.

Use `--film` for a film and `bun film.ts demo` for its normal planning run. Song time ranges belong to music projects only.

```powershell
# Read the actual shot IDs, scopes, proposal and versions as JSON.
bun run direction demo --json

# Exact movement in one existing shot (beat ID and shot number from the list).
bun run direction demo --add="Kael turns toward his own left until his back faces the camera" --scope=shot:b3:shot2

# Restrict a song interval to one character. Whole shots intersecting [42,55) are selected; the cut is not split.
bun run direction demo --add="Shifts weight from one leg to the other while dancing" --scope=time:42-55 --character=kael

# Edit a saved rule; explicitly specifying the scope rebinds it to the current source.
bun run direction demo --edit=<rule-id> --text="Small, restrained steps"
bun run direction demo --edit=<rule-id> --scope=shot:b3:shot2
bun run direction demo --remove=<rule-id>

# Export/import and restore. --set consumes the rules from the JSON, not its generated proposal/history.
bun run direction demo --json > direction.json
bun run direction demo --set=direction.json
bun run direction demo --restore=<version-id>
```

For JSON authored by hand, the minimum form is:

```json
{"rules":[{"id":"dance","text":"Kael dances occasionally","scope":{"kind":"global"},"characterId":"kael"}]}
```

Other scopes are `{"kind":"character","id":"kael"}`, `{"kind":"beat","id":"b3"}`, `{"kind":"scene","id":"s3"}`, `{"kind":"shot","id":"b3:shot2"}` and `{"kind":"time","start":42,"end":55}`. Saved scene/beat/shot rules have a generated `binding`: keep it when changing text; omit it only when explicitly assigning the rule to the current source. `--character=` clears an additional character filter when editing a rule.

## What to say

- Movement: “Kael turns toward his own left instead of right.” State whose left is meant; the character's left and screen-left are different.
- End pose: “Kael turns away until his back faces the camera.” This is more precise than “turns completely around”, which could describe a full revolution.
- Performance: “Mara dances in place, shifting her weight from one leg to the other with small sideways steps.”
- Camera: “Medium close-up of Kael's face and shoulders during the solo, the guitar at the edge of the frame.” This changes the picture, not the song: it cannot add a guitar solo to the audio. Do not ask for a close view of the fretting hand - see [Instruments and a band](#instruments-and-a-band).

A local edit preserves the number and duration of shots. A broader instruction may select several existing shots, and the proposal shows that selection before acceptance. A change requiring new shots, a different cut, new characters or new dialogue belongs in planning rather than a local edit.

When rebuilding requests, automatic background-view selection uses the accepted direction and reselects changed shots. This may require a further LLM call; existing reference images are reused. A fixed music background view remains fixed by project configuration.

## Instruments and a band

The video model draws a player's hands from the words, not from the notes: it knows neither the tones nor the fingering. Fast hands come out as constant strumming, fingers on a neck as slow and wrong, a single hit as a smooth movement, and the time of a hit in the words is not kept. What it does draw well is a person with an instrument already in the hands, a calm steady motion, the body playing along, and the place reacting. So say what the picture should show, and leave the playing to the song. These patterns were tried on band clips with one seed and judged by eye (#1024); a second project carried the same result.

| Say | Instead of |
|---|---|
| one calm action: “short, tight strokes near the bridge, the palm resting on the strings”, “a held chord”, “a slow slide up the neck” | “epic solo”, “shreds”, “rapid arpeggio”, “rakes a fast run”, “hammers the notes”, “a flurry of notes” |
| the instrument is in the hands from the first frame: “Kael stands with the guitar already in both hands” | “Kael swings the guitar up”, “picks it up”, “gets ready to play” |
| the body plays along: “head bashing slowly with the beat, shoulders rocking” | a description of the fingers |
| a hit has a form, no time: “one tight strike, the palm damps the strings, stillness, a nod to the next hit” | “strikes at 0:05.6 and at 0:07.7” (the times are not kept) |
| the fretting hand little or not at all: “face and shoulders, the neck at the edge of the frame” | “close-up of the fretting hand”, “tracks along the neck at the speed of his fingers” |
| a clip opens on the place: “wide shot, Kael in the frame with the guitar from the first frame” | a close-up as the first shot of a clip: the person pops up from empty frames and the instrument may change its shape |

```powershell
# Who carries an instrumental stretch (a solo, a break), and how it looks. A time range of the song, one player.
bun run direction demo --scope=time:176-210 --character=vex --preview --take `
  --add="Vex carries the instrumental break: he plays a steady, tight riff with short pick strokes near the bridge, the camera stays on his face and body, the place and the other players react to the notes; the fretting hand is never shown close."

# A break of single hits: the form of a hit, and the hands out of the frame.
bun run direction demo --scope=shot:beat-09:shot4 --character=kael --preview --take `
  --add="Kael plays single hits with silence between: one tight strike, the palm damps the strings, he stands still with his head bowed, a nod to the next hit; the shot is of his face and shoulders, the hands at the edge of the frame."

# The guitar is in the hands already: no lifting, no picking up.
bun run direction demo --scope=shot:beat-12:shot1 --character=kael --preview --take `
  --add="Kael stands at the platform centre from the first frame with the guitar already in both hands, his head nodding with the beat."

# A close-up of the fingers is wide or medium instead.
bun run direction demo --scope=shot:beat-09:shot2 --size=medium --preview --take

# A player the shot dropped stays in it (a medium shot of Kael, Thorne behind his left shoulder).
bun run direction demo --scope=shot:beat-09:shot2 --with=thorne --preview --take `
  --add="Thorne stands behind Kael's left shoulder, her bass at playing height, rocking forward and back with the beat."

# A clip opens on the place, not on a face.
bun run direction demo --scope=shot:beat-09:shot3 --size=medium --preview --take `
  --add="Kael stands at the platform centre with the guitar in both hands, in the frame from the first frame, the platform and the basalt columns behind him."
```

The ids and the times are the ones of your project: `bun run direction <id>` lists the shots. A rule on shots of a beat is only as good as the shots the planner wrote: since #1024 it writes one calm action for a band by itself, so say it here only where a plan still comes out wrong.

### Band beats and story beats

A band on screen all through a song is monotonous, and every shot of it shows the video model's playing. So before the beats are written (#1428), one call reads the parts of the song and says for each whether the band performs on screen there (only the choruses, the solos and the instrumental breaks) or the story goes on (everything else: intro, verses, pre-chorus, bridge, ending). Each shot follows the part of the song its clip lies in: in a story part nobody plays an instrument on screen, whatever the stems hold; the singer may still be in it. The answer is kept as `bandParts` in project.json, `--redo=bandParts` asks again. The shot planning warns when somebody plays in more than half of the shots. The beats are written for it: the music stretches the beats prompt gets say "band on screen" or "story, no instruments", and a story stretch names no instrument. A project whose beats were written before this keeps them, and gets no band parts, until `--redo=beats`. In a band part, a band shot runs about 4 seconds at most and is about one player's moment: the planner gets that player as "featured" (whoever comes in, else whoever leads, else each in turn), and every other member of the band is in the shot too, small at their place (#1429). A person who came only in the next shot faded in half-transparent at the edge of the running one. A player heard all through a shot plays in one calm form: the cast's `playingForm` of the character, else the form of the instrument (drums split by limb, short down-strokes near the bridge, steady two-finger plucks, steady chords); for single hits and parts of a shot the planner's words stay. Fast hands come out as constant flailing.

Your own choice for a whole beat wins over the part of the song (`beat-choices.json`):

```powershell
# The parts of the song with band or story, and every beat.
bun run beat-choice demo

# A beat becomes a story beat; --performance=band shows the band in all of it, --performance=default goes by the part again.
bun run beat-choice demo beat-05 --performance=story

# The shots of that beat follow when it is planned again.
bun index.ts demo --redo=shotMoments --beats=beat-05
```

In the workspace the beat lane of the timeline shows a beat of your choice as a story beat in italics, with band or story in its tooltip. With clips marked, the panel offers **Band beats**, **Story beats** and **As the song says**; **Plan again** then plans their shots for it.

## Scope and precedence

Rules can apply to the project, a character, a beat (music), a scene (film), a song time range (music), or one shot. The command lists the actual shot and group IDs; use those rather than guessing an ordinal from a clip's label. A character filter can narrow another scope.

Compatible instructions combine. A specific instruction replaces contradictory general details: “dances” replaces “stands still”, while compatible singing and camera details stay. Shot instructions have precedence over group/time instructions, which have precedence over character and global instructions. Equal-priority contradictions must be resolved in the rules before a conflicting proposal can be taken.

The LLM sees existing shots and relevant context. It must align action, movement, camera and pose and report continuity conflicts instead of quietly changing an unrelated scene. No-thinking editing reduces unnecessary reasoning for local changes; actual latency depends on the model and amount of affected context. A structurally valid plan still cannot guarantee that a video model executes every motion exactly.

## Who is in which beats and clips (music video)

The plan has who is in each beat. To bring someone in - a character of the cast, or a new one who joins it - name the beats and, with `--add`, what they do there:

```powershell
bun run direction demo --join="Mara: a dancer in her twenties, long black hair, a dark red velvet dress" --join="Lene: a dancer in her thirties, short silver-blond hair, a black lace dress" --scope=beat:beat-07,beat-16 --add="Mara and Lene dance a slow, stately waltz in the candlelit room behind Elias, never touching him; he sings at the front."
bun run direction demo --with=lene --scope=beat:beat-11 --add="Lene dances alone by the window."
bun run direction demo --with=mara,lene --clips=slot-024,slot-025,slot-026 --add="They dance behind Elias, each on her own."
bun run direction demo --out=mara,lene --scope=beat:beat-13
bun index.ts demo                       # the new looks, and these beats planned again (the language model only)
bun index.ts demo --render=images       # the pictures of whoever joined
bun index.ts demo --render=videos --refresh=clips
```

- `--join` adds a person of their own to the cast, with a picture of their own - several `--join` for several. Only their look and description are written by the next plan run; the story, the beats, the timeline, everyone else's look and every other beat's shots stay. (`bun run cast --set` changes the cast as a whole and drops the plan built on it.)
- `--with` brings characters of the cast into the beats, `--out` takes them out - also when the beats step wrote them in. Out of a whole beat they leave its cast, and the planner is told no shot shows them, whatever the beat's story says.
- Beats do not line up with the song: a beat can run from the chorus into a solo. `--clips` instead of `--scope` is about those clips only: the beat gets the people, and the planner is told for each of its shots who is in it - in the marked clips they are, in the beat's other clips a newcomer is not. Marked clips that make up a whole beat count as the beat.
- Every change leaves rules on who is where, also without `--add`: a character in a beat whose story does not name them is left out of every shot otherwise. A newer one replaces an older one for the same person on the same beat or clip.
- The beats lose their floor plan and shots; the next plan run plans just them again, with the people they have now. The note is saved as a rule on each beat or clip, and the planner keeps to it.
- In the workspace: mark clips on the timeline, then **People…**. A click on a beat in the Beats lane marks its clips; a click on a section marks the clips in it, Shift+click those of every section of that name (all choruses), Ctrl+click adds or takes them out.

Rules on a beat or scene, a character or the whole video always reach the planner when shots are planned again - not only the preview; so do the rules on clips written by **People…**. A rule saved for a beat that has no shots yet holds for the shots it is planned with.

## Replanning and versions

Broad intent survives regenerated shots. When the source plan changes, review a fresh proposal before rendering from it. Scene and shot bindings include the source they were chosen from: a reused ID is not permission to apply an old instruction to a different scene. Missing or changed bindings are reported for explicit reassignment.

After the shots were planned again (a changed setting, a beat planned again), what was made for the old shots is handled like this:

- **Direct edits** made for a shot that has been planned again cannot apply any more: the new plan has shots of its own. The plan run drops them and says so in its log. On the Direction page, leftovers like these are in **Left over from the old plan**, cleared with one click.
- **Instructions** not previewed and taken yet do not stop a run that only plans: the clip prompts are built without them, and the run names them. Preview and take them when you want them in. A run that renders clips stops for them **at its start**, before any planning, since it would render without them.
- An instruction for a shot planned again shows under the leftovers: **Keep for the new shot** applies it to the shot as it is now, **Clear** drops it. One that selects no shot at all is **To decide**: edit it for a shot that is there, or remove it.

Then render: after a new plan that is nearly every clip, so render a few marked ones first. The **Next** chip asks before it renders most of the video. `bun run status` names what is not taken yet.

Rules that went to the planner (people put in or taken out with **People…**) need no review.

A proposal also records its source plan and rules. If either changed while reviewing, taking the old proposal is refused. Generate another preview.

Removing an instruction removes the requirement; it is not an undo of an accepted performance. Use a saved plan version to restore an earlier result. Restoring a plan does not overwrite rendered videos, and a version from an incompatible source plan cannot be restored onto a newly generated cut.

## Workspace

One shot is directed in the **shot panel** beside the player on the timeline: who is in it (by their faces) and what each of them does, shot size and camera (direct edits, the clip prompts are built again at once), instructions for the shot or one person, with the proposal shown field by field before and after. Above it **What happens** is the shot's brief: **Improve**, **Another version** and **Rewrite** are fixed instructions for the shot with an immediate proposal; **Keep my words** is the direct edit `brief`, which pins the shot's action. In the terminal:

```bash
bun run direction <id> --scope=shot:beat-03:shot2 --assist=improve   # or --assist=another
```

```bash
bun run direction <id> --scope=shot:beat-03:shot2 --rewrite="she counts the coins at the window"
```

```bash
bun run direction <id> --scope=shot:beat-03:shot2 --brief="{June} turns from the window and counts the coins."
```

A brief is for one shot. Names of the cast written exactly as the cast has them become `{Name}`, so that the prompt names their pictures.

For rules and direct edits over several shots, open **Direction** in a project's navigation. Its **Direct edits** section takes a person out of every shot of a beat, a scene, a time range or every shot with a character, or sets their size, and builds the clip prompts again; a rule or edit for one shot links to the shot panel on the timeline (`?direct=SHOT`). Taking or restoring a proposal there builds the clip prompts again as well. Choose the scope, optionally choose a character, and write the instruction. Existing rules can be edited or removed. Ask for a preview, compare before and after, resolve any conflicts or missing bindings, then take or drop the proposal. The page also offers saved plan versions and a separate request rebuild.

The workspace calls the same direction operations as the CLI and starts the CLI for the LLM preview. Project locks prevent concurrent CLI and workspace writes. No direction action starts GPU rendering.

Film dialogue can split one planned shot into several rendered parts. When a timeline shot cannot be mapped unambiguously to the plan, its direct link is omitted; open Direction from project navigation and select the source shot there.

## Shot types and cameras

`--type=singing|playing|insert` and `--camera="…"` are direct edits like `--size`: applied by code to every shot of the
scope, kept when the shots are planned again. A type switches who does what in the shot (the first of the shot when nobody
did either); `insert` takes everybody out of the picture, and words that still name them are rewritten by a preview.
