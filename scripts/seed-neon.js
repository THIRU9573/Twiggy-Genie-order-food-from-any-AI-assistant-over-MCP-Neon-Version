import assert from 'node:assert/strict';
import { dataset } from '../src/catalog.js';
import { createDatabase } from '../src/database.js';
import { readPostgresCatalog } from '../src/postgres-catalog.js';

const restaurants = dataset('restaurants');
const dishes = dataset('dishes');
const intents = dataset('intents');
const databaseUrl = process.env.DATABASE_URL;

async function seed() {
  if (!databaseUrl) throw new Error('DATABASE_URL is missing.');
  const database = createDatabase({ databaseUrl });
  try {
    const counts = await database.transaction(async () => {
      await database.get('SELECT pg_advisory_xact_lock(762380418)');
      await database.run(`
        INSERT INTO catalog_restaurants (id, payload)
        SELECT item->>'id', item FROM jsonb_array_elements(?::jsonb) AS item
        ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload
        WHERE catalog_restaurants.payload IS DISTINCT FROM EXCLUDED.payload
      `, JSON.stringify(restaurants));
      await database.run(`
        INSERT INTO catalog_dishes (id, restaurant_id, payload)
        SELECT item->>'id', item->>'restaurant_id', item FROM jsonb_array_elements(?::jsonb) AS item
        ON CONFLICT (id) DO UPDATE SET restaurant_id = EXCLUDED.restaurant_id, payload = EXCLUDED.payload
        WHERE catalog_dishes.payload IS DISTINCT FROM EXCLUDED.payload
           OR catalog_dishes.restaurant_id IS DISTINCT FROM EXCLUDED.restaurant_id
      `, JSON.stringify(dishes));
      await database.run(`
        INSERT INTO evaluation_intents (id, payload)
        SELECT (item->>'id')::integer, item FROM jsonb_array_elements(?::jsonb) AS item
        ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload
        WHERE evaluation_intents.payload IS DISTINCT FROM EXCLUDED.payload
      `, JSON.stringify(intents));

      const catalog = await readPostgresCatalog(database);
      const storedIntents = await database.all('SELECT payload FROM evaluation_intents ORDER BY id');
      // Compare raw records, including archived descriptions, without printing their contents.
      assert.deepEqual(catalog.restaurants, restaurants.toSorted((a, b) => a.id.localeCompare(b.id)));
      assert.deepEqual(catalog.dishes, dishes.toSorted((a, b) => a.id.localeCompare(b.id)));
      assert.deepEqual(storedIntents.map(row => row.payload), intents.toSorted((a, b) => a.id - b.id));
      return { restaurants: catalog.restaurants.length, dishes: catalog.dishes.length, evaluationIntents: storedIntents.length };
    });
    console.log(JSON.stringify(counts));
  } finally {
    await database.close();
  }
}

try {
  await seed();
} catch (error) {
  console.error('Catalog seed failed:', error.code === 'ERR_ASSERTION'
    ? 'Stored records did not match the dataset.'
    : error.code ?? error.name);
  process.exitCode = 1;
}
