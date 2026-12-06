import * as THREE from 'three';
import { PAD, SHIP_PAD, SHOP_RACK_POS, SHOP_SIZE, WALL_H, WALL_T } from './config';
import { applyAtmosphere, scene } from './gfx';
import { cullDistance, LOOKS } from './looks';
import { buildProp } from './props';
import { rng } from './rng';
import { bloodTexture, getTextures, padTexture, type Textures } from './textures';
import type { MapData, Rect, ThemeId } from './types';

/** Lamps are emissive fixtures only; real lighting comes from a small POOL of point lights that follow
 *  the player to the nearest lamps. A constant light count keeps shaders cheap and stable on big maps. */
export interface LampRT {
  x: number; z: number; fixture: THREE.MeshBasicMaterial; color: THREE.Color; hex: number;
  base: number; flicker: boolean; phase: number;
}
export interface RoomRT { group: THREE.Group; x1: number; z1: number; x2: number; z2: number }
export interface LevelScene {
  group: THREE.Group; lamps: LampRT[]; pool: THREE.PointLight[]; rooms: RoomRT[]; cull: number;
  press: THREE.Group; shipBeacon: THREE.MeshBasicMaterial;
}
export interface ShopSceneRT {
  group: THREE.Group; shopRoom: THREE.Group; ship: THREE.Group;
  stars: THREE.Mesh[]; rackItems: THREE.Group[];
}
export const LIGHT_POOL = 6;

let current: LevelScene | null = null;
let shopCurrent: ShopSceneRT | null = null;

export function getLevelGroup(): THREE.Group {
  if (!current) throw new Error('no level scene');
  return current.group;
}
export function getLamps(): LampRT[] { return current ? current.lamps : []; }
export function getPool(): THREE.PointLight[] { return current ? current.pool : []; }
export function getRooms(): RoomRT[] { return current ? current.rooms : []; }
export function getCull(): number { return current ? current.cull : 40; }
export function getPress(): THREE.Group | null { return current ? current.press : null; }
export function getLevelShipBeacon(): THREE.MeshBasicMaterial | null { return current ? current.shipBeacon : null; }
export function getShopScene(): ShopSceneRT | null { return shopCurrent; }

const FLOOR: Record<ThemeId, { tex: keyof Textures; tint: number; rough: number }> = {
  dock:      { tex: 'concrete', tint: 0xb0b0a8, rough: 0.95 },
  kitchen:   { tex: 'tile',     tint: 0xffffff, rough: 0.35 },
  boiler:    { tex: 'concrete', tint: 0x80736a, rough: 0.9 },
  library:   { tex: 'wood',     tint: 0xffffff, rough: 0.6 },
  hall:      { tex: 'wood',     tint: 0xa08060, rough: 0.45 },
  bedroom:   { tex: 'carpet',   tint: 0xffffff, rough: 1.0 },
  gallery:   { tex: 'tile',     tint: 0xd8d0e0, rough: 0.25 },
  server:    { tex: 'metal',    tint: 0xffffff, rough: 0.5 },
  vault:     { tex: 'concrete', tint: 0x7a6060, rough: 0.8 },
  reception: { tex: 'wood',     tint: 0xc0a080, rough: 0.5 },
  airlock:   { tex: 'metal',    tint: 0xc0d0e0, rough: 0.4 },
  ward:      { tex: 'tile',     tint: 0xb8d0c8, rough: 0.35 },
  morgue:    { tex: 'tile',     tint: 0x8aa0aa, rough: 0.3 },
  chapel:    { tex: 'wood',     tint: 0x7a5a3c, rough: 0.5 },
  cafeteria: { tex: 'tile',     tint: 0xe0d0a8, rough: 0.4 },
  office:    { tex: 'carpet',   tint: 0x6a7c8c, rough: 1.0 },
  cellar:    { tex: 'concrete', tint: 0x55504a, rough: 0.95 },
  storage:   { tex: 'concrete', tint: 0x9a9488, rough: 0.9 },
  lab:       { tex: 'tile',     tint: 0xa8d0e0, rough: 0.25 },
  freezer:   { tex: 'tile',     tint: 0x9ab8d0, rough: 0.2 },
  locker:    { tex: 'concrete', tint: 0x8a9098, rough: 0.8 },
  garage:    { tex: 'concrete', tint: 0x686560, rough: 0.9 },
  lobby:     { tex: 'carpet',   tint: 0xe0b0b0, rough: 1.0 },
  suite:     { tex: 'carpet',   tint: 0xd8c0a0, rough: 1.0 },
  ballroom:  { tex: 'wood',     tint: 0xc0a078, rough: 0.3 },
  bar:       { tex: 'wood',     tint: 0x7a5535, rough: 0.5 },
  laundry:   { tex: 'tile',     tint: 0xc0c8c0, rough: 0.35 },
};
const PIPED: ReadonlySet<ThemeId> = new Set<ThemeId>(['boiler', 'cellar', 'lab', 'storage', 'morgue', 'server', 'freezer', 'garage', 'laundry', 'locker']);
const GORY: ReadonlySet<ThemeId> = new Set<ThemeId>(['ward', 'morgue', 'cellar', 'chapel', 'vault', 'boiler', 'freezer', 'laundry']);

