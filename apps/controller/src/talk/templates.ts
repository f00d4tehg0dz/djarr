import { CALL_IN_SHOW, type Character, type ShowTemplate } from "./shows.js";
import { clipGender, rankClips, type LibraryClip } from "../voice-library.js";

/** A ready-made show you can add in one click, then tweak. */
export interface ShowPreset {
  /** Short pitch for the gallery. */
  blurb: string;
  /** "Talk-heavy", "Balanced" or "Music-heavy", for the gallery. */
  mix: string;
  show: ShowTemplate;
  /**
   * Voices picked to suit the cast (Kokoro voice ids). With Chatterbox they're
   * the voices it copies, in any language; with Kokoro they're English only.
   * Imported library clips that match the show's voiceTags take over when present.
   */
  voices: { host: string; guest?: string };
}

const cast = (name: string, description: string): Character => ({ name, description, voiceEngine: "", voice: "" });

/**
 * The gallery. All shows and characters are original and fictional; the
 * brain writes each episode fresh from the premise in the station language.
 */
export const SHOW_PRESETS: ShowPreset[] = [
  {
    blurb: "Late-night call-in advice: invented callers with everyday dilemmas, a warm host and a calm counsellor.",
    mix: "Balanced",
    show: CALL_IN_SHOW,
    voices: { host: "am_michael", guest: "bf_emma" },
  },
  {
    blurb: "Two night-owl hosts riff on small questions of modern life. Easy company for the small hours.",
    mix: "Talk-heavy",
    show: {
      id: "the-late-shift",
      title: "The Late Shift",
      format: "conversation",
      premise:
        "Two friends who both work nights keep each other company on air, chewing over the small questions of modern life: " +
        "etiquette, habits, pet peeves, little joys. Funny, warm, a bit philosophical after midnight.",
      durationMinutes: 60,
      segments: 5,
      topics: ["texting etiquette", "sleep", "neighbours", "guilty pleasures", "nostalgia", "small talk", "routines"],
      host: cast("Dex", "Quick-witted, a little cynical, secretly sentimental. Asks the questions."),
      guest: cast("Mara", "Endlessly curious, optimistic, full of odd facts and stories from her night job at a bakery."),
      musicBreaks: true,
      songsPerBreak: 1,
      voiceTags: ["conversational", "friendly", "warm"],
      disclaimer: true,
    },
    voices: { host: "am_eric", guest: "af_bella" },
  },
  {
    blurb: "A curious host and a fictional physicist explain the science hiding in everyday things.",
    mix: "Balanced",
    show: {
      id: "kitchen-table-science",
      title: "Kitchen Table Science",
      format: "conversation",
      premise:
        "Everyday science explained over a cup of tea. Each topic starts from something ordinary (why toast lands butter-side down, " +
        "how a microwave works) and gets to the real science in plain words. Accurate, general, no invented statistics.",
      durationMinutes: 60,
      segments: 4,
      topics: ["kitchen chemistry", "weather", "the human body", "sound and music", "space", "animals", "electricity"],
      host: cast("Ollie", "Enthusiastic, asks the questions a listener would, happy to admit when he's lost."),
      guest: cast("Dr. Ines Navarro", "A fictional physicist: clear, patient, fond of simple analogies, careful to say when science isn't settled."),
      musicBreaks: true,
      songsPerBreak: 2,
      voiceTags: ["science", "educational", "explainer", "teacher"],
      disclaimer: true,
    },
    voices: { host: "bm_lewis", guest: "bf_alice" },
  },
  {
    blurb: "A host and a fictional record-shop owner talk genres, eras and how great songs are built.",
    mix: "Music-heavy",
    show: {
      id: "second-spin",
      title: "Second Spin",
      format: "conversation",
      premise:
        "A show for music lovers. The host and the owner of a (fictional) second-hand record shop talk about genres, eras, " +
        "instruments and what makes a song work, then play some music. General music history and craft; no gossip about real people.",
      durationMinutes: 90,
      segments: 5,
      topics: ["what makes a chorus stick", "the sound of a decade", "one-hit wonders as a phenomenon", "drums", "cover versions", "B-sides", "film soundtracks"],
      host: cast("Kit", "A radio lifer with big enthusiasm and a terrible memory for names."),
      guest: cast("Bernie", "Runs a dusty record shop, has heard everything, opinionated but generous, dry humour."),
      musicBreaks: true,
      songsPerBreak: null,
      voiceTags: ["conversational", "storytelling", "warm"],
      disclaimer: false,
    },
    voices: { host: "af_sarah", guest: "bm_george" },
  },
  {
    blurb: "Call-in DIY help: invented callers with leaky taps and wobbly shelves, and a fictional handywoman.",
    mix: "Balanced",
    show: {
      id: "fix-it-hour",
      title: "Fix-It Hour",
      format: "call-in",
      premise:
        "A cheerful call-in show about home repairs, gardening and DIY. Callers describe a household problem; the fictional handywoman " +
        "talks them through the usual causes and safe first steps, and says when to call a qualified tradesperson (always for gas, mains electrics and structure).",
      durationMinutes: 60,
      segments: 5,
      topics: ["plumbing", "squeaky doors", "painting", "garden pests", "shelves", "damp", "furniture"],
      host: cast("Sam", "Friendly, hopeless at DIY, asks the obvious questions on behalf of the listener."),
      guest: cast("Hettie", "A fictional handywoman with forty years on the job: practical, safety-first, gently teasing."),
      musicBreaks: true,
      songsPerBreak: 2,
      voiceTags: ["conversational", "friendly", "clear"],
      disclaimer: true,
    },
    voices: { host: "am_liam", guest: "bf_lily" },
  },
  {
    blurb: "Call-in cooking questions with a fictional chef: substitutions, rescues and weeknight ideas.",
    mix: "Balanced",
    show: {
      id: "the-recipe-line",
      title: "The Recipe Line",
      format: "call-in",
      premise:
        "Listeners ring in with kitchen questions: what to cook with what's left in the fridge, rescuing a dish gone wrong, swaps for allergies. " +
        "The fictional chef answers with simple, practical cooking advice and food-safety common sense.",
      durationMinutes: 60,
      segments: 5,
      topics: ["leftovers", "baking", "spices", "batch cooking", "vegetarian swaps", "kitchen disasters", "breakfast"],
      host: cast("Priya", "Bubbly, always hungry, keeps the calls moving."),
      guest: cast("Chef Arlo", "A fictional chef: unfussy, encouraging, loves a shortcut, hates waste."),
      musicBreaks: true,
      songsPerBreak: 2,
      voiceTags: ["conversational", "warm", "cheerful"],
      disclaimer: true,
    },
    voices: { host: "af_heart", guest: "am_adam" },
  },
  {
    blurb: "Original spooky stories and folklore-style legends, told by a campfire narrator. Fiction, clearly.",
    mix: "Talk-heavy",
    show: {
      id: "the-campfire",
      title: "The Campfire",
      format: "conversation",
      premise:
        "A late-night storytelling show. The narrator tells short, original, eerie (never gory) tales in the style of folklore and urban " +
        "legends, and the co-host reacts and asks what it all means. Every story is invented for the show.",
      durationMinutes: 60,
      segments: 4,
      topics: ["a lighthouse", "an old radio", "a train that runs once a year", "the house at the end of the road", "a lake", "a lost hiker", "a strange shop"],
      host: cast("Wren", "A hushed, theatrical storyteller who savours every pause."),
      guest: cast("Tobi", "Easily spooked, funny, asks the questions the audience is thinking."),
      musicBreaks: true,
      songsPerBreak: 1,
      voiceTags: ["storytelling", "narration", "mysterious", "deep"],
      disclaimer: true,
    },
    voices: { host: "bf_isabella", guest: "am_puck" },
  },
  {
    blurb: "Language nerds dig into word origins, idioms and why we say the odd things we say.",
    mix: "Talk-heavy",
    show: {
      id: "word-nerds",
      title: "Word Nerds",
      format: "conversation",
      premise:
        "A playful show about language: where words and idioms come from, slang across generations, grammar myths, and how other languages say it. " +
        "Sticks to well-known etymology and says so when an origin is uncertain.",
      durationMinutes: 45,
      segments: 4,
      topics: ["idioms", "slang", "loanwords", "grammar myths", "names", "swearing (kept clean)", "words that changed meaning"],
      host: cast("Nell", "A crossword fanatic with a pun for every occasion."),
      guest: cast("Professor Abe Lund", "A fictional linguist: warm, precise, delighted by exceptions."),
      musicBreaks: true,
      songsPerBreak: 1,
      voiceTags: ["educational", "teacher", "storytelling"],
      disclaimer: false,
    },
    voices: { host: "af_kore", guest: "bm_fable" },
  },
  {
    blurb: "Sports talk without the scores: classic debates, tactics and what makes a great team. Evergreen, no fake results.",
    mix: "Balanced",
    show: {
      id: "the-dugout",
      title: "The Dugout",
      format: "conversation",
      premise:
        "Two fans talk sport in general: tactics, training, rivalries as a phenomenon, the psychology of a comeback, how rules changed games. " +
        "No live scores, no invented results or quotes, no claims about real players' private lives.",
      durationMinutes: 60,
      segments: 4,
      topics: ["comebacks", "home advantage", "training myths", "rule changes", "team captains", "pre-match rituals", "underdogs"],
      host: cast("Gus", "A loud, loyal fan with strong opinions and a soft heart."),
      guest: cast("Coach Dani", "A fictional retired coach: calm, tactical, loves explaining why things work."),
      musicBreaks: true,
      songsPerBreak: 2,
      voiceTags: ["announcer", "energetic", "conversational"],
      disclaimer: false,
    },
    voices: { host: "am_onyx", guest: "af_river" },
  },
  {
    blurb: "Two sibling mechanics take calls about weird car noises, roast each other, and laugh at their own jokes.",
    mix: "Talk-heavy",
    show: {
      id: "under-the-hood",
      title: "Under the Hood",
      format: "call-in",
      premise:
        "A rowdy weekend call-in show about cars. Callers describe strange noises, smells and dashboard lights, often by " +
        "imitating the sound themselves, and two sibling mechanics try to diagnose it over the phone while teasing each other " +
        "and the caller. Lots of laughing, tangents and family stories, but the car advice underneath is sound and general: " +
        "they say when it's safe to keep driving and when to get it to a mechanic today. Each episode ends with a silly little " +
        "brain-teaser for listeners to mull over until next week.",
      durationMinutes: 60,
      segments: 5,
      topics: ["mystery noises", "brakes", "dashboard warning lights", "road trips", "first cars", "buying used", "DIY gone wrong", "winter driving"],
      host: cast("Vin", "The older sibling: big booming laugh, tells long stories that go nowhere, cracks himself up, secretly the better mechanic."),
      guest: cast("Rosie", "The younger sibling: quick, sarcastic, keeps the call on track, loves to point out Vin's past repair disasters."),
      musicBreaks: true,
      songsPerBreak: 1,
      voiceTags: ["conversational", "energetic", "friendly"],
      disclaimer: true,
    },
    voices: { host: "am_fenrir", guest: "af_sky" },
  },
  {
    blurb: "After-midnight love and relationship call-in with a wisecracking comedian and a straight-talking doctor.",
    mix: "Talk-heavy",
    show: {
      id: "after-hours",
      title: "After Hours",
      format: "call-in",
      premise:
        "A late-night call-in show about love, dating, sex and relationships for grown-ups. A sarcastic comedian host and a calm, " +
        "unshockable doctor take calls from adults with awkward, funny and sometimes heartfelt questions. The host riffs and " +
        "goes for the joke; the doctor gives frank, practical, general health and relationship information without judgement, " +
        "and sends anything serious to a real doctor or counsellor. Cheeky and candid but never explicit: talk about it like " +
        "late-night radio, not like a sex scene. Every caller is an adult.",
      durationMinutes: 90,
      segments: 6,
      topics: ["first dates", "long distance", "jealousy", "meeting the parents", "breakups", "awkward moments", "health questions", "commitment"],
      host: cast("Mack", "A comedian with a fast, dry, sarcastic wit, playful with callers, uses absurd comparisons, softer than he lets on."),
      guest: cast("Dr. Lena Park", "A fictional physician: warm, matter-of-fact, unshockable, explains things plainly, and says clearly when someone should see their own doctor."),
      musicBreaks: true,
      songsPerBreak: 1,
      voiceTags: ["conversational", "warm", "intimate"],
      disclaimer: true,
    },
    voices: { host: "am_echo", guest: "af_nova" },
  },
  {
    blurb: "A one-host chill hour: short reflections between plenty of music. Light on the brain, easy on a CPU.",
    mix: "Music-heavy",
    show: {
      id: "slow-hour",
      title: "The Slow Hour",
      format: "conversation",
      premise:
        "A calm, unhurried hour. The host shares short, gentle reflections on noticing small things, slowing down, and the time of day, " +
        "then lets the music play. No guests, no news, nothing urgent.",
      durationMinutes: 60,
      segments: 3,
      topics: ["rain", "walking", "the night sky", "tea", "old photographs", "letting go", "mornings"],
      host: cast("Sol", "Soft-spoken, kind, poetic without being precious."),
      guest: null,
      musicBreaks: true,
      songsPerBreak: null,
      voiceTags: ["calm", "narration", "warm", "smooth"],
      disclaimer: false,
    },
    voices: { host: "bm_daniel" },
  },
];

