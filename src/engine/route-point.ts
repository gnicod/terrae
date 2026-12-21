// The world engine's own route point (E8d): the line a world is built on (a ride's route, a seed's short track). It is the
// app's ElevationPoint by structure, so the app hands its points straight in; the engine never imports the app's types.

/** One point of the line the world is built on */
export interface RoutePoint {
  /** Metres along the line from its first point */
  distance: number
  /** Metres above sea level */
  elevation: number
  lat: number
  lng: number
}
