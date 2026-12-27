import { buildCatalog, bundledCatalog } from './catalog.js';

export function readPostgresCatalog(db) {
  return db.get(`
    SELECT
      (SELECT COALESCE(jsonb_agg(payload ORDER BY id), '[]'::jsonb) FROM catalog_restaurants) AS restaurants,
      (SELECT COALESCE(jsonb_agg(payload ORDER BY id), '[]'::jsonb) FROM catalog_dishes) AS dishes
  `);
}

export function createCatalogLoader(db, usePostgres) {
  let cached;
  return async function loadCatalog() {
    if (!usePostgres) return bundledCatalog;
    return cached ??= (async () => {
      const { restaurants, dishes } = await readPostgresCatalog(db);
      if (!restaurants.length && !dishes.length) return bundledCatalog;
      if (!restaurants.length || !dishes.length) throw new Error('Incomplete Postgres catalog. Run npm run seed:neon.');
      return buildCatalog(restaurants, dishes);
    })().catch(error => {
      cached = undefined;
      throw error;
    });
  };
}
