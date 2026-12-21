<script lang="ts">
  import { asset } from '$app/paths';
  import { onMount } from 'svelte';
  import TripMap from '../lib/TripMap.svelte';
  import { downloadMap, hasMap } from '../lib/offline';
  import { storage, type SavedData } from '../lib/storage';
  import {
    drivingRoute, locate, routeMetrics, title,
    type Direction, type Point, type Route, type Trip
  } from '../lib/trips';

  const directions: Direction[] = ['outbound', 'return'];
  const dateFormat = new Intl.DateTimeFormat('it', { day: 'numeric', month: 'short', year: 'numeric' });
  type InstallPrompt = Event & {
    prompt(): Promise<{ outcome: 'accepted' | 'dismissed' }>;
  };
  let data = $state<SavedData>({ trips: [], entries: [], session: null });
  let selected = $state('');
  let trip = $derived(data.trips.find((item) => item.id === (data.session?.tripId ?? selected)));
  let direction = $state<Direction>('outbound');
  let route = $derived(trip?.routes[data.session?.direction ?? direction]);
  let lastNote = $derived(trip && data.entries.find((item) =>
    item.tripId === trip?.id && item.title === title(trip, direction) && item.note));
  let metrics = $derived(route ? routeMetrics(route.line) : undefined);
  let next = $derived(route?.milestones.find((item) => item.fraction > (data.session?.progress ?? 0)));
  let percentage = $derived(Math.floor((data.session?.progress ?? 0) * 100));
  let panel = $state<'trips' | 'new' | 'milestones' | 'diary' | 'finish' | 'install' | null>(null);
  let ready = $state(false);
  let installed = $state(true);
  let online = $state(true);
  let installPrompt: InstallPrompt | undefined;
  let ios = $state(false);
  let paused = $state(false);
  let breathingIn = $state(true);
  let position = $state<Point | null>(null);
  let following = $state(false);
  let tracking = $state('In attesa della posizione');
  let message = $state('');
  let busy = $state(false);
  let downloading = $state('');
  let installedMap = $state(false);
  let camera = $state(1);
  let mapFallback = $state(false);
  let watch: number | undefined;
  let positionTimer: ReturnType<typeof setTimeout>;
  let writes = Promise.resolve();
  let lastSavedProgress = 0;

  let startName = $state('');
  let endName = $state('');
  let start = $state<Point>();
  let end = $state<Point>();
  let via = $state<Point>();
  let editingRoute = $state(false);
  let preview = $state<Route>();
  let picking = $state<'start' | 'end' | 'via' | 'milestone' | 'position' | null>(null);
  let milestoneName = $state('');
  let milestonePoint = $state<Point>();
  let rating = $state<number | null>(null);
  let note = $state('');
  let diaryTrip = $state('');
  let mapLine = $derived(panel === 'new' || editingRoute ? (preview?.line ?? []) : (route?.line ?? []));
  let mapMarkers = $derived.by(() => {
    if (panel === 'new' || editingRoute) {
      return [
        start && { point: start, label: startName || 'Partenza' },
        end && { point: end, label: endName || 'Arrivo' },
        via && { point: via, label: 'Passaggio' }
      ].filter((item) => item !== undefined);
    }
    if (!route || !trip) return [];
    const reverse = (data.session?.direction ?? direction) === 'return';
    const markers = [{ point: route.line[0], label: reverse ? trip.end : trip.start },
      { point: route.line[route.line.length - 1], label: reverse ? trip.start : trip.end },
      ...route.milestones.map((item) => ({ point: item.point, label: item.name, done: !!data.session && item.fraction <= data.session.progress }))];
    if (milestonePoint) markers.push({ point: milestonePoint, label: milestoneName || 'Nuova tappa' });
    return markers;
  });

  onMount(() => {
    let active = true;
    const standalone = matchMedia('(display-mode: standalone)');
    const updateInstallState = () => {
      installed = standalone.matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
    };
    const onPrompt = (event: Event) => {
      event.preventDefault();
      installPrompt = event as InstallPrompt;
    };
    const onInstalled = () => {
      installed = true;
      installPrompt = undefined;
      if (panel === 'install') openPanel(null);
    };
    ios = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
      (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
    updateInstallState();
    standalone.addEventListener('change', updateInstallState);
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    storage.read().then((saved) => {
      if (!active) return;
      data = saved;
      ready = true;
      const current = saved.trips.find((item) => item.id === saved.session?.tripId) ??
        [...saved.trips].sort((a, b) => b.usedAt - a.usedAt)[0];
      if (current) chooseTrip(current);
      if (saved.session && current?.id === saved.session.tripId) {
        lastSavedProgress = saved.session.progress;
        if (saved.session.manualPoint) {
          position = saved.session.manualPoint;
          tracking = 'Posizione impostata a mano';
        }
        panel = null;
        following = true;
        if (!saved.session.manualPoint) watchPosition();
      }
    }).catch(() => message = 'Lo spazio locale non è disponibile. Riapri Tappa per riprovare.');
    return () => {
      active = false;
      stopPosition();
      standalone.removeEventListener('change', updateInstallState);
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  });

  async function installApp() {
    if (!installPrompt) {
      openPanel('install');
      return;
    }
    const prompt = installPrompt;
    installPrompt = undefined;
    try {
      const { outcome } = await prompt.prompt();
      if (outcome === 'accepted') installed = true;
    } catch {
      openPanel('install');
    }
  }

  $effect(() => {
    installedMap = false;
    const offline = trip?.offline;
    let current = true;
    if (offline) void hasMap(offline.urls).then((ok) => {
      if (current) installedMap = ok;
    }).catch(() => {});
    return () => { current = false; };
  });

  $effect(() => {
    if (!paused) return;
    let timer: ReturnType<typeof setTimeout>;
    function phase(inhale: boolean) {
      breathingIn = inhale;
      timer = setTimeout(() => phase(!inhale), inhale ? 4000 : 6000);
    }
    phase(true);
    return () => clearTimeout(timer);
  });

  function persist() {
    const snapshot = $state.snapshot(data);
    const write = writes.then(() => storage.write(snapshot));
    writes = write.catch(() => { message = 'Salvataggio in sospeso. Riprova tra poco.'; });
    return write;
  }

  function chooseTrip(item: Trip) {
    selected = item.id;
    direction = data.session?.direction ?? item.direction;
    camera++;
  }

  function openPanel(value: typeof panel) {
    picking = null;
    milestonePoint = undefined;
    panel = value;
  }

  function directionChange(value: Direction) {
    direction = value;
    camera++;
  }

  function makeTrip() {
    start = end = via = undefined;
    startName = endName = '';
    preview = undefined;
    editingRoute = false;
    openPanel('new');
  }

  function editVia() {
    if (!trip || !route) return;
    const reverse = direction === 'return';
    startName = reverse ? trip.end : trip.start;
    endName = reverse ? trip.start : trip.end;
    start = route.line[0];
    end = route.line[route.line.length - 1];
    via = route.via;
    preview = route;
    editingRoute = true;
    openPanel('new');
  }

  function selectPoint(target: typeof picking) {
    picking = target;
    panel = null;
    message = '';
    if (target === 'position') {
      following = false;
      camera++;
    }
  }

  function onPick(point: Point) {
    if (!picking) return;
    if (picking === 'position') {
      if (!data.session || !metrics) return;
      const match = locate(metrics, point);
      if (match.distance > 1800) {
        message = 'Tocca più vicino alla linea del tragitto.';
        return;
      }
      const fraction = match.fraction >= 0.999 ? 1 : match.fraction;
      data.session.progress = fraction;
      data.session.manualPoint = match.point;
      lastSavedProgress = fraction;
      position = match.point;
      tracking = 'Posizione impostata a mano';
      stopPosition();
      following = true;
      void persist().catch(() => {});
    } else if (picking === 'milestone') {
      if (!metrics || locate(metrics, point).distance > 1200) {
        message = 'Scegli un punto vicino alla linea del tragitto.';
        return;
      }
      milestonePoint = point;
      panel = 'milestones';
    } else {
      if (picking === 'start') start = point;
      if (picking === 'end') end = point;
      if (picking === 'via') via = point;
      preview = undefined;
      panel = 'new';
    }
    picking = null;
  }

  async function previewRoute() {
    if (!start || !end || busy) return;
    busy = true;
    message = '';
    try {
      preview = await drivingRoute(via ? [start, via, end] : [start, end]);
      camera++;
    } catch {
      message = 'Il percorso non è disponibile. Controlla la rete e i punti sulla mappa.';
    } finally {
      busy = false;
    }
  }

  async function saveTrip() {
    if (!preview || !start || !end || !startName.trim() || !endName.trim() || busy) return;
    const first = $state.snapshot(preview);
    const old = editingRoute ? trip : undefined;
    const chosenDirection = direction;
    const previousTrips = $state.snapshot(data.trips);
    busy = true;
    message = '';
    let updated: Trip;
    try {
      if (old) {
        const newMetrics = routeMetrics(first.line);
        first.milestones = old.routes[direction].milestones.flatMap((item) => {
          const match = locate(newMetrics, item.point);
          return match.distance < 1200 ? [{ ...item, fraction: match.fraction }] : [];
        }).sort((a, b) => a.fraction - b.fraction);
        updated = { ...$state.snapshot(old), routes: { ...$state.snapshot(old.routes), [direction]: first }, offline: undefined };
        data.trips = data.trips.map((item) => item.id === updated.id ? updated : item);
      } else {
        const back = await drivingRoute(via ? [end, via, start] : [end, start]);
        updated = {
          id: crypto.randomUUID(), start: startName.trim(), end: endName.trim(),
          routes: { outbound: first, return: back }, direction: 'outbound', usedAt: Date.now()
        };
        data.trips = [...data.trips, updated];
      }
      await persist();
      chooseTrip(updated);
      if (old) direction = chosenDirection;
      editingRoute = false;
      openPanel('trips');
    } catch {
      data.trips = previousTrips;
      message = 'Salvataggio in sospeso. Controlla la rete e riprova.';
      return;
    } finally {
      busy = false;
    }
    void saveMap(updated);
  }

  async function saveMap(item: Trip) {
    if (downloading) return;
    downloading = 'Preparazione della mappa…';
    message = '';
    try {
      void navigator.storage?.persist?.().catch(() => {});
      const offline = await downloadMap(directions.map((key) => item.routes[key].line),
        (done, total) => downloading = `Scarico la mappa · ${done} / ${total}`);
      const current = data.trips.find((candidate) => candidate.id === item.id);
      if (!current) return;
      current.offline = offline;
      await persist();
    } catch {
      message = 'La mappa offline è da completare. Puoi riprendere il download.';
    } finally {
      downloading = '';
    }
  }

  function addMilestone() {
    if (!route || !metrics || !milestonePoint || !milestoneName.trim()) return;
    const match = locate(metrics, milestonePoint);
    route.milestones = [...route.milestones, {
      name: milestoneName.trim(), point: milestonePoint, fraction: match.fraction
    }].sort((a, b) => a.fraction - b.fraction);
    milestonePoint = undefined;
    milestoneName = '';
    void persist().catch(() => {});
  }

  function startTrip() {
    if (!trip || data.session) return;
    trip.direction = direction;
    trip.usedAt = Date.now();
    data.session = { tripId: trip.id, direction, progress: 0, started: Date.now() };
    lastSavedProgress = 0;
    openPanel(null);
    following = true;
    tracking = 'In attesa della posizione';
    void persist().catch(() => {});
    watchPosition();
  }

  function stopPosition() {
    if (watch !== undefined) navigator.geolocation.clearWatch(watch);
    watch = undefined;
    clearTimeout(positionTimer);
  }

  function resumeGps() {
    if (!data.session) return;
    delete data.session.manualPoint;
    tracking = 'In attesa della posizione';
    void persist().catch(() => {});
    watchPosition();
  }

  function watchPosition() {
    stopPosition();
    if (!navigator.geolocation) {
      tracking = 'Posizione non disponibile';
      return;
    }
    watch = navigator.geolocation.watchPosition(({ coords, timestamp }) => {
      if (!data.session || !metrics || Date.now() - timestamp > 20000 || coords.accuracy > 150) return;
      if (picking === 'position') return;
      const fix: Point = [coords.longitude, coords.latitude];
      const match = locate(metrics, fix, data.session.progress);
      position = fix;
      clearTimeout(positionTimer);
      positionTimer = setTimeout(() => tracking = 'Ultima posizione disponibile', 30000);
      if (match.distance > Math.max(75, coords.accuracy)) {
        tracking = 'Fuori dal tragitto';
        return;
      }
      tracking = 'Sul tragitto';
      const fraction = Math.min(1, match.fraction >= 0.999 ? 1 : match.fraction);
      if (fraction > data.session.progress) {
        data.session.progress = fraction;
      }
      const progress = data.session.progress;
      if (Math.floor(progress * 100) > Math.floor(lastSavedProgress * 100) ||
        progress - lastSavedProgress >= 0.001) {
        lastSavedProgress = progress;
        void persist().catch(() => {});
      }
    }, ({ code }) => {
      if (!data.session?.manualPoint) {
        tracking = code === 1 ? 'Posizione non condivisa' : 'Ultima posizione disponibile';
      }
    }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 });
  }

  function finish() {
    rating = null;
    note = '';
    openPanel('finish');
  }

  async function finishTrip(save: boolean) {
    if (!trip || !data.session || busy) return;
    busy = true;
    const previous = $state.snapshot(data);
    try {
      if (save) data.entries = [{
        id: crypto.randomUUID(), tripId: trip.id, title: title(trip, data.session.direction),
        date: Date.now(), rating, note: note.trim()
      }, ...data.entries];
      data.session = null;
      stopPosition();
      await persist();
      position = null;
      following = false;
      openPanel('trips');
      camera++;
    } catch {
      data = previous;
      if (!data.session?.manualPoint) watchPosition();
    } finally {
      busy = false;
    }
  }

  function exportBackup() {
    const { trips, entries } = $state.snapshot(data);
    const payload = {
      version: 1, entries,
      trips: trips.map(({ offline, ...item }) => item)
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'tappa-backup.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function restoreBackup(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file || busy) return;
    busy = true;
    try {
      const { parseBackup } = await import('../lib/backup');
      const backup = parseBackup(JSON.parse(await file.text()));
      const trips = new Map(data.trips.map((item) => [item.id, $state.snapshot(item)]));
      const entries = new Map(data.entries.map((item) => [item.id, $state.snapshot(item)]));
      for (const item of backup.trips) if (!trips.has(item.id)) trips.set(item.id, item);
      for (const entry of backup.entries) if (!entries.has(entry.id)) entries.set(entry.id, entry);
      data.trips = [...trips.values()];
      data.entries = [...entries.values()].sort((a, b) => b.date - a.date);
      await persist();
      if (!selected && data.trips.length) {
        chooseTrip([...data.trips].sort((a, b) => b.usedAt - a.usedAt)[0]);
      }
      message = 'Backup importato.';
    } catch {
      message = 'Backup non importato. Controlla il file e riprova.';
    } finally {
      busy = false;
    }
  }
</script>

<svelte:window bind:online />

<svelte:head>
  <title>Tappa</title>
  <meta name="description" content="I tuoi tragitti, una tappa alla volta." />
  <meta name="theme-color" content="#f8f6ef" />
  <link rel="manifest" href={asset('manifest.webmanifest')} />
  <link rel="icon" href={asset('icon-192.png')} />
  <link rel="apple-touch-icon" href={asset('icon-192.png')} />
</svelte:head>

<main>
  <header class="top">
    <div class="brand"><span class="brand-mark" aria-hidden="true">⌁</span><h1>Tappa</h1></div>
    <div class="top-actions">
      {#if !installed}<button onclick={installApp}>Installa</button>{/if}
      <button onclick={() => paused = true}>Pausa</button>
    </div>
  </header>

  <section class="map-area" aria-label="Viaggio">
    <TripMap line={mapLine} markers={mapMarkers} {position}
      follow={following && !!data.session} cameraKey={camera}
      offlineZoom={!online && installedMap ? trip?.offline?.zoom : undefined}
      picking={!!picking} onpick={onPick} onmove={() => following = false}
      onfallback={() => mapFallback = true} />

    {#if data.session && trip}
      <div class="progress-card">
        <div class="progress-heading"><strong>{title(trip, data.session.direction)}</strong><strong class="percent">{percentage}%</strong></div>
        <progress value={percentage} max="100" aria-label="Avanzamento del viaggio"></progress>
        <div class="progress-foot"><span>{next ? `Prossima tappa · ${next.name}` : percentage === 100 ? 'Arrivo raggiunto' : 'Verso l’arrivo'}</span><span>{tracking}</span></div>
      </div>
      {#if !panel && !picking}
        <div class="map-actions">
          {#if position}<button onclick={() => following = true}>Ricentra</button>{/if}
          <button onclick={() => selectPoint('position')}>Imposta posizione</button>
          {#if data.session.manualPoint}<button onclick={resumeGps}>Riattiva GPS</button>{/if}
        </div>
      {/if}
    {:else if picking}
      <div class="pick-banner">
        <strong>{picking === 'start' ? 'Scegli la partenza' : picking === 'end' ? 'Scegli l’arrivo' : picking === 'via' ? 'Scegli il passaggio' : 'Scegli una tappa'}</strong>
        <span>Tocca un punto sulla mappa</span>
        <button onclick={() => openPanel(picking === 'milestone' ? 'milestones' : 'new')}>Annulla</button>
      </div>
    {/if}
    {#if mapFallback && !panel && !picking && !data.session}
      <div class="map-status">Mappa di sfondo non disponibile</div>
    {/if}
    {#if picking === 'position'}
      <div class="position-pick">
        <div role="status">{message || 'Tocca il punto del tragitto in cui ti trovi'}</div>
        <button onclick={() => { openPanel(null); following = true; }}>Annulla</button>
      </div>
    {:else if picking && message}<div class="map-status" role="status">{message}</div>{/if}

    {#if ready && !panel && !picking && !data.session}
      <div class="quick-start">
        {#if trip}
          <button class="quick-trip" onclick={() => openPanel('trips')} aria-label={`Scegli tragitto o direzione. ${title(trip, direction)}`}>
            <strong>{title(trip, direction)}</strong>
            <span aria-hidden="true">⌄</span>
          </button>
          <button class="primary" onclick={startTrip}>Avvia</button>
        {:else}
          <button class="primary" onclick={makeTrip}>＋ Nuovo tragitto</button>
        {/if}
      </div>
    {/if}

    {#if panel}
      <section class="sheet" aria-label={panel === 'diary' ? 'Diario' : 'Comandi viaggio'}>
        <div class="sheet-inner">
          <div class="sheet-title">
            <h2>{panel === 'trips' ? 'I tuoi tragitti' : panel === 'new' ? (editingRoute ? 'Modifica percorso' : 'Nuovo tragitto') : panel === 'milestones' ? 'Tappe' : panel === 'diary' ? 'Diario di bordo' : panel === 'install' ? 'Installa Tappa' : 'Com’è andata?'}</h2>
            <button class="close" aria-label="Chiudi pannello" disabled={busy} onclick={() => {
              if (panel === 'new') editingRoute = false;
              openPanel(null);
              camera++;
            }}>×</button>
          </div>
          {#if message}<p class="notice" role="status">{message}</p>{/if}
          {#if downloading}<p class="notice" role="status">{downloading}</p>{/if}

          {#if panel === 'trips'}
            {#if data.trips.length}
              <label class="field">Tragitto
                <select value={selected} onchange={(event) => {
                  const item = data.trips.find((candidate) => candidate.id === event.currentTarget.value);
                  if (item) chooseTrip(item);
                }}>
                  {#each [...data.trips].sort((a, b) => b.usedAt - a.usedAt) as item (item.id)}
                    <option value={item.id}>{item.start} ↔ {item.end}</option>
                  {/each}
                </select>
              </label>
              {#if trip}
                <div class="segmented" role="group" aria-label="Direzione">
                  {#each directions as value (value)}
                    <button class={{ chosen: direction === value }} aria-pressed={direction === value} onclick={() => directionChange(value)}>
                      {title(trip, value)}
                    </button>
                  {/each}
                </div>
                <div class="row trip-options">
                  <button disabled={!!downloading} onclick={editVia}>Modifica percorso</button>
                  <button onclick={() => openPanel('milestones')}>Tappe</button>
                  {#if installedMap}<span class="offline">Disponibile offline</span>
                  {:else if !downloading}<button onclick={() => trip && saveMap(trip)}>Scarica mappa</button>{/if}
                </div>
                {#if lastNote}<details class="last-note"><summary>Ultima nota in questa direzione</summary><p>{lastNote.note}</p></details>{/if}
                <button class="primary wide" onclick={startTrip}>Avvia viaggio</button>
              {/if}
            {:else}
              <p>{ready ? 'Scegli partenza e arrivo per salvare il tuo primo tragitto.' : 'Caricamento dei tragitti…'}</p>
            {/if}
            <button class={trip ? 'wide' : 'primary wide'} disabled={!ready || !!downloading} onclick={makeTrip}>＋ Nuovo tragitto</button>
          {:else if panel === 'new'}
            <div class="fields">
              <label class="field">Partenza<input placeholder="Es. L’Aquila" bind:value={startName} maxlength="50" disabled={editingRoute || busy} /></label>
              {#if !editingRoute}<button disabled={busy} onclick={() => selectPoint('start')}>{start ? '✓ Partenza sulla mappa' : 'Scegli partenza sulla mappa'}</button>{/if}
              <label class="field">Arrivo<input placeholder="Es. Roma" bind:value={endName} maxlength="50" disabled={editingRoute || busy} /></label>
              {#if !editingRoute}<button disabled={busy} onclick={() => selectPoint('end')}>{end ? '✓ Arrivo sulla mappa' : 'Scegli arrivo sulla mappa'}</button>{/if}
            </div>
            <div class="row">
              <button disabled={busy} onclick={() => selectPoint('via')}>{via ? '✓ Modifica passaggio' : 'Aggiungi passaggio'}</button>
              {#if via}<button disabled={busy} onclick={() => { via = undefined; preview = undefined; }}>Rimuovi passaggio</button>{/if}
            </div>
            {#if preview}
              <button class="primary wide" disabled={busy || !startName.trim() || !endName.trim()} onclick={saveTrip}>Salva tragitto e mappa offline</button>
            {:else}
              <button class="primary wide" disabled={busy || !start || !end} onclick={previewRoute}>{busy ? 'Calcolo del percorso…' : 'Mostra il percorso'}</button>
            {/if}
          {:else if panel === 'milestones' && route}
            {#if route.milestones.length}
              <ul class="items">
                {#each route.milestones as item, index (item)}
                  <li><span>{item.name}</span><button aria-label={`Rimuovi ${item.name}`} onclick={() => {
                    if (route) route.milestones = route.milestones.filter((_, i) => i !== index);
                    void persist().catch(() => {});
                  }}>Rimuovi</button></li>
                {/each}
              </ul>
            {:else}<p>Scegli sulla mappa i riferimenti che vuoi ritrovare in viaggio.</p>{/if}
            <label class="field">Nome della tappa<input bind:value={milestoneName} placeholder="Es. Carsoli" maxlength="50" /></label>
            <div class="row">
              <button onclick={() => selectPoint('milestone')}>{milestonePoint ? '✓ Punto scelto' : 'Scegli sulla mappa'}</button>
              <button class="primary" disabled={!milestoneName.trim() || !milestonePoint} onclick={addMilestone}>Aggiungi tappa</button>
            </div>
          {:else if panel === 'finish'}
            <div class="rating" role="group" aria-label="Voto da 1 a 10">
              {#each Array.from({ length: 10 }, (_, index) => index + 1) as value (value)}
                <button class={{ chosen: rating === value }} aria-pressed={rating === value} onclick={() => rating = rating === value ? null : value}>{value}</button>
              {/each}
            </div>
            <label class="field">Nota<textarea rows="2" maxlength="300" bind:value={note} placeholder="Un pensiero da ritrovare la prossima volta"></textarea></label>
            <button class="primary wide" disabled={busy} onclick={() => finishTrip(true)}>Salva nel diario</button>
            <button class="wide" disabled={busy} onclick={() => finishTrip(false)}>Termina senza salvare</button>
          {:else if panel === 'install'}
            {#if ios}
              <p>Apri il menu <strong>Condividi</strong> del browser, tocca <strong>Aggiungi alla schermata Home</strong> e conferma.</p>
            {:else}
              <p>Nel menu del browser cerca <strong>Installa app</strong> o <strong>Aggiungi alla schermata Home</strong>.</p>
            {/if}
          {:else if panel === 'diary'}
            <label class="field">Tragitto
              <select bind:value={diaryTrip}>
                <option value="">Tutti i tragitti</option>
                {#each data.trips as item (item.id)}<option value={item.id}>{item.start} ↔ {item.end}</option>{/each}
              </select>
            </label>
            {#each data.entries.filter((item) => !diaryTrip || item.tripId === diaryTrip) as item (item.id)}
              <article class="entry">
                <div><strong>{item.title}</strong><time datetime={new Date(item.date).toISOString()}>{dateFormat.format(item.date)}</time></div>
                {#if item.rating}<span class="score">{item.rating}/10</span>{/if}
                {#if item.note}<p>{item.note}</p>{/if}
              </article>
            {:else}<p>Qui ritroverai i viaggi che hai salvato.</p>{/each}
            <div class="row">
              <button disabled={busy} onclick={exportBackup}>Esporta backup</button>
              <label class="file-button">Importa backup<input type="file" accept=".json,application/json" disabled={busy} onchange={restoreBackup} /></label>
            </div>
          {/if}
        </div>
      </section>
    {/if}
  </section>

  <nav aria-label="Navigazione">
    {#if data.session}
      <button onclick={() => { openPanel(null); following = true; }}>Viaggio</button>
      <button onclick={() => openPanel('diary')}>Diario</button>
      <button onclick={finish}>Concludi</button>
    {:else}
      <button class={{ chosen: panel === 'trips' }} onclick={() => { editingRoute = false; openPanel('trips'); camera++; }}>Tragitti</button>
      <button class={{ chosen: panel === 'diary' }} onclick={() => { editingRoute = false; openPanel('diary'); }}>Diario</button>
    {/if}
  </nav>
</main>

{#if paused}
  <div class="pause-screen" role="dialog" aria-modal="true" aria-label="Pausa">
    <button class="close" aria-label="Chiudi pausa" onclick={() => paused = false}>×</button>
    <div class="breathing">
      <div class={['breath-circle', { 'breathing-in': breathingIn }]}></div>
      <h2>{breathingIn ? 'Inspira' : 'Espira'}</h2>
      <button onclick={() => paused = false}>Torna alla mappa</button>
    </div>
  </div>
{/if}

<style>
  :global(*) { box-sizing: border-box; }
  :global(body) { margin: 0; color: #233a32; background: #f8f6ef; font: 16px/1.45 system-ui, sans-serif; }
  main { display: grid; grid-template-rows: auto minmax(0, 1fr) auto; height: 100dvh; min-height: 340px; }
  h1, h2, p { margin: 0; }
  h1 { font-size: 1.65rem; letter-spacing: -.055em; }
  h2 { font-size: 1.22rem; letter-spacing: -.025em; }
  button, select, input, textarea, .file-button { font: inherit; color: inherit; }
  button, .file-button { min-height: 44px; cursor: pointer; border: 0; border-radius: .8rem; background: #e8ede1; padding: .55rem .85rem; font-weight: 600; }
  button:disabled, .file-button:has(:disabled) { opacity: .46; cursor: default; }
  button:focus-visible, select:focus-visible, input:focus-visible, textarea:focus-visible, .file-button:focus-within { outline: 2px solid #477361; outline-offset: 3px; }
  .top, nav { display: flex; align-items: center; justify-content: space-between; gap: .75rem; background: #f8f6ef; padding: .55rem clamp(.8rem, 3vw, 2rem); }
  .top { padding-top: max(.55rem, env(safe-area-inset-top)); }
  .top-actions { display: flex; gap: .4rem; }
  .brand { display: flex; align-items: center; gap: .55rem; }
  .brand-mark { width: 36px; aspect-ratio: 1; background: #dce8d7; color: #37594c; border-radius: .85rem; display: grid; place-items: center; font-size: 1.7rem; }
  nav { padding-bottom: max(.55rem, env(safe-area-inset-bottom)); justify-content: center; }
  nav button { flex: 1; max-width: 13rem; background: transparent; }
  .chosen, nav .chosen { background: #d6e5d7; color: #243f34; }
  .map-area { isolation: isolate; position: relative; overflow: hidden; background: #e8ede1; }
  .progress-card, .pick-banner, .map-status { position: absolute; top: .7rem; left: .7rem; width: min(calc(100% - 4.65rem), 32rem); background: #fffdf6; border-radius: 1rem; padding: .75rem .85rem; box-shadow: 0 3px 14px #233a3221; }
  .progress-heading, .progress-foot { display: flex; justify-content: space-between; align-items: baseline; gap: .4rem; }
  .progress-heading { font-size: .96rem; }
  .percent { font-variant-numeric: tabular-nums; white-space: nowrap; }
  progress { appearance: none; display: block; width: 100%; height: 8px; border: 0; border-radius: 1rem; margin: .45rem 0; background: #e0e9df; color: #527963; overflow: hidden; }
  progress::-webkit-progress-bar { background: #e0e9df; }
  progress::-webkit-progress-value { background: #527963; }
  progress::-moz-progress-bar { background: #527963; }
  .progress-foot { font-size: .72rem; color: #476254; }
  .pick-banner { display: grid; gap: .3rem; }
  .pick-banner button { justify-self: start; }
  .map-status { top: auto; bottom: 1.5rem; }
  .map-actions { position: absolute; right: .65rem; left: .65rem; bottom: 2.15rem; display: flex; gap: .35rem; justify-content: flex-end; flex-wrap: wrap; }
  .map-actions button { background: #fffdf6; box-shadow: 0 2px 8px #233a3221; font-size: .88rem; }
  .quick-start, .position-pick { position: absolute; bottom: 1.85rem; left: .65rem; width: min(calc(100% - 1.3rem), 31rem); display: flex; gap: .35rem; padding: .35rem; align-items: center; border-radius: 1rem; background: #fffdf6; box-shadow: 0 3px 14px #233a3221; }
  .quick-start > :only-child { flex: 1; }
  .quick-trip { flex: 1; min-width: 0; display: flex; align-items: center; justify-content: space-between; gap: .4rem; background: transparent; text-align: left; }
  .quick-trip strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .position-pick { justify-content: space-between; padding-left: .75rem; font-size: .9rem; }
  .sheet { position: absolute; bottom: 1.55rem; left: .65rem; width: min(calc(100% - 1.3rem), 31rem); max-height: min(62%, 35rem); overflow: auto; overscroll-behavior: contain; background: #fffdf6; border: 1px solid #e6e9df; border-radius: 1.15rem; box-shadow: 0 5px 25px #233a3225; }
  .sheet-inner { display: grid; gap: .65rem; padding: .75rem .85rem; }
  .sheet-title, .row, .items li { display: flex; gap: .5rem; align-items: center; flex-wrap: wrap; }
  .sheet-title, .items li { justify-content: space-between; }
  .close { font-size: 1.5rem; min-width: 44px; padding: 0; }
  .field { display: grid; gap: .25rem; font-size: .82rem; font-weight: 600; }
  .fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .5rem; align-items: end; }
  input, textarea, select { width: 100%; min-height: 44px; background: #f8f8ef; border: 1px solid #ced8cc; border-radius: .65rem; padding: .5rem .65rem; font-size: 1rem; font-weight: 400; }
  textarea { resize: vertical; }
  .segmented, .rating { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .35rem; }
  .rating { grid-template-columns: repeat(5, minmax(0, 1fr)); }
  .primary { background: #315d4c; color: #fffdf6; }
  .wide { width: 100%; }
  .offline, .notice, time { font-size: .8rem; color: #486454; }
  .notice { padding: .4rem .55rem; background: #edf1e8; border-radius: .5rem; }
  .items { list-style: none; padding: 0; margin: 0; display: grid; gap: .35rem; }
  .entry { display: grid; grid-template-columns: 1fr auto; gap: .4rem; border-bottom: 1px solid #e2e8de; padding: .25rem 0 .65rem; }
  .entry time { display: block; }
  .entry p { grid-column: 1 / -1; white-space: pre-wrap; overflow-wrap: anywhere; }
  .score { font-weight: 650; }
  .last-note { color: #486454; font-size: .85rem; }
  .last-note summary { cursor: pointer; }
  .last-note p { margin-top: .35rem; overflow-wrap: anywhere; }
  .file-button { position: relative; }
  .file-button input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
  .pause-screen { position: fixed; inset: 0; z-index: 3; background: #f8f6ef; display: grid; place-items: center; }
  .pause-screen > button { position: absolute; top: max(1rem, env(safe-area-inset-top)); right: 1rem; }
  .breathing { display: grid; place-items: center; gap: 1.25rem; }
  .breath-circle { width: clamp(8rem, 45vw, 13rem); aspect-ratio: 1; border-radius: 50%; background: #bed4bd; transform: scale(.64); transition: transform 6s ease-in-out; }
  .breath-circle.breathing-in { transform: scale(1); transition-duration: 4s; }
  @media (prefers-reduced-motion: reduce) { .breath-circle { transition: none; } }
  @media (min-width: 720px) { .sheet { left: 1rem; bottom: 1rem; max-height: min(74%, 35rem); } .sheet-inner { padding: 1rem; } }
</style>
