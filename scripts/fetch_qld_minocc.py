"""Download Queensland MINOCC site points for cmd/ingest (Python 3)."""

import argparse
import json
import re
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import urlencode
from urllib.request import urlopen


QUERY = (
    "https://spatial-gis.information.qld.gov.au/arcgis/rest/services/"
    "GeoscientificInformation/MiningResources/MapServer/12/query"
)
FIELDS = "objectid,site_no,occur_name,mine_status,main_commodity_code,all_commodities"


def query(**params):
    with urlopen(f"{QUERY}?{urlencode(params)}", timeout=60) as response:
        result = json.load(response)
    if "error" in result:
        raise ValueError(result["error"])
    return result


def fetch():
    object_ids = sorted(query(where="1=1", returnIdsOnly="true", f="json")["objectIds"])
    if not object_ids:
        raise ValueError("MINOCC returned an empty site inventory")
    features = []
    site_ids = set()
    for start in range(0, len(object_ids), 500):
        batch = object_ids[start:start + 500]
        page = query(
            objectIds=",".join(map(str, batch)), outFields=FIELDS,
            outSR=4326, returnGeometry="true", f="geojson",
        )["features"]
        if sorted(f["properties"]["objectid"] for f in page) != batch:
            raise ValueError("MINOCC returned an incomplete page; retry the download")
        for feature in page:
            props = feature["properties"]
            site = props["site_no"]
            if site is None or site in site_ids:
                raise ValueError(f"Missing or duplicate site number: {site}")
            site_ids.add(site)
            # Size qualifiers follow commodity codes, e.g. Cu(vs);Pb(vs).
            codes = [props.get("main_commodity_code") or ""]
            for item in (props.get("all_commodities") or "").split(";"):
                codes.append(re.sub(r"\([^()]*\)$", "", item.strip()).strip())
            properties = {
                "site_no": site, "occur_name": props["occur_name"],
                "mine_status": props["mine_status"], "state": "QLD",
                "commodities": list(dict.fromkeys(code for code in codes if code)),
            }
            features.append({
                "type": "Feature", "geometry": feature["geometry"], "properties": properties,
            })
    return {"type": "FeatureCollection", "features": features}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    dest = parser.parse_args().output
    collection = fetch()
    dest.parent.mkdir(parents=True, exist_ok=True)
    temp = None
    try:
        with NamedTemporaryFile("w", dir=dest.parent, delete=False) as output:
            temp = Path(output.name)
            json.dump(collection, output, separators=(",", ":"), allow_nan=False)
        temp.replace(dest)
    finally:
        if temp is not None:
            temp.unlink(missing_ok=True)
    print(f"Saved {len(collection['features'])} MINOCC points to {dest}")


if __name__ == "__main__":
    main()
