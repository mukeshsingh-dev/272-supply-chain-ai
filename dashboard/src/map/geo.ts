// US map geometry for the supply map. Uses the Albers USA projection (which insets Alaska and Hawaii)
// fitted to a fixed 960x600 SVG viewBox, and precomputes the state, border and outline paths once
// at module load.
import { geoAlbersUsa, geoPath } from "d3-geo";
import type { FeatureCollection, MultiLineString } from "geojson";
import { feature, mesh } from "topojson-client";
import type { GeometryCollection, Topology } from "topojson-specification";
import statesTopology from "us-atlas/states-10m.json";

export const MAP_WIDTH = 960;
export const MAP_HEIGHT = 600;

const topology = statesTopology as unknown as Topology<{ states: GeometryCollection; nation: GeometryCollection }>;
const states = feature(topology, topology.objects.states) as unknown as FeatureCollection;
// a !== b keeps only arcs shared by two states, i.e. interior borders without the coastline.
const borders = mesh(topology, topology.objects.states, (a, b) => a !== b) as MultiLineString;
const nation = mesh(topology, topology.objects.nation) as MultiLineString;

/** Projection fitted to the viewBox with a 16px margin on every side. */
export const projection = geoAlbersUsa().fitExtent(
  [
    [16, 16],
    [MAP_WIDTH - 16, MAP_HEIGHT - 16],
  ],
  states,
);

const path = geoPath(projection);

export const STATE_PATHS = states.features.map((f, index) => ({ id: String(f.id ?? index), d: path(f) ?? "" }));
export const BORDER_PATH = path(borders) ?? "";
export const NATION_PATH = path(nation) ?? "";

/** Longitude/latitude to SVG x/y; null for points outside the projection's coverage. */
export function project(longitude: number, latitude: number): [number, number] | null {
  return projection([longitude, latitude]) ?? null;
}

/**
 * SVG path for one segment of a donut ring centred on (cx, cy). Angles are radians, measured clockwise
 * from 12 o'clock. Used to draw the stock-mix ring on each warehouse marker.
 */
export function arcPath(cx: number, cy: number, radius: number, inner: number, start: number, end: number): string {
  const sweep = end - start;
  if (sweep <= 0) return "";
  // A full circle cannot be one SVG arc (start equals end), so draw it as two halves. The inner ring
  // runs the opposite way, which leaves a hole under the default nonzero fill rule.
  if (sweep >= Math.PI * 2 - 1e-6) {
    return [
      `M ${cx + radius} ${cy}`,
      `A ${radius} ${radius} 0 1 1 ${cx - radius} ${cy}`,
      `A ${radius} ${radius} 0 1 1 ${cx + radius} ${cy}`,
      `M ${cx + inner} ${cy}`,
      `A ${inner} ${inner} 0 1 0 ${cx - inner} ${cy}`,
      `A ${inner} ${inner} 0 1 0 ${cx + inner} ${cy}`,
      "Z",
    ].join(" ");
  }
  const large = sweep > Math.PI ? 1 : 0;
  // sin/cos are swapped and y negated so angle 0 points up and grows clockwise (SVG y points down).
  const point = (r: number, angle: number) => [cx + r * Math.sin(angle), cy - r * Math.cos(angle)];
  const [x0, y0] = point(radius, start);
  const [x1, y1] = point(radius, end);
  const [x2, y2] = point(inner, end);
  const [x3, y3] = point(inner, start);
  return `M ${x0} ${y0} A ${radius} ${radius} 0 ${large} 1 ${x1} ${y1} L ${x2} ${y2} A ${inner} ${inner} 0 ${large} 0 ${x3} ${y3} Z`;
}
