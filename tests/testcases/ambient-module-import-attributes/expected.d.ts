interface Styles {
  a: string;
}
declare module "*.css" with { type: "css" } {
  export const sheet: Styles;
}
declare module "*.txt" with { type: "text" } {
  export const text: string;
}
declare const s: Styles;
export { s };
