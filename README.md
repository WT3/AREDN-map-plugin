# AREDN Mesh Map Layer Plugin for OpenHamClock

**Author:** WB3CQK — Meadowbrook, PA (FN20kc)  
**Version:** 2.0.0  
**Category:** Amateur Radio  

Plots your AREDN mesh network on the OpenHamClock world map with two modes:

- 🌐 **World** — all publicly registered AREDN nodes worldwide from worldmap.arednmesh.org
- 📡 **Local** — your mesh nodes queried live from your gateway, with real-time uptime, signal strength, and services

---

## Features

- Node markers colour-coded by frequency band (5 GHz, 3.4 GHz, 2.4 GHz, 900 MHz, HaLow)
- Supernodes shown in red, gateways in blue
- RF link lines coloured by link quality (green = strong, amber = fair, red = poor)
- Tunnel / DTD links shown as dashed lines
- Co-located nodes grouped into a cluster marker — click to see all
- Hover tooltip shows frequency, channel, bandwidth, SSID, grid square
- Click popup shows hardware model, firmware, uptime, description, services
- Live band/node count legend with timestamp
- 🌐 World / 📡 Local toggle button on the map — remembers your choice
- Server-side caching — Local mode serves from cache after first load
- Auto-refreshes every 5 minutes

---

## Requirements

