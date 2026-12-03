# 1. Vector tiles generated in PostGIS

**Status:** accepted (December 2026)

## Context

Web maps that fetch features as GeoJSON and draw them with DOM/SVG or canvas
layers (e.g. Leaflet vector layers) slow down badly with thousands of overlapping
polygons: the browser parses everything, holds it in memory, and redraws on every
filter change.

## Decision

Serve Mapbox Vector Tiles built by PostGIS: `ST_TileEnvelope` for the tile bounds,
a GiST index on a pre-projected `geom_3857` column to select candidates,
`ST_SimplifyPreserveTopology` with a zoom-based tolerance (about a quarter pixel),
`ST_AsMVTGeom` to clip and quantise, `ST_AsMVT` to encode. Filters are SQL
predicates and part of the tile URL, so every filter combination is cacheable.
Tenements are not drawn below zoom 6.

## Consequences

- The browser only receives what's visible, simplified for the zoom, and MapLibre
  draws it on the GPU.
- Each tile is one indexed query; the API adds an LRU cache and HTTP caching.
- Geometry is stored twice (4326 for output, 3857 for tiles): more disk, no
  per-request reprojection.
