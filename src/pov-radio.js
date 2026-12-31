// Live HTTPS FM/internet radio + location-based local FM + Radio Browser search + local MP3s
export function createRadio(ctx) {
  const { $, DCAM, toast, getMode, getDriveKind, getSiteLL } = ctx;

  // ---- RADIO: Live HTTPS FM/internet radio + location-based local FM + Radio Browser search + local MP3s ----
  const RADIO = (() => {
    const PRESETS = [
      { freq: '93.7 FM', name: 'CKUA Alberta', url: 'https://ais-sa1.streamon.fm/7000_48k.aac', region: 'Alberta' },
      { freq: '96.3 FM', name: 'Radio Paradise Rock', url: 'https://stream.radioparadise.com/rock-128', region: 'Global' },
      { freq: '98.9 FM', name: 'Radio Paradise Main', url: 'https://stream.radioparadise.com/mp3-128', region: 'Global' },
      { freq: '101.7 FM', name: 'KEXP 90.3 Indie', url: 'https://kexp-mp3-128.streamguys1.com/kexp128.mp3', kexp: true, region: 'Seattle, WA' },
      { freq: '103.5 FM', name: 'Chillsynth FM', url: 'https://stream.nightride.fm/chillsynth.mp3', nightride: 'chillsynth.mp3', region: 'Global' },
      { freq: '105.9 FM', name: 'Nightride FM', url: 'https://stream.nightride.fm/nightride.mp3', nightride: 'nightride.mp3', region: 'Global' },
      { freq: '107.3 FM', name: 'Datawave FM', url: 'https://stream.nightride.fm/datawave.mp3', nightride: 'datawave.mp3', region: 'Global' },
    ];
    const RB_HOSTS = ['de1.api.radio-browser.info', 'fi1.api.radio-browser.info', 'at1.api.radio-browser.info'];
    const SHARED_STREAM_HOSTS = /leanstream\.co|streamtheworld\.com|streamon\.fm|securenetsystems\.net|streamguys1\.com|radiojar\.com|radioco\.com|listen2myradio|zeno\.fm|akamaized\.net|cloudfront\.net|fastly\.net|icecast/i;
    const SUB_ABBR = {
      'Alberta': 'AB', 'British Columbia': 'BC', 'Saskatchewan': 'SK', 'Manitoba': 'MB', 'Ontario': 'ON', 'Quebec': 'QC',
      'New Brunswick': 'NB', 'Nova Scotia': 'NS', 'Prince Edward Island': 'PE', 'Newfoundland and Labrador': 'NL',
      'Yukon': 'YT', 'Northwest Territories': 'NT', 'Nunavut': 'NU',
      'Alaska': 'AK', 'Washington': 'WA', 'Oregon': 'OR', 'California': 'CA', 'Montana': 'MT', 'Idaho': 'ID',
      'Wyoming': 'WY', 'Colorado': 'CO', 'Utah': 'UT', 'Nevada': 'NV', 'Arizona': 'AZ', 'Texas': 'TX',
      'New York': 'NY', 'Florida': 'FL', 'Illinois': 'IL', 'Minnesota': 'MN', 'Michigan': 'MI',
    };

    let cfg = { vol: 55, anywhere: false, lastIdx: 0, locMode: 'me' };
    try { cfg = Object.assign(cfg, JSON.parse(localStorage.getItem('sw.rad') || '{}')); } catch (e) {}
    if (cfg.locMode !== 'me' && cfg.locMode !== 'site') cfg.locMode = 'me';
    const save = () => { try { localStorage.setItem('sw.rad', JSON.stringify(cfg)); } catch (e) {} };

    const audio = new Audio();
    audio.preload = 'none';
    let actx = null;
    let localStations = [], localRegion = '', locKey = '', locBusy = false, locGen = 0;
    let active = false, curIdx = -1, curFreq = '', curName = '', curUrl = '', curSong = '', curRegion = '', stateTxt = 'Off', curGain = 0;
    let metaTimer = 0, metaGen = 0;
    let localTracks = [], localIdx = -1, found = null, playTry = 0;

    const sel = $('radSel'), box = $('radBox'), stat = $('radStat'), volIn = $('radVol'), volV = $('radVolV');
    const anyCb = $('radAnywhere'), qIn = $('radQ'), findB = $('radFind'), resBox = $('radRes'), fileIn = $('radFiles');
    const locSel = $('radLocMode'), locBtn = $('radGeo'), locStat = $('radLocStat');

    function dialList() { return localStations.length ? localStations.concat(PRESETS) : PRESETS; }

    function extractFreq(name) {
      const s = String(name || '');
      const fm = s.match(/\b(8[89]|9\d|10[0-7])\.\d\b/);
      if (fm) return fm[0] + ' FM';
      const am = s.match(/\b(?:AM\s*(\d{3,4})|(\d{3,4})\s*AM)\b/i) || s.match(/\b(5[3-9]0|[6-9]\d0|1[0-6]\d0)\b/);
      if (am) return (am[1] || am[2]) + ' AM';
      return 'LOCAL FM';
    }
    function cleanStationName(name, region) {
      let s = String(name || 'Local Radio').trim()
        .replace(/\s*\((?:AAC|MP3|OGG|HQ|LQ|Stream|AAC Stream|MP3 Stream)[^)]*\)/gi, '')
        .replace(/\s*[-–—]\s*$/, '')
        .replace(/\s+/g, ' ');
      if (region && s.length > 26) s = s.replace(/,\s*[A-Z]{2}\b/, '');
      return s.trim().slice(0, 30) || 'Local Radio';
    }
    function haversineKm(lat1, lon1, lat2, lon2) {
      const R = 6371, dLat = (lat2 - lat1) * Math.PI / 180, dLon = (lon2 - lon1) * Math.PI / 180;
      const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
      return 2 * R * Math.asin(Math.sqrt(a));
    }
    async function rbFetch(path) {
      for (const host of RB_HOSTS) {
        try {
          const r = await fetch(`https://${host}${path}`);
          if (r.ok) return await r.json();
        } catch (e) {}
      }
      throw new Error('Radio Browser unreachable');
    }
    function rebuildSelect() {
      if (!sel) return;
      const prevVal = sel.value;
      const customOpt = sel.querySelector('option[value="custom"]');
      const localOpt = sel.querySelector('option[value="local"]');
      sel.innerHTML = '';
      const off = document.createElement('option'); off.value = 'off'; off.textContent = 'Off';
      sel.appendChild(off);
      let idx = 0;
      if (localStations.length) {
        const og = document.createElement('optgroup');
        og.label = localRegion ? `Local · ${localRegion}` : 'Local stations';
        for (const p of localStations) {
          const o = document.createElement('option'); o.value = String(idx++);
          o.textContent = `${p.freq} · ${p.name}`;
          og.appendChild(o);
        }
        sel.appendChild(og);
      }
      const og2 = document.createElement('optgroup');
      og2.label = localStations.length ? 'Curated stations' : 'Stations';
      for (const p of PRESETS) {
        const o = document.createElement('option'); o.value = String(idx++);
        o.textContent = `${p.freq} · ${p.name}`;
        og2.appendChild(o);
      }
      sel.appendChild(og2);
      if (customOpt) sel.appendChild(customOpt);
      if (localOpt) sel.appendChild(localOpt);
      if (!active) sel.value = 'off';
      else if (curIdx >= 0) {
        const list = dialList();
        const found = list.findIndex(x => x.url === curUrl);
        if (found >= 0) { curIdx = found; sel.value = String(found); }
        else sel.value = prevVal;
      } else if (curIdx === -2 && localOpt) sel.value = 'local';
      else if (customOpt) sel.value = 'custom';
    }
    function updateLocUI(msg) {
      if (locSel) locSel.value = cfg.locMode;
      if (locStat) locStat.textContent = msg || (localRegion ? `Local dial: ${localRegion} (${localStations.length})` : 'Using curated stations');
    }

    async function fetchLocalStations(lat, lon, announce) {
      const gen = ++locGen;
      locBusy = true;
      updateLocUI('Finding local stations…');
      try {
        const hasCoords = Number.isFinite(lat) && Number.isFinite(lon);
        const geoUrl = hasCoords
          ? `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}&localityLanguage=en`
          : 'https://api.bigdatacloud.net/data/reverse-geocode-client?localityLanguage=en';
        const gr = await fetch(geoUrl);
        if (!gr.ok) throw new Error('Location lookup failed');
        const g = await gr.json();
        if (gen !== locGen) return;
        const cc = String(g.countryCode || '').toUpperCase();
        const state = String(g.principalSubdivision || '').trim();
        const rawCity = String(g.city || g.locality || '').replace(/\s*Regional District$/i, '').replace(/^Metro\s+/i, '').trim();
        const qLat = hasCoords ? lat : (Number.isFinite(g.latitude) ? g.latitude : NaN);
        const qLon = hasCoords ? lon : (Number.isFinite(g.longitude) ? g.longitude : NaN);
        if (!cc) throw new Error('Region unavailable');

        const abbr = SUB_ABBR[state] || state;
        const regLabel = rawCity && abbr ? `${rawCity}, ${abbr}` : (state || cc);
        const cacheKey = `${cc}|${state}|${rawCity}`.toLowerCase();
        if (cacheKey === locKey && localStations.length && !announce) {
          locBusy = false; updateLocUI(); return;
        }

        // Check sessionStorage cache first (instant on repeat visits)
        let picked = null;
        try {
          const cached = JSON.parse(sessionStorage.getItem('sw.radloc.' + cacheKey) || 'null');
          if (cached && Array.isArray(cached.stations) && cached.stations.length) picked = cached.stations;
        } catch (e) {}

        if (!picked) {
          let raw = [];
          if (state) {
            raw = await rbFetch(`/json/stations/search?countrycode=${encodeURIComponent(cc)}&state=${encodeURIComponent(state)}&limit=65&hidebroken=true&order=clickcount&reverse=true`);
          }
          const isPlayable = s => {
            const u = String(s.url_resolved || s.url || '');
            const c = String(s.codec || '').toUpperCase();
            return u.startsWith('https://') && !u.includes('.m3u8') && !u.includes('.pls') && !u.includes('.m3u') && !u.includes('somafm.com')
              && (c.includes('MP3') || c.includes('AAC') || c.includes('OGG')) && s.lastcheckok === 1;
          };
          let good = (Array.isArray(raw) ? raw : []).filter(isPlayable);
          if (good.length < 6) {
            const raw2 = await rbFetch(`/json/stations/search?countrycode=${encodeURIComponent(cc)}&limit=65&hidebroken=true&order=clickcount&reverse=true`);
            const seenU = new Set(good.map(x => x.url_resolved || x.url));
            for (const s of (Array.isArray(raw2) ? raw2 : [])) {
              const u = s.url_resolved || s.url;
              if (isPlayable(s) && !seenU.has(u)) { good.push(s); seenU.add(u); }
            }
          }
          if (gen !== locGen) return;

          const cityL = rawCity.toLowerCase();
          for (const s of good) {
            s._dist = (Number.isFinite(qLat) && Number.isFinite(qLon) && typeof s.geo_lat === 'number' && typeof s.geo_long === 'number')
              ? haversineKm(qLat, qLon, s.geo_lat, s.geo_long) : 9999;
            s._cityMatch = !!(cityL && cityL.length >= 3 && (String(s.name).toLowerCase().includes(cityL) || String(s.tags).toLowerCase().includes(cityL)));
          }
          good.sort((a, b) => {
            const sa = (a._cityMatch ? -450 : 0) + Math.min(a._dist, 1200) - Math.log10((a.clickcount || 1) + 1) * 95;
            const sb = (b._cityMatch ? -450 : 0) + Math.min(b._dist, 1200) - Math.log10((b.clickcount || 1) + 1) * 95;
            return sa - sb;
          });

          const seenUrl = new Set(), seenName = new Set(), seenCall = new Set(), seenHost = new Set();
          picked = [];
          for (const s of good) {
            const u = String(s.url_resolved || s.url);
            const rawName = String(s.name || '').trim();
            const norm = rawName.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 14);
            const callM = rawName.match(/\b([CKW][A-Z]{2,3})(?:-[FA]M)?\b/);
            const callKey = callM ? callM[1] : '';
            let host = '';
            try { host = new URL(u).hostname.toLowerCase(); } catch (e) {}
            if (seenUrl.has(u) || (norm && seenName.has(norm)) || (callKey && seenCall.has(callKey))) continue;
            if (host && !SHARED_STREAM_HOSTS.test(host) && seenHost.has(host)) continue;
            seenUrl.add(u);
            if (norm) seenName.add(norm);
            if (callKey) seenCall.add(callKey);
            if (host) seenHost.add(host);
            picked.push({
              freq: extractFreq(rawName),
              name: cleanStationName(rawName, regLabel),
              url: u,
              region: regLabel,
              local: true,
            });
            if (picked.length >= 8) break;
          }
          if (picked.length) {
            try { sessionStorage.setItem('sw.radloc.' + cacheKey, JSON.stringify({ region: regLabel, stations: picked })); } catch (e) {}
          }
        }

        if (gen !== locGen) return;
        localStations = picked || [];
        localRegion = localStations.length ? regLabel : '';
        locKey = cacheKey;
        rebuildSelect();
        updateLocUI();
        if (announce) {
          toast(localStations.length ? `Local FM loaded: ${regLabel} (${localStations.length} stations)` : `No local HTTPS stations found near ${regLabel}`, 2200);
        }
      } catch (err) {
        if (gen !== locGen) return;
        updateLocUI('Local lookup unavailable · using curated');
        if (announce) toast('Could not load local stations on this network', 2000);
      } finally {
        if (gen === locGen) locBusy = false;
      }
    }

    function refreshLocal(announce, useBrowserGPS) {
      if (useBrowserGPS) {
        if (!navigator.geolocation) { fetchLocalStations(NaN, NaN, announce); return; }
        updateLocUI('Getting GPS location…');
        navigator.geolocation.getCurrentPosition(
          pos => fetchLocalStations(pos.coords.latitude, pos.coords.longitude, announce),
          () => fetchLocalStations(NaN, NaN, announce),
          { timeout: 6000, maximumAge: 300000 }
        );
        return;
      }
      if (cfg.locMode === 'site' && typeof getSiteLL === 'function') {
        const pt = getSiteLL();
        if (pt && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
          fetchLocalStations(pt[0], pt[1], announce);
          return;
        }
      }
      fetchLocalStations(NaN, NaN, announce);
    }

    function onTerrainLoaded() {
      if (cfg.locMode === 'site') refreshLocal(false, false);
    }

    function clearMeta() { clearInterval(metaTimer); metaTimer = 0; metaGen++; }
    async function fetchMeta(p, gen) {
      try {
        let song = '';
        if (p.kexp) {
          const r = await fetch('https://api.kexp.org/v2/plays/?limit=3', { cache: 'no-store' });
          const j = await r.json();
          const tr = (j && Array.isArray(j.results) ? j.results : []).find(x => x.play_type === 'trackplay' && (x.artist || x.song));
          if (tr) song = [tr.artist, tr.song].filter(Boolean).join(' — ');
        } else if (p.nightride) {
          const r = await fetch('https://stream.nightride.fm/status-json.xsl', { cache: 'no-store' });
          const j = await r.json();
          const srcs = [].concat((j && j.icestats && j.icestats.source) || []);
          const key = typeof p.nightride === 'string' ? p.nightride : 'nightride.mp3';
          const nr = srcs.find(s => String(s.listenurl || '').includes(key));
          if (nr && nr.title) song = String(nr.title);
        }
        if (gen !== metaGen || !active) return;
        if (song) {
          curSong = song;
          if (!stateTxt.startsWith('Error') && !stateTxt.startsWith('Paused')) stateTxt = `♫ ${curFreq} · ${curSong}`;
          updateUI();
        }
      } catch (e) {}
    }

    function playStatic() {
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        if (!actx) actx = new AC();
        if (actx.state === 'suspended') actx.resume().catch(() => {});
        const dur = 0.22, sr = actx.sampleRate, buf = actx.createBuffer(1, Math.floor(sr * dur), sr), d = buf.getChannelData(0);
        for (let i = 0; i < d.length; i++) {
          const env = Math.sin((i / d.length) * Math.PI);
          d[i] = (Math.random() * 2 - 1) * env * 0.16;
        }
        const src = actx.createBufferSource(); src.buffer = buf;
        const filt = actx.createBiquadFilter(); filt.type = 'bandpass'; filt.frequency.value = 1400; filt.Q.value = 1.2;
        const g = actx.createGain(); g.gain.value = (cfg.vol / 100) * 0.45;
        src.connect(filt); filt.connect(g); g.connect(actx.destination);
        src.start();
      } catch (e) {}
    }

    function updateUI() {
      if (box) box.classList.toggle('hidden', !active && sel && sel.value === 'off');
      if (volIn) { volIn.value = String(cfg.vol); volV.textContent = cfg.vol + '%'; }
      if (anyCb) anyCb.checked = !!cfg.anywhere;
      if (locSel) locSel.value = cfg.locMode;
      if (stat) {
        stat.textContent = stateTxt;
        stat.style.color = !active ? '' : stateTxt.startsWith('Error') ? 'var(--bad,#ff9f6b)' : stateTxt.startsWith('Paused') || stateTxt.startsWith('Buffering') ? 'var(--warn,#ffd27a)' : 'var(--acc)';
      }
    }

    function targetGain() {
      if (!active) return 0;
      const base = cfg.vol / 100;
      if (cfg.anywhere) return base;
      const mode = getMode(), driveKind = getDriveKind();
      if (mode === 'drive' && driveKind === 'truck') return DCAM.view === 'cab' ? base : base * 0.45;
      return 0;
    }

    function stop(announce) {
      clearMeta();
      active = false; curIdx = -1; curFreq = ''; curName = ''; curUrl = ''; curSong = ''; curRegion = ''; stateTxt = 'Off'; curGain = 0;
      try { audio.pause(); audio.removeAttribute('src'); audio.load(); } catch (e) {}
      if (sel) sel.value = 'off';
      updateUI();
      if (announce) toast('Truck radio off', 1200);
    }

    function tune(name, url, idx, quiet, freq = 'WEB', presetObj = null) {
      clearMeta();
      active = true; curIdx = idx; curFreq = freq; curName = name; curUrl = url;
      curSong = idx === -2 ? name : '';
      curRegion = (presetObj && presetObj.region) ? presetObj.region : (idx === -2 ? 'Local MP3' : '');
      if (idx >= 0) { cfg.lastIdx = idx; save(); }
      if (box) box.classList.remove('hidden');
      playStatic();
      stateTxt = `Buffering · ${freq} ${name}`;
      updateUI();
      if (presetObj && (presetObj.kexp || presetObj.nightride)) {
        const gen = metaGen;
        fetchMeta(presetObj, gen);
        metaTimer = setInterval(() => { if (!document.hidden && targetGain() > 0) fetchMeta(presetObj, gen); }, 20000);
      }
      try {
        audio.src = url;
        const tg = targetGain();
        curGain = tg;
        audio.volume = Math.max(0, Math.min(1, tg));
        const p = audio.play();
        if (p && p.catch) p.catch(err => {
          stateTxt = err.name === 'NotAllowedError' ? 'Click play or press R to start audio' : 'Error · stream blocked or unavailable';
          updateUI();
        });
      } catch (e) {
        stateTxt = 'Error · could not open stream';
        updateUI();
      }
      if (!quiet) toast(targetGain() > 0 ? `♫ ${freq} · ${name}` : `Tuned ${freq} · ${name} (plays in Truck)`, 2000);
    }

    function tunePreset(idx, quiet) {
      const list = dialList();
      const k = ((idx % list.length) + list.length) % list.length;
      const p = list[k];
      if (sel) sel.value = String(k);
      tune(p.name, p.url, k, quiet, p.freq, p);
    }

    function cycle() {
      const list = dialList();
      if (localTracks.length && localIdx >= 0 && active) {
        if (localIdx + 1 >= localTracks.length) return stop(true);
        localIdx++;
        return tune(localTracks[localIdx].name, localTracks[localIdx].url, -2, false, 'MP3');
      }
      if (!active) return tunePreset(0, false);
      if (curIdx < 0 || curIdx + 1 >= list.length) return stop(true);
      tunePreset(curIdx + 1, false);
    }

    function step(dir) {
      const list = dialList();
      if (localTracks.length && localIdx >= 0 && active) {
        localIdx = (localIdx + dir + localTracks.length) % localTracks.length;
        const tr = localTracks[localIdx];
        tune(tr.name, tr.url, -2, false, 'MP3');
        return;
      }
      if (!active) { tunePreset(cfg.lastIdx || 0, false); return; }
      const next = curIdx < 0 ? 0 : (curIdx + dir + list.length) % list.length;
      tunePreset(next, false);
    }

    audio.addEventListener('playing', () => { if (!active) return; stateTxt = targetGain() > 0 ? `♫ ${curFreq} · ${curSong || curName}` : `Paused outside truck · ${curFreq} ${curName}`; updateUI(); });
    audio.addEventListener('waiting', () => { if (!active) return; stateTxt = `Buffering · ${curName}`; updateUI(); });
    audio.addEventListener('error', () => { if (!active) return; stateTxt = `Error · ${curName} unreachable (press R for next)`; updateUI(); });
    audio.addEventListener('ended', () => { if (localTracks.length && localIdx >= 0 && active) step(1); });

    async function searchStations() {
      const q = (qIn ? qIn.value : '').trim();
      if (!q || !resBox) return;
      if (findB) { findB.disabled = true; findB.textContent = '…'; }
      resBox.classList.remove('hidden');
      resBox.innerHTML = '<div class="k" style="font-size:11px">Searching HTTPS stations…</div>';
      try {
        const list = await rbFetch(`/json/stations/search?name=${encodeURIComponent(q)}&limit=18&hidebroken=true&order=clickcount&reverse=true`);
        const good = (Array.isArray(list) ? list : []).filter(s => {
          const u = String(s.url_resolved || s.url || '');
          const c = String(s.codec || '').toUpperCase();
          return u.startsWith('https://') && !u.includes('.m3u8') && !u.includes('somafm.com') && (c.includes('MP3') || c.includes('AAC') || c.includes('OGG'));
        }).slice(0, 6);
        if (!good.length) {
          resBox.innerHTML = '<div class="k" style="font-size:11px">No HTTPS MP3/AAC stations found. Try another keyword.</div>';
        } else {
          resBox.innerHTML = '';
          for (const s of good) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.style.cssText = 'text-align:left;padding:4px 7px;font-size:11px;border-radius:7px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
            const nm = cleanStationName(s.name, '');
            const fq = extractFreq(s.name);
            btn.textContent = `${nm}${s.countrycode ? ' · ' + s.countrycode : ''}`;
            btn.onclick = () => {
              btn.blur();
              if (sel) {
                let opt = sel.querySelector('option[value="custom"]');
                if (!opt) { opt = document.createElement('option'); opt.value = 'custom'; sel.appendChild(opt); }
                opt.textContent = nm; sel.value = 'custom';
              }
              localIdx = -1;
              found = [nm, s.url_resolved || s.url, -1, false, fq, { region: [s.state, s.countrycode].filter(Boolean).join(', ') }];
              tune(...found);
            };
            resBox.appendChild(btn);
          }
        }
      } catch (err) {
        resBox.innerHTML = '<div class="k" style="font-size:11px;color:var(--bad,#ff9f6b)">Station search unavailable on this network.</div>';
      } finally {
        if (findB) { findB.disabled = false; findB.textContent = 'Find'; }
      }
    }

    function frame(dt) {
      if (!active) return;
      const tg = targetGain();
      curGain += (tg - curGain) * (1 - Math.exp(-Math.min(dt, 0.05) * 6));
      const v = Math.max(0, Math.min(1, curGain));
      if (Math.abs(audio.volume - v) > 0.005) audio.volume = v;
      if (tg === 0 && !audio.paused && curGain < 0.01) {
        audio.pause();
        stateTxt = `Paused outside truck · ${curName}`;
        updateUI();
      } else if (tg > 0 && audio.paused && curUrl && performance.now() - playTry > 1000) {   // a browser that refuses to play is asked once a second, not every frame
        playTry = performance.now(); audio.play().catch(() => {});
      }
    }

    if (sel) sel.onchange = e => {
      const v = e.target.value;
      if (v === 'off') return stop(true);
      if (v === 'local' && localTracks.length) { localIdx = 0; return tune(localTracks[0].name, localTracks[0].url, -2, false, 'MP3'); }
      localIdx = -1;
      if (v === 'custom' && found) return tune(...found);
      const i = +v, list = dialList();
      if (Number.isInteger(i) && list[i]) tunePreset(i, false);
    };
    if (locSel) locSel.onchange = e => {
      cfg.locMode = e.target.value === 'site' ? 'site' : 'me';
      save(); locKey = '';
      refreshLocal(true, false);
    };
    if (locBtn) locBtn.onclick = e => {
      e.currentTarget.blur();
      locKey = '';
      refreshLocal(true, cfg.locMode === 'me');
    };
    if ($('radPrev')) $('radPrev').onclick = e => { e.currentTarget.blur(); step(-1); };
    if ($('radNext')) $('radNext').onclick = e => { e.currentTarget.blur(); step(1); };
    if (volIn) volIn.oninput = e => { cfg.vol = +e.target.value; volV.textContent = cfg.vol + '%'; save(); };
    if (anyCb) anyCb.onchange = e => { cfg.anywhere = e.target.checked; save(); };
    if (findB) findB.onclick = e => { e.currentTarget.blur(); searchStations(); };
    if (qIn) qIn.addEventListener('keydown', e => { if (e.key === 'Enter') searchStations(); });
    if ($('radLocal') && fileIn) {
      $('radLocal').onclick = e => { e.currentTarget.blur(); fileIn.click(); };
      fileIn.onchange = () => {
        const files = [...(fileIn.files || [])];
        if (!files.length) return;
        for (const t of localTracks) try { URL.revokeObjectURL(t.url); } catch (e) {}
        localTracks = files.map(f => ({ name: f.name.replace(/\.[^.]+$/, '').slice(0, 26), url: URL.createObjectURL(f) }));
        localIdx = 0;
        if (sel) {
          let opt = sel.querySelector('option[value="local"]');
          if (!opt) { opt = document.createElement('option'); opt.value = 'local'; sel.appendChild(opt); }
          opt.textContent = `Local (${localTracks.length} track${localTracks.length > 1 ? 's' : ''})`; sel.value = 'local';
        }
        tune(localTracks[0].name, localTracks[0].url, -2, false, 'MP3');
      };
    }
    addEventListener('pagehide', () => {
      stop(false);
      for (const t of localTracks) try { URL.revokeObjectURL(t.url); } catch (e) {}
      localTracks = [];
      if (actx) { try { actx.close(); } catch (e) {} actx = null; }
    });
    rebuildSelect();
    updateUI();
    updateLocUI('Click refresh or open Radio to load local FM stations');
    // Lazy-load local FM stations on first Radio interaction instead of hitting GeoIP + Radio Browser on every page load
    const ensureLocal = () => { if (!locBusy && !localStations.length) refreshLocal(false, false); };
    if (sel) sel.addEventListener('pointerdown', ensureLocal, { once: true });
    if (sel) sel.addEventListener('focus', ensureLocal, { once: true });
    if ($('radPrev')) $('radPrev').addEventListener('click', ensureLocal, { once: true });
    if ($('radNext')) $('radNext').addEventListener('click', ensureLocal, { once: true });

    return {
      frame, step, cycle, stop, tunePreset, refreshLocal, onTerrainLoaded,
      get active() { return active; },
      get anywhere() { return !!cfg.anywhere; },
      get label() { return active && targetGain() > 0 ? `${curFreq} · ${curName}` : ''; },
      get info() {
        return {
          active: active && targetGain() > 0,
          freq: curFreq,
          station: curName,
          song: curSong,
          region: active ? (curRegion || localRegion) : localRegion,
        };
      },
    };
  })();
  return RADIO;
}
