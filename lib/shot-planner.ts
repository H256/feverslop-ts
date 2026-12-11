import {bandSet} from './project.ts'
import type {Assignment, BeatShots, Blocking, Character, Location, LocationLayout, MusicMap, Slot, StoryBeat} from './project.ts'
import {FACT_KINDS, handsOf} from './project.ts'
import {type BeatSinging, isContinuous} from './compose.ts'
import type {ProjectConfig} from './config.ts'
import type {AskOptions} from './llm.ts'
import {formatTime} from './frames.ts'
import {MAX_FOREGROUND, SHOT_ROOM, shotCast, type ShotHow, type ShotProps} from './shot-plan.ts'

// a limit of lib/shot-plan.ts as the prompt says it
const inWords = (n: number) => ['none', 'one', 'two', 'three', 'four', 'five', 'six'][n] ?? String(n)

// The shot planner of the music pipeline (step 11b): the prompt of one call, which writes up to four shots of one beat.

// What the video model draws wrongly when a story or lyric text is taken at its word - shared by the beats and the shot-moments prompts
export const filmableRules = `Keep to what a camera can really see, with ordinary physics:
  - Figurative language is never filmed as a thing: a name, a word, a voice, a memory, a feeling, a silence or a sound is not an object, not letters or writing, not glowing or visible matter, and nobody holds, carries, throws or hands one over. Show what a person really does or shows instead - the face, the eyes, the breath, the hands on real things in the room.
  - A character's face is always an ordinary human face, their own: never described as blank, pale, smudged, empty, covered or replaced by a shape. If a photograph or a mirror shows no face, that stays on the photograph or the mirror and is not written as a face missing on the character.
  - Something with no visible cause - a tap, a knock, a heartbeat, a pulse, a whisper - is never shown as an effect on a body or in the air. Show the person reacting, or a visible cause (a hand touching them, someone knocking on a door in the room).
  - A mirror or a window shows the plain, true reflection of the room and of whoever stands in front of it, moving exactly as they do: no reflection that acts, looks or stands differently, and nothing happening on the glass itself. A person is always seen directly, never by their reflection: no shot through or into glass, a mirror or water that shows someone as a reflection, and no face laid over the picture or over another figure - the video model draws a reflection as a second, ghostly copy of the person on top of the first. For the same reason a close shot never has a face at a window pane, a mirror or a glass door, not even without a reflection in the text: the model adds one. Who looks out of a window is seen from inside the room in a medium or wide shot, the window beside them.
  - A person stands, sits or lies beside, in front of, behind or at the end of a big piece of furniture or a fixture (a table, a bed, a counter, a throne): "at the table", "at its head", "on the chair at the long side" - never "at the center of" it, "in" it or "on" it, which the video model draws as the person standing inside or on top of it - unless the story has them climb onto it.
  - An object that stands in for a name, a feeling or a memory (a "blade-shaped object", a key, a stone that "is" the name) is the same metaphor: never invent one for a character to hold, turn or look at - the video model draws a different one in every cut. A character holds only the real prop listed for them.
  - Never write blank, featureless, faceless, smooth, smudged, erased, "pale oval" or "no face" about a face, or about a photograph near a face: a photograph is simply old and burnt at the edges, and its people are not described as missing.
  - Write every picture and every sound as what is there, never as what is absent: the video model cannot leave out what a sentence names, so "no movement", "is not in the room" or "nobody speaks" puts the movement, the person and the voices into the clip. Say what is there instead: "locked off, static", "alone in the room", "everyone silent, lips together".
  - Nothing in the picture is readable text: the video model scrambles every letter. A carved or written name, word or sign is "worn carved marks" or "a faded mark", never letters, and a name is never spelled out.
  - Things change once and stay changed: a door that opens stays open until a beat shows it closing, a mirror that cracks stays cracked, someone who is swallowed or gone does not come back. Never open, close and open the same thing again, and never show an event that already happened in an earlier beat once more.`

// The instructions - the task, the rules and the answer format - are the same text for every call of every beat, so the
// server's prompt cache keeps them; everything that changes from call to call (the data, which shots, the problems of an
// answer asked again) is in the input, at its end.
/** What the beats of one planner call have, as the code knows it from the plan - never from their words (#825). */
type BeatNeeds = {
    /** a character of the call carries or uses a fixed prop */
    props: boolean
    /** a fight cut into one-bar pieces */
    micro: boolean
    /** one unbroken take */
    continuous: boolean
    /** a group character (a crowd in one entry) */
    group: boolean
    /** the most people one beat of the call has */
    people: number
    /** someone sings in it */
    sings: boolean
    /** someone in it plays an instrument of the song - heard in its shots or not */
    plays: boolean
}
/** Every rule, for every beat. */
export const ALL_NEEDS: BeatNeeds = {props: true, micro: true, continuous: true, group: true, people: 99, sings: true, plays: true}

/**
 * The rules of the shot planner (#825). A rule some beats only need - a fight cut into bars, a continuous take, a group, three or more
 * people, singing, instruments, props - has its `when`, and the calls of the other beats leave it out: fewer rules, and those that
 * are there are about the beat. Fights have no mark in the plan the code could read, so their rules stay for every beat.
 */
