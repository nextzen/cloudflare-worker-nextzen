import { PMTiles, ResolvedValueCache, Source } from "pmtiles";
import { cropToChild } from "./crop";

export interface PMTilesEnv {
	R2: R2Bucket,
	// An https URL, or "r2:<key>" for an object in the R2 bucket.
	// Leave either one empty to serve that tileset the old way
	VECTOR_PMTILES_URL?: string,
	TERRAIN_PMTILES_URL?: string,
}

// Only the URLs whose contents the PMTiles files match. Other sizes and formats fall through.
const VECTOR_PATH = /^\/tilezen\/vector\/v1\/512\/all\/(\d+)\/(\d+)\/(\d+)\.mvt$/;
const TERRAIN_PATH = /^\/tilezen\/terrain\/v1\/512\/terrarium\/(\d+)\/(\d+)\/(\d+)\.png$/;

// Kept between requests so the PMTiles headers and directories aren't re-read every time.
// ResolvedValueCache because Workers can't share in-flight promises across requests.
const directoryCache = new ResolvedValueCache();
const archives = new Map<string, PMTiles>();

function r2Source(bucket: R2Bucket, key: string): Source {
	return {
		getKey: () => `r2:${key}`,
		getBytes: async (offset: number, length: number) => {
			const object = await bucket.get(key, { range: { offset, length } });
			if (!object) throw new Error(`${key} is not in the bucket`);
			return { data: await object.arrayBuffer() };
		},
	};
}

function archive(url: string, env: PMTilesEnv): PMTiles {
	let pmtiles = archives.get(url);
	if (!pmtiles) {
		pmtiles = new PMTiles(url.startsWith("r2:") ? r2Source(env.R2, url.slice(3)) : url, directoryCache);
		archives.set(url, pmtiles);
	}
	return pmtiles;
}

function tileResponse(body: ArrayBuffer | Uint8Array, contentType: string): Response {
	return new Response(body, {
		headers: {
			"content-type": contentType,
			"cache-control": "public, max-age=3600, s-maxage=1800",
			"access-control-allow-origin": "*",
		},
	});
}

// Returns null when the request isn't something the PMTiles files can answer.
export async function fromPMTiles(pathname: string, env: PMTilesEnv): Promise<Response | null> {
	const vector = env.VECTOR_PMTILES_URL ? pathname.match(VECTOR_PATH) : null;
	if (vector) {
		const [z, x, y] = vector.slice(1).map(Number);
		const pmtiles = archive(env.VECTOR_PMTILES_URL!, env);
		const { maxZoom } = await pmtiles.getHeader();

		if (z <= maxZoom) {
			const tile = await pmtiles.getZxy(z, x, y);
			return tile ? tileResponse(tile.data, "application/x-protobuf") : null;
		}
		if (z === maxZoom + 1) {
			const parent = await pmtiles.getZxy(maxZoom, x >> 1, y >> 1);
			return parent ? tileResponse(cropToChild(parent.data, x & 1, y & 1), "application/x-protobuf") : null;
		}
		return null;
	}

	const terrain = env.TERRAIN_PMTILES_URL ? pathname.match(TERRAIN_PATH) : null;
	if (terrain) {
		const [z, x, y] = terrain.slice(1).map(Number);
		const tile = await archive(env.TERRAIN_PMTILES_URL!, env).getZxy(z, x, y);
		// Mapterhorn is WebP, even though the URL ends in .png
		return tile ? tileResponse(tile.data, "image/webp") : null;
	}

	return null;
}
