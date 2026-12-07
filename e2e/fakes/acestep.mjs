// A stand-in for ACE-Step 1.5's REST API, for end-to-end tests. Each song
// "renders" in two seconds and is a short tone (WAV; playout sniffs the format).
import { createServer } from "node:http";

function tone(freq, seconds, rate = 22050) {
  const n = Math.round(seconds * rate);
  const buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * freq * i) / rate)), 44 + i * 2);
  return buf;
}

const tasks = new Map();
let n = 0;
const wrap = (data) => JSON.stringify({ data, code: 200, error: null, timestamp: Date.now(), extra: null });

createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const u = new URL(req.url, "http://x");
    res.setHeader("content-type", "application/json");
    if (u.pathname === "/health") return res.end(wrap({ status: "ok" }));
    if (u.pathname === "/release_task") {
      const b = JSON.parse(body);
      const id = `t${++n}`;
      tasks.set(id, { at: Date.now(), b, freq: 220 + (n % 5) * 110 });
      return res.end(wrap({ task_id: id, status: "queued", queue_position: 1 }));
    }
    if (u.pathname === "/query_result") {
      const ids = JSON.parse(body).task_id_list;
      return res.end(
        wrap(
          ids.map((id) => {
            const t = tasks.get(id);
            if (!t) return { task_id: id, status: 2, error: "unknown task" };
            if (Date.now() - t.at < 2000) return { task_id: id, status: 0 };
            const file = `/v1/audio?path=${encodeURIComponent(`/out/${id}.wav`)}`;
            return { task_id: id, status: 1, result: JSON.stringify([{ file, status: 1, metas: { duration: 30, bpm: t.b.bpm } }]) };
          }),
        ),
      );
    }
    if (u.pathname === "/v1/audio") {
      const id = /\/out\/(t\d+)\.wav/.exec(u.searchParams.get("path") ?? "")?.[1];
      const t = id && tasks.get(id);
      res.setHeader("content-type", "audio/wav");
      return res.end(tone(t ? t.freq : 440, 30));
    }
    res.statusCode = 404;
    res.end("{}");
  });
}).listen(8001, () => console.log("fake music engine on :8001"));
