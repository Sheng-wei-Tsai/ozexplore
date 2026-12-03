# Data sources

Check each licence on the publisher's own page before loading or redistributing
data, and record the date you checked. Portals sometimes disagree (data.gov.au vs
the agency catalogue); the agency's record wins.

| Layer | Publisher | Access | Licence (to confirm) | Checked |
|---|---|---|---|---|
| Mineral deposits (OZMIN, ERML Lite) | Geoscience Australia | WFS `services.ga.gov.au/gis/earthresource/wfs` | CC BY 4.0 per GA catalogue; data.gov.au lists "not specified" | not yet |
| Tenements: Western Australia | DMIRS (DMIRS-003) | WFS / download via data.wa.gov.au | CC BY 4.0 on the WA catalogue (data.gov.au says CC BY 3.0 AU) | not yet |
| Tenements: Victoria | Earth Resources (MINTEN) | WFS via discover.data.vic.gov.au | CC BY 4.0 | not yet |
| Tenements: New South Wales | NSW Exploration and Mining Titles | WFS / CSV / shapefile | to confirm | not yet |
| Tenements: South Australia | SA mineral tenements | download | CC BY 3.0 AU, last updated 2020 | not yet |
| Tenements: Queensland | to find (Queensland Spatial Catalogue) | — | — | not yet |
| Tenements: NT, TAS | to find | — | — | not yet |

Before writing a mapping for a source, fetch its schema (WFS `DescribeFeatureType`)
or one sample feature and copy the field names exactly. Don't guess them.

Attribution text for the map footer is collected here as each source is added.
