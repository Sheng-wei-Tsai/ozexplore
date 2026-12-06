"""Build versioned regional snapshots from the validated local atlas downloads."""
import gzip, hashlib, json
from urllib.parse import urlencode
from urllib.request import urlopen
from pathlib import Path
from datetime import datetime, timezone
out = Path("web/public/atlas")
out.mkdir(exist_ok=True, parents=True)
params = dict(where="state_code_2021 IN ('1','2','3','4','5','6','7','8')", outFields="state_name_2021", returnGeometry="true", outSR=4326, maxAllowableOffset=0.018, geometryPrecision=3, f="geojson")
url = "https://geo.abs.gov.au/arcgis/rest/services/ASGS2021/STE/MapServer/1/query?"
with urlopen(url + urlencode(params), timeout=90) as response:
    land = json.load(response)
if len(land["features"]) != 8:
    raise ValueError("Incomplete ABS boundaries")
(out / "australia.json").write_text(json.dumps(land,separators=(",",":")))
index = {}
for state, source, filename in [('QLD','qld-minocc','qld-minocc'),('WA','wa-minedex','wa'),('VIC','vic-minsite','vic'),('TAS','tas-mrt','tas'),('NSW','nsw-metindex','nsw')]:
    rows = []
    for f in json.loads(Path(f'data/{filename}.geojson').read_text())['features']:
        p = f['properties']
        rows.append([source+':'+str(p['site_no']), p.get('name') or p.get('occur_name'), *f['geometry']['coordinates'][:2], p['commodities'], p.get('status') or p.get('mine_status')])
    permits = json.loads(Path('data/qld-permits.geojson').read_text())['features'] if state=='QLD' else []
    blob = gzip.compress(json.dumps([rows,permits],separators=(',',':')).encode(),mtime=0)
    name = state+'-'+hashlib.sha256(blob).hexdigest()[:16]+'.gz'
    (out/name).write_bytes(blob)
    index[state] = dict(file=name,count=len(rows),bytes=len(blob),built=datetime.now(timezone.utc).date().isoformat())
(out/'index.json').write_text(json.dumps(index))
