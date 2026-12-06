'use strict';

// Browser shell adapted from the SORD webulator. All MSX hardware lives in
// MsxMachine; UI timing and drawing must not replace emulated CPU execution.
(() => {
  const $ = id => document.getElementById(id);
  const machine = new MsxMachine();
  machine.audio = new AYAudio(machine.psg);
  const storageKey = 'msx1.cartridge.v1';
  const scanKey = 'msx1.scanlines';
  const canvas = $('screen'), stage = $('stage'), crt = $('crt'), tube = $('tube');
  const ctx = canvas.getContext('2d', { alpha: false });
  const image = ctx.createImageData(256, 192);
  const pixels = new Uint32Array(image.data.buffer);
  const help = $('help-dialog');
  let paused = false, sound = true, failed = false, frameAcc = 0, lastTs = null;
  let pendingLoad = 0, lastDebugFrame = -1;
  let saving = false, saveToken = 0;
  // Zvuk je ve výchozím stavu zapnutý, ale nehraje, dokud uživatel poprvé
  // neklikne nebo nestiskne klávesu — stroj nemá „řvát“ hned po načtení.
  let userGestured = false;
  let joystickKeys = true;
  let gamepadNames = '';
  const hex = (value, digits = 2) => value.toString(16).toUpperCase().padStart(digits, '0');

  function readPref(key) { try { return localStorage.getItem(key); } catch { return null; } }
  function writePref(key, value) {
    try { localStorage.setItem(key, value); return true; } catch { return false; }
  }
  function clearPref(key) { try { localStorage.removeItem(key); } catch { /* Storage may be disabled. */ } }
  function decode(text) { return Uint8Array.from(atob(text), ch => ch.charCodeAt(0)); }
  function encode(bytes) {
    let text = '';
    for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(text);
  }

  function status(message, error = false) {
    $('status').textContent = message;
    $('status-box').classList.toggle('error', error);
    $('led').classList.toggle('on', !paused && !failed && !error && !document.hidden);
  }
  function syncAudio() {
    machine.audio.setEnabled(sound && userGestured && !paused && !failed && !saving && !document.hidden)
      .catch(audioError);
  }
  function audioError(error) {
    sound = false;
    machine.audio.setEnabled(false);
    updateButtons();
    status(`Zvuk není k dispozici: ${error.message}`, true);
  }
  machine.audio.onError = audioError;
  function updateButtons() {
    $('btn-pause').textContent = paused ? '▶ BĚŽ' : '⏸ PAUZA';
    $('btn-pause').classList.toggle('on', paused);
    $('btn-pause').setAttribute('aria-pressed', String(paused));
    $('btn-sound').classList.toggle('on', sound);
    $('btn-sound').textContent = sound ? '🔊 ZVUK' : '🔇 ZVUK';
    $('btn-sound').setAttribute('aria-pressed', String(sound));
  }
  function releaseInput() { machine.keyboard.reset(); machine.joystick.reset(); }
  function resetTiming() { lastTs = null; frameAcc = 0; }
  function restart(message) {
    pendingLoad++;
    saveToken++;
    machine.reset();
    paused = failed = false;
    lastDebugFrame = -1;
    resetTiming();
    updateButtons();
    updateBios();
    syncAudio();
    status(message);
    canvas.focus({ preventScroll: true });
    present();
  }
  function updateBios() {
    $('bios-name').textContent = machine.memory.biosName;
    $('bios-name').title = machine.memory.biosName;
    $('bios-info').textContent = machine.memory.customBios
      ? 'Vlastní BIOS · jen pro tuto relaci' : 'C-BIOS spouští cartridge. MSX BASIC neobsahuje.';
    $('btn-bios-default').disabled = !machine.memory.customBios && MsxMemory.isBundledBios(machine.memory.bios);
  }
  function updateCartridge() {
    const cart = machine.memory.cartridge;
    $('cart-name').textContent = cart?.name || '— prázdno —';
    $('cart-name').title = cart?.name || '';
    $('cart-name').classList.toggle('set', !!cart);
    $('cart-info').textContent = cart ? `${(cart.rom.length / 1024).toFixed(0)} KiB · ${cart.mapper} · slot 1` : 'Slot 1';
    $('cart-eject').disabled = !cart;
    $('mapper').value = cart?.requested || 'Auto';
  }
  function persistCartridge() {
    const cart = machine.memory.cartridge;
    if (!cart) { clearPref(storageKey); return true; }
    const saved = writePref(storageKey, JSON.stringify({ name: cart.name, mapper: cart.requested, rom: encode(cart.rom) }));
    // A previously saved cartridge must not return after a failed replacement.
    if (!saved) clearPref(storageKey);
    return saved;
  }
  function insert(bytes, name, mapper = 'Auto') {
    machine.memory.loadCartridge(bytes, name, mapper);
    updateCartridge();
    const saved = persistCartridge();
    restart(`${name} · ${machine.memory.biosName}${saved ? '' : ' · úložiště prohlížeče nedostupné'}`);
  }
  async function loadFile(file) {
    const token = ++pendingLoad;
    try {
      if (/\.esnap$/i.test(file.name)) {
        if (file.size > MsxSnapshot.MAX_SIZE) throw new Error('Snapshot je větší než 5 MiB.');
        const parsed = MsxSnapshot.parse(await file.arrayBuffer());
        if (token !== pendingLoad) return;
        saveToken++;
        MsxSnapshot.apply(machine, parsed);
        paused = parsed.paused; failed = false;
        releaseInput(); resetTiming(); updateButtons(); updateBios(); updateCartridge();
        lastDebugFrame = -1;
        const saved = persistCartridge();
        syncAudio(); present(); updateDebug();
        canvas.focus({ preventScroll: true });
        status(`Snapshot obnoven · ${paused ? 'pozastaveno' : 'běží'}${saved ? '' : ' · úložiště prohlížeče nedostupné'}`);
        return;
      }
      if (!/\.(rom|bin)$/i.test(file.name)) throw new Error('Vyberte soubor .rom, .bin nebo .esnap.');
      if (file.size > MsxCartridge.MAX_SIZE) throw new Error('Cartridge je větší než 4 MiB.');
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (token === pendingLoad) insert(bytes, file.name, $('mapper').value);
    } catch (error) { if (token === pendingLoad) status(error.message, true); }
  }

  $('btn-bios-load').addEventListener('click', () => $('bios-file').click());
  $('bios-file').addEventListener('change', async event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    const token = ++pendingLoad;
    try {
      if (file.size !== 0x8000) throw new Error('BIOS MSX1 musí mít přesně 32 KiB.');
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (token !== pendingLoad) return;
      machine.memory.loadBios(bytes, file.name);
      restart(`${file.name} · BIOS nahrán`);
    } catch (error) { if (token === pendingLoad) status(error.message, true); }
  });
  $('btn-bios-default').addEventListener('click', () => {
    machine.memory.restoreCBios();
    restart('Obnoven přiložený C-BIOS');
  });
  $('btn-snap-load').addEventListener('click', () => $('snapshot-file').click());
  $('snapshot-file').addEventListener('change', event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (file) loadFile(file);
  });
  $('btn-snap-save').addEventListener('click', async () => {
    if (saving || failed) return;
    saving = true;
    const token = ++saveToken;
    const wasPaused = paused;
    $('btn-snap-save').disabled = true;
    status('Ukládám snapshot…');
    releaseInput(); resetTiming(); syncAudio();
    try {
      const psgState = await machine.audio.captureState();
      if (token !== saveToken) return;
      const data = MsxSnapshot.create(machine, { paused: wasPaused, psgState });
      const url = URL.createObjectURL(new Blob([data], { type: 'application/x-emulator-snapshot' }));
      const link = document.createElement('a');
      link.hidden = true;
      link.href = url;
      link.download = 'msx1-' + new Date().toISOString().replace(/[:.]/g, '-') + '.esnap';
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      status('Snapshot uložen');
    } catch (error) { if (token === saveToken) status(`Snapshot se neuložil: ${error.message}`, true); }
    finally {
      saving = false;
      $('btn-snap-save').disabled = false;
      resetTiming(); syncAudio();
      canvas.focus({ preventScroll: true });
    }
  });

  $('cart-load').addEventListener('click', () => $('cart-file').click());
  $('cart-file').addEventListener('change', event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (file) loadFile(file);
  });
  $('cart-eject').addEventListener('click', () => {
    pendingLoad++;
    machine.memory.cartridge = null;
    persistCartridge();
    updateCartridge();
    restart(`${machine.memory.biosName} · cartridge vyjmuta`);
  });
  $('mapper').addEventListener('change', () => {
    pendingLoad++;
    const cart = machine.memory.cartridge;
    if (!cart) return;
    try { insert(cart.rom, cart.name, $('mapper').value); }
    catch (error) { updateCartridge(); status(error.message, true); }
  });
  $('btn-demo').addEventListener('click', () => {
    pendingLoad++;
    insert(decode(window.MSX_DEMO_BASE64), 'diagnostic.rom', 'Normal');
  });
  $('btn-reset').addEventListener('click', () => restart(`Reset · ${machine.memory.biosName}`));
  $('btn-pause').addEventListener('click', () => {
    if (failed) return;
    saveToken++;
    paused = !paused;
    releaseInput(); resetTiming(); updateButtons(); syncAudio();
    status(paused ? 'Pozastaveno' : 'Běží');
  });
  $('btn-sound').addEventListener('click', () => {
    sound = !sound;
    updateButtons();
    syncAudio();
    // Keep Space on the emulated keyboard instead of toggling sound off.
    canvas.focus({ preventScroll: true });
  });
  $('btn-debug').addEventListener('click', () => {
    const shown = $('debug-panel').classList.toggle('visible');
    $('btn-debug').setAttribute('aria-pressed', String(shown));
    $('btn-debug').classList.toggle('on', shown);
    updateDebug();
  });
  $('btn-help').addEventListener('click', () => { releaseInput(); help.showModal(); });
  $('help-close').addEventListener('click', () => help.close());
  help.addEventListener('close', () => canvas.focus({ preventScroll: true }));

  stage.addEventListener('dragover', event => { event.preventDefault(); stage.classList.add('drag'); });
  stage.addEventListener('dragleave', () => stage.classList.remove('drag'));
  stage.addEventListener('drop', event => {
    event.preventDefault(); stage.classList.remove('drag');
    const file = event.dataTransfer.files[0];
    if (file) loadFile(file);
  });
  async function fullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await stage.requestFullscreen();
    } catch (error) { status(`Celá obrazovka není k dispozici: ${error.message}`, true); }
  }
  $('fullscreen').addEventListener('click', fullscreen);
  canvas.addEventListener('dblclick', fullscreen);

  function typingInControl(target) {
    return help.open || target.closest?.('input, select, textarea, button, a, [contenteditable="true"]');
  }
  window.addEventListener('keydown', event => {
    if (event.metaKey || typingInControl(event.target) || paused || failed || saving) return;
    const keyboard = machine.keyboard.keyDown(event), joystick = joystickKeys && machine.joystick.keyDown(event);
    if (keyboard || joystick) event.preventDefault();
  });
  window.addEventListener('keyup', event => {
    const keyboard = machine.keyboard.keyUp(event), joystick = machine.joystick.keyUp(event);
    if ((keyboard || joystick) && !typingInControl(event.target)) event.preventDefault();
  });
  // První gesto zvuk teprve spustí; další probudí kontext, který prohlížeč
  // uspal — to jde spolehlivě jen uvnitř gesta.
  function wakeAudio() {
    if (!userGestured) { userGestured = true; syncAudio(); return; }
    machine.audio.ensureRunning?.();
  }
  for (const type of ['pointerdown', 'keydown']) {
    window.addEventListener(type, wakeAudio, { capture: true, passive: true });
  }
  window.addEventListener('focus', () => machine.audio.ensureRunning?.());
  window.addEventListener('blur', releaseInput);
  document.addEventListener('focusin', event => { if (typingInControl(event.target)) releaseInput(); });
  document.addEventListener('visibilitychange', () => {
    releaseInput(); resetTiming(); syncAudio();
    $('led').classList.toggle('on', !document.hidden && !paused && !failed);
  });
  $('joystick-keys').addEventListener('change', () => {
    joystickKeys = $('joystick-keys').value === 'both';
    releaseInput();
    canvas.focus({ preventScroll: true });
  });
  document.querySelectorAll('[data-key]').forEach(button => {
    const key = { code: button.dataset.key };
    button.addEventListener('pointerdown', event => {
      event.preventDefault();
      if (paused || failed || saving) return;
      button.setPointerCapture(event.pointerId);
      machine.keyboard.keyDown(key); if (joystickKeys) machine.joystick.keyDown(key);
    });
    const release = () => { machine.keyboard.keyUp(key); machine.joystick.keyUp(key); };
    button.addEventListener('pointerup', release);
    button.addEventListener('pointercancel', release);
    button.addEventListener('lostpointercapture', release);
  });

  function present() {
    pixels.set(machine.vdp.framebuffer);
    ctx.putImageData(image, 0, 0);
  }
  function updateDebug() {
    const cpu = machine.cpu.getState();
    $('debug').textContent = [
      `PC $${hex(cpu.pc, 4)}  SP $${hex(cpu.sp, 4)}  A $${hex(cpu.a)}  F ${Number(cpu.flags.S)}${Number(cpu.flags.Z)}…`,
      `BC $${hex(cpu.b << 8 | cpu.c, 4)}  DE $${hex(cpu.d << 8 | cpu.e, 4)}  HL $${hex(cpu.h << 8 | cpu.l, 4)}`,
      `IX $${hex(cpu.ix, 4)}  IY $${hex(cpu.iy, 4)}  IM ${cpu.imode}  IFF ${Number(cpu.iff1)}/${Number(cpu.iff2)}  HALT ${Number(cpu.halted)}`,
      `Slots $${hex(machine.memory.primary)}  Subslots $${hex(machine.memory.secondary)}  PPI C $${hex(machine.ppiC)}`,
      `Frames ${machine.totalFrames}  T-states ${machine.totalCycles}  IRQ ${machine.interruptCount}`,
      `VDP ${machine.vdp.mode}  Status $${hex(machine.vdp.status)}  R0–R7 ${Array.from(machine.vdp.registers, r => hex(r)).join(' ')}`,
      `AY writes ${machine.psg.writeCount}  R0–R15 ${Array.from(machine.psg.regs, r => hex(r)).join(' ')}`,
      `Zvuk ${sound ? 'ZAP' : 'VYP'}  ${machine.audio.getState?.().context || 'not-created'}  ${machine.audio.getState?.().backend || 'not-created'}`,
      `Keyboard ${Array.from({ length: 11 }, (_, row) => hex(machine.keyboard.readRow(row))).join(' ')}`,
      `Cartridge ${machine.memory.cartridge?.mapper || 'prázdno'}  Banks ${machine.memory.cartridge ? Array.from(machine.memory.cartridge.banks).join('/') : '—'}`
    ].join('\n');
  }
  // Hláška přes obrazovku: zvuk je zapnutý, ale prohlížeč ho ještě nepustil
  // (čeká na kliknutí). Nápovědu lidé nečtou, musí to být vidět na obrazu.
  const soundHint = $('sound-hint');
  function updateSoundHint() {
    const state = machine.audio.getState?.().context;
    const blocked = sound && !paused && !failed && !document.hidden
      && (!userGestured || (state && state !== 'running' && state !== 'closed' && state !== 'not-created'));
    if (soundHint && soundHint.hidden === blocked) soundHint.hidden = !blocked;
  }
  soundHint?.addEventListener('click', () => {
    wakeAudio();
    canvas.focus({ preventScroll: true });
  });
  function tick(now) {
    updateSoundHint();
    if (!paused && !failed && !saving && !document.hidden) {
      if (lastTs === null) lastTs = now - 20;
      frameAcc += Math.min(now - lastTs, 100);
      lastTs = now;
      let frames = 0;
      try {
        // Gamepad access can be unavailable or denied; keyboard remains usable.
        let pads = [];
        if (!help.open) {
          try { pads = Array.from(window.navigator?.getGamepads?.() || []); } catch { /* Unsupported host. */ }
        }
        const assigned = machine.joystick.pollGamepads(pads);
        const names = assigned.map((p, i) => p ? `P${i + 1}: ${p.id}` : '').filter(Boolean).join(' · ');
        if (names !== gamepadNames) {
          gamepadNames = names;
          $('gamepad-info').textContent = names || 'Gamepad připojíte stiskem tlačítka na ovladači.';
        }
        while (frameAcc >= 20 && frames < 3) { machine.runCpuFrame(); frameAcc -= 20; frames++; }
        if (frames === 3) frameAcc = 0;
        if (frames) present();
        if ($('debug-panel').classList.contains('visible') && machine.totalFrames - lastDebugFrame >= 5) {
          updateDebug(); lastDebugFrame = machine.totalFrames;
        }
      } catch (error) { failed = true; syncAudio(); updateDebug(); status(`CPU zastaveno: ${error.message}`, true); }
    }
    requestAnimationFrame(tick);
  }

  // Adapted from SORD: align scanlines to physical pixels, including browser zoom.
  const scan = $('scanlines'), scanCtx = scan.getContext('2d');
  function fit() {
    const dpr = window.devicePixelRatio || 1;
    const full = document.fullscreenElement === stage;
    const narrow = window.matchMedia('(max-width: 1220px)').matches;
    const available = full ? innerWidth : narrow ? Math.max(1, stage.clientWidth - 28) : 768;
    const maxHeight = full ? innerHeight : Infinity;
    const k = Math.max(1, Math.floor(Math.min(available * dpr / 256, maxHeight * dpr / 192)));
    tube.style.width = `${256 * k / dpr}px`;
    tube.style.height = `${192 * k / dpr}px`;
    scan.height = 192 * k;
    scanCtx.clearRect(0, 0, 1, scan.height);
    if (k >= 2) {
      scanCtx.fillStyle = 'rgba(0,0,0,.5)';
      for (let y = k - Math.floor(k / 2); y < scan.height; y += k) scanCtx.fillRect(0, y, 1, Math.floor(k / 2));
    }
  }
  function watchDpr() {
    matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`).addEventListener('change', () => { fit(); watchDpr(); }, { once: true });
  }
  const observer = new ResizeObserver(fit);
  observer.observe(stage);
  window.addEventListener('resize', fit);
  document.addEventListener('fullscreenchange', fit);
  watchDpr(); fit();
  function applyScanlines(value) {
    crt.classList.toggle('no-scanlines', !value);
    $('btn-scanlines').classList.toggle('on', value);
    $('btn-scanlines').setAttribute('aria-pressed', String(value));
  }
  $('btn-scanlines').addEventListener('click', () => {
    const value = crt.classList.contains('no-scanlines');
    applyScanlines(value); writePref(scanKey, value ? '1' : '0');
  });
  applyScanlines(readPref(scanKey) !== '0');

  async function boot() {
    let warning = '';
    try {
      const saved = readPref(storageKey);
      if (saved) {
        if (saved.length > 6 * 1024 * 1024) throw new Error('Uložená cartridge přesahuje limit úložiště.');
        const cart = JSON.parse(saved);
        if (typeof cart.name !== 'string' || typeof cart.rom !== 'string') throw new Error('Uložená cartridge je neplatná.');
        machine.memory.loadCartridge(decode(cart.rom), cart.name, cart.mapper || 'Auto');
      }
    } catch { clearPref(storageKey); warning = ' · poškozená uložená cartridge odstraněna'; }
    updateCartridge();
    restart(`C-BIOS · ${machine.memory.cartridge ? 'startuje cartridge' : 'vložte cartridge nebo spusťte diagnostiku'}${warning}`);
    requestAnimationFrame(tick);
    const params = Array.from(new URLSearchParams(location.search));
    const param = key => params.find(([k]) => k.toUpperCase() === key);
    const fileName = (key, value) => {
      let name = value;
      if (!name || name.length > 200 || name.includes('..') || /[\\/\x00-\x1F]/.test(name)) throw new Error(`${key} musí být jen název souboru.`);
      if (!/\.[^.]+$/.test(name)) name += '.rom';
      if (!/\.(rom|bin)$/i.test(name)) throw new Error(`${key} vyžaduje soubor .rom nebo .bin.`);
      return name;
    };
    // Vlastní (nešířitelné) obrazy leží v private/, která není v gitu ani v balíčku.
    const fetchFirst = async (...urls) => {
      let response;
      for (const url of urls) { response = await fetch(url); if (response.ok) return response; }
      return response;
    };
    const bios = param('BIOS'), cart = param('CART');
    if (bios) {
      const token = ++pendingLoad;
      try {
        const name = fileName('BIOS', bios[1]);
        const response = await fetch(`private/bios/${encodeURIComponent(name)}`);
        if (!response.ok) throw new Error(`BIOS private/bios/${name} nenalezen (${response.status}).`);
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.length !== 0x8000) throw new Error('BIOS MSX1 musí mít přesně 32 KiB.');
        if (token === pendingLoad) { machine.memory.loadBios(bytes, name); restart(`${name} · BIOS nahrán`); }
      } catch (error) { if (token === pendingLoad) status(error.message, true); }
    }
    if (!cart) return;
    const token = ++pendingLoad;
    try {
      const name = fileName('CART', cart[1]);
      const response = await fetchFirst(`carts/${encodeURIComponent(name)}`, `private/carts/${encodeURIComponent(name)}`);
      if (!response.ok) throw new Error(`Stažení cartridge selhalo (${response.status}).`);
      const declaredSize = Number(response.headers.get('content-length'));
      if (declaredSize > MsxCartridge.MAX_SIZE) throw new Error('Cartridge je větší než 4 MiB.');
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (token === pendingLoad) insert(bytes, name, $('mapper').value);
    } catch (error) { if (token === pendingLoad) status(error.message, true); }
  }
  // Exposed for diagnostics and browser integration checks, not required by UI.
  window.msx = Object.freeze({ machine, get paused() { return paused; } });
  boot();
})();
