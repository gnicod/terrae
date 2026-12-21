// The world engine (E1-E6): what moves through the world, the ground it reads (E4), and later the camera and the stream around it
export * from './vehicle'
export { BODY_HALF_M, HEADING_HALF_M, TrackFollower, gradeAlong, heightAlong, pointInto, tangentInto, type Dir2 } from './track-follower'
export * from './stream-policy'
export * from './route-stream-policy'
export * from './stream-hold'
export * from './ground-query'
export { GroundRay, RAY_TOP_M } from './ground-ray'
export * from './ready-rule'
export * from './endpoints'
export { DETAIL_LEVELS, DETAIL_TIERS, type DetailLevel, type DetailTier } from '../shared/detail'
export type { RoutePoint } from './route-point'
// E8c: the data sources with their attributions, verbatim (a game shows them on its credits; E8h folds them into ENGINE_ATTRIBUTIONS)
export { WORLD_DATA_SOURCES, type DataSource, type DataSourceGroup } from '../shared-scene/data-sources'
