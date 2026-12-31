import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {useEffect, useRef} from 'react';
import type {RoadReport, RoadReportAnswer} from '../../api/types';
import {TYPE_EMOJI} from '../../roadReports/kinds';
import {useBaseMap} from './useBaseMap';

function icon(r: RoadReport, focused: boolean) {
  return L.divIcon({
    className: '',
    html: `<span class="rr-marker ${r.status}${focused ? ' focused' : ''}">${TYPE_EMOJI[r.type]}</span>`,
    iconSize: [30, 30],
    iconAnchor: [15, 15],
  });
}

/**
 * The reports of the list; [focus] is the one opened, with where its answers were given (green: still there,
 * red: not there). A click on a report opens it.
 */
export default function RoadReportsMap({
  reports,
  focus,
  answers,
  onSelect,
}: {
  reports: RoadReport[];
  focus: string | null;
  answers: RoadReportAnswer[] | undefined;
  onSelect: (id: string) => void;
}) {
  const el = useRef<HTMLDivElement>(null);
  const map = useBaseMap(el);
  const layer = useRef<L.LayerGroup | null>(null);
  const framed = useRef('');

  useEffect(() => {
    if (!map) return;
    layer.current?.remove();
    const group = L.layerGroup().addTo(map);
    for (const r of reports) {
      if (r.id === focus && r.accuracy)
        L.circle([r.lat, r.lon], {radius: r.accuracy, weight: 1, color: '#0c7c70'}).addTo(group);
      L.marker([r.lat, r.lon], {icon: icon(r, r.id === focus), zIndexOffset: r.id === focus ? 1000 : 0})
        .on('click', () => onSelect(r.id))
        .addTo(group);
    }
    for (const a of answers ?? []) {
      if (a.lat === null || a.lon === null) continue;
      const color = a.stillThere ? '#1f8a4c' : '#c8402f';
      L.circleMarker([a.lat, a.lon], {radius: 6, weight: 2, color: '#fff', fillColor: color, fillOpacity: 1}).addTo(group);
    }
    layer.current = group;
    // Frame the reports once per list (filters, page); afterwards the admin's own panning is kept.
    const key = reports.map(r => r.id).join();
    if (key && framed.current !== key) {
      framed.current = key;
      map.fitBounds(L.latLngBounds(reports.map(r => [r.lat, r.lon])).pad(0.3), {maxZoom: 15});
    }
  }, [map, reports, focus, answers, onSelect]);

  useEffect(() => {
    const r = reports.find(x => x.id === focus);
    if (map && r) map.flyTo([r.lat, r.lon], Math.max(map.getZoom(), 16), {duration: 0.6});
    // Only when the opened report changes, not on every refresh of the list.
  }, [map, focus]); // eslint-disable-line react-hooks/exhaustive-deps

  return <div ref={el} className="leaflet-box" />;
}
