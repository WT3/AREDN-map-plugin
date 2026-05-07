/**
 * AREDN Mesh Network — OpenHamClock Map Layer Plugin v2
 * Plots AREDN mesh nodes and RF/tunnel links on the world map.
 * Local mode: fetches host list from gateway, queries all in parallel.
 * KML mode: worldwide nodes from worldmap.arednmesh.org
 */

import { useState, useEffect, useRef } from 'react';

const AREDN_CONFIG = {
  mode:      'kml',
  localNode: '10.247.218.65',
  proxyBase: '/api/aredn/proxy?url=',
  kmlUrl:    '/api/aredn/kml',
  refreshMs: 5 * 60 * 1000,
  maxNodes:  300,
  nodeRadius: 8,
};

export const metadata = {
  id:             'aredn-mesh',
  name:           'AREDN Mesh',
  description:    'AREDN mesh nodes and RF links. Toggle World/Local on the map.',
  icon:           '📡',
  category:       'amateur',
  defaultEnabled: false,
  defaultOpacity: 0.85,
  version:        '2.0.0',
};

function proxyUrl(url) {
  return AREDN_CONFIG.proxyBase + encodeURIComponent(url);
}

function lqColor(lq) {
  if (lq >= 0.65) return '#00ee88';
  if (lq >= 0.40) return '#ffaa00';
  return '#ff4444';
}

function nodeColor(details, meshrf) {
  details = details || {};
  meshrf  = meshrf  || {};
  if (details.mesh_supernode) return '#b06fff';
  if (details.mesh_gateway)   return '#4f8fff';
  var freq = parseInt(meshrf.freq || 0);
  if (freq >= 5000) return '#ff8c00';
  if (freq >= 3000) return '#b06fff';
  if (freq >= 2300) return '#00d4f0';
  if (freq >= 900)  return '#22d68c';
  if (freq >= 800)  return '#ffee00';
  return '#aaaaaa';
}

async function fetchSysinfo(ip) {
  var urls = [
    'http://' + ip + '/a/sysinfo?hosts=1&link_info=1&services=1',
    'http://' + ip + '/cgi-bin/sysinfo.json?hosts=1&link_info=1',
  ];
  for (var i = 0; i < urls.length; i++) {
    try {
      var r = await fetch(proxyUrl(urls[i]), { signal: AbortSignal.timeout(8000) });
      if (r.ok) return await r.json();
    } catch (_) {}
  }
  return null;
}

async function crawlMesh() {
  var nodes = new Map();
  var links = [];
  console.info('[AREDN] Fetching host list from gateway...');
  var gwData = await fetchSysinfo(AREDN_CONFIG.localNode);
  if (!gwData) {
    console.warn('[AREDN] Cannot reach gateway: ' + AREDN_CONFIG.localNode);
    return { nodes: nodes, links: links };
  }
  var gwLat = parseFloat(gwData.lat);
  var gwLon = parseFloat(gwData.lon);
  if (isFinite(gwLat) && isFinite(gwLon)) {
    nodes.set(gwData.node || 'Gateway', {
      hostname: AREDN_CONFIG.localNode,
      name: gwData.node || 'Gateway',
      lat: gwLat, lon: gwLon,
      details:  gwData.node_details || {},
      sysinfo:  gwData.sysinfo      || {},
      services: gwData.services     || [],
      gridsq:   gwData.gridsquare   || '',
      meshrf:   gwData.meshrf       || {},
    });
  }
  var hostList = gwData.hosts || [];
  console.info('[AREDN] ' + hostList.length + ' hosts found');
  var skipPat = /^(GXP|TL-|SIP-|SEPA|RT\d|yealink|motioneye|snipeit|prometheus|HamshackPhone)/i;
  var nodeHosts = hostList.filter(function(h) {
    return h.name && h.ip && h.ip.startsWith('10.') && !skipPat.test(h.name);
  });
  console.info('[AREDN] Querying ' + nodeHosts.length + ' nodes in parallel...');
  var BATCH = 10;
  for (var i = 0; i < nodeHosts.length && nodes.size < AREDN_CONFIG.maxNodes; i += BATCH) {
    var batch   = nodeHosts.slice(i, i + BATCH);
    var results = await Promise.allSettled(batch.map(function(h) { return fetchSysinfo(h.ip); }));
    for (var j = 0; j < batch.length; j++) {
      var res = results[j];
      if (res.status !== 'fulfilled' || !res.value) continue;
      var data = res.value;
      var lat  = parseFloat(data.lat);
      var lon  = parseFloat(data.lon);
      if (!isFinite(lat) || !isFinite(lon)) continue;
      var name = data.node || batch[j].name;
      nodes.set(name, {
        hostname: batch[j].ip, name: name, lat: lat, lon: lon,
        details:  data.node_details || {},
        sysinfo:  data.sysinfo      || {},
        services: data.services     || [],
        gridsq:   data.gridsquare || data.grid_square || '',
        meshrf:   data.meshrf || {},
      });
      if (data.link_info) {
        for (var ip in data.link_info) {
          var info   = data.link_info[ip];
          var toName = (info.hostname || '').toUpperCase();
          if (toName) links.push({ from: name, to: toName, lq: parseFloat(info.lq||0), nlq: parseFloat(info.nlq||0), tunnel: info.linkType !== 'RF' });
        }
      }
    }
  }
  console.info('[AREDN] Crawl complete: ' + nodes.size + ' nodes');
  return { nodes: nodes, links: links };
}