- [OpenHamClock](https://github.com/accius/openhamclock) installed and running
- Your OpenHamClock server must be on the same network as your AREDN gateway
- AREDN firmware 4.x (Babel routing) or 3.x (OLSR routing)

---

## Installation

### Step 1 — Copy the plugin file

```bash
cp useAREDNMesh.js /path/to/openhamclock/src/plugins/local/
```

The `local/` folder is auto-discovered by OpenHamClock — no registration needed.

---

### Step 2 — Configure your gateway IP

Edit `useAREDNMesh.js` and find the `AREDN_CONFIG` block near the top:

```javascript
const AREDN_CONFIG = {
  mode:      'kml',           // start with 'kml' — no config needed
  localNode: '10.247.218.65', // ← CHANGE THIS to your gateway IP
  ...
};
```

To find your gateway IP:
- Look at your AREDN node's admin page — it's the LAN IP (usually `10.x.x.x`)
- Or run `ping localnode.local.mesh` on a machine connected to the AREDN LAN

---

### Step 3 — Add server routes to server.js

Open `server.js` in your OpenHamClock directory and find this line near the bottom:

```javascript
app.get('*', (req, res) => {
```

Paste the following block **immediately before** that line:

```javascript
// ── AREDN MESH PLUGIN ROUTES ──────────────────────────────────────────

// Proxy — lets the browser fetch AREDN node data through the OHC server
app.get("/api/aredn/proxy", async (req, res) => {
  const url = decodeURIComponent(req.query.url || "");
  const ok = /^http:\/\/[\w.-]+\.local\.mesh/.test(url) ||
              /^http:\/\/10\.\d+\.\d+\.\d+/.test(url);
  if (!ok) return res.status(403).json({ error: "Blocked" });
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
    res.json(await r.json());
  } catch (e) { res.status(502).json({ error: e.message }); }
});

// KML — fetches worldwide nodes from worldmap.arednmesh.org
app.get("/api/aredn/kml", async (req, res) => {
  try {
    const r = await fetch("https://worldmap.arednmesh.org/data/out.js",
      { signal: AbortSignal.timeout(20000) });
    const text = await r.text();
    const json = text.replace(/^const out\s*=\s*/, "").replace(/;\s*$/, "");
    const data = JSON.parse(json);
    data.nodeInfo = data.nodeInfo.filter(e => e.data && e.data.lat && e.data.lon);
    res.json(data);
  } catch (e) { res.status(502).json({ error: e.message }); }
});

// Mesh — server-side crawler for local mode (cached for 4.5 minutes)
let meshCache = null;
let meshCacheTime = 0;
app.get("/api/aredn/mesh", async (req, res) => {
  const now = Date.now();
  if (meshCache && now - meshCacheTime < 270000) { return res.json(meshCache); }
  try {
    // ↓ CHANGE THIS IP to your gateway
    const gwRes = await fetch("http://10.247.218.65/a/sysinfo?hosts=1&link_info=1&services=1",
      { signal: AbortSignal.timeout(10000) });
    const gw = await gwRes.json();
    const hostList = (gw.hosts || []).filter(h => h.ip && h.ip.startsWith("10."));
    const skip = /^(GXP|TL-|SIP-|SEPA|RT\d|yealink|motioneye|snipeit|prometheus|HamshackPhone)/i;
    const nodeHosts = hostList.filter(h => !skip.test(h.name));
    const BATCH = 20;
    const results = [];
    for (let i = 0; i < nodeHosts.length; i += BATCH) {
      const batch = nodeHosts.slice(i, i + BATCH);
      const settled = await Promise.allSettled(batch.map(async h => {
        const r = await fetch("http://" + h.ip + "/a/sysinfo?link_info=1&services=1",
          { signal: AbortSignal.timeout(4000) });
        if (!r.ok) return null;
        const d = await r.json();
        return { ip: h.ip, name: h.name, data: d };
      }));
      settled.forEach(s => {
        if (s.status === "fulfilled" && s.value) results.push(s.value);
      });
    }
    meshCache = { gateway: gw, nodes: results };
    meshCacheTime = Date.now();
    res.json(meshCache);
  } catch (e) { res.status(502).json({ error: e.message }); }
});

// DNS resolver — resolves .local.mesh hostnames via AREDN DNS
app.get("/api/aredn/resolve", async (req, res) => {
  const hostname = req.query.host || "";
  if (!hostname.endsWith(".local.mesh")) return res.status(403).json({ error: "Blocked" });
  const { exec } = await import("child_process");
  // ↓ CHANGE THIS IP to your gateway (it runs the AREDN DNS server)
  exec(`dig @10.247.218.65 ${hostname} +short`, (err, stdout) => {
    if (err) return res.status(502).json({ error: err.message });
    const ip = stdout.trim().split("\n")[0];
    res.json({ hostname, ip });
  });
});

// ─────────────────────────────────────────────────────────────────────
```

---

### Step 4 — Rebuild and restart

```bash
cd /path/to/openhamclock
npm run build
pm2 restart openhamclock
# or: NODE_OPTIONS="--max-old-space-size=512" node server.js
```

---

### Step 5 — Enable the layer

Open OpenHamClock → **Settings ⚙️ → Map Layers → Amateur Radio → AREDN Mesh** → toggle on.

---

## Usage

**World mode (🌐)** — works immediately with no configuration. Shows all ~2500 publicly registered AREDN nodes worldwide. Data updates every ~15 minutes from the AREDN world map.

**Local mode (📡)** — requires your gateway IP configured in Steps 2 and 3. First load takes 30-90 seconds while the server queries all mesh nodes. After that, data is cached and serves instantly. Refreshes every 5 minutes in the background without blanking the map.

Toggle between modes with the **🌐 World / 📡 Local** buttons that appear bottom-left on the map when the layer is enabled.

---

## Troubleshooting

**No nodes appear in Local mode**
- Check your gateway IP is correct in both `useAREDNMesh.js` and `server.js`
- Verify the OHC server can reach the gateway: `curl http://YOUR-GATEWAY-IP/a/sysinfo`
- Check the server routes were added before the `app.get('*')` catch-all
- Wait 60-90 seconds for the first load to complete

**World mode shows no nodes**
- Check internet connectivity from the OHC server
- Test: `curl https://worldmap.arednmesh.org/data/out.js | head -1`

**Memory errors / crashes**
- Start with: `NODE_OPTIONS="--max-old-space-size=512" node server.js`
- Or with PM2: `pm2 start server.js --node-args="--max-old-space-size=512"`

**Plugin not in settings panel**
- Check `useAREDNMesh.js` is in `src/plugins/local/`
- Run `npm run build` again
- Check browser console for `[Plugins] Loaded` message

---

## Node Colour Reference

| Colour | Meaning |
|--------|---------|
| 🔴 Red | Supernode |
| 🔵 Blue | Gateway |
| 🟠 Orange | 5 GHz RF |
| 🔵 Cyan | 2.4 GHz RF |
| 🟢 Green | 900 MHz RF |
| 🟣 Purple | 3.4 GHz RF |
| 🟡 Yellow | HaLow (900 MHz sub-band) |
| ⚫ Grey | Tunnel/DTD only |

**Link lines:**  
🟢 Green = strong LQ · 🟡 Amber = fair · 🔴 Red = poor · ⚫ Dashed = tunnel/DTD

---

## Contributing

Pull requests welcome at: https://github.com/accius/openhamclock

73 de WB3CQK — Meadowbrook, PA (FN20kc)