const PLAN_RULES: {rule: string; when?: (b: BeatNeeds) => boolean}[] = [
    {
        rule: `Each shot must show real physical progression from the one before it - never repeat, restate or merely rephrase the previous shot's action, and never describe the camera or a held/static moment.`,
    },
    {
        rule: `Whenever a beat brings the characters face to face with an antagonist, monster, spirit or other hostile presence, the shots must show a real dramatic encounter across the sequence: fear (flinching, turning a shoulder to it, shielding one another), active defense or combat (striking, blocking, being struck), or flight (breaking away, running, dragging a companion clear) - not characters standing and staring.`,
    },
    {
        rule: `A shot naming only the outcome of contact between two things ("hits the dragon with a sword", "grabs the ledge") reads as flat and unconvincing on screen - describe the mechanics instead: the direction and path of the movement (a low arc from the left, an overhead swing, a lunge), what it meets and how (deflects off armored scales, cuts into flesh, is caught on a raised shield), and the immediate physical reaction (staggers back, sends sparks flying, the blade skids off and rebounds). Do this for every strike, grab, fall or collision a shot describes, not only in combat. A blow has weight: the striker puts the body into it (a step, a twist of the hips, the breath leaving), the one struck shows the force in the whole body (the head snaps, the knees give, the arms fly up) and is moved a step or two at most - they stagger, drop to a knee or fall onto the back; nobody flies several paces, slides or is thrown over an edge by one blow.`,
    },
    {
        rule: `The same applies to any gentler or non-physical contact (a hand on a shoulder, a ghost or spirit reaching for someone): never write a bare "touches" or "reaches for" - name the exact hand/body part and where it lands, whether the contact holds and grips or only brushes, and let the reaction follow logically from THAT contact (goes rigid under the grip, twists to break free, the hand passes through them like mist) rather than defaulting to an unrelated generic reaction such as being shoved or knocked back - only describe a push or shove when something in the shot actually pushes.`,
    },
    {
        rule: `"castProps" below lists each character's one fixed prop (weapon, tool or instrument), if they have one. That is the exact object they carry for the entire song - or, where castProps says it stands in a place, the one they use there and never carry - always call it by that same name and kind in every shot it appears in (a character's sword must stay a sword and never become a hammer, axe or spear in a later shot, and vice versa), unless the beat's "summary" or "moments" explicitly says they picked up, dropped, lost or swapped it. Their hands do one thing at a time: whoever plays or uses their prop in a shot touches nobody and nothing else with those hands, and whoever touches someone, gestures or holds something else in a shot has a carried prop out of the hands - hung on its strap, slung on the back, sheathed or set down - never held in one hand while the other does something else: given a guitar in one hand and the other on a friend's shoulder, the video model drew the player twice, once for each.`,
        when: b => b.props,
    },
    {
        rule: `Characters don't default to facing the camera. When a shot is a reaction - to a threat, a touch, a strike, a sound - say which way the character's body and gaze turn relative to whatever they're reacting to (spins toward it, presses their back to the wall, turns away and shields their face, ducks behind another character) instead of leaving them front-on.`,
    },
    {
        rule: `Whoever actually walks in a shot (not whoever stands, sits, lies or stays at a spot) gets the direction of the walk relative to THIS shot's camera in "motion": toward the camera, away from it (back or three-quarter back to the lens) or across the frame, left to right or right to left. Never only "forward", "ahead" or "toward the far end" - that says nothing about the lens, and a walker whose face is visible while "forward" points away from the camera is rendered walking backwards. The same for whoever stays at their spot and leans, presses or steps "forward": say toward whom or what (toward the drummer, into the light, over the edge of the stage) - a singer on a stage seen over a crowd who "presses her weight forward" was drawn walking off the stage into the crowd, big in front of the camera. Someone with the face turned to the lens walks toward the camera or across it; away from the camera they only walk a few steps, never the whole clip, and from there on they show their back or turn around. A walk away from the camera, the back to the lens, is a wide shot only: a medium or closer shot of a person is drawn facing the lens whatever the text says, so there a walker comes toward the camera (the camera ahead of them, moving back) or crosses the frame. Nobody walks backwards unless the beat itself says so, not even half a step: whoever moves away from something turns first, then walks forward. Whoever sings walks the way the others walk: when they go away from the camera the singer does too, the back to the lens and "face: hidden" - the voice is heard on, nobody is turned round to the lens for it, as a face toward the lens while the walk goes away from it is rendered walking backwards. For a door: hand and gaze leave the door before the body crosses the threshold. A door that opens swings on hinges on one side of its frame - say which side as the picture shows it (left or right of the frame). A person always pushes a door open, away from them into the room beyond, and follows it through - never pulls one toward them: a pulled door swings between the person and a camera on their side and hides them. The camera that sees a door open stands on the person's side, the door swinging away from both. The shot that opens a door describes it once: a single door leaf exactly as wide and as tall as its frame, filling it edge to edge while closed, no gap beside it - the picture of the place rarely shows the door, and the video model draws one too narrow for its frame otherwise. The handle is on the free edge of the door and moves with it: while the door is open the hand is on that edge or has let go, never left at the frame. Call it a door, never a panel.`,
    },
    {
        rule: `Whoever or whatever a shot is about must be looking at something in the scene, never at the lens: name the target of every look or stare (the person they're threatening, the blade coming at them, the ground below) - an eye-line with no named target defaults to a dead-on stare into the camera, especially on a push-in, which reads as breaking the scene rather than being part of it.`,
    },
    {
        rule: `How a person looks - hair, skin, face, build, costume and their colors - is set by their picture and by "looks": a text field never describes it otherwise. Where the beat's "summary" or "moments" give someone other hair or other clothes, that is left out; hair, skin and costume are named only as "looks" has them, or not at all. The same for a prop of "castProps": it keeps its shape, size, colors and decoration in every shot - nothing on it glows, flares, burns, lights up or changes; light and effects are in the place around it.`,
    },
    {
        rule: `Name the visible facial reaction the shot's action produces (jaw clenching, eyes widening, a grin, brows drawing together, a grimace, a flicker of relief) whenever the moment calls for one - a shot with no facial reaction described tends to render with the same flat expression as every other shot of that character.`,
    },
    {
        rule: `Every shot is its own short, separately rendered clip - a shot never gets to finish an action in a later shot, even later shots of the same beat. So an action that travels somewhere (a weapon swing, a lunge, a breath or thrown object) must also land and resolve within THAT SAME shot's sentence - never end a shot on a motion that's still only underway ("swings his hammer, the head descending toward X" with no impact described) and leave the impact for the next shot to show, or it renders as the motion stalling and reversing instead of completing. Combine the wind-up and the result in one sentence when they belong together, the way the strong examples above already do.`,
    },
    {
        rule: `Any effect that crosses space to hit someone - a breath of fire, a thrown weapon, a spray of debris, a spell - must say which way it travels and that it lands on the character's front, and that character must be described as facing (or turning to face) where it came from. Never leave the relative facing of attacker and target unstated for this kind of hazard: unspecified, it can render as hitting the target's back or from an impossible angle. A reaction is a sequence the camera sees, in one sentence: the one attacked sees it coming (the head and eyes snap to it), turns the body to face it, sets the feet, and then catches, parries or takes the blow - facing the one who attacks, never with the back to them unless the story has it come from behind.`,
    },
    {
        rule: `A beat with "micro": true is a fight cut into pieces of one bar (about two seconds), one piece per shot and every piece rendered as its own clip: each shot is ONE blow or ONE reaction, whole - the swing and the contact and what it does to the one struck, or the face of the one struck, or a close insert of the weapon on the arm - with at most two people in it, the opponent always in the picture and named, the place named in the shot (the river behind, the forge-glow). Alternate impact and reaction, vary the size (close, medium, low angle), and give a different pair of fighters to the next shot. A wide shot is only the first and the last of the beat.`,
        when: b => b.micro,
    },
    {
        rule: `A beat with "continuous": true is one unbroken take: its shots follow each other without a cut, and a clip starts exactly on the last frame of the clip before. Every shot goes on from the exact state the one before ends in - same place, same people in the same positions, same camera subject - never a new angle, a new setting or a restart of the action.`,
        when: b => b.continuous,
    },
    {rule: `${filmableRules} If the beat's "moments" or "summary" do that, replace it by the real action.`},
    {
        rule: `Use the beat's "summary" and "moments" as the story to tell, but you are free to invent the intermediate physical action needed to fill every shot. Each moment is shown once in the beat, in one shot: a beat with more shots ("shotsNeeded") than moments fills the others with what happens between and after them - a new movement, a change of position, something that changes in the place - never a moment, or a shot already written, again in other words or from another angle.`,
    },
    {
        rule: `Write only what a camera sees, in plain measures: "a step", "an arm's length", "close" - no inches or seconds, and no anatomy below the skin (muscles, throat, diaphragm, bones).`,
    },
    {
        rule: `Be compact, and write every fact once. "action" is what happens in the shot, between the people and with things, in at most two sentences - the mechanics and what it does to the other. "state", "frame" and "motion" (said below) are each a short phrase of at most about 12 words, and "motion" leaves out what "action" has already said ("" if there is nothing). Nothing in "state", "frame" or "motion" repeats "action", and "state" and "frame" agree on which way a person faces. Every named person has their own entry; only a crowd that the cast lists as one entry ("group": true) is one entry. "staging" 2-4 sentences.`,
    },
    {
        rule: `Say every direction as the picture shows it, never as a compass point: "to the left of the frame", "to the right", "toward the camera", "away from the camera", "toward the orc", "behind her". The video model cannot place north, south, east or west - it picks a side at random, and a woman who is "facing north toward the orc" turns her back to it. Name the first camera position once in the staging ("seen from the tunnel mouth looking into the cavern") and put everything else relative to it and to each other.`,
    },
    {
        rule: `Stage before you shoot. Per beat, "staging" is the fixed floor plan of the place for this beat, 2-4 sentences: which features are on which side or wall, where the entrances are and where people come from, where each person or group stands when the beat starts and how far apart they are. It stays the same for every shot of the beat, and a beat in the same place as the one before keeps the layout of the one before. Nothing in it moves. Include nobody and nothing the story does not put there. Nobody sings in it: when the words come is set per shot from the song, and a staging that has someone "walking and singing" is sung from the first frame of every shot of the beat. The place is the one its picture shows ("place" in the input): use its walls, openings, furniture and light as its description gives them, keep each where the description puts it, and add no window, door, wall or feature it does not have. People look, wear and carry what their description ("looks") says. When the place has a "layout", the staging is that layout - every fixed feature exactly where it puts it, for every beat in the place - and only adds where the people stand at the start and how far apart they are. A direction in the layout ("at the back", "on the left", "behind the camera") is fixed to the camera of its first view; a shot that looks another way sees those features from the other side and names each by its wall or object ("the door wall", "the window wall"), never "behind the camera" - what the layout puts behind the camera is in FRONT of a camera that looks toward it.`,
    },
    {
        rule: `A shot is about a few people. At most ${MAX_FOREGROUND} people get an entry in "people" per shot - the ones the shot is about: who acts, who is struck, who is looked at, who answers. Everyone else of the beat who is visible is listed in "characters" without an entry (the rest of the line, the others behind) or is left out; only a wide or establishing shot lists more than ${MAX_FOREGROUND} people in "characters". A march or a crowd of seven is staged through the few it is about, in the order of the file: who leads, who falls behind, who looks back.`,
        when: b => b.group || b.people > MAX_FOREGROUND,
    },
    {
        rule: `A fight of several against several is a melee, a scuffle in the whole place - not a duel with onlookers. Everybody of the beat who is in the picture is in it: whoever has no entry in "people" is named in "characters" and "rest" says in one or two sentences what all of them do at the same time, each against their own opponent and in their own way (one parries high and answers with the haft, one is shoved back and comes in again, one goes down on a knee and is helped up). Nobody of a fight stands, waits or watches unless the story says so; the same holds for a march, a ritual or any event the whole party takes part in - "rest" is what the others do in it.`,
        when: b => b.group || b.people >= 3,
    },
    {
        rule: `Every shot says who is in the picture ("characters", exactly as spelled in "cast") - also whoever is seen only as a reflection, a shadow, a silhouette or a part of the body (a hand, the eyes): they are in "characters" too, or the video model draws that face or hand from another person's picture; a shot with nobody in it at all has no "characters". And, for each of them in "people": "state" - where they are and what they do, hold and wear at the START of the shot, as a phrase with a verb; "frame" - how they are in the picture: sharp or soft, where in the frame, which way the body and the gaze turn, in which part of the place ("sharp, left of centre, three-quarter view, looking at X") - and, where the people of the shot stand at different distances from the camera (a band on a stage seen over a crowd), how near: in front, in the middle or small at the back of the picture; "motion" - what moves during the shot, with its direction relative to the others, or that they stay where they are. The video model lets people walk and turn on its own, so for someone who sings, plays or works at one spot say that they stay (everybody else of a shot with three or more people moves, see below); but where the story has people arrive, enter, follow, search or retreat, they move with it - "stays" and "follows" never describe the same person in one shot, "state" and "motion" agree. People are spread through the place and the frame at different depths and angles, each in their own relation to the others and to the place - never everybody in a row facing the lens. Everyone is somewhere definite, and a person is somewhere only once: nobody is in two places in one shot. Where "state" puts somebody between, beside, in front of or behind others, "frame" says the same as this camera sees it: whoever stands between two others is between them in the picture too - "between the singer and the guitarist" but right of centre with both of them to the left got the guitarist drawn twice and the other left out.`,
    },
    {
        rule: `Whatever the relation between two people is - hostile, tender, searching, arguing, comforting, ignoring - a shot says how far apart they are at the start and at the end, who looks at whom, who starts the move and what the other does in the same moment (leans in, turns away, shifts the weight, answers with the eyes). Touch names the hand and where it lands; a search names what is searched and where; a feeling is shown by the body and the face, never by a word for it. Nobody just stands and faces the lens while the relation happens.`,
        when: b => b.group || b.people >= 2,
    },
    {
        rule: `Everything that happens between people, or between a person and a thing, is staged as choreography, whatever it is - a fight, a dance, a band playing together, a chase, a ritual, a meeting: each shot is one or two beats of it. Say who moves first, with what and how fast, where it lands, what the other does in the same moment, and what it does to the one it touches (the one who is hit gives way, falls, staggers or holds, according to how they were hit). The people move through the place - they close in, give ground, come from where the staging says - and do not stand still while the action happens off to the side.`,
    },
    {
        rule: `People are individuals, not a chorus line. Two people in one picture never do the same thing at the same moment: each has their own action, direction, height, target and timing - one starts, the next answers after the first one's move, another reacts to what was done (flinches, gives ground, takes the blow, hangs back, helps someone up), one is a step slower or faster. Never "they all raise", "they swing together", "in unison" or "in a staggered line" for people of a fight, a march or a search; unison is only for something the story itself does together (a chant, a drill) - and even then each has their own face, gesture or small difference. Different weapons and different builds move differently: use what each one carries and is.`,
        when: b => b.group || b.people >= 2,
    },
    {
        rule: `A cast entry with "group": true is a crowd in one entry, and the beat says how many of it are there ("groupSize"). Its entry says how it breaks up - at least three different things when it is four or more: who goes first, who hangs back, who is struck and how, who falls or turns, who goes where - so the crowd is never one body doing one thing, and it moves through the place from where the staging says.`,
        when: b => b.group,
    },
    {
        rule: `A fight is an exchange over its shots, not one blow: a blow lands and the shot goes on with what it does (the one hit gives way, the other answers, the first parries, someone comes in from the side) up to the next blow. No "hold at the peak" or "hold the pose" for a fight, and "hold": true is never a fight shot. After a clash the two sides do not stand side by side: one gives ground, falls, flees or is driven back, according to the story.`,
    },
    {
        rule: `A listener, a bystander or a band member who does not sing stays in the picture whenever the framing takes in where the staging has them, doing something of their own (playing, or moving with the event: a step, a turn, a hand that lifts or grips - never only watching or reacting with the eyes) - and does not sing.`,
        when: b => b.group || b.people >= 2,
    },
    {
        // #1298: three people all "front view", side by side, the camera "from the front" - rendered as a line-up on a blank
        // backdrop, the place gone; the same shot with different views and depths kept the tunnel and the walk (A/B, well-of-yout slot-004)
        rule: `In a shot with two or more people they are never lined up side by side facing the camera: their "frame" gives each of them another view (front, three-quarter, profile, from behind) and another depth (nearest the camera, a step behind, at the back), and "camera" stands where it sees them so - beside a walk, over someone's shoulder, behind the group. Everybody in front view in one row is drawn as a line-up in front of a blank backdrop, and the place is lost.`,
        when: b => b.group || b.people >= 2,
    },
    {
        rule: `In a shot with three or more people in the picture - above all a wide one - nobody just stands there, and a wide shot is not a group portrait. "stays", "holds still", "stands", "watches", "waits" and "looks at" are not what a person does there: only whoever sings, plays or works at one spot stays in place, and even their body does something the camera sees (the weight shifts, the hands work, the head turns to someone). Everybody else has a movement of the body - a step toward or away, a turn, a hand or a tool that lifts, lowers or is passed on, a crouch, a lean - with its direction relative to the others; what they look at belongs to that movement ("steps aside to let {Kae} pass, eyes on her"), it does not replace it. At least two different people in such a shot change where they are in the place, in different directions or at different moments, and the people at the back move as much as the ones in front.`,
        when: b => b.group || b.people >= 3,
    },
    {
        rule: `When a singer sings in a shot (in its "sings"), the singer is in "characters", the face and the mouth are in view (three-quarter or profile is right when the singer looks at something: at the opponent, at the others, at the danger - the lens is never the target; not hidden, not too small - "face: seen", never a back view or a face out of the frame), and the singing is part of the action: sung through effort, shouted at the other, drawn between breaths, over the blow - a singer in a fight keeps fighting while they sing, reacts with the whole body and does not turn to the lens to perform. The camera may follow the action (track, arc, handheld) as long as the mouth stays in view. Being heard puts nobody in the picture: who is in a shot is chosen by what the shot is about - those of its "plays" who are in it play there, the others are heard off camera.`,
        when: b => b.sings,
    },
    {
        rule: `"framing" is the shot size and angle ("wide shot", "medium close-up", "low-angle medium shot"), chosen by what the shot is about and by the "film look" in the input, whose shot sizes and camera language come first: a face, a look, the hands at work, the eyes, a reaction is a close-up or an extreme close-up; people at work together a medium shot; the whole place or group a wide shot. "characters" lists who that framing shows, and nobody else - whoever it does not take in is not in this shot. An extreme close-up shows ${inWords(SHOT_ROOM.extreme!)} person, or one thing of them (an eye, a hand, a mouth); a close shot - a medium close-up or anything closer - at most ${inWords(SHOT_ROOM.close!)} people; a medium shot at most ${inWords(SHOT_ROOM.medium!)}, near each other; people far apart from each other are only together in a wide shot, or each in a shot of their own. In a wide shot the faces are small: whatever lives on a face (singing, a look, a reaction) is a medium or close shot - and "camera" is one sentence with the movement and its speed (no times or durations in it - how long a shot is, is not yours to say). Every shot is a new camera position: no two in a row with the same movement, and "view" says where the camera stands and what it looks toward, in terms of the staging and of the people in "characters" only - a person "view" names who is not in the shot is drawn into it - always inside the place and at the place itself, never out through a window or a door at what lies beyond it (the clip has a picture of the place only, and makes up the rest); a shot at a door or a threshold of the place is taken from inside the place, looking at the doorway, and whoever comes in comes through it toward the camera's side - what is on the other side of the door (a corridor, a street, the next room) is another place, which this clip has no picture of, so neither the camera nor anybody the shot shows stands there ("inside: yes"), on the same side of the action within one beat unless the story crosses it. "hold" is true for a shot in which nobody moves from where they are and the camera stays: the clip then keeps the framing from the first frame to the last.`,
    },
    {
        rule: `Every character in a text field (staging, action, state, frame, motion, rest, camera, view, end) is written as their "name" from "cast" in braces - {Kara}, {Orcs} - exactly as spelled there, also a group character acting as several individuals, and never the "id" or a generic stand-in ("the orc", "an old woman") for someone of the cast: the braces bind the sentence to that character's reference picture, so every shot reads on its own. The names in "characters:" and after "person:" and "end:" are plain, without braces.`,
    },
    {
        rule: `A beat may list "music": for each of its shots, in order, who is heard singing in the song at that point ("sings") and whose instrument is heard ("plays"), and the players whose instrument is not heard in it ("silent": "playing: no" for them, their hands do not play, whatever the beat says they do). It is the song itself and it decides, whatever the beat's "summary" or "moments" say. Where a shot lists "size" and "shows", they are fixed by the song too: that is the shot's "size" and exactly its "characters" - nobody else is seen or named in it (in a wide shot the crowd may be there too); whoever "offCamera" lists is not written in its action, rest or people at all, not even as heard or behind the others; "framing" and "camera" fit that size.`,
        when: b => b.sings || b.plays,
    },
    {
        rule: `Everybody of a shot's "plays" who is in the shot plays their instrument through the whole shot, and their "playing" says how - this rule wins over how the beat's "summary" or "moments" describe the hands (force, speed, "violence", a "shredding run": the hands keep the one calm motion below, the force goes into the body and the face) - what the hands (or what the cast gives the player instead) do on that instrument in this shot, as ONE calm, steady action in the way a player of this song's genre plays this instrument at this loudness (the film look and the loudness of the music are in the input) - a short, tight, repeated stroke near the bridge with the palm resting on the strings, a held chord, a slow slide up the neck, a steady pluck - a guitar is struck with a pick held between the thumb and the first finger of the striking hand, never with an open, outstretched hand stroking the strings - never a fast run, a sweep, an arpeggio, a flurry or "raking" across the strings: the video model cannot resolve fast hands and draws them as constant strumming. For a player heard through the whole shot, leave the speed of the hands out: the clip gives their hands one steady form. Where an instrument is heard only in single hits with silence between, "playing" is the form of one hit: one tight strike, the hand damps the strings or lifts off, stillness until the next hit - and the shot may leave the hands out of the frame (the face, the shoulders, the place reacting). The instrument is in the player's hands from the first frame of any shot that shows them with it: it is never lifted, swung up, picked up or drawn in the shot, and nobody gets ready to play - the player stands with it already in position. Both hands of a player who plays in the shot are on the instrument in "state" and "motion" too - never a hand on something else (a console, a rail, a shoulder, a pocket): a bass player with "left hand flat on the console" was drawn running through the singer to reach it. Their "motion" is the rest of the body playing along (nodding with the beat, leaning into a riff, turning to another player, stepping forward, lifting it at a peak) and never sets the instrument aside, rests it, stills the hands or takes them off it. A time after a name in "plays" ("Kael (0.0-2.2 s)") is when in the shot the instrument is heard, in seconds from the shot's start: the player plays then only, and "motion" and "action" show the change the way a player makes it - stopping (lets the last chord ring out and lays the hand flat on the strings, lifts the sticks off the drums), holding still while it is silent (the hands quiet on the instrument, a nod to the count, a look to the others), coming back in (strikes the first chord again, brings the sticks down) - with its time ("from 2.2 s"). Words after the name ("Kael (plays through)", "Kael (0.0-2.2 s; single hits with silence between)") say how the instrument is heard in that shot: "plays through" - it sounds without a pause from the first frame to the last: the repeated stroke goes on all through the shot, the hand never stops, rests or goes still, no single hit and no stillness; "single hits with silence between" - "playing" is then the form of one hit and the shot may leave the hands out of the frame; "quiet, under the others" - it is heard softly behind the rest: a small, steady motion of the hands, the shot is about someone else or the player's face; "leads" - the instrument is above its usual level while the others are not: it carries the part (a solo is this), and the others play on behind it. Where a shot names one player as "featured", it is about that player's one moment in the music - coming in, a fill, a riff, the last hit: they are big, in front and sharp, and the cut is on that moment; everybody else of the band is in the shot too, small in the background at their place, keeping the groove small. A shot where somebody leads is about them: they are in it, in front and sharp, the face seen ("face: seen") - a head movement (a nod, a headbang) is one movement that ends with the face up, never hair over the face for the shot - the instrument in playing position to the last frame, never lowered, its neck never dipped to the floor; and their whole body plays the part the way a player of this song's genre and of this instrument does in a solo (a step forward, leaning into it or back from it, the head bowed over the instrument or thrown back, the eyes closed) - while their hands keep to one clear motion; the others are behind them or out of the shot. Everybody else with an instrument is "playing: no" and does something else with it or with their hands, the instrument silent.`,
        when: b => b.plays,
    },
    // not only for players: a clip planned to open on a close-up still starts on the picture of the place, and the person stood in
    // the room and flew into her bed (gefangen-261210, slot-001)
    {
        rule: `A beat may list "opensClip": the numbers of its shots that open a clip. Every clip is rendered on its own and begins on the picture of the place: a shot that opens a clip is a wide or medium shot with the place behind the people, and every person it shows is already in the frame, standing, sitting or lying as the shot begins - never a close-up, never an extreme close-up. A close-up comes in a shot that follows a cut inside the clip.`,
    },
    {
        rule: `A shot that opens a clip never has a player come into the frame: they are there from its first frame, their instrument in their hands.`,
        when: b => b.plays,
    },
    // a keyboard came out turned round again and again: the player behind it, the keys toward the lens, the hands reaching over from the
    // wrong side. The picture of the instrument shows the keys toward the viewer, and a medium shot draws a person facing the lens -
    // with the player in front of the camera the keys then face the camera too. Seen from the side or over the shoulder they cannot.
    {
        rule: `A keyboard, piano, organ or synthesizer is played from its keys side, and its picture shows exactly that side: the keys toward the viewer. A player facing the camera behind it is drawn reaching over it from the wrong side, the keys toward the lens. So a shot that shows a keyboard player is never taken from the front: the camera is at the player's side - the player in profile or three-quarter profile, the keyboard running across the frame in front of them, the keys between the player and the instrument's back edge - or behind and above the player's shoulder, looking down over the keys. Say it in that shot's "view" and in the player's "state" ("{Mira} in profile at the keyboard, the keys in front of her running across the frame, her hands on them from her own side"), never "facing the camera" or "toward the camera" for the player. A keyboard player in a wide shot of the whole band is seen from the side too.`,
        when: b => b.plays,
    },
    {
        rule: `The camera of a shot with players never takes its speed from a hand or an instrument ("tracks along the neck at the speed of the fingers", "whips with every strike"): it makes one slow, steady move, named with its direction, and the person it follows is in the frame from the first frame of the shot.`,
        when: b => b.plays,
    },
    {
        rule: `The place may have a "set": where the band plays ("stage") and the fixed "spots" of some people in it. It is the same in every beat and wins over any other placing: an instrument that stands in the place is at its spot and its player is only ever at it, on the side it is played from, never at its back or somewhere else in the place; a crowd with a spot is there - off the stage, facing the band, never on the stage, among the players or beside them - and its gaze goes to the band, not up into the air; a player who carries the instrument or a singer with a spot plays or sings from that place on the stage, in every shot the same - the clip names that place itself, so their "state" says what they do there, never where else they are; the others of the band play on the stage. Every shot keeps to it, whatever the camera does. A shot of the crowd together with the band looks along the line between them, over the crowd toward the stage: the crowd in front, the band on the stage behind it, and its "view" says so ("from behind the crowd, over their heads toward the stage") - a camera only "near the door wall, looking up at the stage" got the crowd drawn on the stage around the band; never across from the side, where they stand side by side and run into each other, and never from the stage into the crowd - the picture of the place shows the stage side, and the crowd was drawn on it.`,
        when: b => b.props || b.group,
    },
    {
        rule: `Someone whose instrument stands in a place (the cast says it "stands in" a place and is used there, never carried) is, in that place, only in a shot together with it: at it, the instrument in the frame with them, never in front of it or away from it. A shot that cannot show the instrument - a medium or close shot of people elsewhere in the place - leaves them out; they are heard off camera. And a shot whose picture shows the instrument has them at it, in its "characters" (small at the back is enough): an instrument in the picture with nobody of the shot at it is drawn with somebody else of the clip at it, with the wrong face. At it they face the instrument, on the side they play it from; their "frame" says how the camera sees them there - from behind, from the side, or across the instrument - never which way they face in the room: the picture of the place shows how the instrument stands, and a facing it does not have puts them at its back. In any other place the instrument is not there at all - nobody brings it, and they are in the shot without it, their hands free.`,
        when: b => b.props,
    },
    {
        rule: `Only the people in a shot's "sings" sing in it: "singing: yes", into the microphone if they have one. Everybody else is "singing: no" and makes no sound with the mouth - in the "action" and "rest" too: no harmonies, no joining in, no crying out, calling or humming, even where the beat's "summary" says they sing together. A shot with nobody in "sings" is purely instrumental: the singers do something silent in it. Whoever does not sing in a shot still acts with the whole face and body - every emotion the moment brings, strong and changing from shot to shot: eyes narrowing or going wide, brows drawn together or raised, a clenched jaw, a grimace, a grin with the lips closed, the head thrown back or bowed, the shoulders and the body with the music. Only the mouth stays closed in every field, the lips together: never a dropped jaw, an open mouth, bared teeth, a snarl, a scream, a roar or a shout - the video model draws an open mouth in a song as singing. This holds for every member of a crowd or a group too: an audience cheers with raised arms, a swaying body and shining eyes, not with open mouths.`,
    },
    {
        rule: `"singing: yes" is all a shot says about the singing. "state", "frame", "motion", "action" and "rest" never describe the singing itself - no "sings", "singing", "mouth open on the words", "jaw working through the line", "lips shaping the lyrics": the words are put in the shot later, at the time the song sings them, often a while after the cut, and a singing mouth written into these fields is sung from the shot's first frame, before the words come. What the face of a singer shows is free - a clenched jaw, a smile, a laugh with the mouth open, a shout.`,
        when: b => b.sings,
    },
]