async function fetchKML() {
  var nodes = new Map();
  var links = [];
  try {
    var r = await fetch(AREDN_CONFIG.kmlUrl, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) return { nodes: nodes, links: links };
    var data = await r.json();
    var nodeInfo = data.nodeInfo || [];
    for (var i = 0; i < nodeInfo.length; i++) {
      var d = nodeInfo[i].data;
      if (!d || !d.lat || !d.lon) continue;
      var lat  = parseFloat(d.mlat != null ? d.mlat : d.lat);
      var lon  = parseFloat(d.mlon != null ? d.mlon : d.lon);
      if (!isFinite(lat) || !isFinite(lon)) continue;
      var name = d.node || 'Unknown';
      var nd   = d.node_details || {};
      nodes.set(name, {
        hostname: name, name: name, lat: lat, lon: lon,
        details: { model: nd.hardware, firmware_version: nd.firmware_version, mesh_gateway: nd.mesh_gateway, mesh_supernode: nd.mesh_supernode, description: nd.description },
        sysinfo: {}, services: [],
        gridsq:  d.grid_square || '',
        meshrf:  d.meshrf || {},
      });
      if (d.link_info) {
        for (var ip in d.link_info) {
          var info   = d.link_info[ip];
          var toName = (info.hostname || '').toUpperCase();
          if (toName) links.push({ from: name, to: toName, lq: 0, nlq: 0, tunnel: info.linkType !== 'RF' });
        }
      }
    }
    console.info('[AREDN] KML: ' + nodes.size + ' nodes');
  } catch (e) { console.warn('[AREDN] KML error:', e.message); }
  return { nodes: nodes, links: links };
}

function buildPopup(node) {
  var d = node.details || {}, s = node.sysinfo || {};
  var svcs = node.services && node.services.length
    ? node.services.map(function(sv) { return '<li>' + (sv.name || sv) + '</li>'; }).join('')
    : '<li style="color:#666">None</li>';
  return '<div style="font-family:sans-serif;min-width:190px">'
    + '<b style="font-size:14px;color:#00d4f0">📡 ' + node.name + '</b><br>'
    + '<table style="font-size:11px;margin-top:6px;border-collapse:collapse">'
    + (node.gridsq ? '<tr><td style="color:#888;padding:1px 6px 1px 0">Grid</td><td>' + node.gridsq + '</td></tr>' : '')
    + (node.lat ? '<tr><td style="color:#888;padding:1px 6px 1px 0">Lat/Lon</td><td>' + node.lat.toFixed(4) + ', ' + node.lon.toFixed(4) + '</td></tr>' : '')
    + ((d.model||d.hardware) ? '<tr><td style="color:#888;padding:1px 6px 1px 0">Hardware</td><td>' + (d.model||d.hardware) + '</td></tr>' : '')
    + (d.description ? '<tr><td style="color:#888;padding:1px 6px 1px 0">Info</td><td style="max-width:160px;word-wrap:break-word">' + d.description + '</td></tr>' : '')
    + (d.firmware_version ? '<tr><td style="color:#888;padding:1px 6px 1px 0">FW</td><td>AREDN ' + d.firmware_version + '</td></tr>' : '')
    + (s.uptime ? '<tr><td style="color:#888;padding:1px 6px 1px 0">Uptime</td><td>' + s.uptime + '</td></tr>' : '')
    + (d.mesh_gateway   ? '<tr><td colspan="2" style="color:#4f8fff">🌐 Gateway</td></tr>' : '')
    + (d.mesh_supernode ? '<tr><td colspan="2" style="color:#b06fff">⭐ Supernode</td></tr>' : '')
    + '</table>'
    + (node.services && node.services.length ? '<div style="font-size:11px;margin-top:6px"><b style="color:#888">Services</b><ul style="margin:2px 0 0 14px;padding:0">' + svcs + '</ul></div>' : '')
    + '</div>';
}

