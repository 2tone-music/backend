

const API_BASE_URL = process.env.SOUNDCLOUD_API_BASE_URL?.trim() || "https://api-v2.soundcloud.com";

async function harvestClientId(): Promise<string> {
  const html = await (await fetch("https://soundcloud.com/")).text();
  const bundles = [...new Set(html.match(/https:\/\/[a-z0-9.-]+sndcdn\.com\/assets\/[^"]+\.js/g) ?? [])];
  for (const bundle of bundles) {
    const js = await (await fetch(bundle)).text();
    const match = js.match(/client_id\s*[:=]\s*"([A-Za-z0-9]{20,})"/);
    if (match) {
      return match[1];
    }
  }
  throw new Error("Could not harvest a SoundCloud client_id from the web app");
}

async function findDownloadableTrackId(clientId: string): Promise<string | null> {
  const url = new URL(`${API_BASE_URL.replace(/\/$/, "")}/search/tracks`);
  url.searchParams.set("q", "free download");
  url.searchParams.set("limit", "50");
  url.searchParams.set("client_id", clientId);
  const data = (await (await fetch(url)).json()) as {
    collection?: Array<{ id: number; downloadable?: boolean; has_downloads_left?: boolean }>;
  };
  const track = (data.collection ?? []).find((t) => t.downloadable && t.has_downloads_left);
  return track ? String(track.id) : null;
}

async function main() {
  const token = process.argv.slice(2).find((a) => !a.startsWith("--")) || process.env.SOUNDCLOUD_OAUTH_ACCESS_TOKEN?.trim();
  if (!token) {
    throw new Error("No token provided. Pass it as an argument or set SOUNDCLOUD_OAUTH_ACCESS_TOKEN.");
  }

  const clientId = process.env.SOUNDCLOUD_CLIENT_ID?.trim() || (await harvestClientId());
  console.log(`client_id: ${clientId}`);

  const trackId = await findDownloadableTrackId(clientId);
  if (!trackId) {
    console.log("Could not find a downloadable track to test against; try again later.");
    return;
  }

  const url = new URL(`${API_BASE_URL.replace(/\/$/, "")}/tracks/${trackId}/download`);
  url.searchParams.set("client_id", clientId);
  const response = await fetch(url, { headers: { authorization: `OAuth ${token}` }, redirect: "manual" });

  if (response.ok || (response.status >= 300 && response.status < 400)) {
    console.log(`Download check: OK (HTTP ${response.status} on /tracks/${trackId}/download)`);
    console.log("TOKEN IS VALID");
  } else {
    console.log(`Download check: FAILED (HTTP ${response.status} on /tracks/${trackId}/download)`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(`Failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