const PLAN_HEAD = `You are a music video director turning story beats into a shot list. Answer only in the line format.

For the story beat in the input, stage a shot list for a music video: its "shotsNeeded" shots, in order, each with one concrete visible action and the people in the picture, where they stand and how they move.`

const PLAN_FORMAT = `Answer in exactly this line format and nothing else - one field per line, no JSON, no markdown. A field is always one line (no line breaks inside it), "people" entries are the "person:" lines, "characters" are the names separated by commas, "rest" is what everybody in "characters" without a "person:" line does at the same time:
STAGING: <the floor plan of the place for this beat, 2-4 sentences, on one line, every character as {Name}> - only when the input says to write the staging
SHOT <number>
framing: <shot size and angle>
size: <the size class of the framing: extreme for an extreme close-up, close for a close-up or a medium close-up, medium for a medium shot, wide for anything wider>
camera: <one sentence: the movement and its speed>
view: <where the camera stands and what it looks toward>
inside: <yes if the camera and everybody the shot shows are inside the place of this beat, no if the camera or one of them is outside it - beyond a door, out of a window, in another room>
hold: <yes or no>
risky: <yes only if the action could only be written with a blank or missing face, a stand-in object for a name or feeling, or readable text - else no>
characters: <Name>, <Name>
action: <what happens in the shot, at most two sentences, every character as {Name}>
person: <Name> | state: <...> | frame: <...> | motion: <...> | playing: <what the hands (or what the cast gives instead) do on their instrument in this shot, a short phrase, if this person plays it - else no> | singing: <yes if this person sings or moves their mouth to the lyrics in this shot, else no> | face: <seen if this person's face is in view from this shot's camera, hidden if they are seen from behind, turn away from the camera during the shot, or the face is out of the frame>
person: <Name> | state: <...> | frame: <...> | motion: <...> | playing: <what the hands (or what the cast gives instead) do on the instrument, or no> | singing: <yes or no> | face: <seen or hidden>
rest: <what the others in the picture do, every character as {Name}>
(then SHOT <next number> with the same fields, up to the last shot this call writes)
ENDS - only when the input says that this call writes the last shot of the beat:
end: <Name> | <where they are and what they do and hold when the beat is over, a phrase with a verb>
(one "end:" line for every character of the beat - the next beat starts from it)

One shot as it should be written - an invented one, nothing of it belongs to this song, its people or its places:
SHOT 3
framing: low-angle medium shot
size: medium
camera: the camera tracks sideways up the slope at walking pace, keeping both fighters in the frame
view: from the left of the pass, below them, looking up the scree toward the ridge
inside: yes
hold: no
risky: no
characters: Kara, Tom, Riders
action: {Kara} swings her sword in a low arc from the right, the blade skidding off {Tom}'s raised shield in a shower of sparks, and {Tom} staggers back a step, his boot sliding on the loose scree, his eyes on her blade.
person: Kara | state: braced on the slope a step below Tom, sword drawn back at her right hip | frame: sharp, left of centre, three-quarter view toward Tom, jaw set | motion: steps up into the swing, hips twisting after the blade | playing: no | singing: no | face: seen
person: Tom | state: crouched behind his round shield, a step uphill of Kara | frame: sharp, right of frame, profile toward Kara, brows drawn together | motion: turns his shoulder to the blow, the shield arm jarred upward | playing: no | singing: no | face: seen
rest: the {Riders} behind them scramble up the scree to either side, one dragging a fallen companion clear of the fight`

