# Guide: by task

Short ways to a result in the workspace (`bun run editor`). The names in bold are written as the page shows them. How each page
works in full is in the [guide to the workspace](workspace-guide.md). Times depend on your machine; every question before a run
gives the estimate for yours, from the runs it has measured.

## From an empty machine to the first video

- **At the end:** a finished music video of your song.
- **Time:** setting up, plus planning (minutes) and rendering (hours for a whole song on one graphics card).
- **You need:** the programs the README lists under Requirements, a language model server, a ComfyUI server with the models, a song or an idea.

1. In a terminal, `bun run setup` connects the servers. In the workspace, **Machine** on the start page shows what is still missing and how to fix it.
2. **New music video**: give a name and a song, then **Create**.
3. Under the tabs the stage bar shows the route: Story, Cast, Look, Shots, Render, Finish. Its main button, first **Plan the story**, goes on to the next stop: after the cast. Look at **Story** and **Casting** then. (**Make the video…** says what each stage takes and lets you set other stops.)
4. **Continue** plans the look, renders the pictures of the people and places, plans the shots and renders one trial clip, then stops. Check the pictures on **References** and the clip on **Timeline** before the GPU time of all of them.
5. **Continue** again renders the rest and assembles the final video.

## Fix one clip

- **At the end:** the one clip that came out wrong is replaced; the others stay.
- **Time:** one render of one clip, a few minutes on a recent card.
- **You need:** a rendered clip and a render server.

1. On **Timeline**, click the clip.
2. To roll again with another seed: **Render** tab, **Render again**.
3. Only one moment is bad: give its seconds under **Render a part again** and **Render this part**.
4. Compare old and new. Not better: **Go back to the old one**, or later **Versions**, **Make current**.

## Change what happens in a shot

- **At the end:** the shot says what you want, and its clip is rendered from it.
- **Time:** seconds for the words, then one render.
- **You need:** a planned project and the language model.

1. On **Timeline**, click the clip. A clip with several shots has a button for each.
2. Over the tabs, **Improve** or **Another version** - or type your own words and **Keep my words**.
3. A proposal shows before and after: **Take and build the prompts**, or **Drop**.
4. Under **Direction** set **Shot size** and **Camera**, or take somebody out or **Bring in**.
5. **Render** tab: **Preview** to try it, **Render again** for the real clip.

## Your own character

- **At the end:** a person of the video looks like your picture.
- **Time:** a sheet render for the person, then the renders of the clips they are in.
- **You need:** a picture (PNG, JPEG or WebP, at most 50 MB) and a render server.

1. On **References**, click the person - or click their face on the **Timeline**.
2. **Use my own anchor**, pick the picture, and say whether the description stays, is written by you or read from the picture.
3. Check the sheet that was drawn from it. **Make current** under the older versions brings the old one back.
4. The clips with that person are stale now: **Render stale** on the **Timeline**.
5. To use the person in other videos: **Put into the library**.

## Publish a finished video

- **At the end:** a video with the AI marker, credits and an intro, and a text to paste into YouTube.
- **Time:** each step about as long as the video, without a GPU.
- **You need:** a final video.

1. Open **Post-work**.
2. **AI marker**, **Put it on**.
3. **Title card and credits**, **Add them**.
4. **Intro**, **Put it in front**.
5. **YouTube text**, **Write it**, then **Copy**.

## Disk space: what can be deleted

- **At the end:** a smaller project folder that still plans, renders and assembles.
- **Time:** a few minutes.
- **You need:** no run on the project.

What a project folder (`projects/<id>/`, for a film `films/<id>/`) holds, and what deleting it costs:

| Folder or file | Deleting it |
|---|---|
| `old/` | safe. You lose the older versions: **Versions** and **Make current** have nothing to go back to |
| `previews/` | safe. A preview is rendered again when you ask |
| `videos/refined/` | the larger versions of **Refinish** are lost; making them again takes the GPU |
| the videos in the folder itself (`<id>.mp4` and those with endings such as `-finished` or `-labeled`) | the final video is assembled again from the clips without a GPU; finishing and the steps of **Post-work** run again |
| `videos/` | do not: every clip would have to be rendered again |
| `assets/` | do not: the pictures of the people and places would have to be rendered again, and would look different |
| `input/`, `project.json`, `config.json`, `casting.json`, `stems/` | keep: your input, the plan and what it is built on |

1. Delete `old/` and `previews/` with your file manager or in a terminal.
2. Delete final videos you do not need any more; keep the one you publish.
