declare module "world-atlas/countries-110m.json" {
  import type { GeometryCollection, Topology } from "topojson-specification";

  type WorldAtlasObjects = {
    readonly countries: GeometryCollection<{ readonly name: string }>;
    readonly land: GeometryCollection;
  };

  const topology: Topology<WorldAtlasObjects>;
  export default topology;
}
