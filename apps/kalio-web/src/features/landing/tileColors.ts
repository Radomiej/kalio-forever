/** Muted tile palette for the dark-first design: deep, low-chroma tones with light text */

const METRO_PALETTE = [
  { bg: '#1f3a5f', text: '#eef1f6' }, // blue
  { bg: '#4a2a4f', text: '#eef1f6' }, // plum
  { bg: '#2f4a2c', text: '#eef1f6' }, // moss
  { bg: '#1d4a4a', text: '#eef1f6' }, // teal
  { bg: '#5a3a1e', text: '#eef1f6' }, // rust
  { bg: '#4f2430', text: '#eef1f6' }, // wine
  { bg: '#3a2f5f', text: '#eef1f6' }, // indigo
  { bg: '#2a4a3a', text: '#eef1f6' }, // pine
  { bg: '#4a4220', text: '#eef1f6' }, // olive
  { bg: '#1e4258', text: '#eef1f6' }, // petrol
  { bg: '#4f3a24', text: '#eef1f6' }, // bronze
  { bg: '#3a4038', text: '#eef1f6' }, // sage
  { bg: '#542626', text: '#eef1f6' }, // brick
  { bg: '#33404d', text: '#eef1f6' }, // steel
  { bg: '#433a4d', text: '#eef1f6' }, // mauve
] as const;

function hashString(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

export function tileColorFromId(id: string): { bg: string; text: string } {
  const safeId = typeof id === 'string' ? id : '';
  const index = hashString(safeId) % METRO_PALETTE.length;
  return METRO_PALETTE[index];
}

/** Assign tile sizes for visual variety — every 3rd tile is wide (2x1) */
export function tileSizeForIndex(index: number): 'small' | 'wide' {
  return index % 5 === 2 ? 'wide' : 'small';
}
