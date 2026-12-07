import { width, height, depth, head, tail, renamed, others, value, keyed, Nested } from "lib/index";

export const n = width + height + depth + head + keyed + Nested.x;
export const t = tail;
export const s = renamed + value + Nested.y;
export const o = others;
// @ts-expect-error width is a number
const wrong: string = width;
