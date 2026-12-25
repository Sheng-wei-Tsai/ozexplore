"""Load a complete fetch_atlas qld-permits snapshot into the configured PostGIS DB."""
import csv
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

rows = json.loads(Path(sys.argv[1]).read_text())["features"]
if not rows:
    raise SystemExit("Empty permit snapshot")
with tempfile.TemporaryFile(mode="w+") as script:
    script.write("""BEGIN;
CREATE TEMP TABLE incoming (id text PRIMARY KEY, label text NOT NULL, kind text, status text, shape json);
COPY incoming FROM STDIN WITH (FORMAT csv);
""")
    writer = csv.writer(script, lineterminator="\n")
    for row in rows:
        p = row["properties"]
        writer.writerow([p["id"], p["label"], p["kind"], p["status"], json.dumps(row["geometry"])])
    script.write(r"""\.
CREATE TEMP TABLE prepared AS
SELECT *, ST_Multi(ST_CollectionExtract(ST_UnaryUnion(ST_MakeValid(ST_GeomFromGeoJSON(shape))), 3)) AS g
FROM incoming;
ALTER TABLE prepared ADD CHECK (NOT ST_IsEmpty(g) AND ST_IsValid(g) AND
    ST_CoveredBy(g,ST_MakeEnvelope(137,-30,155,-8,4326)));
INSERT INTO tenements (id,source,state,label,kind,status,geom,geom_3857)
SELECT 'QLD:'||id,'qld-current','QLD',label,kind,status,g,ST_Transform(g,3857) FROM prepared
ON CONFLICT (id) DO UPDATE SET label=excluded.label,kind=excluded.kind,status=excluded.status,
    geom=excluded.geom,geom_3857=excluded.geom_3857,updated_at=now();
DELETE FROM tenements
WHERE source = 'qld-current'
  AND NOT EXISTS (SELECT 1 FROM prepared WHERE 'QLD:' || prepared.id = tenements.id);
COMMIT;
""")
    script.seek(0)
    subprocess.run(["psql", "-X", "-v", "ON_ERROR_STOP=1", os.environ["DATABASE_URL"]], stdin=script, check=True)
