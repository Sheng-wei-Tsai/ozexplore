-- OzExplore schema. Idempotent: safe to run on every start.
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Mineral deposits and occurrences (points), e.g. Geoscience Australia OZMIN.
CREATE TABLE IF NOT EXISTS deposits (
    id           text PRIMARY KEY,             -- "<source>:<source id>", stable across re-ingests
    source       text NOT NULL,
    name         text NOT NULL,
    commodities  text[] NOT NULL DEFAULT '{}', -- upper-case element symbols or names, e.g. {AU,CU}
    state        text NOT NULL CHECK (state IN ('ACT','NSW','NT','QLD','SA','TAS','VIC','WA','OFFSHORE')),
    status       text,                         -- e.g. operating mine, historic, deposit
    geom         geometry(Point, 4326) NOT NULL,
    geom_3857    geometry(Point, 3857) NOT NULL, -- pre-projected for tile generation
    updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS deposits_geom_3857_gix ON deposits USING gist (geom_3857);
CREATE INDEX IF NOT EXISTS deposits_commodities_gin ON deposits USING gin (commodities);
CREATE INDEX IF NOT EXISTS deposits_state_idx ON deposits (state);
CREATE INDEX IF NOT EXISTS deposits_name_trgm ON deposits USING gin (name gin_trgm_ops);

-- Mining and exploration tenements (polygons) from state agencies.
CREATE TABLE IF NOT EXISTS tenements (
    id           text PRIMARY KEY,             -- "<state>:<tenement id>"
    source       text NOT NULL,
    state        text NOT NULL CHECK (state IN ('ACT','NSW','NT','QLD','SA','TAS','VIC','WA','OFFSHORE')),
    label        text NOT NULL,                -- tenement number as shown by the state, e.g. "E 45/1234"
    kind         text,                         -- exploration licence, mining lease, ...
    status       text,                         -- granted, pending, ...
    holder       text,
    granted_on   date,
    expires_on   date,
    geom         geometry(MultiPolygon, 4326) NOT NULL,
    geom_3857    geometry(MultiPolygon, 3857) NOT NULL,
    updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tenements_geom_3857_gix ON tenements USING gist (geom_3857);
CREATE INDEX IF NOT EXISTS tenements_state_status_idx ON tenements (state, status);
CREATE INDEX IF NOT EXISTS tenements_label_trgm ON tenements USING gin (label gin_trgm_ops);
