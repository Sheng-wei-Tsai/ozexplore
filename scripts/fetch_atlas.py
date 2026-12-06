"""Prepare public mineral sites or Queensland permit boundaries for OzExplore."""
import argparse
from collections import Counter
import json
from pathlib import Path
import re
import sys
import tempfile
from urllib.parse import urlencode
from urllib.request import urlopen
from urllib.error import HTTPError, URLError
import time

WA = "https://public-services.slip.wa.gov.au/public/rest/services/SLIP_Public_Services/Industry_and_Mining/MapServer/0"
TAS = "https://data.stategrowth.tas.gov.au/ags/rest/services/MRT/Mineral_Occurrences/MapServer/0"
VIC = "https://opendata.maps.vic.gov.au/geoserver/wfs"
NSW = "https://public-gs.geoscience.nsw.gov.au/geoserver/ows"
QLD = "https://spatial-gis.information.qld.gov.au/arcgis/rest/services/Economy/MinesPermitsCurrent/MapServer"
# Include permit areas, excluding access corridors, moratoria and surface-only overlays.
PERMIT_LAYERS = (2, 3, 5, 6, 8, 9, 22, 25, 34, 36, 40, 44)
BOUNDS = {"wa": (112, -36, 130, -13), "vic": (140.8, -39.5, 150.2, -33.8),
          "nsw": (140.8, -37.7, 154, -28), "tas": (143, -44, 149, -39)}
SYMBOLS = dict(gold="AU", silver="AG", copper="CU", lead="PB", zinc="ZN",
               tin="SN", iron="FE", nickel="NI", cobalt="CO", tungsten="W",
               molybdenum="MO", uranium="U", antimony="SB", manganese="MN",
               bismuth="BI", titanium="TI", lithium="LI", platinum="PT")

def request(url, **params):
    for attempt in range(3):
        try:
            with urlopen(url + "?" + urlencode(params), timeout=90) as response:
                data = json.load(response)
            if "error" in data:
                raise ValueError(data["error"])
            return data
        except (HTTPError, URLError, TimeoutError) as error:
            if attempt == 2 or isinstance(error, HTTPError) and error.code < 500 and error.code != 429:
                raise
            time.sleep(2 ** attempt)

def arcgis(layer, fields, where="1=1", batch_size=400):
    url = layer + "/query"
    inventory = request(url, f="json", where=where, returnIdsOnly="true")
    oid = inventory["objectIdFieldName"]
    ids = sorted(inventory["objectIds"] or [])
    if len(set(ids)) != len(ids):
        raise ValueError("Duplicate object IDs in inventory")
    for start in range(0, len(ids), batch_size):
        batch = ids[start:start + batch_size]
        page = request(url, objectIds=",".join(map(str, batch)), where=where,
                       outFields=",".join([oid, *fields]), returnGeometry="true",
                       outSR=4326, f="geojson")["features"]
        if sorted(f["properties"][oid] for f in page) != batch:
            raise ValueError(f"Incomplete page for {layer}. Retry the snapshot.")
        yield from page

def wfs(url, typename, fields):
    params = dict(service="WFS", version="2.0.0", request="GetFeature",
                  typeNames=typename, outputFormat="application/json",
                  srsName="EPSG:4326", propertyName=",".join([*fields, "geom"]),
                  sortBy=fields[0], count=2000)
    offset = 0
    expected = None
    seen = set()
    while True:
        page = request(url, **params, startIndex=offset)
        expected = int(page["numberMatched"]) if expected is None else expected
        if expected != int(page["numberMatched"]):
            raise ValueError("WFS inventory changed during download")
        for feature in page["features"]:
            if feature["id"] in seen:
                raise ValueError("Repeated WFS feature in paged response")
            seen.add(feature["id"])
            yield feature
        offset += len(page["features"])
        if offset == expected:
            return
        if not page["features"] or offset > expected:
            raise ValueError("Incomplete WFS inventory")

