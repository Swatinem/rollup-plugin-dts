import { width, height, depth, x, y, z, flag, end, type WidthType } from "lib/index";

export const n: WidthType = width + x;
export const s: height = height + y;
export const d: depth = depth;
export const b = z && flag;
export const e = end;