function injectStyles() {
  if (document.getElementById('aredn-styles')) return;
  var s = document.createElement('style');
  s.id = 'aredn-styles';
  s.textContent = '.aredn-tip{background:rgba(10,20,40,0.92)!important;border:1px solid rgba(0,212,240,0.3)!important;border-radius:6px!important;color:#e0e8ff!important;font-size:12px!important}.aredn-tip::before{border-top-color:rgba(0,212,240,0.3)!important}';
  document.head.appendChild(s);
}

function buildModeControl(map, currentMode, setMode, setLayerData) {
  var ModeControl = L.Control.extend({
    options: { position: 'bottomleft' },
    onAdd: function() {
      var container = L.DomUtil.create('div');
      container.style.cssText = 'background:rgba(20,35,60,0.96);border:1px solid rgba(0,212,240,0.5);border-radius:8px;padding:4px;display:flex;gap:4px;backdrop-filter:blur(10px)';
      var makeBtn = function(label, modeVal, title) {
        var btn    = L.DomUtil.create('button', '', container);
        var active = currentMode === modeVal;
        btn.innerHTML = label;
        btn.title     = title;
        btn.style.cssText = 'background:' + (active ? 'rgba(0,212,240,0.3)' : 'transparent') + ';border:1px solid ' + (active ? 'rgba(0,212,240,0.6)' : 'rgba(255,255,255,0.15)') + ';border-radius:6px;color:#fff;padding:6px 14px;cursor:pointer;font-size:13px;font-weight:' + (active ? '700' : '400');
        L.DomEvent.on(btn, 'click', L.DomEvent.stop);
        L.DomEvent.on(btn, 'click', function() {
          localStorage.setItem('aredn_mode', modeVal);
          setMode(modeVal);
          setLayerData(null);
        });
      };
      makeBtn('🌐 World', 'kml',   'All worldwide AREDN nodes');
      makeBtn('📡 Local', 'local', 'Your local mesh live');
      L.DomEvent.disableClickPropagation(container);
      L.DomEvent.disableScrollPropagation(container);
      return container;
    }
  });
  var ctrl = new ModeControl();
  ctrl.addTo(map);
  return ctrl;
}

