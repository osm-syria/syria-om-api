import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {useEffect, useMemo, useRef} from 'react';
import type {FeedbackMessage} from '../../api/types';
import {useBaseMap} from './useBaseMap';

function pin(focused: boolean) {
  return L.divIcon({
    className: '',
    html: `<span class="live-marker${focused ? ' focused' : ''}"><span class="map-pin live"></span></span>`,
    iconSize: [26, 26],
    iconAnchor: [13, 13],
  });
}

/** Where the user was when sending each message; [focus] is the message picked in the chat. */
export default function FeedbackMap({messages, focus}: {messages: FeedbackMessage[]; focus: string | null}) {
  const el = useRef<HTMLDivElement>(null);
  const map = useBaseMap(el);
  const layer = useRef<L.LayerGroup | null>(null);
  const framed = useRef<string>('');

  const located = useMemo(() => messages.filter(m => m.lat !== null && m.lon !== null), [messages]);

  useEffect(() => {
    if (!map) return;
    layer.current?.remove();
    const group = L.layerGroup().addTo(map);
    for (const m of located) {
      const marker = L.marker([m.lat!, m.lon!], {icon: pin(m.id === focus)}).addTo(group);
      if (m.accuracy) L.circle([m.lat!, m.lon!], {radius: m.accuracy, weight: 1, color: '#0c7c70'}).addTo(group);
      marker.setZIndexOffset(m.id === focus ? 1000 : 0);
    }
    layer.current = group;
    // Frame the places once per conversation; afterwards the admin's own panning is kept.
    const key = located[0]?.id ?? '';
    if (key && framed.current !== key) {
      framed.current = key;
      map.fitBounds(L.latLngBounds(located.map(m => [m.lat!, m.lon!])).pad(0.4), {maxZoom: 15});
    }
  }, [map, located, focus]);

  useEffect(() => {
    const m = located.find(x => x.id === focus);
    if (map && m) map.flyTo([m.lat!, m.lon!], Math.max(map.getZoom(), 16), {duration: 0.6});
    // Only when the picked message changes, not on every refresh of the conversation.
  }, [map, focus]);

  return <div ref={el} className="leaflet-box" />;
}