/** The planner's instructions for beats with these needs: the rules they need, then the answer format. */
export const planInstructionsFor = (needs: BeatNeeds) =>
    `${PLAN_HEAD}

Rules:
${PLAN_RULES.filter(r => !r.when || r.when(needs))
    .map(r => `- ${r.rule}`)
    .join('\n')}

${PLAN_FORMAT}`

/** Every rule: what a call is told when nothing is known of its beats. */
export const planInstructions = planInstructionsFor(ALL_NEEDS)

/** What the planner knows of the whole song - the same for every call of a run. */
export type PlanContext = {
    characters: Character[]
    // the director's edits per beat (lib/direction/edits.ts directionNotes): what a plan made again keeps to - only there when set
    direction?: Record<string, string[]>
    // what the reference pictures show - the planner stages in the place of the picture, with the people of the pictures
    locations: Location[]
    characterDescriptions: Record<string, string>
    locationDescriptions: Record<string, string>
    // the fixed floor plan of each place (step locationLayouts) - none in a project planned before it
    locationLayouts?: Record<string, LocationLayout>
    continuity: ProjectConfig['continuity']
    slots: Slot[]
    mapping: Assignment[]
    shotCounts: Record<string, number>
    // the numbers of the shots of each beat that open a clip (shotsOfClips) - a clip begins on the picture of the place
    clipOpens?: Record<string, number[]>
    beatProps?: Record<string, ShotProps>
    beatSinging: Record<string, BeatSinging>
    // the film look (step lookBrief: style.txt word for word, then the look the LLM made of it) - its shot sizes and camera
    // language are what the framing follows. Without it "Nachtnahaufnahmen" in style.txt came out as medium shots (#333)
    filmLook?: string
}

