<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import type { GeoJSONSource, Map as LibreMap, StyleSpecification } from 'maplibre-gl';
  import type { FeatureCollection } from 'geojson';
  import { MAP_CACHE, MAP_STYLE } from './offline';
  import type { Point } from './trips';
  import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
  import 'maplibre-gl/dist/maplibre-gl.css';

  let { line, markers, position, follow, cameraKey, zoom, picking, onpick, onmove, onfallback }: {
    line: Point[];
    markers: { point: Point; label: string; done?: boolean }[];
    position: Point | null;
    follow: boolean;
    cameraKey: string | number;
    zoom: number;
    picking: boolean;
    onpick: (point: Point) => void;
    onmove: () => void;
    onfallback: () => void;
  } = $props();

  let container: HTMLDivElement;
  let map = $state.raw<LibreMap>();
  let ready = $state(false);
  let failed = $state(false);
  const plainStyle: StyleSpecification = {
    version: 8, sources: {},
    layers: [{ id: 'plain', type: 'background', paint: { 'background-color': '#e8ede1' } }]
  };

  onMount(() => {
    let disposed = false;
    async function init() {
      try {
        const { Map, NavigationControl, AttributionControl, setWorkerUrl } = await import('maplibre-gl');
        setWorkerUrl(workerUrl);
        let style = plainStyle;
        try {
          const cachedStyle = globalThis.caches && await (await caches.open(MAP_CACHE)).match(MAP_STYLE);
          const response = cachedStyle || await fetch(MAP_STYLE, { signal: AbortSignal.timeout(6000) });
          if (!response.ok) throw new Error('Map unavailable');
          style = await response.json();
        } catch {
          if (!disposed) onfallback();
        }
        if (disposed) return;
        const instance = new Map({
          container, style, center: [12.93, 42.12], zoom: 8.4, maxZoom: zoom,
          attributionControl: false, dragRotate: false,
          touchPitch: false, maxPitch: 0
        });
        map = instance;
        instance.addControl(new NavigationControl({ showCompass: false }), 'top-right');
        instance.addControl(new AttributionControl({
          compact: true,
          customAttribution: 'Percorsi: FOSSGIS · <a href="https://www.openstreetmap.org/fixthemap" target="_blank" rel="noopener">Correggi la mappa</a>'
        }), 'bottom-right');
        instance.on('click', (event) => onpick([event.lngLat.wrap().lng, event.lngLat.lat]));
        instance.on('movestart', (event) => { if (event.originalEvent) onmove(); });
        instance.on('load', () => {
          instance.addSource('trip', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
          instance.addLayer({ id: 'trip-outline', type: 'line', source: 'trip',
            filter: ['==', ['geometry-type'], 'LineString'],
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: { 'line-width': 10, 'line-color': '#fffdf8' } });
          instance.addLayer({ id: 'trip-line', type: 'line', source: 'trip',
            filter: ['==', ['geometry-type'], 'LineString'],
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: { 'line-width': 5, 'line-color': '#507565' } });
          instance.addLayer({ id: 'trip-points', type: 'circle', source: 'trip',
            filter: ['==', ['geometry-type'], 'Point'],
            paint: {
              'circle-radius': ['match', ['get', 'kind'], 'gps', 8, 6],
              'circle-color': ['match', ['get', 'kind'], 'gps', '#255b62', 'done', '#678675', '#a0794c'],
              'circle-stroke-width': 2, 'circle-stroke-color': '#fffdf8'
            } });
          if (style.glyphs) instance.addLayer({ id: 'trip-labels', type: 'symbol', source: 'trip',
            filter: ['all', ['==', ['geometry-type'], 'Point'], ['!=', ['get', 'kind'], 'gps']],
            layout: { 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Bold'],
              'text-size': 12, 'text-offset': [0, 0.9], 'text-anchor': 'top' },
            paint: { 'text-color': '#213b33', 'text-halo-color': '#fffdf8', 'text-halo-width': 2 } });
          ready = true;
        });
      } catch {
        if (!disposed) {
          failed = true;
          onfallback();
        }
      }
    }
    void init();
    return () => {
      disposed = true;
      map?.remove();
    };
  });

  $effect(() => {
    if (!map || !ready) return;
    map.setMaxZoom(zoom);
    map.getCanvas().style.cursor = picking ? 'crosshair' : '';
    const data: FeatureCollection = { type: 'FeatureCollection', features: [] };
    if (line.length > 1) data.features.push({
      type: 'Feature', geometry: { type: 'LineString', coordinates: line }, properties: {}
    });
    for (const marker of markers) data.features.push({
      type: 'Feature', geometry: { type: 'Point', coordinates: marker.point },
      properties: { label: marker.label, kind: marker.done ? 'done' : 'checkpoint' }
    });
    if (position) data.features.push({
      type: 'Feature', geometry: { type: 'Point', coordinates: position }, properties: { kind: 'gps' }
    });
    (map.getSource('trip') as GeoJSONSource).setData(data);
  });

  $effect(() => {
    if (!map || !ready || !cameraKey || !line.length) return;
    if (!untrack(() => follow && position)) {
      const bounds: [Point, Point] = [[180, 90], [-180, -90]];
      for (const [lon, lat] of line) {
        bounds[0][0] = Math.min(bounds[0][0], lon);
        bounds[0][1] = Math.min(bounds[0][1], lat);
        bounds[1][0] = Math.max(bounds[1][0], lon);
        bounds[1][1] = Math.max(bounds[1][1], lat);
      }
      map.fitBounds(bounds, { padding: { top: 58, bottom: 65, left: 35, right: 45 }, maxZoom: 12, duration: 0 });
    }
  });

  $effect(() => {
    if (!map || !ready || !follow || !position) return;
    const end = line.at(-1);
    const bearing = end ? Math.atan2(
      (end[0] - position[0]) * Math.cos(position[1] * Math.PI / 180),
      end[1] - position[1]
    ) * 180 / Math.PI : 0;
    map.jumpTo({ center: position, zoom: Math.min(zoom, 12.5), bearing,
      padding: { top: 130, bottom: 20, left: 0, right: 0 } });
  });
</script>

<div class="map" bind:this={container} role="region" aria-label="Mappa del tragitto"></div>
{#if failed}<div class="unavailable">Mappa temporaneamente indisponibile</div>{/if}

<style>
  .map { position: absolute; inset: 0; background: #e8ede1; }
  .unavailable { position: absolute; left: 1rem; top: 1rem; padding: .5rem .75rem; border-radius: .75rem; background: #f8f6ef; }
</style>
