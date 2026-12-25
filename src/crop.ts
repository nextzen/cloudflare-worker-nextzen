import { VectorTile } from "@mapbox/vector-tile";
import Protobuf from "pbf";
import vtpbf from "vt-pbf";

type Point = { x: number, y: number };

const POINT = 1;
const LINE = 2;

// Cuts one quadrant (col, row) out of a tile, producing the child tile one zoom deeper.
// The child has half the extent, so coordinates only need to be shifted, not scaled.
export function cropToChild(data: ArrayBuffer, col: number, row: number): Uint8Array {
	const tile = new VectorTile(new Protobuf(new Uint8Array(data)));
	const layers: Record<string, any> = {};

	for (const name in tile.layers) {
		const layer = tile.layers[name];
		const extent = layer.extent / 2;
		const features: any[] = [];

		for (let i = 0; i < layer.length; i++) {
			const feature = layer.feature(i);
			const shifted: Point[][] = feature.loadGeometry().map((ring: Point[]) =>
				ring.map(p => ({ x: p.x - col * extent, y: p.y - row * extent })));

			let geometry: Point[][];
			if (feature.type === POINT) {
				geometry = shifted.filter(([p]) => p.x >= 0 && p.x < extent && p.y >= 0 && p.y < extent);
			} else if (name === "buildings") {
				// Tilezen doesn't cut buildings at tile edges, it keeps any that touch the tile
				geometry = overlaps(shifted.flat(), extent) ? shifted : [];
			} else if (feature.type === LINE) {
				geometry = shifted.flatMap(line => clipLine(line, extent));
			} else {
				geometry = shifted.map(ring => clipRing(ring, extent)).filter(ring => ring.length >= 4);
			}

			if (geometry.length) {
				features.push({
					id: feature.id,
					type: feature.type,
					properties: feature.properties,
					loadGeometry: () => geometry,
				});
			}
		}

		if (features.length) {
			layers[name] = {
				name,
				version: layer.version,
				extent,
				length: features.length,
				feature: (i: number) => features[i],
			};
		}
	}

	return vtpbf.fromVectorTileJs({ layers } as any);
}

function overlaps(points: Point[], extent: number): boolean {
	const xs = points.map(p => p.x);
	const ys = points.map(p => p.y);
	return Math.max(...xs) > 0 && Math.min(...xs) < extent && Math.max(...ys) > 0 && Math.min(...ys) < extent;
}

// The four edges of the square [0, extent], each as a signed distance that is >= 0 inside.
function edges(extent: number): ((p: Point) => number)[] {
	return [p => p.x, p => extent - p.x, p => p.y, p => extent - p.y];
}

function intersect(a: Point, b: Point, da: number, db: number): Point {
	const t = da / (da - db);
	return { x: Math.round(a.x + (b.x - a.x) * t), y: Math.round(a.y + (b.y - a.y) * t) };
}

function clipLine(line: Point[], extent: number): Point[][] {
	let parts = [line];
	for (const distance of edges(extent)) {
		const next: Point[][] = [];
		for (const part of parts) {
			let current: Point[] = [];
			for (let i = 0; i < part.length; i++) {
				const p = part[i];
				const d = distance(p);
				if (i > 0) {
					const prev = part[i - 1];
					const dPrev = distance(prev);
					if ((dPrev < 0) !== (d < 0)) {
						current.push(intersect(prev, p, dPrev, d));
					}
				}
				if (d >= 0) {
					current.push(p);
				} else {
					if (current.length > 1) next.push(current);
					current = [];
				}
			}
			if (current.length > 1) next.push(current);
		}
		parts = next;
	}
	return parts;
}

// Sutherland-Hodgman. Rings arrive closed (first point repeated) and are returned closed.
function clipRing(ring: Point[], extent: number): Point[] {
	let points = ring.slice(0, -1);
	for (const distance of edges(extent)) {
		const next: Point[] = [];
		for (let i = 0; i < points.length; i++) {
			const p = points[i];
			const prev = points[(i + points.length - 1) % points.length];
			const d = distance(p);
			const dPrev = distance(prev);
			if ((dPrev < 0) !== (d < 0)) next.push(intersect(prev, p, dPrev, d));
			if (d >= 0) next.push(p);
		}
		points = next;
	}
	return area(points) === 0 ? [] : [...points, points[0]];
}

function area(points: Point[]): number {
	return points.reduce((sum, p, i) => {
		const q = points[(i + 1) % points.length];
		return sum + p.x * q.y - q.x * p.y;
	}, 0);
}