// one planner call writes at most a few shots of one beat: the answer is short, in lines and not in JSON, so that a broken
// bracket or a quote in a sentence costs a few shots at most, not a beat. With the beat's blocking (blockingPrompt) the
// staging and where everybody starts and ends are fixed, and the call writes only shots
// next: a repair (#1257) - the shot right after this call's, which stays as it is
export type Chunk = {from: number; to: number; total: number; written: unknown[]; staging?: string; blocking?: Blocking; next?: unknown}

const blockingInstructions = `You are a music video director who blocks a story beat before its shots are planned: the floor plan of the place, where everybody is when the beat starts and where when it is over. Answer only in the line format.

Rules:
- "STAGING" is the fixed floor plan of the place for this beat, 2-4 sentences: which features are on which side or wall, where the entrances are, where each person or group is when the beat starts and how far apart they are. When the place has a "layout", the staging is that layout - every fixed feature exactly where it puts it - and only adds where the people are. A direction in the layout ("at the back", "on the left", "behind the camera") is fixed to the camera of its first view; a shot that looks another way sees those features from the other side and names each by its wall or object ("the door wall", "the window wall"), never "behind the camera" - what the layout puts behind the camera is in FRONT of a camera that looks toward it. The place is the one its picture shows ("place"): add no window, door, wall or feature its description does not have. Nothing in it moves. Include nobody and nothing the story does not put there. Nobody sings in it: when the words come is set per shot from the song, and a staging that has someone "walking and singing" is sung from the first frame of every shot of the beat.
- Say every direction as the picture shows it, never as a compass point: "to the left of the frame", "toward the camera", "behind her" - the video model cannot place north or south.
- "start": for every character of the beat, where they are and what they do and hold when the beat starts, a phrase with a verb - never that they sing (see "STAGING"), and never an open mouth, a dropped jaw, a shout or a scream, whatever the beat's "summary" or "moments" say: every shot of the beat starts from it, and a mouth open in it is sung from the first frame - also by someone who does not sing in the song. The face shows the moment with the eyes, the brows and a set or clenched jaw; the same in "end". A beat that goes on from the beat before it (the same place, no jump in time) starts where that one ended; a beat that opens a new scene starts where its story puts them.
- "end": for every character of the beat, where they are and what they do and hold when the beat is over - where its summary and moments take them. Never the "start" again: by the end of the beat each of them does something else, in another pose or another place of the frame - the beat moves them, and a pose held through it is a still picture. The next beat starts from it.
- A person stands, sits or lies beside, in front of, behind or at the end of a big piece of furniture or a fixture (a table, a bed, a counter, a throne): "at the table", "at its head", "on the chair at the long side" - never "at the center of" it, "in" it or "on" it, which the video model draws as the person standing inside or on top of it - unless the story has them climb onto it.
- A character holds their one prop ("castProps") unless the beat has them drop, lose or swap it; a prop that stands in a place stays there, and they are at it to use it.
- How a person looks - hair, skin, face, build, costume and their colors - is set by their picture and by "looks": a text field never describes it otherwise. Where the beat's "summary" or "moments" give someone other hair or other clothes, that is left out; hair, skin and costume are named only as "looks" has them, or not at all. The same for a prop of "castProps": it keeps its shape, size, colors and decoration in every shot - nothing on it glows, flares, burns, lights up or changes; light and effects are in the place around it.
- The place may have a "set": where the band plays ("stage") and the fixed "spots" of some people in it. It is the same in every beat and wins over any other placing: an instrument that stands in the place is at its spot and its player is only ever at it, on the side it is played from, never at its back or somewhere else in the place; a crowd with a spot is there - off the stage, facing the band, never on the stage, among the players or beside them - and its gaze goes to the band, not up into the air; a player who carries the instrument or a singer with a spot plays or sings from that place on the stage, in every shot the same - the clip names that place itself, so their "state" says what they do there, never where else they are; the others of the band play on the stage.
- Every character in a text is written as their "name" from "cast" in braces - {Kara}, {Orcs} - exactly as spelled there; the name right after "start:" and "end:" is plain, without braces.

Answer in exactly this line format and nothing else - one field per line, no JSON, no markdown:
STAGING: <the floor plan of the place for this beat, 2-4 sentences, on one line, every character as {Name}>
START
start: <Name> | <where they are and what they do and hold when the beat starts>
(one "start:" line for every character of the beat)
ENDS
end: <Name> | <where they are and what they do and hold when the beat is over>
(one "end:" line for every character of the beat)`

/**
 * A place as the blocking and the shot planner read it: its name, description, floor plan and - in a band video - its set: where
 * the band plays, where an instrument that stands there stands and where a crowd watches from (#1119), by name.
 */
export function placeOf(
    id: string,
    locations: Location[],
    descriptions: Record<string, string>,
    layouts: Record<string, LocationLayout> | undefined,
    cast: Pick<Character, 'id' | 'name' | 'propStem'>[],
) {
    const layout = layouts?.[id]
    const set = bandSet(cast, layout?.set)
    return {
        name: locations.find(l => l.id === id)?.name ?? id,
        description: descriptions[id] ?? '',
        ...(layout?.layout ? {layout: layout.layout} : {}),
        ...(set
            ? {
                  set: {
                      stage: set.stage,
                      ...(Object.keys(set.spots).length
                          ? {spots: Object.fromEntries(Object.entries(set.spots).map(([who, spot]) => [cast.find(c => c.id === who)?.name ?? who, spot]))}
                          : {}),
                  },
              }
            : {}),
    }
}

// a prop that stands in a place (a drum kit) is used there and never carried along - said with the prop wherever it is listed
export const castProp = (c: Character, locations: Location[]) =>
    c.propCarried === false
        ? `${c.prop} (stands in ${locations.find(l => l.id === c.propPlace)?.name ?? 'the place where it is used'} and is used there${c.propInHand ? `, with ${c.propInHand} in the ${handsOf(c)}` : ''}${c.propInHand || handsOf(c) === 'hands' ? '' : `, with the ${handsOf(c)}`} - never carried)`
        : `${c.prop!}${handsOf(c) === 'hands' ? '' : ` (held and used with the ${handsOf(c)})`}`

/**
 * The blocking of one beat - a short call, made beat after beat: each starts where the one before ends (`before`). The
 * shots of all beats can then be planned at once, every beat from its own fixed blocking.
 */
export function blockingPrompt(
    {characters: cast, locations, characterDescriptions, locationDescriptions, locationLayouts, continuity, slots: clipSlots, mapping}: PlanContext,
    beat: StoryBeat,
    before: {beatId: string; staging?: string; ends: Record<string, string>} | undefined,
    after: StoryBeat | undefined,
): AskOptions {
    return {
        reasoning: 'low',
        // even at low the thinking alone takes ~2500 words - 4096 cut off nearly every beat and cost a second call
        maxTokens: 8192,
        input: `castProps: ${JSON.stringify(Object.fromEntries(cast.filter(c => c.prop).map(c => [c.name, castProp(c, locations)])))}
cast: ${JSON.stringify(cast.map(c => ({id: c.id, name: c.name, ...(c.isGroup ? {group: true} : {})})))}
place (as its reference picture shows it): ${JSON.stringify(placeOf(beat.locationId, locations, locationDescriptions, locationLayouts, cast))}
looks (as their reference pictures show them): ${JSON.stringify(Object.fromEntries(beat.characterIds.map(id => [cast.find(c => c.id === id)?.name ?? id, characterDescriptions[id] ?? ''])))}
${
    before
        ? `The beat right before it ("${before.beatId}") ends like this - this beat starts from it unless it opens a new scene: ${JSON.stringify({staging: before.staging, ends: before.ends})}
`
        : 'This is the first beat of the video.\n'
}${
            after
                ? `For orientation only - the beat after it: ${after.summary}
`
                : ''
        }the beat to block:
${JSON.stringify({
    id: beat.id,
    summary: beat.summary,
    moments: beat.moments,
    kind: beat.kind,
    characterIds: beat.characterIds,
    locationId: beat.locationId,
    ...(isContinuous(beat, continuity) ? {continuous: true} : {}),
    ...(beat.groupSize && Object.keys(beat.groupSize).length ? {groupSize: beat.groupSize} : {}),
    ...(clipSlots.some(sl => sl.micro && mapping[sl.index]?.beatId === beat.id) ? {micro: true} : {}),
})}`,
        instructions: blockingInstructions,
    }
}