/** Scale a BoxGeometry's UVs so one texture tile covers `tile` metres on every face. */
function tileBoxUV(geo: THREE.BoxGeometry, w: number, h: number, d: number, tile: number): void {
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  const dims: [number, number][] = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f++) {
    for (let k = 0; k < 4; k++) {
      const i = f * 4 + k;
      uv.setXY(i, (uv.getX(i) * dims[f][0]) / tile, (uv.getY(i) * dims[f][1]) / tile);
    }
  }
  uv.needsUpdate = true;
}
function tilePlaneUV(geo: THREE.PlaneGeometry, w: number, h: number, tile: number): void {
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) * w) / tile, (uv.getY(i) * h) / tile);
  uv.needsUpdate = true;
}

function disposeCurrent(): void {
  if (shopCurrent) {
    scene.remove(shopCurrent.group);
    shopCurrent = null;
  }
  if (!current) return;
  scene.remove(current.group);
  current.group.traverse((o: THREE.Object3D) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      m.geometry.dispose();
      const mat = m.material as THREE.Material | THREE.Material[];
      // per-level materials are rebuilt each time; free their GPU memory (shared prop materials live in props.ts)
      if (!Array.isArray(mat) && (mat as THREE.Material & { userData: Record<string, unknown> }).userData['perLevel']) mat.dispose();
    }
  });
  current = null;
}

