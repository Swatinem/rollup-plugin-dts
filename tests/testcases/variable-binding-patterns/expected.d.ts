declare const [width, height]: [number, number];
declare const { depth }: { depth: number };
interface Size {
  n: number;
}
declare const [first, ...rest]: [Size, ...string[]];
declare const [, second]: [number, boolean];
declare const {
  x: localX,
  inner: { y },
}: {
  x: number;
  inner: { y: string };
};
export { depth, first, height, localX, rest, second, width, y };
