import { clampZoom } from './ArchitectGraphCanvas.model';

export interface ArchitectCamera {
  pan: { x: number; y: number };
  zoom: number;
}

// Per-tab memory of each schema's camera, so switching presets and back keeps your view.
const STORAGE_KEY = 'kalio:architect-view';

function readAll(): Record<string, unknown> {
  const raw = sessionStorage.getItem(STORAGE_KEY);
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {};
  } catch (error) {
    console.warn('[architect] ignoring unreadable saved view state', error);
    return {};
  }
}

function isCamera(value: unknown): value is ArchitectCamera {
  if (!value || typeof value !== 'object') return false;
  const { pan, zoom } = value as Partial<ArchitectCamera>;
  return typeof zoom === 'number' && Number.isFinite(zoom)
    && !!pan && Number.isFinite(pan.x) && Number.isFinite(pan.y);
}

export function readArchitectView(schemaId: string): ArchitectCamera | null {
  const saved = readAll()[schemaId];
  return isCamera(saved) ? { pan: { x: saved.pan.x, y: saved.pan.y }, zoom: clampZoom(saved.zoom) } : null;
}

export function saveArchitectView(schemaId: string, camera: ArchitectCamera): void {
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ ...readAll(), [schemaId]: camera }));
}
