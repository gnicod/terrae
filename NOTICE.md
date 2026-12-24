# Attribution

Terrae contributors license the original code, synthetic showcase and project-generated geometry under [AGPL-3.0-only](LICENSE). The six JSON model libraries under `src/shared` and `src/shared-scene` contain generated meshes for trees, buildings, wildlife, roadside details and landmarks. The README images are captures of the included showcase.

See [dependency versions and license texts](showcase/public/dependencies.txt) for the engine's runtime dependencies and Three.js peer. The showcase build copies this file to its root.

External geographic data, third-party imagery and personal routes are excluded. When connecting providers, display the applicable credits from `WORLD_DATA_SOURCES` and include any additional notices required by your actual sources. The synthetic example uses no geographic service.

The two wall meshes in `src/v2-scene/wall-models.json` use the project-generated ashlar and dry stone bays from [RidePlanner's landscape models](https://github.com/gnicod/rideplanner-app/tree/bd4e79f87d2bb6b5d29f085b38b2e41bd6febaf5/rideplanner/packages/terrae-worlds/src/shared-scene), with their Provence and Catalunya colours. The regional format, elevation adapter, synthetic PMTiles test fixture and World v2 updates also come from that AGPL-3.0-only project. The archive fixture contains invented test geometry.
