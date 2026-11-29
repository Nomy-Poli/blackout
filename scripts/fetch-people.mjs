// Builds the characters the street uses from CC0 packs by Quaternius:
//   Universal Base Characters [Standard]  (bodies, heads, hair, eyebrows)
//   Universal Animation Library [Standard] (walk, idle, pick up, interact, death...)
// The files are fetched from a public mirror pinned to one commit (itch.io refuses scripted downloads),
// textures are re-encoded to WebP, and only the animations the street plays are kept.
// The results are committed; builds never need the network. Licence details: docs/ASSETS.md.
// Usage: node scripts/fetch-people.mjs   (needs Microsoft Edge for the re-encode)
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const web = path.join(root, 'web');
const req = createRequire(path.join(web, 'package.json'));
const { chromium } = req('playwright-core');
const { NodeIO } = await import(pathToFileURL(req.resolve('@gltf-transform/core')).href);
const { prune, resample } = await import(pathToFileURL(req.resolve('@gltf-transform/functions')).href);

const MIRROR = 'https://raw.githubusercontent.com/NafisRayan/Animate-Rigged-Humanoid-No-Blender/5821923af517ac5fdc82505faa92a0d575fc1b1a/';
const UBC = 'Universal Base Characters[Standard]/Universal Base Characters[Standard]/';
const BODY = UBC + 'Base Characters/Godot - UE/';
const HAIR = UBC + 'Hairstyles/Rigged to Head Bone/glTF (Godot -Unreal)/';
const UAL = 'Universal Animation Library[Standard]/Universal Animation Library[Standard]/Unreal-Godot/UAL1_Standard.glb';
const CLIPS = ['Idle_Loop', 'Walk_Loop', 'PickUp_Table', 'Interact', 'Idle_Talking_Loop', 'Hit_Chest', 'Death01', 'Jog_Fwd_Loop'];
const out = path.join(web, 'public', 'people');
fs.mkdirSync(out, { recursive: true });

const url = (p) => MIRROR + p.split('/').map(encodeURIComponent).join('/');
async function get(p) {
  const r = await fetch(url(p));
  if (!r.ok) throw new Error(`${r.status} ${p}`);
  return Buffer.from(await r.arrayBuffer());
}

const browser = await chromium.launch({ channel: 'msedge' });
const page = await browser.newPage();
async function webp(png, size) {
  const b64 = await page.evaluate(
    async ([data, s]) => {
      const img = new Image();
      img.src = `data:image/png;base64,${data}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = c.height = s;
      c.getContext('2d').drawImage(img, 0, 0, s, s);
      return c.toDataURL('image/webp', 0.85).split(',')[1];
    },
    [png.toString('base64'), size],
  );
  return Buffer.from(b64, 'base64');
}

/** Copies a .gltf with its .bin, turning every PNG it uses into a WebP next to it. */
async function character(dir, name) {
  const gltf = JSON.parse((await get(dir + name + '.gltf')).toString());
  fs.writeFileSync(path.join(out, name + '.bin'), await get(dir + name + '.bin'));
  for (const img of gltf.images ?? []) {
    // The packs reference a few files under slightly different names; the content is the same.
    const source = img.uri.replace('_png.png', '.png');
    const target = source.replace(/\.png$/, '.webp');
    if (!fs.existsSync(path.join(out, target))) {
      const size = /Normal|Roughness/.test(source) ? 512 : 1024;
      fs.writeFileSync(path.join(out, target), await webp(await get(dir + source), size));
    }
    img.uri = target;
    img.mimeType = 'image/webp';
  }
  fs.writeFileSync(path.join(out, name + '.gltf'), JSON.stringify(gltf));
  console.log('character', name);
}

try {
  for (const n of ['Superhero_Female_FullBody', 'Superhero_Male_FullBody']) await character(BODY, n);
  // Light skin variants live in the shared Textures folder.
  for (const [file, as] of [['T_Superhero_Female_Light_BaseColor.png', 'T_Superhero_Female_Light_BaseColor.webp'], ['T_Superhero_Male_Ligh.png', 'T_Superhero_Male_Light.webp']]) {
    fs.writeFileSync(path.join(out, as), await webp(await get(UBC + 'Base Characters/Textures/' + file), 1024));
  }
  for (const n of ['Hair_Long', 'Hair_SimpleParted', 'Hair_Buzzed', 'Hair_Beard']) await character(HAIR, n);

  // Animations: keep the clips we play, drop the mannequin, and keep only rotations (plus the root's and
  // pelvis's movement) so the motion fits any body proportions.
  const io = new NodeIO();
  const doc = await io.readBinary(await get(UAL));
  const r = doc.getRoot();
  for (const a of r.listAnimations()) {
    if (!CLIPS.includes(a.getName())) {
      for (const smp of a.listSamplers()) smp.dispose();
      a.dispose();
      continue;
    }
    for (const c of a.listChannels()) {
      const finger = /index|middle|ring|pinky|thumb/.test(c.getTargetNode()?.getName() ?? '');
      const keep = (!finger && c.getTargetPath() === 'rotation') || (c.getTargetPath() === 'translation' && ['root', 'pelvis'].includes(c.getTargetNode()?.getName()));
      if (!keep) {
        c.getSampler()?.dispose();
        c.dispose();
      }
    }
  }
  for (const m of r.listMeshes()) m.dispose();
  for (const m of r.listMaterials()) m.dispose();
  for (const t of r.listTextures()) t.dispose();
  for (const n of r.listNodes()) n.setMesh(null);
  // Fingers are too small to see from the street; repeated keyframes carry no motion.
  await doc.transform(resample({ tolerance: 0.0005 }), prune({ keepLeaves: true }));
  // Accessors of removed clips are not always caught by prune: drop every accessor nothing points to.
  for (const a of r.listAccessors()) if (a.listParents().every((p) => p === r)) a.dispose();
  fs.writeFileSync(path.join(out, 'animations.glb'), await io.writeBinary(doc));
  console.log('animations', r.listAnimations().map((a) => a.getName()).join(', '));
  for (const f of ['License_Standard.txt']) fs.writeFileSync(path.join(out, 'LICENSE-Universal-Base-Characters.txt'), await get(UBC + f));
} finally {
  await browser.close();
}
const total = fs.readdirSync(out).reduce((s, f) => s + fs.statSync(path.join(out, f)).size, 0);
console.log(`people: ${(total / 1e6).toFixed(2)} MB`);
