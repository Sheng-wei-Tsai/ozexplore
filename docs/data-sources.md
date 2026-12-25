# Data sources

Check each licence on the publisher's own page before loading or redistributing
data, and record the date you checked. Portals sometimes disagree (data.gov.au vs
the agency catalogue); the agency's record wins.

| Layer | Publisher | Access | Licence (to confirm) | Checked |
|---|---|---|---|---|
| Mineral deposits (OZMIN, ERML Lite) | Geoscience Australia | WFS `services.ga.gov.au/gis/earthresource/wfs` | CC BY 4.0 per GA catalogue; data.gov.au lists "not specified" | not yet |
| Queensland mines and mineral occurrences (MINOCC) | State of Queensland, Geological Survey of Queensland | [Point layer 12](https://spatial-gis.information.qld.gov.au/arcgis/rest/services/GeoscientificInformation/MiningResources/MapServer/12) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) per the [dataset catalogue](https://www.data.qld.gov.au/dataset/ds000004) and [map service catalogue](https://www.data.qld.gov.au/dataset/queensland-resource-web-map-service-json) | 2026-12-06 |
| Tenements: Western Australia | DMIRS (DMIRS-003) | WFS / download via data.wa.gov.au | CC BY 4.0 on the WA catalogue (data.gov.au says CC BY 3.0 AU) | not yet |
| Tenements: Victoria | Earth Resources (MINTEN) | WFS via discover.data.vic.gov.au | CC BY 4.0 | not yet |
| Tenements: New South Wales | NSW Exploration and Mining Titles | WFS / CSV / shapefile | to confirm | not yet |
| Tenements: South Australia | SA mineral tenements | download | CC BY 3.0 AU, last updated 2020 | not yet |
| Tenements: Queensland | to find (Queensland Spatial Catalogue) | — | — | not yet |
| Tenements: NT, TAS | to find | — | — | not yet |

Before writing a mapping for a source, fetch its schema (WFS `DescribeFeatureType`)
or one sample feature and copy the field names exactly. Don't guess them.

Attribution text for the map footer is collected here as each source is added.

### Queensland MINOCC

Credit: © State of Queensland, Geological Survey of Queensland (GSQ), Queensland Mineral Occurrence Data (MINOCC), CC BY 4.0. The map links the source and licence. The [GSQ Open Data Portal](https://www.business.qld.gov.au/industries/mining-energy-water/resources/minerals-coal/online-services/gsq-open-data-portal) is the institutional contact route.

The downloader requests WGS84 points, uses the published site number as the import key, and assigns QLD to this state layer. It combines the primary and additional commodity codes and removes the publisher's parenthesised occurrence-size qualifiers. Status is the source's recorded classification. It can describe historical workings or an occurrence and does not establish present operations. Only site attributes are imported.

### Regional atlas sources checked 2026-12-06

| Source and attribution | Licence | Import and adaptation |
|---|---|---|
| [State of Western Australia, MINEDEX](https://catalogue.data.wa.gov.au/dataset/minedex-dmirs-001) | CC BY 4.0 | Public records only. Site code, title, commodities, stage and WGS84 point. |
| [State of Victoria, MINSITE](https://discover.data.vic.gov.au/dataset/mines-and-mineral-occurrence-sites) | CC BY 4.0 | Site ID, name, primary and secondary commodities and point. |
| [State of NSW, Geological Survey, MetIndEx](https://data.nsw.gov.au/data/dataset/nsw-mineral-occurrences) | Creative Commons Attribution, as listed by Data.NSW | Occurrence ID, name, major/minor commodities and point. |
| [State of Tasmania, Mineral Resources Tasmania, Mineral Occurrences](https://www.mrt.tas.gov.au/products/digital_data/data_downloads/mineral_occurrences_data) | [CC BY 3.0 Australia](https://www.mrt.tas.gov.au/products/digital_data) | Deposit ID, name, commodities, operating status and point. |
| [State of Queensland, Mines Permits Current](https://www.data.qld.gov.au/dataset/queensland-mines-permits-current-web-map-service) | CC BY 4.0 | Mineral and coal exploration, development, claims and mining lease application and grant permit areas. Combine parts by permit ID. Exclude holders and access corridors. |
| [Australian Bureau of Statistics, ASGS 2021 State and Territory boundaries](https://geo.abs.gov.au/arcgis/rest/services/ASGS2021/STE/MapServer/1) | CC BY 4.0 | Generalised and rounded for regional orientation. |

The regional import excludes unnamed or unidentifiable sites and coordinates outside the regional bounding box. It collapses exact duplicates and excludes conflicting records sharing a source ID. Counts represent publisher records, including historical workings and occurrences. A saved region is a dated snapshot. Source operating status is not independently verified.
