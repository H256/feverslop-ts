# Delivery and look

A music video's style has two choices that do not depend on each other (#1277).

- **Delivery**: how the video tells its story. A set of rules the **code** applies to the planned shots.
- **Look**: how the picture looks. It drives the **pictures** (anchors, sheets): words about a style in a clip prompt did
  not change MiniMax H3 in our comparison (#1224), the reference pictures did.

```bash
bun run init my-song --song=song.wav --lyrics=l.txt --delivery=auto --look=watercolour
bun run delivery my-song                      # what the rules make of the plan, before and after
bun run delivery my-song --set=cinema         # then: bun index.ts my-song
bun run look my-song --look=noir              # another look, what is planned stays; then draw the pictures again
bun run look my-song --save-as="Rainy night"  # this project's style as a look of your own, in the library
bun run looks                                 # all looks, and the workflows each holds on
bun run looks preview                         # a preview picture for every look that has none, on your servers
bun run looks tested watercolour h3-ref2video-prism-2pass
```

## Deliveries

| id | cameras | shots without a face | singer on screen in sung shots | shortest shot |
|---|---|---|---|---|
| `music-video` | the planner's | 10 % | all | - |
| `cinema` | calm | 15 % | 70 % | 3 s |
| `trailer` | fast | 30 % | 50 % | - |
| `documentary` | hand-held | 25 % | 70 % | 2 s |
| `lyric-video` | slow | 50 % | 25 % | 3 s |
| `horror` | creeping | 25 % | 60 % | 3 s |
| `meditative` | slow drift | 35 % | 50 % | 5 s |

`""` (the default) applies none: the plan as written, and no existing project changes. `auto` has the planner propose one
with a sentence why, kept in `delivery.json`.

How the rules act, in the next plan run, after Direction:

- A shot shorter than the minimum is joined with the one before it in its clip (never a clip's first cut, never a break
  of the band).
- Shots are picked to lose their face: first sung shots beyond the singer share, then others up to the share without a
  face - never the shot a beat opens on. The language model writes what each of those shows instead (one call per beat,
  kept in `delivery.json`); a text that names somebody leaves the shot as planned.
- The cameras of the delivery are given to the shots in turn; a held shot keeps its own.
- A shot you edited in Direction is left alone.

`project.json` keeps the planner's plan. Switching the delivery re-plans nothing; the clips whose prompt changes turn
stale. The shortest shot only joins - a delivery cannot cut a long shot, that needs `--redo=shotMoments`.

## Looks

A look is a style line, instructions to the language model on how to describe people in it, how a reference picture is
framed, and the workflows it was seen to hold on. Free text in `input/style.txt` goes on top. Live looks ask for people
as a camera sees them; drawn looks for the design a drawn character has.

**Tested** is deliberately sparse: only *Natural film* is marked for `h3-ref2video-prism-2pass`. Every other look shows
"not tested on this workflow" until you say it holds (`bun run looks tested`). Start pictures for drawn looks on the
current video workflow have not been tested; they stay parked for H3 (#1187).

Changing the look of a planned project (`--look=`, or **Look** on the Look page) writes the look of the whole anew and
keeps story, cast, looks of people and places, beats and shots. Draw the pictures again in it
(`bun index.ts <id> --render=images --again --restyle`). Editing `"look"` in `config.json` by hand plans again from the
look, as a changed `style.txt` does.

Deliveries and looks are for music videos. Films keep their style text for now.
