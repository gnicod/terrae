// Every data source the 3D world is built from, with its attribution. The attribution strings are
// licence text (CC BY and ODbL require them as given): keep them verbatim, never translate them.
// Only the group titles and the OSM / Mapzen lines (localised as before) go through i18n.

export interface DataSource {
  /** The attribution, verbatim; or an i18n key when `i18n` is set */
  text: string
  i18n?: boolean
  url?: string
}

export interface DataSourceGroup {
  /** i18n key of the group title */
  title: string
  sources: DataSource[]
}

export const WORLD_DATA_SOURCES: DataSourceGroup[] = [
  {
    title: 'world3d.srcMap',
    sources: [
      { text: 'world3d.creditOsm', i18n: true, url: 'https://www.openstreetmap.org/copyright' },
      { text: 'OpenFreeMap', url: 'https://openfreemap.org' },
      { text: 'Overture Maps Foundation (ODbL)' },
      { text: 'World Settlement Footprint 3D © DLR 2022 (Esch et al., CC BY 4.0)', url: 'https://doi.org/10.1016/j.rse.2021.112877' },
    ],
  },
  {
    title: 'world3d.srcTerrain',
    sources: [
      { text: 'world3d.creditMapzen', i18n: true },
      { text: 'IGN – RGE ALTI® (Licence Ouverte Etalab 2.0)' },
      { text: '© swisstopo' },
      { text: 'MDT05 CC BY 4.0 scne.es (© Instituto Geográfico Nacional)' },
      { text: 'DTM 2.5 m © Provincia autonoma di Bolzano – Alto Adige (CC0)' },
      { text: 'TINITALY/1.1 © INGV, Tarquini et al. 2023 (CC BY 4.0)', url: 'https://doi.org/10.13127/tinitaly/1.1' },
      { text: 'Copernicus DEM GLO-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA' },
    ],
  },
  {
    title: 'world3d.srcLand',
    sources: [
      { text: 'Köppen-Geiger: Beck et al. 2023, CC BY 4.0' },
      { text: 'TerraClimate (CC0)' },
      { text: 'ESA WorldCover (CC BY 4.0)' },
      { text: 'EUCROPMAP 2022 © European Union, JRC (CC BY 4.0)' },
      { text: 'Copernicus Global Land Service, Land Cover 100 m 2019 (Buchhorn et al., CC BY 4.0)', url: 'https://doi.org/10.5281/zenodo.3939050' },
      { text: 'GLiM, Hartmann & Moosdorf 2012 (CC BY 3.0)' },
    ],
  },
  {
    title: 'world3d.srcSky',
    sources: [
      { text: 'Open-Meteo.com (CC BY 4.0)', url: 'https://open-meteo.com' },
      { text: 'Sentinel-2 cloudless – https://s2maps.eu by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016)', url: 'https://s2maps.eu' },
    ],
  },
  {
    title: 'world3d.srcSound',
    sources: [{ text: 'world3d.creditSound', i18n: true }],
  },
]

/** Back to the Data sources link once its sheet closes (keyboard and screen reader users keep their place) */
export function focusSourcesLink(): void {
  requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('[data-testid="world3d-sources-open"]')?.focus())
}
