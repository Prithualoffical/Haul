import { SHOP, SHOP_RACK_POS, SHOP_SIZE, WALL_H, type ShopItem, type ShopKey } from './config';
import { Nav } from './nav';
import { S } from './state';

/** Price grows with how many times the team already bought that upgrade. Flares are a flat price. */
export function priceOf(key: ShopKey): number {
  const item = SHOP.find(s => s.key === key);
  if (!item) return Infinity;
  if (key === 'flare') return item.base;
  return Math.round((item.base * (1 + 0.5 * S.upg[key])) / 10) * 10;
}

export function ownedOf(key: ShopKey): string {
  return key === 'flare' ? `${S.flares} left` : `Lv ${S.upg[key]}`;
}

/** Pure purchase rule (host-side): returns the new wallet or null if the team can't afford it. */
export function tryBuy(key: ShopKey): boolean {
  const p = priceOf(key);
  if (S.wallet < p) return false;
  S.wallet -= p;
  if (key === 'flare') S.flares += 2;
  else S.upg[key]++;
  return true;
}

/** Walkable Nav grid for the 3D Safehouse Shop + Spaceship cabin. */
export function makeShopNav(): Nav {
  return new Nav([
    { x1: 0, z1: 0, x2: SHOP_SIZE, z2: 0.6, h: WALL_H },
    { x1: 0, z1: 0, x2: 0.6, z2: 12.2, h: WALL_H },
    { x1: SHOP_SIZE - 0.6, z1: 0, x2: SHOP_SIZE, z2: 12.2, h: WALL_H },
    { x1: 0, z1: 11.5, x2: 6.2, z2: 12.2, h: WALL_H },
    { x1: 11.8, z1: 11.5, x2: SHOP_SIZE, z2: 12.2, h: WALL_H },
    // Ship cabin walls (x: 7.2..10.8, z: 12.0..16.2)
    { x1: 6.8, z1: 12.0, x2: 7.4, z2: 16.4, h: WALL_H },
    { x1: 10.6, z1: 12.0, x2: 11.2, z2: 16.4, h: WALL_H },
    { x1: 7.0, z1: 16.0, x2: 11.0, z2: 16.6, h: WALL_H },
    // Display rack
    { x1: 6.1, z1: 3.6, x2: 11.9, z2: 4.6, h: 2.1 },
  ], SHOP_SIZE);
}

/** Closest rack item along a look ray inside the 3D Shop. */
export function pickRackItem(
  eye: { x: number; y: number; z: number },
  dir: { x: number; y: number; z: number },
  maxD = 4,
): { idx: number; item: ShopItem } | null {
  let best = -1, bt = Infinity;
  for (let i = 0; i < SHOP_RACK_POS.length; i++) {
    const [rx, ry, rz] = SHOP_RACK_POS[i];
    const vx = rx - eye.x, vy = ry - eye.y, vz = rz - eye.z;
    const t = vx * dir.x + vy * dir.y + vz * dir.z;
    if (t < 0 || t > maxD) continue;
    const px = vx - dir.x * t, py = vy - dir.y * t, pz = vz - dir.z * t;
    if (Math.hypot(px, py, pz) < 0.48 && t < bt) { bt = t; best = i; }
  }
  return best >= 0 && SHOP[best] ? { idx: best, item: SHOP[best] } : null;
}
