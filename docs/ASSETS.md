# Third-party assets

| File | Source | Author | Licence |
|---|---|---|---|
| `web/public/scene/facade-*.webp` | [White Sandstone Bricks 03](https://polyhaven.com/a/white_sandstone_bricks_03) | Rob Tuytel | CC0 |
| `web/public/scene/pavement-*.webp` | [Pavement 03](https://polyhaven.com/a/pavement_03) | Dario Barresi, Charlotte Baglioni | CC0 |
| `web/public/scene/asphalt-*.webp` | [Asphalt 02](https://polyhaven.com/a/asphalt_02) | Rob Tuytel | CC0 |

Downloaded and re-encoded to 512 px WebP by `scripts/fetch-scene-assets.mjs`.
Everything else in the scene (buildings, cars, lamps, trees, signs) is generated in code. Shop and bank names are invented.

## People

| Files | Source | Author | Licence |
|---|---|---|---|
| `web/public/people/Superhero_*`, `Hair_*`, `T_*` | Universal Base Characters [Standard] | Quaternius | CC0 |
| `web/public/people/animations.glb` (8 clips, rotations only) | Universal Animation Library [Standard] | Quaternius | CC0 |

Official pages: quaternius.com/packs/universalbasecharacters.html and quaternius.com/packs/universalanimationlibrary.html.
itch.io refuses scripted downloads, so `scripts/fetch-people.mjs` takes the same Standard files from a public mirror
(github.com/NafisRayan/Animate-Rigged-Humanoid-No-Blender) pinned to commit `5821923`, converts textures to WebP and keeps only
the clips the street plays. The licence file of the pack is copied next to the models.

The packs ship bodies in underwear only. Every character is dressed in code (`web/src/app/scene/humans.ts`): long sleeves,
a long skirt or trousers, shoes; garments are cut from the body's own skinned surface, smoothed and lifted clear of the skin.
