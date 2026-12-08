"""Units for Rio: the city's 167 bairros, with population and where in each bairro people live.

Outputs (EPSG:31983):
- bairros.parquet: id, area_km2, polygon (the export's `areas`)
- labels.parquet: id, name, zona, ap, rp, pop, footprint_km2, favela_share and a label point inside the
  lived-in part (the export's `points`)
- setores.parquet: 2022 census tracts with id (bairro), pop, density, geometry. Most metrics are first
  worked out per tract and then averaged per bairro weighted by residents, so each figure reads as
  "what the average resident of this bairro sees".
- footprint.parquet: per bairro, the union of its lived-in tracts; the denominator for densities and
  shares, so forest, massifs and lagoons inside big bairros don't dilute them.
"""

from __future__ import annotations

import geopandas as gpd
import pandas as pd
import shapely

from homemap.util import log

from .base import CFG, CRS, INTERIM, RAW, arcgis_layer

L = log("bairros")

# A tract counts as lived-in at this density or above. Below it are forest, park, port and
# industrial tracts with a handful of residents (watchmen, caretakers).
MIN_DENSITY_PER_KM2 = 1000
FAVELA_TRACT_TYPE = "1"  # IBGE 2022 cd_tipo: Favela e Comunidade Urbana


def zone(ap: str, rp_code: str) -> str:
    zones = CFG["units"]["zones"]
    return zones.get(rp_code) or zones[ap]


def main() -> None:
    b = arcgis_layer(CFG["units"]["bairros"], RAW / "bairros.geojson", simplify_m=2).to_crs(CRS)
    b["geometry"] = b.geometry.make_valid()
    units = gpd.GeoDataFrame(
        {
            "id": b["codbairro"].astype(int),
            "name": b["nome"].str.strip(),
            "ap": b["area_plane"].astype(str).str.strip(),
            "rp": b["rp"].str.strip(),
            "zona": [zone(str(a).strip(), str(r).strip()) for a, r in zip(b["area_plane"], b["cod_rp"])],
        },
        geometry=b.geometry,
        crs=CRS,
    )
    units["area_km2"] = units.area / 1e6

    s = arcgis_layer(
        CFG["census"]["setores"],
        RAW / "setores.geojson",
        out_fields="objectid,cd_setor,cd_tipo,v0001,cod_bairro_ipp",
        simplify_m=2,
    ).to_crs(CRS)
    s["geometry"] = s.geometry.make_valid()
    setores = gpd.GeoDataFrame(
        {
            "cd_setor": s["cd_setor"],
            "id": s["cod_bairro_ipp"].astype(int),
            "pop": s["v0001"].fillna(0).astype(int),
            "favela": s["cd_tipo"].astype(str) == FAVELA_TRACT_TYPE,
        },
        geometry=s.geometry,
        crs=CRS,
    )
    setores["area_km2"] = setores.area / 1e6
    setores["density"] = setores["pop"] / setores["area_km2"].clip(lower=1e-4)
    setores["lived_in"] = (setores["pop"] > 0) & (setores["density"] >= MIN_DENSITY_PER_KM2)

    missing = set(units["id"]) - set(setores["id"])
    assert not missing, f"bairros without tracts: {missing}"

    # Footprint per bairro; a bairro whose tracts are all sparse keeps all its populated tracts.
    lived = setores[setores["lived_in"]]
    sparse = set(units["id"]) - set(lived["id"])
    if sparse:
        lived = pd.concat([lived, setores[setores["id"].isin(list(sparse)) & (setores["pop"] > 0)]])
        L.info("no dense tracts, using all populated ones: %s", sorted(units.set_index("id").loc[list(sparse), "name"]))
    foot = lived.dissolve(by="id", as_index=False)[["id", "geometry"]]
    # Tracts and bairros come from different layers; keep the footprint inside its bairro.
    foot = foot.merge(units[["id", "geometry"]].rename(columns={"geometry": "bairro"}), on="id")
    foot["geometry"] = shapely.intersection(foot.geometry.values, gpd.GeoSeries(foot["bairro"], crs=CRS).values)
    foot = gpd.GeoDataFrame(foot[["id", "geometry"]], geometry="geometry", crs=CRS)
    foot["footprint_km2"] = foot.area / 1e6

    per = setores.groupby("id").agg(pop=("pop", "sum"))
    per["favela_share"] = (setores[setores["favela"]].groupby("id")["pop"].sum().reindex(per.index, fill_value=0) / per["pop"].clip(lower=1)).round(3)
    units = units.merge(per, left_on="id", right_index=True).merge(foot[["id", "footprint_km2"]], on="id", how="left")

    # Label point: inside the lived-in part where there is one, so it sits over streets, not forest.
    def label(row) -> shapely.Point:
        f = foot.loc[foot["id"] == row["id"], "geometry"]
        geom = f.iloc[0] if len(f) and not f.iloc[0].is_empty else row.geometry
        if geom.geom_type == "MultiPolygon":
            geom = max(geom.geoms, key=lambda g: g.area)
        return shapely.ops.polylabel(geom, tolerance=10)

    labels = gpd.GeoDataFrame(
        units.drop(columns=["geometry", "area_km2"]),
        geometry=[label(r) for _, r in units.iterrows()],
        crs=CRS,
    )

    # export contract: `areas` = id + polygon (+ area_km2), `points` = id + label point + descriptive columns
    units[["id", "area_km2", "geometry"]].to_parquet(INTERIM / "bairros.parquet")
    labels.to_parquet(INTERIM / "labels.parquet")
    setores.to_parquet(INTERIM / "setores.parquet")
    foot.to_parquet(INTERIM / "footprint.parquet")

    L.info("%d bairros, %d tracts, %s residents", len(units), len(setores), f"{units['pop'].sum():,}")
    L.info("footprint share of area: %s", (units["footprint_km2"] / units["area_km2"]).describe().round(2).to_dict())
    L.info("zones: %s", units.groupby("zona")["pop"].sum().to_dict())
    small = units.nsmallest(5, "pop")[["name", "pop", "area_km2", "footprint_km2"]]
    L.info("least populated:\n%s", small.to_string(index=False))


if __name__ == "__main__":
    main()
