# Nearby geospatial index migration

Nearby discovery now uses private geohash buckets:

- Canonical consent/location record: `nearbyLocations/{uid}`
- Search index: `nearbyGeo/{geohash-prefix}/{uid}` (precision 3)
- Migration state: `nearbyGeoMeta/{complete,maintenance,lastKey}`

A search checks only the geohash buckets intersecting the requested radius, then applies
the existing exact haversine distance check. The API never returns latitude or longitude.
The existing post scan remains capped at the latest 500 posts.

## Rollout

1. Deploy the backend code and the updated `backend/firebase-database.rules.json` together.
   The index and migration metadata remain inaccessible to client SDKs.
2. Authenticate as an admin and call `POST /api/admin/rebuild-nearby-index` with
   `Authorization: Bearer <Firebase ID token>` and JSON body `{"limit":200}`.
3. Repeat the same endpoint with the returned `nextCursor` until the response says
   `"done": true`. If a response is lost, omitting the cursor resumes from the saved
   server-side cursor while maintenance is active.
4. Confirm `nearbyGeoMeta/complete == true` and
   `nearbyGeoMeta/maintenance == false` in Firebase before considering rollout complete.

The migration is resumable and bounded to at most 500 users per request. While it runs,
nearby location save/remove actions are temporarily paused to prevent a backfill race;
status reads and nearby searches continue, with searches using the legacy path until the
index is complete. Once complete, searches switch to the geospatial buckets.

Do not manually set `complete` to true. If the migration is interrupted, resume it through
the admin endpoint; do not delete the canonical `nearbyLocations` records. No frontend
request format changes are required.
