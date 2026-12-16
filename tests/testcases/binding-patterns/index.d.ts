declare const key: unique symbol;
type Dimensions = [number, number];
export declare const [width, height]: Dimensions;
export declare const { depth }: { depth: number };
export declare const [head, ...tail]: [number, string, boolean];
export declare const { title: renamed, ...others }: { title: string; total: number; active: boolean };
export declare const { data: { value } }: { data: { value: string } };
export declare const { [key]: keyed }: { [key]: number };
export declare namespace Nested {
    const [x, y]: [number, string];
}
