// The names a Mission's water pools go by: each pool's own CWater id, and its states as the triggers
// name them. Shared by the water writer (write-water.ts) and the triggers that change a pool's state.

import type { WaterPool } from "../domain/mission-blueprint.js";

/** The bytes t3Water gives an area's CWater id, null-padded: an id has one fewer at most. */
export const WATER_NAME_BYTES = 40;

/** The pool's own CWater id: its type plus the pool id in TitleCase ("Agria_TemplePit"). */
export function poolWaterId(pool: WaterPool): string {
  const suffix = pool.id
    .split(/[-_]/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("");
  const id = `${pool.type}_${suffix}`;
  if (id.length >= WATER_NAME_BYTES) throw new Error(`Water pool ${pool.id}: CWater id ${id} is longer than ${WATER_NAME_BYTES - 1} characters`);
  return id;
}

/** A pool's state as the triggers name it: "default" is the CWater's first state. */
export function poolStateValue(pool: WaterPool, state: string): string {
  return `${poolWaterId(pool)}|${state === "default" ? "[Default]" : state}`;
}
