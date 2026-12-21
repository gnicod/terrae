// The cultural and faunal region of a point (the real-world plan, 5.1): from the country, with
// the climate splitting a few countries (the Sahara from the Maghreb and the Sahel, Tibet and
// Xinjiang from eastern China, the US South-West) and altitude making the Andes. 25-50 km
// accurate, never shown to the rider as a fact. Also the side of the road traffic keeps to.

import type { KoppenCode } from './biome'

export type Region =
  | 'europe-west' | 'europe-nordic' | 'europe-east' | 'mediterranean-east' | 'russia'
  | 'maghreb' | 'sahara' | 'arabia-persia' | 'sahel' | 'west-central-africa' | 'east-africa' | 'southern-africa'
  | 'south-asia' | 'himalaya-tibet' | 'central-asia' | 'east-asia' | 'japan' | 'southeast-asia'
  | 'australia' | 'new-zealand'
  | 'na-north' | 'na-east' | 'na-plains' | 'na-west' | 'na-southwest' | 'mexico-central-america'
  | 'andes' | 'amazonia' | 'brazil-east' | 'pampas-patagonia'
  | 'polar'

export const REGIONS: Region[] = [
  'europe-west', 'europe-nordic', 'europe-east', 'mediterranean-east', 'russia',
  'maghreb', 'sahara', 'arabia-persia', 'sahel', 'west-central-africa', 'east-africa', 'southern-africa',
  'south-asia', 'himalaya-tibet', 'central-asia', 'east-asia', 'japan', 'southeast-asia',
  'australia', 'new-zealand',
  'na-north', 'na-east', 'na-plains', 'na-west', 'na-southwest', 'mexico-central-america',
  'andes', 'amazonia', 'brazil-east', 'pampas-patagonia',
  'polar',
]

const set = (s: string) => new Set(s.split(' '))

const BY_COUNTRY: Array<[Set<string>, Region]> = [
  [set('FR ES PT IT CH AT DE BE NL LU GB IE DK MC AD SM VA LI MT IM JE GG GI'), 'europe-west'],
  [set('NO SE FI IS FO AX'), 'europe-nordic'],
  [set('PL CZ SK HU SI HR BA RS ME MK AL RO BG MD UA BY LT LV EE XK'), 'europe-east'],
  [set('GR CY TR LB IL PS GE AM AZ'), 'mediterranean-east'],
  [set('RU'), 'russia'],
  [set('SA YE OM AE QA BH KW IQ IR JO SY'), 'arabia-persia'],
  [set('SN GM BF CV'), 'sahel'],
  [set('GN GW SL LR CI GH TG BJ NG CM CF GQ GA CG CD ST'), 'west-central-africa'],
  [set('KE TZ UG RW BI ET SO ER DJ SS'), 'east-africa'],
  [set('ZA NA BW ZW ZM MZ MW LS SZ AO MG MU RE KM SC YT'), 'southern-africa'],
  [set('IN PK NP BD LK BT MV'), 'south-asia'],
  [set('KZ UZ TM KG TJ AF MN'), 'central-asia'],
  [set('CN KR KP TW HK MO'), 'east-asia'],
  [set('JP'), 'japan'],
  [set('MM TH LA KH VN MY SG ID PH BN TL PG FJ WS TO VU SB NC PF KI FM MH PW GU MP NR TV CK NU WF AS'), 'southeast-asia'],
  [set('AU'), 'australia'],
  [set('NZ'), 'new-zealand'],
  [set('MX GT BZ SV HN NI CR PA CU JM HT DO PR BS TT BB LC VC GD AG DM KN AW CW KY TC VI VG AI MS BM GP MQ BQ SX MF BL'), 'mexico-central-america'],
  [set('GY SR GF'), 'amazonia'],
  [set('AR UY FK'), 'pampas-patagonia'],
  [set('GL AQ SJ TF HM GS BV'), 'polar'],
]

const COUNTRY_REGION = new Map<string, Region>()
for (const [s, r] of BY_COUNTRY) for (const c of s) COUNTRY_REGION.set(c, r)

/** Where traffic keeps left (ISO 3166-1 alpha-2); everywhere else it keeps right */
export const LEFT_HAND_TRAFFIC = set(
  'GB IE IM JE GG MT CY IN PK BD LK NP BT MV JP TH MY SG BN ID TL MO HK AU NZ PG FJ SB TO WS KI TV NR '
  + 'ZA NA BW ZW ZM MZ MW LS SZ KE TZ UG MU SC BS JM BB TT AG DM GD KN LC VC GY SR VG VI AI BM KY MS TC '
  + 'FK SH CK NU NF CX CC PN',
)