export function buildLevelScene(map: MapData): LevelScene {
  disposeCurrent();
  const look = LOOKS[map.kind];
  applyAtmosphere(look.fog, look.density, look.ambient, look.ambientI);

  const tx = getTextures();
  const group = new THREE.Group();
  const lamps: LampRT[] = [];
  const rooms: RoomRT[] = [];
  const roomGroups = new Map<number, THREE.Group>();
  const lvl = <T extends THREE.Material>(m: T): T => { m.userData['perLevel'] = true; return m; };

  /* ---- one group per room: floor, ceiling, furniture, fixtures, pipes, blood. Far rooms are hidden each frame. ---- */
  for (const room of map.rooms) {
    const rg = new THREE.Group();
    group.add(rg);
    roomGroups.set(room.id, rg);
    rooms.push({ group: rg, x1: room.x1, z1: room.z1, x2: room.x2, z2: room.z2 });

    const f = FLOOR[room.theme];
    const w = room.x2 - room.x1, d = room.z2 - room.z1;
    const fg = new THREE.PlaneGeometry(w, d);
    tilePlaneUV(fg, w, d, 2);
    const floor = new THREE.Mesh(fg, lvl(new THREE.MeshStandardMaterial({
      map: tx[f.tex], bumpMap: tx[f.tex], bumpScale: 1.2, color: f.tint, roughness: f.rough, metalness: f.tex === 'metal' ? 0.5 : 0,
    })));
    floor.rotation.x = -Math.PI / 2;
    floor.position.set((room.x1 + room.x2) / 2, 0, (room.z1 + room.z2) / 2);
    floor.receiveShadow = true;
    rg.add(floor);

    const cg = new THREE.PlaneGeometry(w, d);
    tilePlaneUV(cg, w, d, 3);
    const ceil = new THREE.Mesh(cg, lvl(new THREE.MeshStandardMaterial({ map: tx.ceiling, color: look.ceilTint, roughness: 1 })));
    ceil.rotation.x = Math.PI / 2;
    ceil.position.set(floor.position.x, WALL_H, floor.position.z);
    ceil.receiveShadow = true;
    rg.add(ceil);
  }

  /* ---- walls (always drawn: there are few, and they hide the room boundaries) ---- */
  const wallTex = tx[look.wall];
  const wallMat = lvl(new THREE.MeshStandardMaterial({ map: wallTex, bumpMap: wallTex, bumpScale: 0.8, color: look.wallTint, roughness: 0.95 }));
  const baseMat = lvl(new THREE.MeshStandardMaterial({ color: look.base, roughness: 0.7 }));
  const frameMat = lvl(new THREE.MeshStandardMaterial({ color: look.frame, roughness: 0.6 }));
  const wallRect = (s: Rect): void => {
    const w = s.x2 - s.x1, d = s.z2 - s.z1, cx = (s.x1 + s.x2) / 2, cz = (s.z1 + s.z2) / 2;
    const g = new THREE.BoxGeometry(w, WALL_H, d);
    tileBoxUV(g, w, WALL_H, d, 2.5);
    const m = new THREE.Mesh(g, wallMat);
    m.position.set(cx, WALL_H / 2, cz);
    m.castShadow = true; m.receiveShadow = true;
    group.add(m);
    const b = new THREE.Mesh(new THREE.BoxGeometry(w + 0.05, 0.22, d + 0.05), baseMat);
    b.position.set(cx, 0.11, cz);
    b.receiveShadow = true;
    group.add(b);
  };
  map.walls.forEach(wallRect);

  /* ---- door frames: posts + lintel (+ a centre pillar on the wide arches) ---- */
  for (const dr of map.doors) {
    const alongZ = dr.axis === 'x';
    const post = (off: number, h = 2.6): void => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(alongZ ? WALL_T + 0.12 : 0.22, h, alongZ ? 0.22 : WALL_T + 0.12), frameMat);
      m.position.set(alongZ ? dr.line : dr.c + off, h / 2, alongZ ? dr.c + off : dr.line);
      m.castShadow = true;
      group.add(m);
    };
    post(-dr.w / 2); post(dr.w / 2);
    const lintel = new THREE.Mesh(
      new THREE.BoxGeometry(alongZ ? WALL_T : dr.w + 0.22, WALL_H - 2.6, alongZ ? dr.w + 0.22 : WALL_T), wallMat);
    lintel.position.set(alongZ ? dr.line : dr.c, 2.6 + (WALL_H - 2.6) / 2, alongZ ? dr.c : dr.line);
    lintel.castShadow = true;
    group.add(lintel);
  }

  /* ---- furniture, into the room that contains it ---- */
  const roomOf = (x: number, z: number): THREE.Group => {
    for (const r of map.rooms) if (x >= r.x1 && x < r.x2 && z >= r.z1 && z < r.z2) return roomGroups.get(r.id) as THREE.Group;
    return group;
  };
  for (const p of map.props) roomOf(p.x, p.z).add(buildProp(p));

  /* ---- lamp fixtures (emissive only) + a fixed pool of real lights ---- */
  for (const l of map.lamps) {
    const col = new THREE.Color(l.color);
    const hdr = col.clone().multiplyScalar(2.4);
    const fixMat = lvl(new THREE.MeshBasicMaterial({ color: l.on ? hdr : new THREE.Color(0x0d0d0d) }));
    const fix = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.06, 0.35), fixMat);
    fix.position.set(l.x, WALL_H - 0.04, l.z);
    (roomGroups.get(l.roomId) ?? group).add(fix);
    if (l.on) lamps.push({ x: l.x, z: l.z, fixture: fixMat, color: hdr, hex: l.color, base: look.lampI, flicker: l.flicker, phase: l.x * 3.1 + l.z });
  }
  const pool: THREE.PointLight[] = [];
  for (let i = 0; i < LIGHT_POOL; i++) {
    const light = new THREE.PointLight(0xffe0b0, 0, 17, 2);
    light.position.set(-50, WALL_H - 0.4, -50);
    group.add(light);
    pool.push(light);
  }

  /* ---- ceiling pipes, to break up the flat ceilings ---- */
  const pipeMat = lvl(new THREE.MeshStandardMaterial({ color: 0x4a3a30, roughness: 0.7, metalness: 0.6 }));
  const R = rng(map.seed + 99);
  for (const room of map.rooms) {
    if (!PIPED.has(room.theme)) continue;
    const rg = roomGroups.get(room.id) as THREE.Group;
    const lines = 1 + Math.floor(R() * 2);
    for (let k = 0; k < lines; k++) {
      const along = R() < 0.5;
      const off = 2.5 + R() * (room.x2 - room.x1 - 5);
      const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, room.x2 - room.x1, 8), pipeMat);
      pipe.position.set(along ? (room.x1 + room.x2) / 2 : room.x1 + off, WALL_H - 0.35, along ? room.z1 + off : (room.z1 + room.z2) / 2);
      pipe.rotation.z = along ? Math.PI / 2 : 0;
      if (!along) pipe.rotation.x = Math.PI / 2;
      pipe.castShadow = true;
      rg.add(pipe);
    }
  }

  /* ---- blood on the floor: more of it in the grisly rooms ---- */
  const decalGeo = new THREE.PlaneGeometry(1, 1);
  const padClear = { x1: PAD.x1 - 1.5, x2: PAD.x2 + 1.5, z1: PAD.z1 - 1.5, z2: PAD.z2 + 1.5 };
  for (const room of map.rooms) {
    const rg = roomGroups.get(room.id) as THREE.Group;
    const count = (GORY.has(room.theme) ? 2 + Math.floor(R() * 3) : Math.floor(R() * 1.6)) - (room.rx === 0 && room.rz === 0 ? 5 : 0);
    for (let k = 0; k < count; k++) {
      const x = room.x1 + 1.5 + R() * (room.x2 - room.x1 - 3), z = room.z1 + 1.5 + R() * (room.z2 - room.z1 - 3);
      if (x > padClear.x1 && x < padClear.x2 && z > padClear.z1 && z < padClear.z2) continue;
      const size = 1.2 + R() * 2.2;
      const m = new THREE.Mesh(decalGeo, lvl(new THREE.MeshBasicMaterial({
        map: bloodTexture(Math.floor(R() * 4)), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2,
        opacity: 0.55 + R() * 0.4, color: 0x9a9a9a,
      })));
      m.rotation.x = -Math.PI / 2;
      m.rotation.z = R() * Math.PI * 2;
      m.scale.set(size, size, 1);
      m.position.set(x, 0.012, z);
      rg.add(m);
    }
  }

  /* ---- extraction pad (lives in the start room's group) ---- */
  const startGroup = roomGroups.get(0) ?? group;
  const pw = PAD.x2 - PAD.x1, pd = PAD.z2 - PAD.z1, pcx = (PAD.x1 + PAD.x2) / 2, pcz = (PAD.z1 + PAD.z2) / 2;
  const padMesh = new THREE.Mesh(new THREE.PlaneGeometry(pw, pd), lvl(new THREE.MeshBasicMaterial({
    map: padTexture(), transparent: true, opacity: 0.9, depthWrite: false,
  })));
  padMesh.rotation.x = -Math.PI / 2;
  padMesh.position.set(pcx, 0.02, pcz);
  startGroup.add(padMesh);
  const beamMat = lvl(new THREE.MeshBasicMaterial({ color: new THREE.Color(0x30ff90).multiplyScalar(1.6), transparent: true, opacity: 0.35, depthWrite: false }));
  for (const [bx, bz] of [[PAD.x1, PAD.z1], [PAD.x2, PAD.z1], [PAD.x1, PAD.z2], [PAD.x2, PAD.z2]]) {
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, WALL_H, 8), beamMat);
    beam.position.set(bx, WALL_H / 2, bz);
    startGroup.add(beam);
  }
  const padLight = new THREE.PointLight(0x33ff99, 6, 13, 2);
  padLight.position.set(pcx, 2.6, pcz);
  group.add(padLight);

  /* ---- R.E.P.O.-style hydraulic extraction press above the pad ---- */
  const press = new THREE.Group();
  press.position.set(pcx, 3.05, pcz);
  const pressMetal = lvl(new THREE.MeshStandardMaterial({ color: 0x22262c, roughness: 0.55, metalness: 0.65 }));
  const pressHazard = lvl(new THREE.MeshStandardMaterial({ color: 0xd9a020, roughness: 0.6, metalness: 0.3 }));
  const pressGlow = lvl(new THREE.MeshBasicMaterial({ color: new THREE.Color(0x30ff90).multiplyScalar(1.8) }));
  const plate = new THREE.Mesh(new THREE.BoxGeometry(pw - 0.5, 0.34, pd - 0.5), pressMetal);
  plate.castShadow = true;
  press.add(plate);
  const rim = new THREE.Mesh(new THREE.BoxGeometry(pw - 0.38, 0.08, pd - 0.38), pressHazard);
  rim.position.y = -0.14;
  press.add(rim);
  const core = new THREE.Mesh(new THREE.BoxGeometry(pw - 1.2, 0.05, pd - 1.2), pressGlow);
  core.position.y = -0.19;
  press.add(core);
  const piston = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 3.0, 14), pressMetal);
  piston.position.y = 1.6;
  press.add(piston);
  startGroup.add(press);

  /* ---- 3D Extraction Spaceship parked in the start corner ---- */
  const ship = new THREE.Group();
  ship.position.set(SHIP_PAD.x, 0, SHIP_PAD.z);
  ship.rotation.y = -Math.PI * 0.75;
  const shipHull = lvl(new THREE.MeshStandardMaterial({ color: 0x262c34, roughness: 0.5, metalness: 0.6 }));
  const shipTrim = lvl(new THREE.MeshStandardMaterial({ color: 0xd9a020, roughness: 0.45, metalness: 0.5 }));
  const shipGlass = lvl(new THREE.MeshBasicMaterial({ color: 0x44d8ff, transparent: true, opacity: 0.55 }));
  const shipBeacon = lvl(new THREE.MeshBasicMaterial({ color: 0x226655 }));
  const hull = new THREE.Mesh(new THREE.BoxGeometry(2.6, 1.8, 3.6), shipHull);
  hull.position.y = 1.05; hull.castShadow = true; ship.add(hull);
  const nose = new THREE.Mesh(new THREE.ConeGeometry(1.4, 1.6, 4), shipHull);
  nose.rotation.x = Math.PI / 2; nose.rotation.y = Math.PI / 4; nose.position.set(0, 1.0, 2.5); ship.add(nose);
  const cockpit = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.7, 0.9), shipGlass);
  cockpit.position.set(0, 1.45, 1.55); ship.add(cockpit);
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.68, 0.14, 3.62), shipTrim);
  stripe.position.y = 1.1; ship.add(stripe);
  const ramp = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.1, 1.4), shipTrim);
  ramp.position.set(0, 0.15, -2.1); ramp.rotation.x = 0.2; ship.add(ramp);
  const beaconMesh = new THREE.Mesh(new THREE.SphereGeometry(0.2, 10, 8), shipBeacon);
  beaconMesh.position.set(0, 2.15, -1.6); ship.add(beaconMesh);
  startGroup.add(ship);

  scene.add(group);
  current = { group, lamps, pool, rooms, cull: cullDistance(look), press, shipBeacon };
  return current;
}