export function planPrompt(
    {
        characters: cast,
        locations,
        characterDescriptions,
        locationDescriptions,
        locationLayouts,
        continuity,
        slots: clipSlots,
        mapping,
        shotCounts,
        clipOpens,
        beatProps,
        beatSinging,
        filmLook,
        direction,
    }: PlanContext,
    block: StoryBeat[],
    finished: {beat: StoryBeat; plan: BeatShots} | undefined,
    after: StoryBeat | undefined,
    problems: string[],
    chunk: Chunk,
): AskOptions {
    const nameOf = (id: string) => cast.find(c => c.id === id)?.name ?? id
    // per shot of the beat, who is heard singing and whose instrument is heard - right in the shot, not as flag lists of the
    // whole beat next to it: the planner wrote a guitar "resting on his thigh" with every flag of the beat true
    // the words of "plays" for how the instrument is heard in a shot (ShotHow) - a still one is not in "plays" at all
    const HOW_WORDS: Record<ShotHow['articulation'], string | undefined> = {
        sustained: 'plays through',
        hits: 'single hits with silence between',
        partial: undefined,
        still: undefined,
    }
    const musicOf = (b: StoryBeat) => {
        const props = beatProps?.[b.id] ?? []
        const singing = beatSinging[b.id]
        if (!props.length && !singing) return undefined
        return Array.from({length: shotCounts[b.id] ?? 1}, (_, j) => ({
            shot: j + 1,
            sings: (singing?.singersPerShot[j] ?? []).map(nameOf),
            // heard for part of the shot only: when, in seconds of the shot (#968) - "Kael (0.0-2.2 s)"
            plays: props
                .filter(p => p.activePerShot[j])
                .map(p => {
                    const spans = p.heardPerShot?.[j]
                    const how = p.howPerShot?.[j]
                    // when it is heard, and how: "Kael (0.0-2.2 s; single hits with silence between; leads)" (#1024)
                    const said = [
                        spans?.map(s => `${s.start.toFixed(1)}-${s.end.toFixed(1)} s`).join(', '),
                        how ? HOW_WORDS[how.articulation] : undefined,
                        how?.quiet ? 'quiet, under the others' : undefined,
                        how?.leads ? 'leads' : undefined,
                    ].filter(Boolean)
                    return said.length ? `${nameOf(p.characterId)} (${said.join('; ')})` : nameOf(p.characterId)
                }),
            // the one player the band shot is about (#1429): who comes in, else who leads, else in turn - one event per shot
            ...(featuredPlayer(props, j) ? {featured: nameOf(featuredPlayer(props, j)!)} : {}),
            // the players not heard in the shot, by name: left out of "plays" only, they were written playing anyway (#1250)
            ...(props.some(p => !p.activePerShot[j]) ? {silent: props.filter(p => !p.activePerShot[j]).map(p => nameOf(p.characterId))} : {}),
            // experimental (#1250): who the shot shows and how big it is, decided from the song (shotCast)
            ...(cast =>
                cast
                    ? {
                          size: cast.size,
                          shows: cast.ids.map(nameOf),
                          // named, or the model wrote them into the shot anyway (19 repair rounds in a Gemma run)
                          ...(b.characterIds.some(id => !cast.ids.includes(id))
                              ? {offCamera: b.characterIds.filter(id => !cast.ids.includes(id)).map(nameOf)}
                              : {}),
                      }
                    : {})(shotCast(j, singing, props, clipOpens?.[b.id])),
        }))
    }
    // what the beats of this call have: the rules only some beats need are left out of the others (#825)
    const inBlock = (b: StoryBeat) => b.characterIds.map(id => cast.find(c => c.id === id)).filter(c => c !== undefined)
    const needs: BeatNeeds = {
        props: block.some(b => inBlock(b).some(c => c.prop)),
        micro: block.some(b => clipSlots.some(sl => sl.micro && mapping[sl.index]?.beatId === b.id)),
        continuous: block.some(b => isContinuous(b, continuity)),
        group: block.some(b => inBlock(b).some(c => c.isGroup)),
        people: Math.max(0, ...block.map(b => b.characterIds.length)),
        sings: block.some(b => beatSinging[b.id]?.singersPerShot.some(s => s.length) ?? false),
        // a player of the call - also one whose instrument is silent in all its shots: they are "playing: no" then (#968)
        plays: block.some(b => (beatProps?.[b.id]?.length ?? 0) > 0),
    }
    return {
        reasoning: 'medium',
        // thinking at medium easily takes 12k+ tokens on its own, the staged shots come on top: of 84 real runs (14 beats, 3 repeats,
        // low and medium) 3 reached 16384 and were asked again at twice the limit, 5 more ended within 1.4k of it (#981) - starting above it saves those calls
        maxTokens: 24576,
        input: `${
            filmLook
                ? `film look (the director's style - the shot sizes, the camera and the light of the shots follow it): ${filmLook}
`
                : ''
        }castProps: ${JSON.stringify(Object.fromEntries(cast.filter(c => c.prop).map(c => [c.id, castProp(c, locations)])))}
cast: ${JSON.stringify(cast.map(c => ({id: c.id, name: c.name, ...(c.isGroup ? {group: true} : {})})))}
${
    chunk.from > 0
        ? `Already written for this beat (do not write it again): ${JSON.stringify({staging: chunk.staging, shots: chunk.written})}
`
        : ''
}${
            chunk.next
                ? `Already written - shot ${chunk.to + 1}, which comes right after the shots of this call and stays as it is (do not write it; the shots of this call lead into it): ${JSON.stringify(chunk.next)}
`
                : ''
        }${
            finished
                ? `Already written - the staging and the end of the beat "${finished.beat.id}", which comes right before the first beat below (do not write it again): ${JSON.stringify({staging: finished.plan.staging, ends: finished.plan.ends, lastShot: finished.plan.shots.at(-1)})}
The first beat below follows directly after it: start from where it ends - where everyone stands, what they hold - unless it opens a new scene.
`
                : ''
        }${
            after
                ? `For orientation only - the beat after the last beat below ("${after.id}"): ${after.summary}
Let the last shot of the last beat below lead toward it, and write nothing for it.
`
                : ''
        }place (as its reference picture shows it): ${JSON.stringify(Object.fromEntries([...new Set(block.map(b => b.locationId))].map(id => [id, placeOf(id, locations, locationDescriptions, locationLayouts, cast)])))}
looks (as their reference pictures show them): ${JSON.stringify(Object.fromEntries([...new Set(block.flatMap(b => b.characterIds))].map(id => [cast.find(c => c.id === id)?.name ?? id, characterDescriptions[id] ?? ''])))}
beats (write shots only for these):
${JSON.stringify(
    block.map(b => ({
        id: b.id,
        summary: b.summary,
        moments: b.moments,
        kind: b.kind,
        characterIds: b.characterIds,
        locationId: b.locationId,
        ...(isContinuous(b, continuity) ? {continuous: true} : {}),
        ...(b.groupSize && Object.keys(b.groupSize).length ? {groupSize: b.groupSize} : {}),
        ...(clipSlots.some(sl => sl.micro && mapping[sl.index]?.beatId === b.id) ? {micro: true} : {}),
        shotsNeeded: shotCounts[b.id] ?? 1,
        // the first frames of a clip follow the picture of the place, a close-up there makes the person pop up (#1024)
        ...(clipOpens?.[b.id]?.length ? {opensClip: clipOpens[b.id]} : {}),
        ...(musicOf(b) ? {music: musicOf(b)} : {}),
        // fixed by the director: whatever else the beat says, every shot keeps to it
        ...(direction?.[b.id]?.length ? {director: direction[b.id]} : {}),
    })),
)}
${block.some(b => direction?.[b.id]?.length) ? 'Beats with "director" entries: the director fixed them - every shot keeps to them, whatever the summary or the moments say. An entry starting "shot N:" is about the N-th shot of that beat only (as "music" numbers them); who it puts in or out of that shot is in "characters" of exactly that shot, or not.\n' : ''}
${
    chunk.blocking
        ? `Blocking of this beat - fixed, keep to it: ${JSON.stringify(chunk.blocking)}

`
        : ''
}This call writes ${chunk.from > 0 || chunk.to < chunk.total ? `ONLY shots ${chunk.from + 1} to ${chunk.to} of the ${chunk.total} that the beat needs ("shotsNeeded")` : `all ${chunk.total} shots of the beat`}.${
            chunk.blocking
                ? ` The staging and where everybody starts and ends are fixed in the blocking above: write no STAGING line and no ENDS block. ${chunk.from === 0 ? 'The first shot starts where the blocking starts them' : 'Continue from the last of the shots above'}${chunk.to === chunk.total ? ', and the last shot of the beat leaves everybody where the blocking ends them' : ''}.`
                : `${chunk.from === 0 ? ' Write the STAGING line first.' : ' The staging and the shots before them are given above - continue from the last of them, without a STAGING line.'}${chunk.to === chunk.total ? ' This call writes the last shot of the beat: end with the ENDS block.' : ' It does not write the last shot of the beat: no ENDS block.'}`
        }${problems.length ? `\n\nYour last answer had these problems - fix them:\n${problems.map(p => `- ${p}`).join('\n')}` : ''}`,
        instructions: planInstructionsFor(needs),
    }
}

/**
 * The calls of one beat: `perCall` shots each. Asked again (`issues` of the first answer, which had `previousShots`
 * shots), a call whose shots have no problem keeps its first answer, the others are asked with their own problems; a
 * problem of the whole beat (its shot count) asks every call again - the shots after it would no longer line up.
 */
export function plannerCalls(total: number, perCall: number, again?: {issues: {shot?: number; message: string}[]; previousShots: number}) {
    const askAll = !again || again.issues.some(i => i.shot === undefined)
    const calls: {from: number; to: number; keep: boolean; problems: string[]}[] = []
    for (let from = 0; from < total; from += perCall) {
        const to = Math.min(total, from + perCall)
        const problems = (again?.issues ?? []).filter(i => i.shot === undefined || (i.shot >= from && i.shot < to)).map(i => i.message)
        calls.push({from, to, keep: !askAll && !problems.length && again!.previousShots >= to, problems})
    }
    return calls
}

/**
 * The repair of one call asked again (#1257): runs of neighbouring flagged shots in [from, to), each rewritten alone with its own
 * problems - the other shots of the call stay as they were. Undefined when an issue is about the whole beat: that call is asked
 * whole, as before.
 */
export function repairRuns(issues: {shot?: number; message: string}[], from: number, to: number) {
    if (issues.some(i => i.shot === undefined)) return undefined
    const flagged = [...new Set(issues.map(i => i.shot!).filter(s => s >= from && s < to))].sort((a, b) => a - b)
    const runs: {from: number; to: number; problems: string[]}[] = []
    for (const s of flagged) {
        const last = runs.at(-1)
        if (last && last.to === s) last.to = s + 1
        else runs.push({from: s, to: s + 1, problems: []})
    }
    for (const run of runs) run.problems = issues.filter(i => i.shot! >= run.from && i.shot! < run.to).map(i => i.message)
    return runs
}

/** Whose instrument is heard when: a character with a stem-bound prop and the active ranges of that stem. */
/** `leads`: where their instrument carries the part (leadSpans) - a solo */
export type Player = {name: string; prop: string; ranges: {start: number; end: number}[]; leads?: {start: number; end: number}[]}

/**
 * The player a band shot is about (#1429), with two or more heard in it: who comes in during or at the start of the shot, else who
 * leads, else each in turn by the shot's number. A shot about one event looked timed; three players at full tilt did not.
 */
export function featuredPlayer(
    props: {characterId: string; activePerShot: boolean[]; heardPerShot?: ({start: number}[] | undefined)[]; howPerShot?: ({leads?: boolean} | undefined)[]}[],
    j: number,
): string | undefined {
    const heard = props.filter(p => p.activePerShot[j])
    if (heard.length < 2) return undefined
    const comesIn = heard.find(p => (j > 0 && !p.activePerShot[j - 1]) || (p.heardPerShot?.[j]?.[0]?.start ?? 0) > 0.3)
    return (comesIn ?? heard.find(p => p.howPerShot?.[j]?.leads) ?? heard[j % heard.length]!).characterId
}

/** A lead shorter than this is a fill, not a part of its own */
const MIN_LEAD_SEC = 4

/**
 * The song in `count` equal stretches, one per line: the time, how loud the music is there (the mean bar energy, 0 = the
 * quietest bar of the song, 1 = the loudest), whose instrument is heard over most of it and whose carries the part in it (a solo). The beats are spread evenly
 * over the song, so stretch n is about where beat n falls - the beats' intensity can follow the music.
 */
export function musicStretches(
    music: Pick<MusicMap, 'durationSec' | 'downbeats' | 'barEnergy'>,
    count: number,
    players: Player[] = [],
    // the parts of the song the band plays on screen in (#1428): a stretch mostly in one says so, a story stretch names no instrument
    bandParts?: {sections: {label: string; start: number; end: number}[]; band: Record<string, boolean>},
): string[] {
    const n = Math.max(1, count)
    return Array.from({length: n}, (_, i) => {
        const start = (i * music.durationSec) / n
        const end = ((i + 1) * music.durationSec) / n
        const bars = music.downbeats.flatMap((t, k) => (t >= start && t < end && music.barEnergy[k] !== undefined ? [music.barEnergy[k]!] : []))
        // a stretch shorter than a bar: the bar it lies in
        const nearest = music.downbeats.findLastIndex(t => t <= start)
        const energy = bars.length ? bars.reduce((sum, e) => sum + e, 0) / bars.length : (music.barEnergy[Math.max(0, nearest)] ?? 0)
        const inBand = bandParts?.sections.reduce(
            (sum, sec) => sum + (bandParts.band[sec.label] === false ? 0 : Math.max(0, Math.min(end, sec.end) - Math.max(start, sec.start))),
            0,
        )
        const story = inBand !== undefined && inBand <= (end - start) / 2
        const shown = story ? [] : players
        const heard = shown.filter(p => p.ranges.reduce((sum, r) => sum + Math.max(0, Math.min(end, r.end) - Math.max(start, r.start)), 0) > (end - start) / 2)
        const leads = shown.flatMap(p =>
            (p.leads ?? [])
                .filter(r => r.end - r.start >= MIN_LEAD_SEC && r.start < end && r.end > start)
                .map(r => `${p.name}'s ${p.prop} ${formatTime(Math.max(start, r.start))}-${formatTime(Math.min(end, r.end))}`),
        )
        const part = inBand === undefined ? '' : story ? ' · story, no instruments' : ' · band on screen'
        return `${formatTime(start)}-${formatTime(end)} loudness ${energy.toFixed(2)}${part}${shown.length ? ` · heard: ${heard.length ? heard.map(p => `${p.name}'s ${p.prop}`).join(', ') : 'none of the instruments'}` : ''}${leads.length ? ` · leads: ${leads.join(', ')}` : ''}`
    })
}

/**
 * Step 9: the story broken into beats - no timing yet. `performance`: what the beats must do so the singers can be
 * lip-synced (empty in clip mode). `stretches`: the song's loudness and instruments along the way (musicStretches) - the
 * story's ups and downs follow it. Every character is written as {Name} (lib/refs.ts).
 */
export function beatsPrompt({
    durationSec,
    beatCount,
    characters,
    locations,
    lyrics,
    story,
    performance,
    stretches = [],
    looks = {},
}: {
    durationSec: number
    beatCount: number
    characters: Character[]
    /** how each character looks in their picture (characterDescriptions) - what the role or the story says of it may differ */
    looks?: Record<string, string>
    locations: Location[]
    lyrics: string
    story: string
    performance: string
    stretches?: string[]
}): AskOptions {
    // a band is on screen when someone of the cast has an instrument of the song (propStem): only then is the music something the
    // beats must not write into their facts - a video without players has no instrument whose sound a fact could keep
    const players = characters.some(c => c.propStem)
    return {
        reasoning: 'medium',
        // thinking at medium easily takes 8k tokens on its own, the long JSON comes on top - and matching the music along
        // the way takes more of it (tides-of-eternal-flame: 15750 of 16384 for 14 beats)
        maxTokens: Math.max(16384, beatCount * 1400),
        input: `Break the story into story beats for a music video. A beat is one continuous piece of action at ONE location.
The beats have no timing yet - they are stretched onto the song later, so describe what happens, not how long it takes.

The song is ${Math.round(durationSec)} seconds long. The story is spread evenly over that time, in order from the first second to the last - the song sections do not matter for the beats, a beat does not belong to a verse or a chorus. A line of the lyrics in square brackets ([Verse 1], [Banshee shriek], [Guitar Solo]) names a part or says how it is sung or played, never what happens - the voice is heard wherever the song has it, whatever beat is on screen then, so a beat is what the people do and where, not how they sing.
Aim for about ${beatCount} beats that follow the story from start to end, each one with new action - a beat never repeats what an earlier beat already showed.
${
    stretches.length
        ? `
The music along the way, in ${stretches.length} equal stretches - beat n falls about where stretch n is:
${stretches.join('\n')}
The story's ups and downs follow the music: a beat's "intensity" is about the loudness where it falls, its climax goes where the music is loudest, and calm moments only where the music is quiet. The story winds down only where the music does - while the music is still loud near the end, the last beats are a last surge, not an aftermath.${stretches.some(s => s.includes(' · heard: ')) ? " Whoever's instrument is heard in a stretch plays it there: nobody lowers, rests, sets down or silences an instrument that is still heard." : ''}${stretches.some(s => s.includes(' · band on screen')) ? ' In a stretch marked "band on screen" the beat is the band performing, each player at their own place on the stage - and whoever sings there is part of it, in the beat and on the stage with the band. In a stretch marked "story, no instruments" the story goes on away from the stage: nobody plays, holds or carries an instrument there.' : ''}${stretches.some(s => s.includes(' · leads: ')) ? ' Where an instrument "leads", it carries the music there - a solo: the beat there is about its player playing it, in the middle of things, never a quiet or still moment of theirs.' : ''}
`
        : ''
}
For every beat give:
Every character in "summary", "moments" and the facts of "stateAfter" is written as their "name" in braces, the whole name exactly as in the character list below - {Thorin Oakenshield}, {Orcs}, never a short form like {Thorin} - also a group character acting as one of its members, and never a generic stand-in ("the orc", "an old woman") for someone of the list: the braces bind the sentence to that character's reference picture.
- "summary": what visibly happens, 1-3 sentences, present tense, every character as {Name} ("{Kara} lights the torch").
- "moments": 2-6 short sentences, in order, each one visible action that a camera can film, every character as {Name}. These are spread over the video clips of the beat, so together they must tell the whole beat. Describe the mechanics of any contact between two things, not just the outcome - the direction and path of the movement, what it meets and how, and the immediate physical reaction: not "{Thorin} raises his hammer and strikes the sealed gate." but "{Thorin} swings his hammer in a wide overhead arc, the head crashing into the gate's iron sigil, which cracks and showers sparks across the steps." Playing an instrument is no such contact (#1256): a player's moment - a solo, a riff, a fill - is written by what the camera sees of the player, the body and the face and where they are (steps forward to the edge of the stage, leans back with the eyes closed, turns to the drummer), never the hands on the strings, keys or drums and never their speed or force - the shots give the hands one calm motion, and a beat that wrote fingers digging into the strings "with violence" or a "shredding run" was copied into shots the video model cannot draw.
  This applies just as much to a gentle or supernatural contact as to a blow - never write a bare "touches" or "reaches for": say exactly which hand or body part makes contact with which part of the other, whether the grip closes and holds or just brushes past, and what the touched character does in direct response to THAT contact (flinches while still held, wrenches free, goes rigid, the touch passes through them) - not a generic, unrelated reaction like being shoved or knocked back unless something actually pushed them.
  A character's "prop" (if any is listed for them below) is the one weapon/tool/instrument they carry for the whole story - or, where it says it stands in a place, the one they use there and nowhere else: in another place they are without it, nobody brings it along - always call it by the same name and kind (a sword stays a sword, never a hammer or axe in a later beat) unless "stateAfter" explicitly says they traded, lost, dropped or picked up a different one.
  Say where people are in relation to one another in plain, exact words: beside, behind, in front of, at someone's left, an arm's length from. A person is never on, over or in another person ("stand on her shoulders" is one body standing on another and is drawn that way) unless the story says one carries, lifts or rides the other - for "next to the shoulder" write "beside her, at her shoulder".
  Bodies don't default to facing the camera: name which way a character is turned or moving relative to whoever or whatever they're reacting to (turns to face it, spins away, presses their back to the wall, ducks behind another character) whenever that's part of the action, especially the instant something touches, strikes at, or startles them.
  A walk goes somewhere in the place: name where to ("toward the far end of the corridor", "out through the side door"), never only "forward" or "ahead" - which side the camera sees is decided per shot, and a walker whose face is wanted while "forward" points away from the lens is rendered walking backwards.
  Eyes and attention follow the scene, not the lens: say what a character or creature is looking at (the person it's reaching for, the weapon coming at it, the ground as it falls) - never leave it staring into the camera, and never describe a "look" or "stare" without naming its target, since an untargeted one defaults to a straight-into-camera stare that breaks the scene.
  Faces react too: name the visible facial reaction the moment produces (jaw clenching, eyes widening, a grin, brows drawing together, a grimace) whenever the action calls for one - a beat with no facial reaction described tends to render with a flat, unchanging expression throughout.
  Never describe how a character looks - no hair, skin, eye or costume colors, no clothes: their look is drawn elsewhere, and a beat that gave the singer "black wet hair" and "deep blue robes" turned her silver-white hair black in the video.${Object.keys(looks).length ? ` How someone looks is their "looks" in the character list below, from their picture: where their "role" or the story gives them other hair, skin or clothes, that is not how they look in this video - it is left out of every field.` : ''}
  ${filmableRules}
- "locationId": exactly one of the location ids below.
- "characterIds": ids of the characters on screen, only from the list below.
- "intensity": 0.0 (calm, quiet) to 1.0 (climax), used to match the loudness of the music.
- "weight": 1-5, how much screen time the beat deserves.
- "kind": "establish" (introduces a place or character), "build" (tension rises), "hit" (a big moment for a musical accent), or "release" (tension falls).
- "continuous": true only if the beat is ONE unbroken take that runs through all its video clips without a cut - the camera and the action simply go on from clip to clip (a long walk through a room, a slow reveal, one action that takes many seconds). Use it sparingly: false (also when omitted) for a beat that is better cut together from several shots and angles.
- "stateAfter": short facts about real, physical things that are true after this beat and must stay visible later (never a figurative one like "the name is dull", and never what a mirror or reflection shows), each as {"fact": "...", "kind": "...", "about": "...", "ends": [...]}, every character as {Name}. "kind" says what the fact is about: "place" for a feature of the place itself, which stays there (the gate is broken open, the fire has burned down) - also when a character had to do with it; "on them" for what is on a character - their body, their clothes, what they carry - which goes with them to every place ({"fact": "{Thorin Oakenshield}'s hammer is broken", "kind": "on them", "about": "{Thorin Oakenshield}'s hammer", "ends": []}) - what they wear or carry, never how they hold it or where their hands are; "where" for where somebody is, stands or has been; "doing" for what somebody does or did, a pose, a look, how they hold, play or use something; "sound" for a sound or the music and what it does. Only "place" and "on them" go on to the later clips: where everyone is and what they do is decided anew in every beat, in its moments - "{Name} has been walking in the corridor" is not true in the next place, and "{Name} holds the sword lowered" would freeze them in every later shot. A fact about what a character wears names only what the story changes on it ("{Name}'s cloak is torn", "{Name}'s armor has turned white"), never its colors, material or look before - those are drawn from the picture. A fact says what is there, never what somebody does not do ("the faded marks on the wall are untouched", not "{Name} does not touch the marks").${players ? ` A fact is never about sound or the music, nor about what the music does (a floor vibrating to the drums, how someone plays or holds an instrument): the song decides that anew in every shot.` : ''} A fact that undoes or replaces a fact of an earlier beat names that one in "ends", quoted exactly as written there: {"fact": "{Thorin Oakenshield}'s hammer is whole again", "kind": "on them", "about": "{Thorin Oakenshield}'s hammer", "ends": ["{Thorin Oakenshield}'s hammer is broken"]} - when the thing is simply back as it was, "fact" is "" and only "ends" says what is over. "ends" is [] for a fact that undoes nothing. "about" names the one thing the fact describes - "the gate", "{Thorin Oakenshield}'s hammer" - in the same words in every beat that says something new of it: a later fact about it replaces the earlier one. Empty array if nothing changes.
- "entrance": true only if the summary has somebody arrive, appear or emerge during the beat (the beat's first clip then shows the place before them); false when everybody who is in the beat is already there when it starts.
- "groupSize": only for a group character below marked "isGroup" that is in this beat's "characterIds" - {"<that character's id>": <count>}, roughly how many distinct individuals of that group are visible together on screen during this beat (1 if only one of them is ever shown at a time here, more for a crowd/pack/band moment). Omit entirely if no group character is in this beat.
Whenever a beat brings the characters face to face with an antagonist, monster, spirit or other hostile presence, make it a real dramatic encounter, not a tableau: show fear (flinching, turning a shoulder to it, shielding one another), active defense or combat (striking, blocking, being struck), or flight (breaking away, running, dragging a companion clear). Characters should not simply stand and stare at the threat. In combat, name the actual weapon each side is using in every strike (matching their "prop" where they have one) - don't let a sword turn into a hammer or an axe from one moment to the next.
${performance}Answer only with JSON: {"beats": [...]}
---
characters: ${JSON.stringify(characters.map(c => ({id: c.id, name: c.name, role: c.role, ...(looks[c.id] ? {looks: looks[c.id]} : {}), ...(c.prop ? {prop: castProp(c, locations)} : {}), ...(c.isGroup ? {isGroup: true} : {})})))}
locations: ${JSON.stringify(locations.map(l => l.id))}
lyrics:
${lyrics}
---
story:
${story}`,
        instructions: 'You are a music video director who breaks stories into visual story beats. Answer only with JSON.',
        // the ids can only be ones of the cast - the server keeps the answer to them
        schema: {
            type: 'object',
            additionalProperties: false,
            required: ['beats'],
            properties: {
                beats: {
                    type: 'array',
                    minItems: 1,
                    items: {
                        type: 'object',
                        additionalProperties: false,
                        required: ['summary', 'moments', 'locationId', 'characterIds', 'intensity', 'weight', 'kind', 'continuous', 'stateAfter', 'entrance'],
                        properties: {
                            summary: {type: 'string'},
                            moments: {type: 'array', minItems: 1, items: {type: 'string'}},
                            locationId: {enum: locations.map(l => l.id)},
                            characterIds: {type: 'array', items: {enum: characters.map(c => c.id)}},
                            // the ranges the prompt names: the code clamps them today, the server can keep the answer to them
                            intensity: {type: 'number', minimum: 0, maximum: 1},
                            weight: {type: 'integer', minimum: 1, maximum: 5},
                            kind: {enum: ['establish', 'build', 'hit', 'release']},
                            continuous: {type: 'boolean'},
                            stateAfter: {
                                type: 'array',
                                items: {
                                    type: 'object',
                                    additionalProperties: false,
                                    required: ['fact', 'kind', 'about', 'ends'],
                                    properties: {
                                        fact: {type: 'string'},
                                        kind: {enum: FACT_KINDS},
                                        about: {type: 'string'},
                                        ends: {type: 'array', items: {type: 'string'}},
                                    },
                                },
                            },
                            entrance: {type: 'boolean'},
                            ...(characters.some(c => c.isGroup) ? {groupSize: {type: 'object', additionalProperties: {type: 'integer'}}} : {}),
                        },
                    },
                },
            },
        },
    }
}
