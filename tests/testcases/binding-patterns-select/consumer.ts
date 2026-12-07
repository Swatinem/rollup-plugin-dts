import { depth, inputDepth, tail } from "lib/index";
// @ts-expect-error width and head are not exported
import { width, head } from "lib/index";

export const b = depth;
export const n = inputDepth;
export const t = tail;