export function drivingSideOf(country: string | null): 'left' | 'right' {
  return country && LEFT_HAND_TRAFFIC.has(country) ? 'left' : 'right'
}

const ANDEAN = set('VE CO EC PE BO CL AR')

/** A rough region at sea or where no country is known */
function regionByBox(lng: number, lat: number): Region {
  if (lat < -60 || lat > 72) return 'polar'
  if (lng >= -170 && lng < -30) return lat > 15 ? 'na-east' : lat > -15 ? 'amazonia' : 'pampas-patagonia'
  if (lng >= -30 && lng < 60) return lat > 35 ? 'europe-west' : lat > 17 ? 'sahara' : lat > -15 ? 'west-central-africa' : 'southern-africa'
  if (lng >= 60 && lng < 160) return lat > 45 ? 'russia' : lat > 21 ? 'east-asia' : lat > -10 ? 'southeast-asia' : 'australia'
  return 'southeast-asia'
}

/**
 * The region of a point: country (ISO alpha-2, null at sea), the zonal Köppen class and the
 * caller's altitude (the Andes are the Andean countries at 2,500 m and up, and the Atacama)
 */
export function regionOf(country: string | null, lng: number, lat: number, koppen: KoppenCode | null, altitudeM = 0): Region {
  const k = koppen ?? ''
  const desert = k.startsWith('BW')
  const arid = k[0] === 'B'
  const wet = k === 'Af' || k === 'Am'
  if (!country) return regionByBox(lng, lat)
  if (k === 'EF' && lat < -60) return 'polar'

  // The Andes and the Atacama, then the rest of South America
  if (ANDEAN.has(country)) {
    if (altitudeM >= 2500) return 'andes'
    if ((country === 'CL' || country === 'PE') && desert && lat > -30) return 'andes'
    if (wet) return 'amazonia'
    if (country === 'AR' || country === 'CL') return 'pampas-patagonia'
    return 'brazil-east'
  }
  if (country === 'BR' || country === 'PY') return wet ? 'amazonia' : 'brazil-east'

  // North Africa: the Sahara is the desert, the Maghreb the rest; the Sahel south of the desert
  if (country === 'MA' || country === 'DZ' || country === 'TN' || country === 'LY' || country === 'EH' || country === 'EG') return desert ? 'sahara' : 'maghreb'
  if (country === 'MR' || country === 'ML' || country === 'NE' || country === 'TD' || country === 'SD') return desert ? 'sahara' : 'sahel'
  if (country === 'NG' || country === 'CM' || country === 'CF') {
    if (lat > 8 && arid) return 'sahel'
  }
  // The Levant's Mediterranean belt
  if ((country === 'SY' || country === 'JO' || country === 'IQ') && k.startsWith('Cs')) return 'mediterranean-east'

  // Asia: Tibet and the high Himalaya, Xinjiang and Inner Mongolia
  if (country === 'CN') {
    if (lng < 104 && lat > 26.5 && lat < 38.5 && (k === 'ET' || k === 'EF' || k === 'BWk' || k === 'BSk' || k === 'Dwc' || k === 'Dwd' || k === 'Dsc' || k === 'Cwc')) return 'himalaya-tibet'
    if (lng < 97 && lat >= 35) return 'central-asia'
    if (arid && lng < 112 && lat >= 37) return 'central-asia'
    return 'east-asia'
  }
  if ((country === 'IN' || country === 'NP' || country === 'BT' || country === 'PK') && (k === 'ET' || k === 'EF' || (k === 'BWk' && lat > 32))) return 'himalaya-tibet'

  // North America
  if (country === 'CA') {
    if (lat >= 60 || k === 'ET' || k === 'EF' || k === 'Dfc' || k === 'Dfd' || k === 'Dsc' || k === 'Dwc') return 'na-north'
    if (lng >= -114 && lng <= -97 && lat < 55) return 'na-plains'
    if (lng < -114) return 'na-west'
    return 'na-east'
  }
  if (country === 'US') {
    if (lng < -150 && lat < 30) return 'southeast-asia' // Hawaii
    if (lng < -129 && lat > 51) return 'na-north' // Alaska
    if (lng >= -95) return 'na-east'
    if (lng >= -104) return 'na-plains'
    if (lat < 37.5 && arid) return 'na-southwest'
    return 'na-west'
  }

  return COUNTRY_REGION.get(country) ?? regionByBox(lng, lat)
}