/**
 * The gallery as the console sees it: with Chatterbox (or Kokoro on an
 * English station) the cast comes with their recommended voices already set.
 * With Chatterbox and imported library clips that suit the show's voiceTags,
 * the cast gets those instead (same gender as the recommended voice).
 */
export function presetsFor(engine: string, language: string, clips: LibraryClip[] = []): ShowPreset[] {
  const english = language.toLowerCase().split("-")[0] === "en";
  const use = engine === "chatterbox" ? "chatterbox" : engine === "kokoro" && english ? "kokoro" : null;
  if (!use) return SHOW_PRESETS;
  return SHOW_PRESETS.map((p) => {
    let host = p.voices.host;
    let guest = p.voices.guest;
    if (use === "chatterbox" && clips.length) {
      const ranked = rankClips(clips, p.show.voiceTags, language);
      const pick = (kokoro: string, not?: string) => {
        const want = kokoro[1] === "f" ? "female" : "male";
        return ranked.find((c) => c.id !== not && clipGender(c) === want)?.id;
      };
      host = pick(p.voices.host) ?? host;
      if (guest) guest = pick(guest, host) ?? guest;
    }
    return {
      ...p,
      voices: { host, ...(guest ? { guest } : {}) },
      show: {
        ...p.show,
        host: { ...p.show.host, voiceEngine: use, voice: host },
        guest: p.show.guest && guest ? { ...p.show.guest, voiceEngine: use, voice: guest } : p.show.guest,
      },
    };
  });
}
