export declare const [width, height]: [number, number];
export declare const { depth }: { depth: number };

interface Size {
  n: number;
}

export declare const [first, ...rest]: [Size, ...string[]];
export declare const [, second]: [number, boolean];
export declare const {
  x: localX,
  inner: { y },
}: {
  x: number;
  inner: { y: string };
};