def sites(state):
    if state == "wa":
        keys = ("site_code", "site_title", "site_commo", "site_stage")
        features = arcgis(WA, keys, "confidenti = 'Public'")
    elif state == "tas":
        keys = ("DEPOSIT_ID", "DEPOSIT_NAME", "COMMODITIES", "OPERATIONAL_STATUS")
        features = arcgis(TAS, keys)
    elif state == "nsw":
        keys = ("occurrence_id", "deposit_name", "major_comm", "minor_comm")
        features = wfs(NSW, "mineral-occurrence:mineral_occurrence", keys)
    else:
        keys = ("siteid", "mine_name", "pri_comm", "sec_comm")
        features = wfs(VIC, "open-data-platform:minsite", keys)
    rejected = Counter()
    retained = {}
    conflicts = set()
    west, south, east, north = BOUNDS[state]
    for feature in features:
        data = feature["properties"]
        ident, name, raw, status = (data[k] for k in keys)
        geom = feature.get("geometry") or {}
        xy = geom.get("coordinates") or []
        if ident is None or not str(ident).strip() or not (name or "").strip():
            rejected["missing ID or name"] += 1
            continue
        if geom.get("type") != "Point" or len(xy) < 2 or not (
                west <= xy[0] <= east and south <= xy[1] <= north):
            rejected["invalid or out-of-region coordinate"] += 1
            continue
        if state in ("vic", "nsw"):
            raw = ";".join([raw or "", status or ""])
            status = None  # The feature type is not an operating status.
        codes = [part.strip().lower() for part in re.split(r"[,;|/]", raw or "") if part.strip()]
        props = {"site_no": str(ident), "name": name.strip(), "state": state.upper(),
                 "status": status, "commodities": list(dict.fromkeys(SYMBOLS.get(c, c.upper()) for c in codes))}
        row = {"type": "Feature", "geometry": {"type": "Point", "coordinates": xy[:2]}, "properties": props}
        if ident in conflicts:
            rejected["conflicting ID"] += 1
        elif ident not in retained:
            retained[ident] = row
        elif retained[ident] == row:
            rejected["duplicate row"] += 1
        else:
            del retained[ident]
            conflicts.add(ident)
            rejected["conflicting ID"] += 2
    print(f"{state}: {len(retained)} accepted. Exclusions: {dict(rejected)}", file=sys.stderr)
    return list(retained.values())

def permits():
    fields = ("permitid", "displayname", "permittype", "permitstatus")
    retained = {}
    rejected = Counter()
    for layer in PERMIT_LAYERS:
        for item in arcgis(f"{QLD}/{layer}", fields, batch_size=75):
            p, geom = item["properties"], item.get("geometry") or {}
            if p["permitid"] is None or not p["displayname"] or geom.get("type") not in ("Polygon", "MultiPolygon"):
                rejected[f"missing ID, label or polygon in layer {layer}"] += 1
                continue
            key = str(p["permitid"])
            props = {"id": key, "label": p["displayname"], "kind": p["permittype"], "status": p["permitstatus"]}
            polygons = geom["coordinates"] if geom["type"] == "MultiPolygon" else [geom["coordinates"]]
            if key in retained and retained[key]["properties"] != props:
                raise ValueError(f"Conflicting permit {key}")
            row = retained.setdefault(key, {"type": "Feature", "properties": props,
                                            "geometry": {"type": "MultiPolygon", "coordinates": []}})
            row["geometry"]["coordinates"].extend(polygons)
    print(f"Permit exclusions: {dict(rejected)}", file=sys.stderr)
    return list(retained.values())

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("layer", choices=["wa", "vic", "tas", "nsw", "qld-permits"])
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    rows = permits() if args.layer == "qld-permits" else sites(args.layer)
    if not rows:
        raise SystemExit("Empty snapshot")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", dir=args.output.parent, delete=False) as temp:
        path = Path(temp.name)
        try:
            json.dump({"type":"FeatureCollection", "features":rows}, temp, allow_nan=False, separators=(",", ":"))
            temp.close()
            path.replace(args.output)
        finally:
            path.unlink(missing_ok=True)
    print(f"{args.layer}: wrote {len(rows)} records")
