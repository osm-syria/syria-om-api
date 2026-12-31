import {useEffect, useRef, useState} from 'react';
import {API_BASE, tokenStore} from '../api/client';

export const MAX_VOICE_MS = 2 * 60 * 1000;
const MAX_PHOTO_SIDE = 1600;

/**
 * A voice note or photo of the chat as an object URL: the API serves them only with the admin's token, which an
 * <img> or <audio> cannot send.
 */
export function useMediaUrl(messageId: string | null) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!messageId) return;
    let objectUrl: string | null = null;
    let cancelled = false;
    fetch(`${API_BASE}/feedback/media/${messageId}`, {headers: {Authorization: `Bearer ${tokenStore.get()}`}})
      .then(res => (res.ok ? res.blob() : Promise.reject(new Error(res.statusText))))
      .then(blob => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [messageId]);
  return {url, failed};
}

export async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** A photo at most 1600 px on its longest side, as JPEG (which also drops its EXIF data, like the app). */
export async function shrinkPhoto(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_PHOTO_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob(b => (b ? resolve(b) : reject(new Error('photo'))), 'image/jpeg', 0.8),
  );
}

/** Records a voice note in the browser (WebM/Opus, or MP4 where WebM is missing), stopped at 2 minutes. */
export function useRecorder() {
  const [recording, setRecording] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const recorder = useRef<MediaRecorder | null>(null);
  const timer = useRef<number | null>(null);

  const stopTimer = () => {
    if (timer.current !== null) window.clearInterval(timer.current);
    timer.current = null;
  };
  useEffect(() => () => {
    stopTimer();
    recorder.current?.stream.getTracks().forEach(t => t.stop());
  }, []);

  async function start(onDone: (blob: Blob, durationMs: number) => void) {
    const stream = await navigator.mediaDevices.getUserMedia({audio: true});
    const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find(t =>
      MediaRecorder.isTypeSupported(t),
    );
    const r = new MediaRecorder(stream, {mimeType: type, audioBitsPerSecond: 24_000});
    const chunks: Blob[] = [];
    const started = Date.now();
    r.ondataavailable = e => e.data.size && chunks.push(e.data);
    r.onstop = () => {
      stopTimer();
      stream.getTracks().forEach(t => t.stop());
      setRecording(false);
      const duration = Date.now() - started;
      if (chunks.length && !(r as MediaRecorder & {cancelled?: boolean}).cancelled)
        onDone(new Blob(chunks, {type: r.mimeType}), Math.min(duration, MAX_VOICE_MS));
    };
    r.start();
    recorder.current = r;
    setRecording(true);
    setElapsedMs(0);
    timer.current = window.setInterval(() => {
      const ms = Date.now() - started;
      setElapsedMs(ms);
      if (ms >= MAX_VOICE_MS) r.stop();
    }, 250);
  }

  function stop(cancel = false) {
    const r = recorder.current;
    if (!r || r.state === 'inactive') return;
    if (cancel) (r as MediaRecorder & {cancelled?: boolean}).cancelled = true;
    r.stop();
  }

  return {recording, elapsedMs, start, stop};
}
