import type { Styles } from "./styles";
declare module "*.css" with { type: "css" } {
  export const sheet: Styles;
}
declare module "*.txt" with { type: "text" } {
  export const text: string;
}
export declare const s: Styles;
