declare const { depth }: { depth: number };
declare const [height, width]: [number, number];
declare const dimensions_d_depth: typeof depth;
declare const dimensions_d_height: typeof height;
declare const dimensions_d_width: typeof width;
declare namespace dimensions_d {
  export {
    dimensions_d_depth as depth,
    dimensions_d_height as height,
    dimensions_d_width as width,
  };
}
export { dimensions_d as Dimensions };
