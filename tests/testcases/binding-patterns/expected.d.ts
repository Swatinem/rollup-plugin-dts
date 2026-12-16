declare const key: unique symbol;
type Dimensions = [number, number];
declare const [width, height]: Dimensions;
declare const { depth }: { depth: number };
declare const [head, ...tail]: [number, string, boolean];
declare const { title: renamed, ...others }: { title: string; total: number; active: boolean };
declare const { data: { value } }: { data: { value: string } };
declare const { [key]: keyed }: { [key]: number };
declare namespace Nested {
    const [x, y]: [number, string];
}
export { Nested, depth, head, height, keyed, others, renamed, tail, value, width };
