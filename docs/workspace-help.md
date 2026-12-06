# Help texts of the workspace

The workspace shows these texts at the fields (the **?** button) and under main buttons. They are written once, here: the page is
built from this file. A section is a page, a heading below it a field or a button, and the one paragraph under it the text. The
longer story of each page is in the [guide](workspace-guide.md); the guide by tasks is [tasks.md](tasks.md).

## Start

### New video

**New music video** and **New film** only write the project folder with what you give in the form. It takes a moment and nothing
is planned or rendered.

### Song

An audio file of your own is copied into the project. A song to be made from an idea or from lyrics is made first, on a render
server; nothing is planned before it can be heard.

### Singers on screen

Who is seen singing: nobody, chosen from the song by the plan, or the people you name. Their clips move the mouth to the vocals.

## Timeline

### Brief

**Improve**, **Another version** and **Rewrite** propose changes to this shot’s action and staging. Review and take them in the shot panel.
**Keep my words** pins the description as written so it survives a new plan. Seconds, no GPU.

### Pictures

The pictures the clip is made from. Pick one to render it again, take an older version or put in a picture of your own. A changed
picture makes every clip that uses it stale; nothing is rendered by itself.

### Shot size

How much of a person fills the picture. A click changes the plan without the language model and builds the clip prompts again;
the clip is then stale.

### Camera

How the camera moves during the shot, in your words. **Set** changes the plan without the language model.

### Render buttons

**Preview** is a cheap test in a folder of its own. **Render again** renders the whole clip; the question before it says how long
it takes on your server. The old version is kept under **Versions**.

### Model prompt

The text the video model gets for this clip, built from the plan. It is not edited here: change the shot, and it is built again.

## Direction

### Scope

Which shots an instruction is for: the whole video, a character, a beat or scene, a stretch of the song or one shot.

### Only for character

Narrows the instruction to what one person does, in the shots of the scope they are in.

### Preview changes

The language model rewrites the shots your instructions are for and shows before and after. It takes seconds to minutes and uses
no GPU; nothing changes until you take it.

### Direct edit

A change the code makes itself, without the language model: somebody out of the shots, or the shot size. The clip prompts are
built again at once.

## Casting

### Who plays

**Rendered in this project** makes the person or place from the plan's look. An asset of the library brings its own pictures and
texts. The choice takes effect with the next plan run; the clips concerned turn stale.

### Change the cast

Names, roles and who is in the video, by hand. Saving plans again what is built on the cast; the language model only, nothing is
rendered.

## Settings

### Save

Writes the changed settings to the project's `config.json`. The question first names the pictures and clips the change makes
stale; saving renders nothing.

### Stale after a change

A setting that changes what a render is made from (a workflow, a size, the finish) marks what was rendered before as stale. It
stays usable and is rendered again only when you ask.

## Post-work

### Steps

Each step writes a new video next to the one it starts from; nothing is overwritten. They run on this machine and take about as
long as the video, without a GPU.

### From

The video a step starts from: the newest one the steps before made, or another you choose.

### YouTube text

Only the teaser is written by the language model, in seconds; everything else is collected from the project. Nothing is uploaded.