export function useLayer({ enabled, opacity, map }) {
  enabled = enabled || false;
  opacity = (opacity != null) ? opacity : 0.85;
  map     = map || null;

  var [layerData, setLayerData] = useState(null);
  var [mode, setMode]           = useState(function() {
    return localStorage.getItem('aredn_mode') || AREDN_CONFIG.mode;
  });
  var layerGroupRef = useRef(null);
  var legendRef     = useRef(null);
  var modeCtrlRef   = useRef(null);
  var timerRef      = useRef(null);
  var mountedRef    = useRef(false);

  useEffect(function() {
    if (!enabled) { setLayerData(null); return; }
    mountedRef.current = true;
    function load() {
      if (!mountedRef.current) return;
      var m = localStorage.getItem('aredn_mode') || AREDN_CONFIG.mode;
      (m === 'kml' ? fetchKML() : crawlMesh())
        .then(function(data) { if (mountedRef.current) setLayerData(data); })
        .catch(function(e)   { console.error('[AREDN]', e); });
    }
    load();
    timerRef.current = setInterval(load, AREDN_CONFIG.refreshMs);
    return function() { mountedRef.current = false; clearInterval(timerRef.current); };
  }, [enabled, mode]);

  useEffect(function() {
    if (typeof L === 'undefined' || !map) return;

    if (layerGroupRef.current) { try { map.removeLayer(layerGroupRef.current); } catch(_){} layerGroupRef.current = null; }
    if (legendRef.current)     { try { legendRef.current.remove(); }             catch(_){} legendRef.current = null; }
    if (modeCtrlRef.current)   { try { modeCtrlRef.current.remove(); }           catch(_){} modeCtrlRef.current = null; }

    if (enabled) modeCtrlRef.current = buildModeControl(map, mode, setMode, setLayerData);
    if (!enabled || !layerData || layerData.nodes.size === 0) return;

    injectStyles();
    var nodes = layerData.nodes;
    var links = layerData.links;
    var group = L.layerGroup();
    var drawn = new Set();

    links.forEach(function(link) {
      var a = nodes.get(link.from), b = nodes.get(link.to);
      if (!a || !b) return;
      var key = [link.from, link.to].sort().join('|');
      if (drawn.has(key)) return;
      drawn.add(key);
      var avg   = ((link.lq || 0) + (link.nlq || 0)) / 2;
      var color = link.tunnel ? '#888888' : (avg > 0 ? lqColor(avg) : '#00d4f0');
      var w     = avg >= 0.8 ? 5 : avg >= 0.6 ? 4 : 3;
      var line  = L.polyline([[a.lat,a.lon],[b.lat,b.lon]], { color: color, weight: w, opacity: link.tunnel ? 0.4 : 0.9, dashArray: link.tunnel ? '8 6' : null, lineCap: 'round', lineJoin: 'round' });
      line.bindTooltip(link.from + ' ↔ ' + link.to + (avg > 0 ? ' · LQ ' + (avg*100).toFixed(0) + '%' : '') + (link.tunnel ? ' (tunnel)' : ''), { sticky: true, className: 'aredn-tip' });
      group.addLayer(line);
    });

    var locGroups = new Map();
    nodes.forEach(function(node) {
      var k = parseFloat(node.lat).toFixed(5) + ',' + parseFloat(node.lon).toFixed(5);
      if (!locGroups.has(k)) locGroups.set(k, []);
      locGroups.get(k).push(node);
    });

    locGroups.forEach(function(locNodes) {
      var primary   = locNodes[0];
      var isCluster = locNodes.length > 1;
      var radius    = isCluster ? AREDN_CONFIG.nodeRadius + locNodes.length : AREDN_CONFIG.nodeRadius;
      var marker    = L.circleMarker([primary.lat,primary.lon], {
        radius: radius, fillColor: nodeColor(primary.details, primary.meshrf),
        color: isCluster ? '#fff' : '#000', weight: isCluster ? 2 : 1,
        opacity: opacity, fillOpacity: opacity * 0.9,
      });
      if (isCluster) {
        var sep = '<hr style="border:none;border-top:1px solid rgba(0,212,240,0.2);margin:4px 0">';
        marker.bindPopup('<div style="font-family:sans-serif;min-width:200px"><b style="font-size:13px;color:#00d4f0">📍 ' + locNodes.length + ' nodes</b><div style="margin-top:8px">' + locNodes.map(function(n){return buildPopup(n);}).join(sep) + '</div></div>', { maxWidth: 320 });
      } else {
        marker.bindPopup(buildPopup(primary), { maxWidth: 280 });
      }
      var rf   = primary.meshrf || {};
      var band = rf.freq ? (rf.freq>=5000?'5 GHz':rf.freq>=3000?'3.4 GHz':rf.freq>=2300?'2.4 GHz':rf.freq>=900?'900 MHz':'HaLow') : null;
      var tip  = isCluster
        ? '<b>📍 ' + locNodes.length + ' nodes</b><br>' + locNodes.map(function(n){return '● '+n.name;}).join('<br>')
        : [
            '<b>'+primary.name+'</b>',
            band          ? '📡 '+band                    : null,
            rf.freq       ? 'Freq: '+rf.freq+' MHz'       : null,
            rf.channel    ? 'Ch: '+rf.channel             : null,
            rf.chanbw     ? 'BW: '+rf.chanbw+' MHz'       : null,
            rf.ssid       ? 'SSID: '+rf.ssid              : null,
            primary.gridsq? 'Grid: '+primary.gridsq       : null,
          ].filter(Boolean).join('<br>');
      marker.bindTooltip(tip, { permanent: false, direction: 'top', offset: [0,-radius], className: 'aredn-tip' });
      group.addLayer(marker);
    });

    group.addTo(map);
    layerGroupRef.current = group;

    var cH=0,c9=0,c24=0,c34=0,c5=0,cS=0,cN=0;
    nodes.forEach(function(n) {
      if (n.details&&n.details.mesh_supernode){cS++;return;}
      var f=parseInt((n.meshrf&&n.meshrf.freq)||0);
      if(f>=5000)c5++;else if(f>=3000)c34++;else if(f>=2300)c24++;else if(f>=900)c9++;else if(f>=800)cH++;else cN++;
    });
    var total = nodes.size;
    var row = function(color,label,count) {
      return count>0?'<tr><td style="padding:3px 12px 3px 0"><span style="color:'+color+';font-size:15px">●</span><span style="color:#fff;font-size:12px;font-weight:500;margin-left:5px">'+label+'</span></td><td style="text-align:right;font-family:monospace;color:#00d4f0;font-size:13px;font-weight:700;padding-left:8px">'+count+'</td></tr>':'';
    };
    var legend = L.control({ position: 'bottomright' });
    legend.onAdd = function() {
      var div = L.DomUtil.create('div');
      div.innerHTML = '<div style="background:rgba(20,35,60,0.96);border:1px solid rgba(0,212,240,0.5);border-radius:12px;padding:14px 16px;pointer-events:none;backdrop-filter:blur(16px);min-width:180px">'
        +'<div style="color:#00d4f0;font-weight:700;font-size:14px;margin-bottom:8px;padding-bottom:6px;border-bottom:1px solid rgba(0,212,240,0.4)">📡 AREDN</div>'
        +'<div style="display:flex;justify-content:space-between;font-size:10px;color:#aabbcc;font-weight:600;text-transform:uppercase;letter-spacing:.1em;margin-bottom:4px;padding-bottom:4px;border-bottom:1px solid rgba(255,255,255,0.15)"><span>Band</span><span>Nodes</span></div>'
        +'<table style="width:100%;border-collapse:collapse">'
        +row('#b06fff','Supernode',cS)+row('#ff8c00','5 GHz',c5)+row('#b06fff','3.4 GHz',c34)+row('#00d4f0','2.4 GHz',c24)+row('#22d68c','900 MHz',c9)+row('#ffee00','HaLow',cH)+row('#888888','No RF',cN)
        +'<tr style="border-top:1px solid rgba(0,212,240,0.15)"><td style="padding:4px 8px 0 0;color:#fff;font-size:12px;font-weight:600">Total</td><td style="text-align:right;color:#fff;font-weight:700;font-size:15px;font-family:monospace;padding-top:4px">'+total+'</td></tr>'
        +'</table>'
        +'<div style="margin-top:8px;padding-top:6px;border-top:1px solid rgba(255,255,255,0.1);font-size:11px;color:#fff;font-weight:600;text-align:right">'+new Date().toLocaleTimeString()+'</div>'
        +'</div>';
      return div;
    };
    legend.addTo(map);
    legendRef.current = legend;

    return function() {
      if (layerGroupRef.current) { try{map.removeLayer(layerGroupRef.current);}catch(_){} layerGroupRef.current=null; }
      if (legendRef.current)     { try{legendRef.current.remove();}catch(_){}             legendRef.current=null; }
      if (modeCtrlRef.current)   { try{modeCtrlRef.current.remove();}catch(_){}           modeCtrlRef.current=null; }
    };
  }, [enabled, layerData, map]);

  useEffect(function() {
    if (!layerGroupRef.current) return;
    layerGroupRef.current.eachLayer(function(l) {
      if (l.setOpacity) l.setOpacity(opacity);
      if (l.setStyle)   l.setStyle({ opacity: opacity, fillOpacity: opacity * 0.9 });
    });
  }, [opacity]);

  return { nodeCount: layerData ? layerData.nodes.size : 0 };
}