/** Build the 3D Safehouse Shop + Spaceship Crash world (used during 'travel' and 'clear'). */
export function buildShopScene(): ShopSceneRT {
  disposeCurrent();
  applyAtmosphere(0x06080c, 0.015, 0xffe4b8, 0.65);
  const tx = getTextures();
  const group = new THREE.Group();
  const shopRoom = new THREE.Group();
  group.add(shopRoom);

  const floorMat = new THREE.MeshStandardMaterial({ map: tx.metal, color: 0x555c66, roughness: 0.6, metalness: 0.4 });
  const wallMat = new THREE.MeshStandardMaterial({ map: tx.concrete, color: 0x454a52, roughness: 0.85 });
  const woodMat = new THREE.MeshStandardMaterial({ map: tx.wood, color: 0x8b6239, roughness: 0.7 });
  const steelMat = new THREE.MeshStandardMaterial({ color: 0x22262e, roughness: 0.5, metalness: 0.65 });
  const goldMat = new THREE.MeshStandardMaterial({ color: 0xd9a020, roughness: 0.4, metalness: 0.5 });

  // Shop floor & room (x: 0..18, z: 0..11.5)
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(SHOP_SIZE, 12.5), floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(SHOP_SIZE / 2, 0, 6.25);
  floor.receiveShadow = true;
  shopRoom.add(floor);

  const ceil = new THREE.Mesh(new THREE.PlaneGeometry(SHOP_SIZE, 12.5), steelMat);
  ceil.rotation.x = Math.PI / 2;
  ceil.position.set(SHOP_SIZE / 2, 4.2, 6.25);
  shopRoom.add(ceil);

  const addWall = (w: number, h: number, d: number, x: number, y: number, z: number): void => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wallMat);
    m.position.set(x, y, z);
    m.receiveShadow = true;
    shopRoom.add(m);
  };
  addWall(SHOP_SIZE, 4.2, 0.5, SHOP_SIZE / 2, 2.1, 0.25);     // back wall
  addWall(0.5, 4.2, 12.5, 0.25, 2.1, 6.25);                    // left wall
  addWall(0.5, 4.2, 12.5, SHOP_SIZE - 0.25, 2.1, 6.25);        // right wall
  // Storefront wall at z = 11.8 with a wide opening (x: 6..12) where the spaceship crashes in
  addWall(6.0, 4.2, 0.5, 3.0, 2.1, 11.8);
  addWall(6.0, 4.2, 0.5, 15.0, 2.1, 11.8);
  addWall(6.0, 1.0, 0.5, 9.0, 3.7, 11.8);

  // Warm shop lights
  const shopLight = new THREE.PointLight(0xffcf88, 28, 22, 1.5);
  shopLight.position.set(9, 3.6, 5.5);
  shopRoom.add(shopLight);
  const rackLight = new THREE.PointLight(0x88ffcc, 14, 10, 1.5);
  rackLight.position.set(9, 2.8, 4.8);
  shopRoom.add(rackLight);

  // 3D Shop Display Rack at z = 4.0
  const rack = new THREE.Group();
  rack.position.set(9, 0, 4.1);
  const addRackBox = (w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number): void => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z); m.castShadow = true; rack.add(m);
  };
  for (const px of [-2.8, -0.95, 0.95, 2.8]) addRackBox(0.1, 2.1, 0.9, steelMat, px, 1.05, 0);
  addRackBox(5.8, 0.08, 0.95, woodMat, 0, 0.62, 0.15);   // lower shelf
  addRackBox(5.8, 0.08, 0.95, woodMat, 0, 1.35, 0);      // upper shelf
  addRackBox(5.8, 0.28, 0.12, goldMat, 0, 2.0, 0.42);    // header beam
  shopRoom.add(rack);

  // 6 distinct 3D items arranged on the rack
  const rackItems: THREE.Group[] = [];
  const makeItemModel = (idx: number): THREE.Group => {
    const g = new THREE.Group();
    if (idx === 0) { // Stamina: Amber Energy Canister
      const body = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.42, 12), new THREE.MeshStandardMaterial({ color: 0xd99b26, roughness: 0.3, emissive: 0x442200 }));
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.16, 0.08, 12), steelMat);
      cap.position.y = 0.25; g.add(body, cap);
    } else if (idx === 1) { // Strength: Heavy Dumbbell
      const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.56, 8), steelMat);
      bar.rotation.z = Math.PI / 2;
      const w1 = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.12, 12), goldMat);
      w1.rotation.z = Math.PI / 2; w1.position.x = -0.22;
      const w2 = w1.clone(); w2.position.x = 0.22;
      g.add(bar, w1, w2);
    } else if (idx === 2) { // Speed: Cyan Thruster Boot
      const boot = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.32, 0.34), new THREE.MeshStandardMaterial({ color: 0x30c8ff, roughness: 0.35, emissive: 0x083344 }));
      const sole = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.08, 0.38), steelMat);
      sole.position.y = -0.16; g.add(boot, sole);
    } else if (idx === 3) { // Flashlight: Tactical Spotlight
      const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.36, 10), steelMat);
      handle.rotation.x = Math.PI / 2;
      const head = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.07, 0.14, 12), goldMat);
      head.rotation.x = Math.PI / 2; head.position.z = -0.2;
      const lens = new THREE.Mesh(new THREE.SphereGeometry(0.11, 10, 8), new THREE.MeshBasicMaterial({ color: 0xfff2c0 }));
      lens.position.z = -0.24; g.add(handle, head, lens);
    } else if (idx === 4) { // Vitality: Red Medkit Box
      const box = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.3, 0.18), new THREE.MeshStandardMaterial({ color: 0xc92a2a, roughness: 0.4 }));
      const crossMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
      const c1 = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.05, 0.2), crossMat);
      const c2 = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.18, 0.2), crossMat);
      g.add(box, c1, c2);
    } else { // Flares x2: Flare Bundle
      const fMat = new THREE.MeshStandardMaterial({ color: 0xff5522, roughness: 0.4, emissive: 0x331100 });
      for (const ox of [-0.08, 0.08]) {
        const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.42, 8), fMat);
        stick.position.x = ox; stick.rotation.z = ox * 1.2; g.add(stick);
      }
    }
    return g;
  };
  SHOP_RACK_POS.forEach(([x, y, z], i) => {
    const item = makeItemModel(i);
    item.position.set(x, y, z);
    shopRoom.add(item);
    rackItems.push(item);
  });

  // Spaceship Cabin (z: 12.2 .. 16.4, x: 7.2 .. 10.8)
  const ship = new THREE.Group();
  ship.position.set(9, 0, 14.2);
  const sFloor = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.16, 4.4), steelMat);
  sFloor.position.y = 0.08; ship.add(sFloor);
  const sRoof = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.16, 4.4), steelMat);
  sRoof.position.y = 2.85; ship.add(sRoof);
  for (const sx of [-1.75, 1.75]) {
    const sWall = new THREE.Mesh(new THREE.BoxGeometry(0.16, 2.75, 4.4), steelMat);
    sWall.position.set(sx, 1.45, 0); ship.add(sWall);
    const strip = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.08, 3.8), new THREE.MeshBasicMaterial({ color: 0x44e5ff }));
    strip.position.set(sx * 0.94, 2.1, 0); ship.add(strip);
  }
  const backW = new THREE.Mesh(new THREE.BoxGeometry(3.6, 2.75, 0.16), steelMat);
  backW.position.set(0, 1.45, 2.2); ship.add(backW);
  const dash = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.75, 0.45), goldMat);
  dash.position.set(0, 0.5, -1.9); ship.add(dash);
  const shipLight = new THREE.PointLight(0x66e0ff, 12, 10, 1.5);
  shipLight.position.set(0, 2.4, 0); ship.add(shipLight);
  group.add(ship);

  // Starfield streaks outside the windshield for the travel sequence
  const stars: THREE.Mesh[] = [];
  const starGeo = new THREE.BoxGeometry(0.08, 0.08, 2.4);
  const starMat = new THREE.MeshBasicMaterial({ color: 0xd8f4ff });
  for (let i = 0; i < 70; i++) {
    const s = new THREE.Mesh(starGeo, starMat);
    s.position.set((Math.random() - 0.5) * 34 + 9, (Math.random() - 0.5) * 18 + 2, -5 - Math.random() * 65);
    group.add(s);
    stars.push(s);
  }

  scene.add(group);
  shopCurrent = { group, shopRoom, ship, stars, rackItems };
  return shopCurrent;
}
