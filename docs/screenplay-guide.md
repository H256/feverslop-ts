# Writing a screenplay for the film pipeline

Give this page to the LLM that writes or edits a screenplay you hand in to `bun film.ts`. The format is plain screenplay text (scene headings, action lines, character cues, dialogue). This page is about what the lines must say, because the pipeline films an action line word for word and shows nothing a reader would only infer.

The same rules are what the pipeline itself follows when it writes a screenplay (`lib/film/prompts.ts`); a handed-in screenplay skips that step, so it has to meet them already.

## Show every event, with its cause

- A hit, a wound, a fall or a death is its own action line: what causes it, where it lands on the body, how the body reacts. "A burst of machine-gun fire hits Friedrich in the back - he jerks, stumbles and pitches into the crater" - not "Friedrich stumbles - falls".
- A wound that is only seen later (someone already lies there, chest torn open) needs the moment it happens, earlier in the scene or the scene before.
- A death is shown, not implied: the last breath, the eyes going still, the hand falling open. After it, nothing about that person moves.
- A fight, a chase or a battle is 3-6 concrete beats, each on its own action line: who moves first, where it lands, how the other answers.

## Write what the camera sees and the microphone hears

- Present tense, only what is visible or audible. No thoughts, no backstory, no mood words without what they look like.
- Describe what is there, never what is absent: "everyone silent, lips together", not "nobody speaks" - the video model draws whatever a sentence names.
- No text that must be read on screen (letters, signs, screens). No mirrors or photographs showing a face.
- A hand does one simple thing per moment; a fiddly mechanism (loading a gun, tying a knot) starts already done.
- Weather that falls or blows is in the picture and on the people, not only in the sound.

## Keep the story's state consistent

- Track where everyone is, what they hold or wear, whether they are hurt, and the time of day. A change happens on screen in an action line, never between two scenes.
- Do not write the movement of every prop. Name an object when it matters to the story (the dead friend's helmet), not each time it changes hands.

## Dialogue

- Short lines: about 15 words at most, one thought each. Split a long thought across speakers or across a pause with an action.
- Write the dialogue in its own language with its own letters: German with ä, ö, ü, ß ("spüren", not "spuehn"). The video model speaks what is spelled; transliterations sound foreign.
- Mark the delivery in a parenthetical when it matters: (screaming over the noise), (a whisper).

## Scope

- Few characters (2-4 ideal, 6 at most) and few places (1-3 ideal, 4 at most). One place per scene. No crowds.
- Put the title in a Fountain title page (`Title: ...`) or leave it out. A free-form title block before the first scene heading ("Short Film Drama - Verdun, 1916") is read as a scene.
