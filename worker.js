// BitChord addon for Muzo Data (Cloudflare Worker).
// Secrets to set: MUZO_API_KEY, ADDON_TOKEN (a long random string of your own).
// Addon URL: https://<worker>.workers.dev/<ADDON_TOKEN>/manifest.json
const API = "https://data.kouzu.in/api/v1";

const MANIFEST = {
  id: "dev.dj.muzo",
  name: "Muzo Lossless",
  version: "1.0.0",
  resources: ["search", "stream"],
  settings: [{
    key: "quality", type: "select", default: "lossless",
    options: [
      { label: "Lossless (FLAC)", value: "lossless" },
      { label: "High (AAC)", value: "high" },
    ],
  }],
};

const json = (body, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function muzo(path, env) {
  const res = await fetch(API + path, { headers: { "X-API-Key": env.MUZO_API_KEY } });
  if (!res.ok) throw Object.assign(new Error("Muzo returned " + res.status), { status: res.status });
  return res.json();
}

// Walks the whole response, so it does not depend on how Muzo nests it.
function* objects(node) {
  if (!node || typeof node !== "object") return;
  if (!Array.isArray(node)) yield node;
  for (const child of Object.values(node)) yield* objects(child);
}

const names = (a) =>
  [a].flat().map((x) => (typeof x === "string" ? x : x?.name)).filter(Boolean).join(", ");

function seconds(d) {
  if (typeof d === "number") return d;
  if (typeof d !== "string") return undefined;
  return d.split(":").reduce((total, part) => total * 60 + Number(part), 0);
}

export function toTracks(data) {
  const tracks = new Map();
  for (const o of objects(data)) {
    const id = o.videoId || o.video_id;
    if (!id || !o.title || tracks.has(id)) continue;
    tracks.set(id, {
      id,
      title: o.title,
      artist: names(o.artists || o.artist),
      album: typeof o.album === "string" ? o.album : o.album?.name,
      duration: o.duration_seconds ?? seconds(o.duration),
    });
  }
  return [...tracks.values()];
}

export function pickStream(data, quality) {
  let flac, aac;
  for (const o of objects(data)) {
    flac ||= o.losslessUrl;
    aac ||= o.m4aUrl;
  }
  if (quality !== "high" && flac) return { url: flac, codec: "flac", container: "flac" };
  if (aac) return { url: aac, codec: "aac", container: "mp4" };
  return null;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const [token, route, id] = url.pathname.split("/").filter(Boolean);
    if (!env.ADDON_TOKEN) return json({ error: "ADDON_TOKEN missing" }, 500);
    if (token !== env.ADDON_TOKEN.trim()) return json({ error: "token mismatch" }, 404);

    try {
      if (route === "manifest.json") return json(MANIFEST);

      if (route === "search") {
        const q = encodeURIComponent(url.searchParams.get("q") || "");
        const data = await muzo(`/ytm/search?q=${q}&filter=songs`, env);
        return json({ tracks: toTracks(data) });
      }

      if (route === "stream" && id) {
        const data = await muzo(`/stream?id=${encodeURIComponent(id)}`, env);
        const stream = pickStream(data, url.searchParams.get("quality"));
        if (!stream) return json({ error: "no stream for this track" }, 404);
        return json({ ...stream, manifest: "none", encrypted: false });
      }

      return json({ error: "not found" }, 404);
    } catch (err) {
      console.log(err.message);
      return json({ error: err.message }, err.status || 502);
    }
  },
};
