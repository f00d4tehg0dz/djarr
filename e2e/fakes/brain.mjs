// A stand-in for an Ollama server, for end-to-end tests. It answers every
// prompt djarr sends with a plausible, fixed reply in the shape asked for.
import { createServer } from "node:http";

const callers = [
  { name: "Sam", age: 29, situation: "My best friend started dating my ex and I don't know how to feel." },
  { name: "Priya", age: 41, situation: "My teenage son has stopped talking to me at dinner." },
];

function lines(name) {
  return [
    { speaker: "host", text: `Hi ${name}, you're on the show. What's going on?` },
    { speaker: "caller", text: "Thanks for taking my call. It's been on my mind for weeks." },
    { speaker: "guest", text: "That sounds hard. What would you most like to happen?" },
    { speaker: "caller", text: "Honestly, I just want things to feel normal again." },
    { speaker: "guest", text: "Then start small: one honest conversation, at a calm moment." },
    { speaker: "host", text: `Good luck, ${name}. Let us know how it goes.` },
  ];
}

export function reply(messages) {
  const system = messages[0]?.content ?? "";
  const user = messages.at(-1)?.content ?? "";
  const all = `${system}\n${user}`;
  const songs = /Genre: ([^.]+)\..*?Write (\d+) songs/s.exec(user);
  if (songs) {
    const names = ["Golden Hour", "Paper Planes at Dawn", "Static Hearts", "Neon Rain", "Slow Motion Summer", "Glass City", "Afterglow", "Northbound", "Velvet Signal", "Lights Out Lagoon"];
    return {
      songs: Array.from({ length: Number(songs[2]) }, (_, i) => ({
        title: names[(songs[1].length * 3 + i) % names.length],
        caption: `${songs[1]}, warm synths, steady drums, hopeful`,
        bpm: 96 + i * 6,
        key: "A Minor",
        lyrics: "[Verse 1]\nWe built a city out of light and sound tonight\nEvery window singing back to me\n\n[Chorus]\nHold on, the night is young\nWe are golden",
      })),
    };
  }
  if (all.includes('"callers"')) return { title: "Mixed Signals", callers };
  if (all.includes('"topics"') && all.includes("episode title")) return { title: "Small Wins", topics: ["habits", "neighbours"] };
  if (all.includes('"lines"')) {
    if (/opening/i.test(user)) return { lines: [{ speaker: "host", text: "Good evening and welcome to the show." }, { speaker: "guest", text: "Lovely to be here." }, { speaker: "host", text: "Let's take some calls." }] };
    if (/close of the episode/i.test(user)) return { lines: [{ speaker: "host", text: "That's all for tonight." }, { speaker: "guest", text: "Be kind to yourselves." }, { speaker: "host", text: "Goodnight." }] };
    return { lines: lines(user.includes("Priya") ? "Priya" : "Sam") };
  }
  if (all.includes('"pick"')) return { pick: 1, reason: "It flows well." };
  if (all.includes('"script"')) return { script: "You're listening to the station. Here's the next one." };
  // Request parsing: treat the request as a title search.
  return { artist: null, title: user.trim(), genre: null, mood: null, yearFrom: null, yearTo: null, keywords: user.trim().split(/\s+/) };
}

createServer((req, res) => {
  let data = "";
  req.on("data", (c) => (data += c));
  req.on("end", () => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/api/chat") {
      const body = JSON.parse(data);
      res.end(JSON.stringify({ message: { role: "assistant", content: JSON.stringify(reply(body.messages)) }, prompt_eval_count: 100, eval_count: 50, done: true }));
    } else if (req.url === "/api/tags") {
      res.end(JSON.stringify({ models: [{ name: "qwen3:4b" }] }));
    } else {
      res.statusCode = 404;
      res.end("{}");
    }
  });
}).listen(11434, () => console.log("fake brain on :11434"));
