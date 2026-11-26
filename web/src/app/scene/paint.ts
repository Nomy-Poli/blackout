import * as THREE from 'three';

/** Textures drawn in code: signs, windows and leaves. Every name and logo here is invented. */

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')!];
}

function texture(c: HTMLCanvasElement, srgb = true): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

const FONT = '"Segoe UI", "Helvetica Neue", Arial, sans-serif';

export function marketSign(): THREE.CanvasTexture {
  const [c, g] = canvas(1024, 256);
  g.fillStyle = '#161514';
  g.fillRect(0, 0, 1024, 256);
  // cart icon
  g.strokeStyle = '#ff6a1a';
  g.lineWidth = 14;
  g.lineJoin = 'round';
  g.lineCap = 'round';
  g.beginPath();
  g.moveTo(60, 70);
  g.lineTo(100, 70);
  g.lineTo(130, 170);
  g.lineTo(230, 170);
  g.lineTo(250, 95);
  g.lineTo(112, 95);
  g.stroke();
  g.fillStyle = '#ff6a1a';
  for (const x of [145, 215]) {
    g.beginPath();
    g.arc(x, 205, 14, 0, Math.PI * 2);
    g.fill();
  }
  g.fillStyle = '#ffffff';
  g.font = `700 84px ${FONT}`;
  g.textBaseline = 'middle';
  g.fillText('CORNER MARKET', 285, 118);
  g.strokeStyle = '#ff6a1a';
  g.lineWidth = 9;
  g.beginPath();
  g.moveTo(300, 200);
  g.quadraticCurveTo(620, 240, 960, 186);
  g.stroke();
  return texture(c);
}

export function bankSign(): THREE.CanvasTexture {
  const [c, g] = canvas(1024, 256);
  g.fillStyle = '#132f7a';
  g.fillRect(0, 0, 1024, 256);
  g.fillStyle = '#ffffff';
  // columns icon
  g.beginPath();
  g.moveTo(70, 92);
  g.lineTo(150, 46);
  g.lineTo(230, 92);
  g.closePath();
  g.fill();
  for (let i = 0; i < 4; i++) g.fillRect(84 + i * 38, 104, 18, 70);
  g.fillRect(66, 184, 168, 16);
  g.font = `700 74px ${FONT}`;
  g.textBaseline = 'middle';
  g.fillText('QUILLSTONE BANK', 270, 124);
  return texture(c);
}

export function bakerySign(): THREE.CanvasTexture {
  const [c, g] = canvas(1024, 256);
  g.fillStyle = '#2a1e16';
  g.fillRect(0, 0, 1024, 256);
  g.fillStyle = '#f4dfb8';
  g.font = `italic 600 120px Georgia, "Times New Roman", serif`;
  g.textBaseline = 'middle';
  g.textAlign = 'center';
  g.fillText('Morning Bakery', 512, 128);
  return texture(c);
}

export function atmScreen(text: string): THREE.CanvasTexture {
  const [c, g] = canvas(256, 192);
  g.fillStyle = '#0d3fb8';
  g.fillRect(0, 0, 256, 192);
  g.fillStyle = '#cfe0ff';
  g.font = `600 28px ${FONT}`;
  g.textAlign = 'center';
  g.fillText('QUILLSTONE', 128, 52);
  g.fillStyle = '#ffffff';
  g.font = `700 40px ${FONT}`;
  g.fillText(text, 128, 120);
  return texture(c);
}

/** A window with frame, mullions and a hint of a room. Instance colour decides lit or dark. */
export function windowTexture(): THREE.CanvasTexture {
  const [c, g] = canvas(128, 192);
  const room = g.createLinearGradient(0, 0, 0, 192);
  room.addColorStop(0, '#ffffff');
  room.addColorStop(1, '#9d8f7c');
  g.fillStyle = room;
  g.fillRect(0, 0, 128, 192);
  g.fillStyle = 'rgba(60,40,20,0.35)';
  g.fillRect(10, 110, 60, 82); // furniture silhouette
  g.fillStyle = 'rgba(255,255,255,0.35)';
  g.fillRect(84, 14, 34, 60); // curtain
  g.strokeStyle = '#2b2b2d';
  g.lineWidth = 10;
  g.strokeRect(5, 5, 118, 182);
  g.lineWidth = 6;
  g.beginPath();
  g.moveTo(64, 0);
  g.lineTo(64, 192);
  g.stroke();
  return texture(c);
}

export function leafTexture(hue: 'green' | 'pink'): THREE.CanvasTexture {
  const [c, g] = canvas(256, 256);
  const rnd = mulberry(hue === 'green' ? 7 : 11);
  for (let i = 0; i < (hue === 'green' ? 26 : 40); i++) {
    const x = 30 + rnd() * 196;
    const y = 30 + rnd() * 196;
    const r = hue === 'green' ? 14 + rnd() * 14 : 7 + rnd() * 7;
    g.save();
    g.translate(x, y);
    g.rotate(rnd() * Math.PI * 2);
    const l = 0.75 + rnd() * 0.35;
    g.fillStyle =
      hue === 'green'
        ? `rgb(${Math.round(70 * l)},${Math.round(125 * l)},${Math.round(40 * l)})`
        : `rgb(${Math.round(230 * l)},${Math.round(40 * l)},${Math.round(120 * l)})`;
    g.beginPath();
    g.ellipse(0, 0, r, r * (hue === 'green' ? 0.55 : 0.9), 0, 0, Math.PI * 2);
    g.fill();
    g.restore();
  }
  return texture(c);
}

/** Metal mesh for shopping carts. */
export function wireTexture(): THREE.CanvasTexture {
  const [c, g] = canvas(64, 64);
  g.strokeStyle = '#d8dde3';
  g.lineWidth = 3;
  for (let i = 0; i <= 64; i += 16) {
    g.beginPath();
    g.moveTo(i, 0);
    g.lineTo(i, 64);
    g.moveTo(0, i);
    g.lineTo(64, i);
    g.stroke();
  }
  const t = texture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

export function moonTexture(): THREE.CanvasTexture {
  const [c, g] = canvas(256, 256);
  const halo = g.createRadialGradient(128, 128, 20, 128, 128, 128);
  halo.addColorStop(0, 'rgba(255,255,245,1)');
  halo.addColorStop(0.2, 'rgba(240,244,255,0.95)');
  halo.addColorStop(0.24, 'rgba(170,190,230,0.35)');
  halo.addColorStop(1, 'rgba(60,80,140,0)');
  g.fillStyle = halo;
  g.fillRect(0, 0, 256, 256);
  g.fillStyle = 'rgba(180,185,200,0.35)';
  for (const [x, y, r] of [
    [116, 118, 9],
    [138, 134, 6],
    [126, 142, 4],
  ]) {
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }
  return texture(c);
}

/** Small deterministic generator, so the city is the same on every visit. */
export function mulberry(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
